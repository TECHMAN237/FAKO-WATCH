/**
 * Danger alert ("Send alert" from the admin Alerts page): what the push and the fallback poll carry, and the
 * pure decisions around it (dedupe, expiry, acknowledgement queue, texts). No React Native import here, so this
 * file runs under bun (mobile/scripts/check-danger-alert.ts). Contract: docs/mobile-alerts.md.
 *
 * Push data: { type: 'danger_alert', alert_id, level, is_exercise, title: {en, fr}, body: {en, fr},
 *              safety_tips: {en: [], fr: []}, expires_at, event_id, notification_id? }
 * Cancel:    { type: 'danger_alert_cancel', alert_id }
 */

export type DangerLanguage = 'en' | 'fr';
export type DangerLevel = 1 | 2 | 3 | 4 | 5;
type ByLanguage<T> = Record<DangerLanguage, T>;

export interface DangerAlertPayload {
  alertId: string;
  level: DangerLevel;
  isExercise: boolean;
  title: ByLanguage<string>;
  body: ByLanguage<string>;
  safetyTips: ByLanguage<string[]>;
  /** ISO time after which the alert must not ring any more. */
  expiresAt: string;
  eventId: string | null;
  notificationId?: string;
  /** When this phone got it (set on receipt, used for the screen and the details). */
  receivedAt?: string;
}

/** Acknowledgements sent to `alert-ack`, in the order a user can reach them. */
export type AckStatus = 'delivered' | 'opened' | 'stopped' | 'acknowledged_safe';
export const ACK_STATUSES: readonly AckStatus[] = ['delivered', 'opened', 'stopped', 'acknowledged_safe'];

/** Android channel of danger alerts (created by the app, named in the push). */
export const DANGER_CHANNEL_ID = 'danger_alerts';
/** The in-app alarm stops by itself after this long (the user can stop it sooner). */
export const ALARM_MAX_MS = 60_000;
/** Poll for active alerts while the app is open (fallback when a push is late or lost). */
export const FALLBACK_POLL_MS = 20_000;
/** Retry queued acknowledgements this often while some are waiting. */
export const ACK_RETRY_MS = 30_000;
export const ACK_QUEUE_MAX = 50;
export const ACK_MAX_AGE_MS = 24 * 3600_000;
export const SEEN_MAX = 100;
export const SEEN_MAX_AGE_MS = 3 * 24 * 3600_000;

// ── Parsing ──────────────────────────────────────────────────────────────────

function obj(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    // Some push paths deliver nested objects as JSON strings.
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function bool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}
function level(value: unknown): DangerLevel | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return n === 1 || n === 2 || n === 3 || n === 4 || n === 5 ? n : null;
}
function byLanguage(value: unknown): ByLanguage<string> | null {
  const o = obj(value);
  if (!o) return null;
  const en = text(o.en), fr = text(o.fr);
  if (!en && !fr) return null;
  return { en: en ?? fr!, fr: fr ?? en! };
}
function tips(value: unknown): ByLanguage<string[]> {
  const o = obj(value) ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter((s): s is string => !!s).slice(0, 6) : []);
  const en = list(o.en), fr = list(o.fr);
  return { en: en.length ? en : fr, fr: fr.length ? fr : en };
}

/** The payload when `data` is a danger alert (push data or one entry of the fallback answer), otherwise null. */
export function parseDangerAlert(data: unknown, receivedAt?: string): DangerAlertPayload | null {
  const d = obj(data);
  if (!d || d.type !== 'danger_alert') return null;
  const alertId = text(d.alert_id);
  const lvl = level(d.level);
  const title = byLanguage(d.title);
  const body = byLanguage(d.body);
  const expiresAt = text(d.expires_at);
  if (!alertId || !lvl || !title || !body || !expiresAt || Number.isNaN(Date.parse(expiresAt))) return null;
  return {
    alertId, level: lvl, isExercise: bool(d.is_exercise), title, body, safetyTips: tips(d.safety_tips), expiresAt,
    eventId: text(d.event_id) ?? null, notificationId: text(d.notification_id), receivedAt,
  };
}

/** The alert id when `data` is an "all clear" (danger_alert_cancel), otherwise null. */
export function parseDangerCancel(data: unknown): string | null {
  const d = obj(data);
  return d && d.type === 'danger_alert_cancel' ? text(d.alert_id) ?? null : null;
}

/** The `get_active_danger_alerts` answer: { alerts: [push-shaped payloads], cancelled: [alert ids] }. */
export function parseActiveDangerAlerts(json: unknown, receivedAt?: string): { alerts: DangerAlertPayload[]; cancelled: string[] } {
  const o = obj(json) ?? {};
  const alerts = Array.isArray(o.alerts) ? o.alerts.map((a) => parseDangerAlert(a, receivedAt)).filter((a): a is DangerAlertPayload => !!a) : [];
  const cancelled = Array.isArray(o.cancelled) ? o.cancelled.map(text).filter((s): s is string => !!s) : [];
  return { alerts, cancelled };
}

// ── Decisions ────────────────────────────────────────────────────────────────

export function isExpired(payload: Pick<DangerAlertPayload, 'expiresAt'>, now = Date.now()): boolean {
  return Date.parse(payload.expiresAt) <= now;
}

export interface SeenEntry { id: string; at: number }

