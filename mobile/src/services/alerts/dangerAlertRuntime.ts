import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '@/services/backend/config';
import { ApiError, callFunction, getAccessToken, onBackendSessionChange } from '@/services/backend/session';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import {
  ACK_RETRY_MS,
  AckItem,
  AckStatus,
  DangerAlertPayload,
  DeliveryPath,
  FALLBACK_POLL_MS,
  SeenEntry,
  decideDangerAlert,
  enqueueAck,
  isExpired,
  markSeen,
  parseActiveAlertRow,
  parseActiveDangerAlerts,
  pruneAcks,
  seenVia,
  settleAcks,
} from './dangerAlert';
import { DangerRealtime } from './dangerRealtime';

/**
 * Danger alerts at runtime, ONLINE only: receipt by push (Expo, HTTPS), Supabase Realtime (wss) and the HTTPS check
 * (alerts-active), all into handleDangerAlert, deduplicated by alert id; the full-screen alarm, "all clear", and
 * acknowledgements to `alert-ack` (HTTPS) with an offline queue and retry. Pure rules live in dangerAlert.ts.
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

export type DangerSource = 'push' | 'tap' | 'realtime' | 'https';

/**
 * A danger alert reached the phone: 'push' = push received while the app is open, 'tap' = the user opened the push
 * (or it launched the app), 'realtime' = Supabase Realtime, 'https' = the alerts-active check. The first path rings;
 * any later path is a duplicate (never rings again) but is reported once to alert-ack, for the per-path stats.
 * The decision and the seen-list update happen with no await in between, so two paths arriving together cannot both
 * ring. Returns what happened.
 */
export async function handleDangerAlert(payload: DangerAlertPayload, source: DangerSource): Promise<string> {
  const via: DeliveryPath = source === 'tap' ? 'push' : source;
  const s = await load();
  const now = Date.now();
  const decision = decideDangerAlert(payload, s.seen, s.cancelled, now);
  if (decision === 'expired' || decision === 'cancelled') return decision;
  if (decision === 'duplicate') {
    if (!seenVia(s.seen, payload.alertId, via)) {
      s.seen = markSeen(s.seen, payload.alertId, now, via);
      s.acks = enqueueAck(s.acks, payload.alertId, 'delivered', now, via);
      await save(s);
      void flushDangerAcks();
    }
    // A tap on the notification of an alert already handled reopens its screen (it never rings twice otherwise).
    if (source === 'tap') openDangerScreen(payload.alertId);
    return decision;
  }
  s.alerts[payload.alertId] = { ...payload, receivedAt: payload.receivedAt ?? new Date(now).toISOString() };
  s.seen = markSeen(s.seen, payload.alertId, now, via);
  s.acks = enqueueAck(s.acks, payload.alertId, 'delivered', now, via);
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
          body: { alertId: item.alertId, status: item.status, ...(item.via ? { via: item.via } : {}), ...(pushToken ? { pushToken } : {}) },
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

// ── HTTPS check and Realtime while the app is open ─────────────────────────

export type CheckReason = 'start' | 'resume' | 'reconnect' | 'interval' | 'manual';

/**
 * HTTPS check: asks alerts-active for the active danger alerts (minus the ones this account answered "I'm safe" to)
 * and the recent "all clear"s. Covers a lost push and a dropped Realtime link. Works signed in or not (every phone
 * receives every alert). Never throws.
 */
export async function checkActiveDangerAlerts(reason: CheckReason): Promise<number> {
  try {
    const json = await callFunction<unknown>('alerts-active', { method: 'GET', query: { reason }, timeoutMs: 12_000 });
    const { alerts, cancelled } = parseActiveDangerAlerts(json, new Date().toISOString());
    for (const id of cancelled) await handleDangerCancel(id);
    let shown = 0;
    for (const alert of alerts) {
      if (!isExpired(alert) && (await handleDangerAlert(alert, 'https')) === 'shown') shown += 1;
    }
    return shown;
  } catch (error) {
    console.warn('[danger] HTTPS check failed', error);
    return 0;
  }
}

/** A Realtime row of active_alerts: show it, or stop it ("all clear"). */
async function onRealtimeRow(row: unknown): Promise<void> {
  const r = parseActiveAlertRow(row, new Date().toISOString());
  if (!r) return;
  if (r.kind === 'cancel') await handleDangerCancel(r.alertId);
  else if (!isExpired(r.payload)) await handleDangerAlert(r.payload, 'realtime');
}

let realtime: DangerRealtime | null = null;
function realtimeClient(): DangerRealtime {
  realtime = realtime ?? new DangerRealtime({
    url: SUPABASE_URL, apiKey: SUPABASE_PUBLISHABLE_KEY, getToken: getAccessToken,
    onRow: (row) => { void onRealtimeRow(row); },
    onStatus: (status, detail) => { if (status === 'error') console.warn('[danger] realtime', detail ?? ''); },
  });
  return realtime;
}

/**
 * Mount once in the root navigator. While the app is in the foreground, signed in or not: Supabase Realtime on
 * active_alerts (the alert shows within a second or two of "Send alert"), plus the HTTPS check at start, on resume,
 * after a reconnect (`reconnectCount` changes) and every 30 s. A sign-in or sign-out reconnects the socket with the
 * right identity. Queued acknowledgements are retried every 30 s and after a reconnect. In the background the socket
 * is closed; the push wakes the app.
 */
export function useDangerAlertOnline(enabled: boolean, signedIn: boolean, reconnectCount: number): void {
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

  // After a reconnect: check at once (Realtime reconnects by itself).
  const firstReconnect = useRef(true);
  useEffect(() => {
    if (firstReconnect.current) { firstReconnect.current = false; return; }
    if (enabled && appActive.current) void checkActiveDangerAlerts('reconnect');
  }, [enabled, reconnectCount]);

  // Runs for every phone; re-runs on sign-in / sign-out so the socket rejoins with the right identity.
  useEffect(() => {
    if (!enabled) return;
    const rt = realtimeClient();
    if (appActive.current) {
      rt.start();
      void checkActiveDangerAlerts('start');
    }
    const sub = AppState.addEventListener('change', (next) => {
      const wasActive = appActive.current;
      appActive.current = next === 'active';
      if (next === 'active' && !wasActive) {
        rt.start();
        void checkActiveDangerAlerts('resume');
      } else if (next !== 'active' && wasActive) {
        rt.stop();
      }
    });
    const offSession = onBackendSessionChange(() => { void rt.refreshToken(); });
    const timer = setInterval(() => {
      if (appActive.current) void checkActiveDangerAlerts('interval');
    }, FALLBACK_POLL_MS);
    return () => {
      sub.remove();
      offSession();
      clearInterval(timer);
      rt.stop();
    };
  }, [enabled, signedIn]);
}
