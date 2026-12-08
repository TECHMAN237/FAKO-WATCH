// Push adapter: PUSH_PROVIDER = mock | expo.
// expo: Expo Push Service (the app is an Expo app; one token type for Android and iOS). EXPO_ACCESS_TOKEN is only
// needed when "enhanced push security" is on in the Expo project. Android delivery also needs the FCM V1
// credentials uploaded to EAS (not to this backend).
// Safety, same rule as SMS: unless ALERTS_LIVE=true, public broadcasts are only pushed to devices whose owner's
// number is in SMS_TEST_NUMBERS. Personal notifications (report_update) are always allowed.
import { env } from './http.ts';

export type PushProvider = 'mock' | 'expo';
export interface PushMessage {
  to: string; title: string; body: string; data: Record<string, unknown>;
  /** Defaults: sound 'default', Android channel 'fako-alerts'. Critical alerts use pushStyle(). */
  sound?: string; channelId?: string; interruptionLevel?: 'active' | 'time-sensitive' | 'critical' | 'passive';
}

/**
 * Emergency style for critical alerts (and DEMO tests of them): the app bundles emergency.wav and creates the
 * Android channel 'fako-critical' with that sound. iOS "critical" needs an Apple entitlement, so time-sensitive.
 */
export function pushStyle(data: Record<string, unknown>): Pick<PushMessage, 'sound' | 'channelId' | 'interruptionLevel'> {
  // Danger alerts (AI-recommended, sent by a person): the app's 'danger_alerts' channel (alarm usage, emergency.wav)
  // opens the red full-screen alert. alarm=false (push only, no alarm) and the "all clear" cancel use the normal channel.
  if (data.type === 'danger_alert') {
    return data.alarm === false
      ? { sound: 'default', channelId: 'fako-alerts', interruptionLevel: 'time-sensitive' }
      : { sound: 'emergency.wav', channelId: 'danger_alerts', interruptionLevel: 'time-sensitive' };
  }
  if (data.type === 'danger_alert_cancel') return { sound: 'default', channelId: 'fako-alerts', interruptionLevel: 'time-sensitive' };
  return data.critical === true
    ? { sound: 'emergency.wav', channelId: 'fako-critical', interruptionLevel: 'time-sensitive' }
    : { sound: 'default', channelId: 'fako-alerts', interruptionLevel: 'active' };
}
export interface PushTicket { ok: boolean; ticketId: string | null; error: string | null; deviceGone: boolean }
export interface PushReceipt { ok: boolean; error: string | null; deviceGone: boolean }

const EXPO_SEND = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS = 'https://exp.host/--/api/v2/push/getReceipts';
const BATCH = 100; // Expo accepts at most 100 messages per request

export function pushProvider(): PushProvider {
  return env('PUSH_PROVIDER', 'mock') === 'expo' ? 'expo' : 'mock';
}

export function isExpoToken(token: string): boolean {
  return /^Expo(nent)?PushToken\[[^\]]{10,}\]$/.test(token);
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
  const token = env('EXPO_ACCESS_TOKEN');
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

/** Sends messages; returns one ticket per message, in the same order. */
export async function sendPush(messages: PushMessage[], provider: PushProvider = pushProvider()): Promise<PushTicket[]> {
  if (provider === 'mock') {
    return messages.map(() => ({ ok: true, ticketId: `mock-${crypto.randomUUID()}`, error: null, deviceGone: false }));
  }
  const out: PushTicket[] = [];
  for (let i = 0; i < messages.length; i += BATCH) {
    const batch = messages.slice(i, i + BATCH);
    const payload = batch.map((m) => ({
      to: m.to, title: m.title, body: m.body, data: m.data, priority: 'high',
      sound: m.sound ?? 'default', channelId: m.channelId ?? 'fako-alerts',
      ...(m.interruptionLevel ? { interruptionLevel: m.interruptionLevel } : {}),
    }));
    try {
      const res = await fetch(EXPO_SEND, { method: 'POST', headers: headers(), body: JSON.stringify(payload) });
      const json = await res.json().catch(() => ({})) as { data?: { status: string; id?: string; message?: string; details?: { error?: string } }[]; errors?: unknown };
      if (!res.ok || !Array.isArray(json.data)) {
        const err = `expo_http_${res.status}`;
        batch.forEach(() => out.push({ ok: false, ticketId: null, error: err, deviceGone: false }));
        continue;
      }
      for (const t of json.data) {
        const code = t.details?.error ?? null;
        out.push(t.status === 'ok'
          ? { ok: true, ticketId: t.id ?? null, error: null, deviceGone: false }
          : { ok: false, ticketId: null, error: code ?? t.message ?? 'expo_error', deviceGone: code === 'DeviceNotRegistered' });
      }
    } catch (e) {
      batch.forEach(() => out.push({ ok: false, ticketId: null, error: e instanceof Error ? e.message.slice(0, 120) : 'network_error', deviceGone: false }));
    }
  }
  return out;
}

/** Delivery receipts for tickets older than ~15 minutes. Unknown ids are left out of the result. */
export async function getReceipts(ticketIds: string[], provider: PushProvider = pushProvider()): Promise<Record<string, PushReceipt>> {
  const out: Record<string, PushReceipt> = {};
  if (provider === 'mock') {
    for (const id of ticketIds) out[id] = { ok: true, error: null, deviceGone: false };
    return out;
  }
  for (let i = 0; i < ticketIds.length; i += 300) {
    const ids = ticketIds.slice(i, i + 300);
    const res = await fetch(EXPO_RECEIPTS, { method: 'POST', headers: headers(), body: JSON.stringify({ ids }) });
    if (!res.ok) continue;
    const json = await res.json().catch(() => ({})) as { data?: Record<string, { status: string; message?: string; details?: { error?: string } }> };
    for (const [id, r] of Object.entries(json.data ?? {})) {
      const code = r.details?.error ?? null;
      out[id] = r.status === 'ok' ? { ok: true, error: null, deviceGone: false }
        : { ok: false, error: code ?? r.message ?? 'expo_error', deviceGone: code === 'DeviceNotRegistered' };
    }
  }
  return out;
}

/** Last 6 characters of a token, for logs (never the whole token). */
export function maskToken(token: string): string {
  return `…${token.replace(/\]$/, '').slice(-6)}`;
}