/** show: ring and open the screen · duplicate: already handled on this phone · expired: past expires_at · cancelled. */
export function decideDangerAlert(
  payload: DangerAlertPayload, seen: readonly SeenEntry[], cancelled: readonly string[], now = Date.now(),
): 'show' | 'duplicate' | 'expired' | 'cancelled' {
  if (cancelled.includes(payload.alertId)) return 'cancelled';
  if (isExpired(payload, now)) return 'expired';
  if (seen.some((s) => s.id === payload.alertId)) return 'duplicate';
  return 'show';
}

/** Adds an alert id to the seen list (newest first), dropping old and surplus entries. */
export function markSeen(seen: readonly SeenEntry[], id: string, now = Date.now()): SeenEntry[] {
  return [{ id, at: now }, ...seen.filter((s) => s.id !== id && now - s.at < SEEN_MAX_AGE_MS)].slice(0, SEEN_MAX);
}

// ── Acknowledgement queue (offline-safe) ────────────────────────────────────

export interface AckItem { alertId: string; status: AckStatus; at: number; attempts: number }

/** Adds an ack once per (alert, status); keeps at most ACK_QUEUE_MAX items no older than 24 h (oldest dropped). */
export function enqueueAck(queue: readonly AckItem[], alertId: string, status: AckStatus, now = Date.now()): AckItem[] {
  const fresh = pruneAcks(queue, now);
  if (fresh.some((q) => q.alertId === alertId && q.status === status)) return fresh;
  return [...fresh, { alertId, status, at: now, attempts: 0 }].slice(-ACK_QUEUE_MAX);
}

export function pruneAcks(queue: readonly AckItem[], now = Date.now()): AckItem[] {
  return queue.filter((q) => now - q.at < ACK_MAX_AGE_MS && ACK_STATUSES.includes(q.status));
}

/** After a flush: drop the acks the server took (or refused for good), count an attempt on the others. */
export function settleAcks(queue: readonly AckItem[], done: readonly AckItem[], failed: readonly AckItem[]): AckItem[] {
  const key = (a: AckItem) => `${a.alertId}:${a.status}`;
  const doneKeys = new Set(done.map(key));
  const failedKeys = new Set(failed.map(key));
  return queue.filter((q) => !doneKeys.has(key(q))).map((q) => (failedKeys.has(key(q)) ? { ...q, attempts: q.attempts + 1 } : q));
}

// ── Texts (EN / FR) ─────────────────────────────────────────────────────────

const LEVEL_NAME: ByLanguage<Record<DangerLevel, string>> = {
  en: { 1: 'Calm', 2: 'Small activity', 3: 'Noticeable', 4: 'Strong', 5: 'Dangerous' },
  fr: { 1: 'Calme', 2: 'Faible activité', 3: 'Perceptible', 4: 'Forte', 5: 'Dangereuse' },
};

export interface DangerTexts {
  headline: string; exerciseBanner: string; exerciseA11y: string; title: string; message: string; tips: string[];
  tipsTitle: string; stopAlarm: string; stopped: string; safe: string; details: string; hideDetails: string; close: string;
  receivedLabel: string; expiresLabel: string; eventLabel: string; alertLabel: string; disclaimer: string;
  allClearTitle: string; allClearBody: string; allClearOk: string;
}

/** Screen texts in the user's language. The message and tips come from the payload (already EN/FR). */
export function dangerTexts(p: Pick<DangerAlertPayload, 'level' | 'isExercise' | 'title' | 'body' | 'safetyTips'>, language: DangerLanguage): DangerTexts {
  const fr = language === 'fr';
  const name = LEVEL_NAME[language][p.level];
  return {
    headline: fr ? `DANGER – Niveau ${p.level} ${name}` : `DANGER – Level ${p.level} ${name}`,
    exerciseBanner: fr ? 'EXERCICE – ALERTE TEST' : 'EXERCISE – TEST ALERT',
    exerciseA11y: fr ? 'Exercice. Ceci est une alerte de test, pas un vrai danger.' : 'Exercise. This is a test alert, not a real danger.',
    title: p.title[language],
    message: p.body[language],
    tips: p.safetyTips[language],
    tipsTitle: fr ? 'Que faire' : 'What to do',
    stopAlarm: fr ? 'Arrêter l’alarme' : 'Stop alarm',
    stopped: fr ? 'Alarme arrêtée' : 'Alarm stopped',
    safe: fr ? 'Je suis en sécurité' : "I'm safe",
    details: fr ? 'Voir les détails' : 'View details',
    hideDetails: fr ? 'Masquer les détails' : 'Hide details',
    close: fr ? 'Fermer' : 'Close',
    receivedLabel: fr ? 'Reçue' : 'Received',
    expiresLabel: fr ? 'Valable jusqu’à' : 'Valid until',
    eventLabel: fr ? 'Événement' : 'Event',
    alertLabel: fr ? 'Alerte' : 'Alert',
    disclaimer: fr
      ? 'Fako Watch évalue l’activité sismique. Ce n’est pas un service officiel de protection civile.'
      : 'Fako Watch rates seismic activity. It is not an official civil protection service.',
    allClearTitle: fr ? 'Fin d’alerte' : 'All clear',
    allClearBody: fr ? 'L’alerte a été levée. Restez attentif aux prochains messages.' : 'The alert has been lifted. Watch for further messages.',
    allClearOk: fr ? 'OK' : 'OK',
  };
}
