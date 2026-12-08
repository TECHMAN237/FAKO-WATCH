// POST /send-alert { alertId } — delivers a queued alert: SMS by zone and language (adapter, test numbers only
// unless ALERTS_LIVE=true), app inbox fan-out, delivery logged in alerts and outbox. Called by the alerts trigger.
// POST /send-alert { recommendationId, messages?, zones?, channels?, confirm? } — admin/analyst "Send alert" on an
// AI recommendation (Alerts page): a danger alert (app alarm push, optional SMS). Event must be analyst-confirmed;
// a real (non-exercise) alert also needs ALERTS_LIVE=true and confirm "SEND"; simulations go to test devices only.
import { serve, json, readJson, HttpError, env } from '../_shared/http.ts';
import { db, requireInternalOrUser, requireUser, rpc } from '../_shared/db.ts';
import { alertMessage } from '../_shared/alerts.ts';
import { sendSms } from '../_shared/smsadapter.ts';
import { appFanOut } from '../_shared/appfanout.ts';
import { sendExerciseAlert } from '../_shared/exercise.ts';
import { fieldErrors, z } from '../_shared/schemas.ts';
import { sendRecommendation } from '../_shared/recommend.ts';

type Recipient = { id: string; phone: string; phone_masked: string; language: string; role: string; test_number: boolean };

const EnFr = (max: number) => z.object({ en: z.string().trim().min(3).max(max), fr: z.string().trim().min(3).max(max) });
const SendRecommendation = z.object({
  recommendationId: z.string().uuid(),
  messages: z.object({
    title: EnFr(120).optional(), body: EnFr(500).optional(), sms: EnFr(160).optional(),
    safety_tips: z.object({ en: z.array(z.string().trim().min(3).max(160)).min(1).max(5), fr: z.array(z.string().trim().min(3).max(160)).min(1).max(5) }).optional(),
  }).strict().optional(),
  zones: z.array(z.string().min(2).max(40)).min(1).max(12).optional(),
  channels: z.array(z.enum(['danger', 'push', 'sms'])).min(1).max(3).optional(),
  confirm: z.string().max(10).optional(),
}).strict();

serve(async (req) => {
  const b = (await readJson(req) ?? {}) as { alertId?: string; recommendationId?: string };
  if (typeof b.recommendationId === 'string') {
    const staff = await requireUser(req, ['admin', 'analyst']);
    const parsed = SendRecommendation.safeParse(b);
    if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
    return json(await sendRecommendation(parsed.data, { id: staff.id, email: staff.email, role: staff.role }), 201);
  }
  await requireInternalOrUser(req, ['admin', 'analyst']);
  if (!b.alertId) throw new HttpError(400, 'validation_failed', [{ field: 'alertId', message: 'required' }]);

  // Claim the alert: only one sender ever processes it.
  const { data: a } = await db().from('alerts').update({ status: 'sent', sent_at: new Date().toISOString() })
    .eq('id', b.alertId).eq('status', 'queued').select('*').maybeSingle();
  if (!a) return json({ skipped: 'not_queued' });
  // Simulation runs: "[EXERCISE]" prefix, test recipients only (even with ALERTS_LIVE=true), never the app inbox.
  if (a.exercise) return json(await sendExerciseAlert(a));

  const { data: ev } = a.event_id ? await db().from('events').select('origin_time, confidence, level').eq('id', a.event_id).maybeSingle() : { data: null };
  const { data: zoneRows } = await db().from('zones').select('id, name');
  const zoneNames = (a.zones as string[]).map((id) => zoneRows?.find((z) => z.id === id)?.name ?? id);
  const p = { level: a.level ?? ev?.level ?? 1, confidence: a.confidence ?? ev?.confidence ?? 0, zones: zoneNames, originTime: ev ? Date.parse(ev.origin_time) : Date.now() };
  const kind = a.kind as 'alert' | 'responder_pending' | 'responder' | 'all_clear' | 'stand_down';
  const messages = { en: a.messages?.en ?? alertMessage(kind, 'en', p), fr: a.messages?.fr ?? alertMessage(kind, 'fr', p) };
  const languages = (env('ALERT_LANGUAGES', 'en,fr').split(',').map((s) => s.trim()).filter((l) => l === 'en' || l === 'fr'));

  // Recipients by zone: residents for public alerts, responders for responder messages.
  const residents = kind === 'alert' || kind === 'all_clear';
  const roles = residents ? (a.auto && kind === 'alert' ? ['resident', 'responder'] : ['resident']) : ['responder'];
  const recipients = await rpc<Recipient[]>('subscribers_for', { p_zones: a.zones, p_roles: roles });
  const responderText = { en: alertMessage('responder', 'en', p), fr: alertMessage('responder', 'fr', p) };
  let delivered = 0, blocked = 0, failed = 0;
  if ((a.channels as string[]).includes('sms')) {
    for (const r of recipients) {
      const lang = ((languages as string[]).includes(r.language) ? r.language : 'en') as 'en' | 'fr';
      const body = kind === 'alert' && r.role === 'responder' ? responderText[lang] : messages[lang];
      const s = await sendSms(r.phone, body, { reason: r.role === 'responder' ? 'responder' : 'alert', alertId: a.id, language: lang, provenance: a.provenance });
      if (s.status === 'sent' || s.status === 'mocked') delivered++; else if (s.status === 'blocked_not_test') blocked++; else failed++;
    }
  }
  if ((a.channels as string[]).includes('app')) await appFanOut({ id: a.id, kind, level: a.level, confidence: a.confidence, zones: a.zones, provenance: a.provenance, eventId: a.event_id }, messages, zoneNames);

  await db().from('alerts').update({ recipients: recipients.length, delivered, messages, message: messages.en, status: failed && !delivered ? 'failed' : 'sent' }).eq('id', a.id);
  if (kind === 'alert' && a.event_id) await db().from('events').update({ alert_sent: true, alert_sent_at: new Date().toISOString() }).eq('id', a.event_id);
  return json({ alertId: a.id, kind, recipients: recipients.length, delivered, blockedNotTest: blocked, failed, app: (a.channels as string[]).includes('app') });
});
