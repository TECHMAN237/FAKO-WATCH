/**
 * Checks for the pure danger-alert logic (no phone needed). Run: bun mobile/scripts/check-danger-alert.ts
 * Covers: push payload parsing, cancel parsing, the fallback answer, dedupe/expiry/cancel decisions,
 * the acknowledgement queue (dedupe, cap, 24 h, settle) and the EN/FR texts.
 */
import {
  ACK_QUEUE_MAX,
  decideDangerAlert,
  dangerTexts,
  enqueueAck,
  isExpired,
  markSeen,
  parseActiveDangerAlerts,
  parseDangerAlert,
  parseDangerCancel,
  settleAcks,
} from '../src/services/alerts/dangerAlert';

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
