/**
 * Checks for the pure danger-alert logic (no phone needed). Run: bun mobile/scripts/check-danger-alert.ts
 * Covers: payload parsing (push, Realtime row, HTTPS check answer), cancel parsing, dedupe across the three online
 * paths, expiry/cancel decisions, the acknowledgement queue (per path, cap, 24 h, settle), the Realtime protocol
 * messages and the EN/FR texts.
 */
import {
  ACK_QUEUE_MAX,
  FALLBACK_POLL_MS,
  decideDangerAlert,
  dangerTexts,
  enqueueAck,
  isExpired,
  markSeen,
  parseActiveAlertRow,
  parseActiveDangerAlerts,
  parseDangerAlert,
  parseDangerCancel,
  seenVia,
  settleAcks,
} from '../src/services/alerts/dangerAlert';
import { REALTIME_TOPIC, changeFromMessage, joinMessage, realtimeSocketUrl } from '../src/services/alerts/dangerRealtime';

// Tiny assert (the app's tsconfig has no Node types, so node:assert is not used).
const assert = {
  equal(actual: unknown, expected: unknown) {
    if (!Object.is(actual, expected)) throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  },
  deepEqual(actual: unknown, expected: unknown) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  },
};

const now = Date.parse('2026-12-08T10:00:00Z');
const push = {
  type: 'danger_alert',
  alert_id: 'a1b2c3d4-0000-0000-0000-000000000001',
  level: 4,
  is_exercise: true,
  title: { en: '[EXERCISE] Danger: strong shaking', fr: '[EXERCISE] Danger : fortes secousses' },
  body: { en: 'Go outside to an open place.', fr: 'Sortez vers un espace dégagé.' },
  safety_tips: { en: ['Stay away from walls.'], fr: ['Restez loin des murs.'] },
  expires_at: '2026-12-08T12:00:00Z',
  event_id: 'ev-1',
};
let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`PASS  ${name}`);
};

