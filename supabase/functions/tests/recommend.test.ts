// Unit tests for the AI-recommended danger alerts: send guard, push payload, template draft, push style.
// Run: bun test supabase/functions/tests/recommend.test.ts
import { describe, expect, mock, test } from 'bun:test';

// recommend.ts imports the database client (Deno "npm:" specifier); these tests only use its pure functions.
mock.module('npm:@supabase/supabase-js@2.119.2', () => ({ createClient: () => ({}) }));
const { buildDangerPayload, checkChannels, checkSendAllowed, normalizeChannels, templateDraft } = await import('../_shared/recommend.ts');
const { pushStyle } = await import('../_shared/push.ts');

const base = { status: 'pending', system: false, analystConfirmed: true, exercise: true, alertsLive: false };

describe('checkSendAllowed (Send alert guard)', () => {
  test('exercise, analyst confirmed: allowed without ALERTS_LIVE or typing SEND', () => {
    expect(checkSendAllowed(base)).toBeNull();
  });
  test('Send stays refused until the analyst has confirmed the event', () => {
    expect(checkSendAllowed({ ...base, analystConfirmed: false })?.code).toBe('event_not_confirmed');
  });
  test('a real alert needs ALERTS_LIVE=true', () => {
    expect(checkSendAllowed({ ...base, exercise: false, confirm: 'SEND' })?.code).toBe('alerts_not_live');
  });
  test('a real alert needs the admin to type SEND', () => {
    expect(checkSendAllowed({ ...base, exercise: false, alertsLive: true })?.code).toBe('type_send');
    expect(checkSendAllowed({ ...base, exercise: false, alertsLive: true, confirm: 'send' })?.code).toBe('type_send');
    expect(checkSendAllowed({ ...base, exercise: false, alertsLive: true, confirm: 'SEND' })).toBeNull();
  });
  test('only a pending recommendation can be sent (no double send)', () => {
    expect(checkSendAllowed({ ...base, status: 'sent' })?.code).toBe('not_pending');
    expect(checkSendAllowed({ ...base, status: 'dismissed' })?.code).toBe('not_pending');
  });
  test('automatic mode (system) does not need the analyst, but a real alert still needs ALERTS_LIVE', () => {
    expect(checkSendAllowed({ ...base, system: true, analystConfirmed: false })).toBeNull();
    expect(checkSendAllowed({ ...base, system: true, exercise: false })?.code).toBe('alerts_not_live');
    expect(checkSendAllowed({ ...base, system: true, exercise: false, alertsLive: true })).toBeNull();
  });
});

describe('channels: online by default, SMS off unless SMS_ALERTS_ENABLED', () => {
  test('in-app is always on; default is in-app + push; "danger" (older clients) means push', () => {
    expect(normalizeChannels(undefined)).toEqual(['inapp', 'push']);
    expect(normalizeChannels([])).toEqual(['inapp', 'push']);
    expect(normalizeChannels(['push'])).toEqual(['inapp', 'push']);
    expect(normalizeChannels(['inapp'])).toEqual(['inapp']);
    expect(normalizeChannels(['danger', 'sms'])).toEqual(['inapp', 'push', 'sms']);
    expect(normalizeChannels(['sms'])).toEqual(['inapp', 'sms']);
  });
  test('SMS is refused while SMS_ALERTS_ENABLED is off, and always for an exercise', () => {
    expect(checkChannels({ channels: ['inapp', 'push'], exercise: true, smsEnabled: false })).toBeNull();
    expect(checkChannels({ channels: ['inapp', 'push', 'sms'], exercise: false, smsEnabled: false })?.code).toBe('sms_alerts_disabled');
    expect(checkChannels({ channels: ['inapp', 'sms'], exercise: true, smsEnabled: true })?.code).toBe('sms_not_for_exercise');
    expect(checkChannels({ channels: ['inapp', 'sms'], exercise: false, smsEnabled: true })).toBeNull();
  });
});

describe('buildDangerPayload (push data the app receives)', () => {
  const messages = {
    title: { en: 'Danger: Level 4 shaking', fr: 'Danger : secousses de niveau 4' },
    body: { en: 'Go outside.', fr: 'Sortez.' },
    sms: { en: 'x', fr: 'x' },
    safety_tips: { en: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'], fr: ['b1'] },
  };
  test('exercise: EN "[EXERCISE]" and FR "[EXERCICE]" prefixes, no Pidgin, contract fields', () => {
    const p = buildDangerPayload({ alertId: 'A1', level: 4, exercise: true, eventId: 'E1', expiresAt: '2026-12-08T12:00:00.000Z', messages });
    expect(p).toMatchObject({ type: 'danger_alert', alert_id: 'A1', level: 4, is_exercise: true, event_id: 'E1', expires_at: '2026-12-08T12:00:00.000Z' });
    expect(p.title.en.startsWith('[EXERCISE] ')).toBe(true);
    expect(p.title.fr.startsWith('[EXERCICE] ')).toBe(true);
    expect(Object.keys(p.title).sort()).toEqual(['en', 'fr']);
    expect(p.safety_tips.en).toHaveLength(5);
  });
  test('no double prefix; a real alert has none', () => {
    const pre = { ...messages, title: { en: '[EXERCISE] T', fr: '[EXERCICE] T' } };
    expect(buildDangerPayload({ alertId: 'A', level: 3, exercise: true, eventId: null, expiresAt: 'x', messages: pre }).title.en).toBe('[EXERCISE] T');
    expect(buildDangerPayload({ alertId: 'A', level: 3, exercise: false, eventId: null, expiresAt: 'x', messages }).title.en).toBe('Danger: Level 4 shaking');
  });
});

describe('templateDraft (when the AI draft is unavailable)', () => {
  test('SMS fit in 160 characters, EN and FR, exercise prefixed', () => {
    const d = templateDraft(4, ['Buea', 'Bokwango', 'Molyko', 'Muea', 'Mutengene', 'Limbe'], true);
    expect(d.sms.en.length).toBeLessThanOrEqual(160);
    expect(d.sms.fr.length).toBeLessThanOrEqual(160);
    expect(d.sms.en.startsWith('[EXERCISE]')).toBe(true);
    expect(d.title.fr.startsWith('[EXERCICE]')).toBe(true);
    expect(d.body.en).not.toMatch(/eruption/i);
  });
});

describe('pushStyle', () => {
  test('danger alert: alarm channel with the siren; push-only and all clear on the normal channel', () => {
    expect(pushStyle({ type: 'danger_alert' })).toEqual({ sound: 'emergency.wav', channelId: 'danger_alerts', interruptionLevel: 'time-sensitive' });
    expect(pushStyle({ type: 'danger_alert', alarm: false }).channelId).toBe('fako-alerts');
    expect(pushStyle({ type: 'danger_alert_cancel' }).channelId).toBe('fako-alerts');
    expect(pushStyle({ critical: true }).channelId).toBe('fako-critical');
  });
});
