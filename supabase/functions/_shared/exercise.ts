// Exercise alerts (alerts.exercise = true: the event belongs to a simulation run), made by the rules in automatic
// mode. Same message templates, prefixed "[EXERCISE]". Delivered ONLINE to test accounts only (devices.is_test /
// test_accounts: the danger push and the in-app danger screen through Realtime + the HTTPS check). Never SMS, never
// the public feed (app_messages).
import { db, rpc } from './db.ts';
import { alertMessage } from './alerts.ts';
import { deliverAlertOnline } from './recommend.ts';

type Kind = 'alert' | 'responder_pending' | 'responder' | 'all_clear' | 'stand_down';

export const EXERCISE_PREFIX = '[EXERCISE] ';
export const exerciseText = (s: string) => (s.startsWith('[EXERCISE]') ? s : EXERCISE_PREFIX + s);

// deno-lint-ignore no-explicit-any
export async function sendExerciseAlert(a: any) {
  const { data: ev } = a.event_id ? await db().from('events').select('origin_time, confidence, level').eq('id', a.event_id).maybeSingle() : { data: null };
  const { data: zoneRows } = await db().from('zones').select('id, name');
  const zoneNames = (a.zones as string[]).map((id) => zoneRows?.find((z) => z.id === id)?.name ?? id);
  const p = { level: a.level ?? ev?.level ?? 1, confidence: a.confidence ?? ev?.confidence ?? 0, zones: zoneNames, originTime: ev ? Date.parse(ev.origin_time) : Date.now() };
  const kind = a.kind as Kind;
  const messages = {
    en: exerciseText(a.messages?.en ?? alertMessage(kind, 'en', p)),
    fr: exerciseText(a.messages?.fr ?? alertMessage(kind, 'fr', p)),
  };

  // Public alerts go online to test accounts; responder pages were SMS-only, and exercises never use SMS.
  const online = kind === 'alert' ? await deliverAlertOnline(a, messages, zoneNames) : { users: 0, devices: 0 };
  await db().from('alerts').update({ recipients: online.devices, delivered: online.devices, messages, message: messages.en, status: 'sent' }).eq('id', a.id);
  if (kind === 'alert' && a.event_id) await db().from('events').update({ alert_sent: true, alert_sent_at: new Date().toISOString() }).eq('id', a.event_id);
  if (a.run_id) {
    await rpc('sim_step', {
      p_run: a.run_id, p_key: 'alert_exercise_sent', p_state: 'ok',
      p_label: kind === 'alert'
        ? `Exercise alert sent online: push to ${online.devices} test phone(s) + in-app (Realtime + HTTPS check) for test accounts; no SMS`
        : `Exercise ${kind.replace('_', ' ')}: not sent (responder pages are SMS-only and exercises never use SMS)`,
      p_detail: { alertId: a.id, kind, level: a.level, devices: online.devices, users: online.users, sms: 0 },
    }).catch(() => undefined);
  }
  return { alertId: a.id, kind, exercise: true, online, sms: 'never_for_exercises', app: 'skipped_exercise' };
}
