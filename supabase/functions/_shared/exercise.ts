// Exercise alerts (alerts.exercise = true: the event belongs to a simulation run).
// Same message templates, prefixed "[EXERCISE]". SMS go ONLY to subscribers flagged as test numbers, even when
// ALERTS_LIVE=true. No app inbox message and no push: app_messages is the public feed, so a drill never reaches it.
import { db, rpc } from './db.ts';
import { env } from './http.ts';
import { alertMessage } from './alerts.ts';
import { sendSms } from './smsadapter.ts';

type Recipient = { id: string; phone: string; phone_masked: string; language: string; role: string; test_number: boolean };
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
  const responderText = { en: exerciseText(alertMessage('responder', 'en', p)), fr: exerciseText(alertMessage('responder', 'fr', p)) };
  const languages: string[] = env('ALERT_LANGUAGES', 'en,fr').split(',').map((s) => s.trim()).filter((l) => l === 'en' || l === 'fr');

  const residents = kind === 'alert' || kind === 'all_clear';
  const roles = residents ? (a.auto && kind === 'alert' ? ['resident', 'responder'] : ['resident']) : ['responder'];
  const all = await rpc<Recipient[]>('subscribers_for', { p_zones: a.zones, p_roles: roles });
  const recipients = all.filter((r) => r.test_number);           // the whole point: test recipients only

  let delivered = 0, blocked = 0, failed = 0;
  if ((a.channels as string[]).includes('sms')) {
    for (const r of recipients) {
      const lang = (languages.includes(r.language) ? r.language : 'en') as 'en' | 'fr';
      const body = kind === 'alert' && r.role === 'responder' ? responderText[lang] : messages[lang];
      const s = await sendSms(r.phone, body, { reason: 'exercise', alertId: a.id, language: lang, provenance: 'simulator' });
      if (s.status === 'sent' || s.status === 'mocked') delivered++; else if (s.status === 'blocked_not_test') blocked++; else failed++;
    }
  }

  await db().from('alerts').update({ recipients: recipients.length, delivered, messages, message: messages.en, status: failed && !delivered ? 'failed' : 'sent' }).eq('id', a.id);
  if (kind === 'alert' && a.event_id) await db().from('events').update({ alert_sent: true, alert_sent_at: new Date().toISOString() }).eq('id', a.event_id);
  if (a.run_id) {
    await rpc('sim_step', {
      p_run: a.run_id, p_key: 'alert_exercise_sent', p_state: failed && !delivered ? 'fail' : 'ok',
      p_label: `Exercise ${kind.replace('_', ' ')} sent to ${recipients.length} test recipient(s) (${delivered} delivered${all.length > recipients.length ? `, ${all.length - recipients.length} real subscriber(s) skipped` : ''}); no app or push`,
      p_detail: { alertId: a.id, kind, level: a.level, recipients: recipients.length, delivered, skippedReal: all.length - recipients.length, blocked, failed },
    }).catch(() => undefined);
  }
  return { alertId: a.id, kind, exercise: true, recipients: recipients.length, skippedRealSubscribers: all.length - recipients.length, delivered, blockedNotTest: blocked, failed, app: 'skipped_exercise' };
}