check('parses the push payload', () => {
  const p = parseDangerAlert(push)!;
  assert.equal(p.alertId, push.alert_id);
  assert.equal(p.level, 4);
  assert.equal(p.isExercise, true);
  assert.equal(p.body.fr, 'Sortez vers un espace dégagé.');
  assert.deepEqual(p.safetyTips.en, ['Stay away from walls.']);
  assert.equal(p.eventId, 'ev-1');
});
check('accepts nested objects sent as JSON strings and string booleans/levels', () => {
  const p = parseDangerAlert({ ...push, level: '5', is_exercise: 'false', title: JSON.stringify(push.title), body: JSON.stringify(push.body) })!;
  assert.equal(p.level, 5);
  assert.equal(p.isExercise, false);
  assert.equal(p.title.en, push.title.en);
});
check('fills a missing language from the other one', () => {
  const p = parseDangerAlert({ ...push, body: { en: 'Only English' }, safety_tips: { fr: ['Seulement FR'] } })!;
  assert.equal(p.body.fr, 'Only English');
  assert.deepEqual(p.safetyTips.en, ['Seulement FR']);
});
check('rejects other payloads and broken ones', () => {
  assert.equal(parseDangerAlert({ ...push, type: 'alert' }), null);
  assert.equal(parseDangerAlert({ ...push, alert_id: '' }), null);
  assert.equal(parseDangerAlert({ ...push, level: 9 }), null);
  assert.equal(parseDangerAlert({ ...push, expires_at: 'soon' }), null);
  assert.equal(parseDangerAlert(null), null);
});
check('parses the all-clear', () => {
  assert.equal(parseDangerCancel({ type: 'danger_alert_cancel', alert_id: 'x1' }), 'x1');
  assert.equal(parseDangerCancel(push), null);
});
check('parses the fallback answer and skips bad entries', () => {
  const r = parseActiveDangerAlerts({ alerts: [push, { type: 'danger_alert' }], cancelled: ['c1', 3] });
  assert.equal(r.alerts.length, 1);
  assert.deepEqual(r.cancelled, ['c1']);
  assert.deepEqual(parseActiveDangerAlerts(null), { alerts: [], cancelled: [] });
});
check('decides show / duplicate / expired / cancelled', () => {
  const p = parseDangerAlert(push)!;
  assert.equal(decideDangerAlert(p, [], [], now), 'show');
  assert.equal(decideDangerAlert(p, [{ id: p.alertId, at: now }], [], now), 'duplicate');
  assert.equal(decideDangerAlert(p, [], [p.alertId], now), 'cancelled');
  assert.equal(decideDangerAlert(p, [], [], Date.parse('2026-12-08T12:00:01Z')), 'expired');
  assert.equal(isExpired(p, now), false);
});
check('seen list: newest first, no repeats, old entries dropped', () => {
  let seen = markSeen([], 'a', now);
  seen = markSeen(seen, 'b', now + 1);
  seen = markSeen(seen, 'a', now + 2);
  assert.deepEqual(seen.map((s) => s.id), ['a', 'b']);
  assert.deepEqual(markSeen([{ id: 'old', at: now - 4 * 24 * 3600_000 }], 'new', now).map((s) => s.id), ['new']);
});
check('ack queue: once per (alert, status), capped, 24 h max', () => {
  let q = enqueueAck([], 'a', 'delivered', now);
  q = enqueueAck(q, 'a', 'delivered', now + 1);
  q = enqueueAck(q, 'a', 'opened', now + 2);
  assert.equal(q.length, 2);
  for (let i = 0; i < 60; i++) q = enqueueAck(q, `x${i}`, 'delivered', now + 10 + i);
  assert.equal(q.length, ACK_QUEUE_MAX);
  assert.equal(enqueueAck([{ alertId: 'old', status: 'stopped', at: now - 25 * 3600_000, attempts: 3 }], 'n', 'opened', now).length, 1);
});
check('settle: sent acks leave, failed ones count an attempt', () => {
  const q = [
    { alertId: 'a', status: 'delivered' as const, at: now, attempts: 0 },
    { alertId: 'a', status: 'opened' as const, at: now, attempts: 0 },
  ];
  const out = settleAcks(q, [q[0]], [q[1]]);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, 'opened');
  assert.equal(out[0].attempts, 1);
});
check('Realtime row: an active row is an alert, a cancelled row is an all clear', () => {
  const r = parseActiveAlertRow({ alert_id: push.alert_id, status: 'active', payload: push, expires_at: push.expires_at })!;
  assert.equal(r.kind, 'alert');
  assert.equal(r.kind === 'alert' && r.payload.level, 4);
  assert.deepEqual(parseActiveAlertRow({ alert_id: 'c9', status: 'cancelled', payload: push }), { kind: 'cancel', alertId: 'c9' });
  assert.equal(parseActiveAlertRow({ alert_id: 'other', status: 'active', payload: push }), null); // payload of another alert
  assert.equal(parseActiveAlertRow({ status: 'active', payload: push }), null);
});
check('one alert by push, Realtime and HTTPS: rings once, each path reported once', () => {
  const p = parseDangerAlert(push)!;
  let seen: ReturnType<typeof markSeen> = [];
  let acks: ReturnType<typeof enqueueAck> = [];
  let rings = 0;
  for (const via of ['realtime', 'https', 'push', 'realtime', 'https'] as const) {
    const d = decideDangerAlert(p, seen, [], now);
    if (d === 'show') rings++;
    if (d === 'show' || !seenVia(seen, p.alertId, via)) {
      seen = markSeen(seen, p.alertId, now, via);
      acks = enqueueAck(acks, p.alertId, 'delivered', now, via);
    }
  }
  assert.equal(rings, 1);
  assert.deepEqual(seen[0].vias, ['realtime', 'https', 'push']);
  assert.deepEqual(acks.map((a) => a.via), ['realtime', 'https', 'push']);
  assert.equal(seen[0].at, now); // first time kept
});
check('the HTTPS check runs every 30 s', () => {
  assert.equal(FALLBACK_POLL_MS, 30_000);
});
check('Realtime protocol: wss URL, join on active_alerts with the token, change messages', () => {
  assert.equal(realtimeSocketUrl('https://abc.supabase.co/', 'sb_publishable_x'), 'wss://abc.supabase.co/realtime/v1/websocket?apikey=sb_publishable_x&vsn=1.0.0');
  const j = joinMessage('1', 'jwt');
  assert.equal(j.event, 'phx_join');
  assert.equal(j.payload.access_token, 'jwt');
  assert.deepEqual(j.payload.config.postgres_changes.map((c) => `${c.event}:${c.table}`), ['INSERT:active_alerts', 'UPDATE:active_alerts']);
  const row = { alert_id: 'a1', status: 'active', payload: push, expires_at: push.expires_at };
  assert.deepEqual(changeFromMessage({ topic: REALTIME_TOPIC, event: 'postgres_changes', payload: { data: { table: 'active_alerts', type: 'INSERT', record: row } } }), { event: 'INSERT', row });
  assert.equal(changeFromMessage({ topic: REALTIME_TOPIC, event: 'postgres_changes', payload: { data: { table: 'alerts', type: 'INSERT', record: row } } }), null);
  assert.equal(changeFromMessage({ topic: 'realtime:other', event: 'postgres_changes', payload: { data: { table: 'active_alerts', type: 'INSERT', record: row } } }), null);
});
check('texts EN / FR, exercise banner, no Pidgin', () => {
  const p = parseDangerAlert(push)!;
  const en = dangerTexts(p, 'en');
  const fr = dangerTexts(p, 'fr');
  assert.equal(en.headline, 'DANGER – Level 4 Strong');
  assert.equal(fr.headline, 'DANGER – Niveau 4 Forte');
  assert.equal(en.exerciseBanner, 'EXERCISE – TEST ALERT');
  assert.equal(fr.exerciseBanner, 'EXERCICE – ALERTE TEST');
  assert.equal(fr.message, 'Sortez vers un espace dégagé.');
  assert.equal(en.safe, "I'm safe");
});

console.log(`\n${passed} checks passed`);
