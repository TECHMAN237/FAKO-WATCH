import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { REST_URL, SUPABASE_PUBLISHABLE_KEY, fetchWithTimeout } from '@/services/backend/config';
import { ApiError, callFunction, getAccessToken } from '@/services/backend/session';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import {
  ACK_RETRY_MS,
  AckItem,
  AckStatus,
  DangerAlertPayload,
  FALLBACK_POLL_MS,
  SeenEntry,
  decideDangerAlert,
  enqueueAck,
  isExpired,
  markSeen,
  parseActiveDangerAlerts,
  pruneAcks,
  settleAcks,
} from './dangerAlert';

/**
 * Danger alerts at runtime: receipt (push, tap, fallback poll), dedupe by alert id, the full-screen alarm,
 * "all clear", and acknowledgements to `alert-ack` with an offline queue. Pure rules live in dangerAlert.ts.
 */

interface State {
  seen: SeenEntry[];
  alerts: Record<string, DangerAlertPayload>;
  cancelled: string[];
  acks: AckItem[];
}

let state: State | null = null;
let loading: Promise<State> | null = null;

async function load(): Promise<State> {
  if (state) return state;
  if (!loading) {
    loading = (async () => {
      const [seen, alerts, cancelled, acks] = await Promise.all([
        localStore.get<SeenEntry[]>(STORAGE_KEYS.dangerSeen),
        localStore.get<Record<string, DangerAlertPayload>>(STORAGE_KEYS.dangerAlerts),
        localStore.get<string[]>(STORAGE_KEYS.dangerCancelled),
        localStore.get<AckItem[]>(STORAGE_KEYS.dangerAckQueue),
      ]);
      state = { seen: seen ?? [], alerts: alerts ?? {}, cancelled: cancelled ?? [], acks: pruneAcks(acks ?? []) };
      return state;
    })();
  }
  return loading;
}

async function save(s: State): Promise<void> {
  // Keep only the alerts still referenced by the seen list (bounded storage).
  const keep = new Set(s.seen.map((x) => x.id));
  s.alerts = Object.fromEntries(Object.entries(s.alerts).filter(([id]) => keep.has(id)));
  s.cancelled = s.cancelled.slice(-100);
  await Promise.all([
    localStore.set(STORAGE_KEYS.dangerSeen, s.seen),
    localStore.set(STORAGE_KEYS.dangerAlerts, s.alerts),
    localStore.set(STORAGE_KEYS.dangerCancelled, s.cancelled),
    localStore.set(STORAGE_KEYS.dangerAckQueue, s.acks),
  ]);
}

/** The payload of an alert received on this phone (works offline). */
export async function getDangerAlert(alertId: string): Promise<DangerAlertPayload | null> {
  const s = await load();
  return s.alerts[alertId] ?? null;
}

// ── Screen bookkeeping and "all clear" listeners ────────────────────────────

let shownAlertId: string | null = null;
/** Called by the danger screen when it shows (id) and when it closes (null). */
export function setShownDangerAlert(alertId: string | null): void {
  shownAlertId = alertId;
}

type CancelListener = (alertId: string) => void;
const cancelListeners = new Set<CancelListener>();
/** The danger screen listens so an "all clear" stops its alarm at once. */
export function onDangerCancel(listener: CancelListener): () => void {
  cancelListeners.add(listener);
  return () => {
    cancelListeners.delete(listener);
  };
}

function openDangerScreen(alertId: string): void {
  if (shownAlertId === alertId) return;
  router.push({ pathname: '/alert/danger', params: { alertId } });
}

// ── Receipt ─────────────────────────────────────────────────────────────────

/**
 * A danger alert reached the phone. 'push' = received while the app is open, 'tap' = the user opened the
 * notification (or it launched the app), 'poll' = the fallback poll found it. Returns what happened.
 */
export async function handleDangerAlert(payload: DangerAlertPayload, source: 'push' | 'tap' | 'poll'): Promise<string> {
  const s = await load();
  const now = Date.now();
  const decision = decideDangerAlert(payload, s.seen, s.cancelled, now);
  if (decision === 'expired' || decision === 'cancelled') return decision;
  if (decision === 'duplicate') {
    // A tap on the notification of an alert already handled reopens its screen (it never rings twice otherwise).
    if (source === 'tap') openDangerScreen(payload.alertId);
    return decision;
  }
  s.alerts[payload.alertId] = { ...payload, receivedAt: payload.receivedAt ?? new Date(now).toISOString() };
  s.seen = markSeen(s.seen, payload.alertId, now);
  s.acks = enqueueAck(s.acks, payload.alertId, 'delivered', now);
  await save(s);
  openDangerScreen(payload.alertId);
  void flushDangerAcks();
  return 'shown';
}

/** "All clear" for an alert: stops a ringing screen, or shows the green screen if this phone had the alert. */
export async function handleDangerCancel(alertId: string): Promise<void> {
  const s = await load();
  if (s.cancelled.includes(alertId)) return;
  s.cancelled = [...s.cancelled, alertId];
  await save(s);
  if (shownAlertId === alertId && cancelListeners.size) {
    cancelListeners.forEach((l) => l(alertId));
    return;
  }
  if (s.seen.some((x) => x.id === alertId)) router.push({ pathname: '/alert/all-clear', params: { alertId } });
}

// ── Acknowledgements ────────────────────────────────────────────────────────

/** Queues an acknowledgement and tries to send it now (kept for later when offline). */
export async function ackDangerAlert(alertId: string, status: AckStatus): Promise<void> {
  const s = await load();
  s.acks = enqueueAck(s.acks, alertId, status);
  await save(s);
  void flushDangerAcks();
}

let flushing = false;
/** Sends queued acknowledgements to `alert-ack`. Network errors and 5xx keep them queued. Never throws. */
export async function flushDangerAcks(): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  try {
    const s = await load();
    s.acks = pruneAcks(s.acks);
    if (!s.acks.length) return 0;
    const pushToken = await localStore.get<string>(STORAGE_KEYS.pushToken);
    const done: AckItem[] = [];
    const failed: AckItem[] = [];
    for (const item of s.acks) {
      try {
        await callFunction('alert-ack', {
          method: 'POST',
          timeoutMs: 10_000,
          body: { alertId: item.alertId, status: item.status, ...(pushToken ? { pushToken } : {}) },
        });
        done.push(item);
      } catch (error) {
        // A refusal for good (unknown alert, bad request, not this device) is not retried.
        const permanent = error instanceof ApiError && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status);
        if (permanent) {
          console.warn(`[danger] ack ${item.status} refused: ${error.message}`);
          done.push(item);
        } else failed.push(item);
      }
    }
    // Reload: acks may have been queued while sending.
    const latest = await load();
    latest.acks = settleAcks(latest.acks, done, failed);
    await save(latest);
    return done.length;
  } catch (error) {
    console.warn('[danger] ack flush failed', error);
    return 0;
  } finally {
    flushing = false;
  }
}

async function queuedAckCount(): Promise<number> {
  const s = await load();
  return s.acks.length;
}

// ── Fallback poll while the app is open ─────────────────────────────────────

/** Asks the server for active danger alerts of this user (and "all clear"s). Signed-in only. Never throws. */
export async function pollActiveDangerAlerts(): Promise<void> {
  try {
    const token = await getAccessToken();
    if (!token) return;
    const response = await fetchWithTimeout(
      `${REST_URL}/rpc/get_active_danger_alerts`,
      {
        method: 'POST',
        headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}',
      },
      12_000,
    );
    if (!response.ok) return;
    const { alerts, cancelled } = parseActiveDangerAlerts(await response.json().catch(() => null), new Date().toISOString());
    for (const id of cancelled) await handleDangerCancel(id);
    for (const alert of alerts) {
      if (!isExpired(alert)) await handleDangerAlert(alert, 'poll');
    }
  } catch (error) {
    console.warn('[danger] fallback poll failed', error);
  }
}

/**
 * Mount once in the root navigator. While the app is in the foreground and signed in, polls for active danger
 * alerts every 20 s (and at once when the app comes back), and retries queued acknowledgements every 30 s and
 * when the network comes back (`reconnectCount` changes).
 */
export function useDangerAlertFallback(enabled: boolean, signedIn: boolean, reconnectCount: number): void {
  const appActive = useRef(AppState.currentState === 'active');

  useEffect(() => {
    if (!enabled) return;
    void flushDangerAcks();
  }, [enabled, reconnectCount]);

  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      void queuedAckCount().then((n) => (n ? flushDangerAcks() : 0));
    }, ACK_RETRY_MS);
    return () => clearInterval(timer);
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !signedIn) return;
    if (appActive.current) void pollActiveDangerAlerts();
    const sub = AppState.addEventListener('change', (next) => {
      const wasActive = appActive.current;
      appActive.current = next === 'active';
      if (next === 'active' && !wasActive) void pollActiveDangerAlerts();
    });
    const timer = setInterval(() => {
      if (appActive.current) void pollActiveDangerAlerts();
    }, FALLBACK_POLL_MS);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [enabled, signedIn]);
}
