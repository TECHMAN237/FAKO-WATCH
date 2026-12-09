// Alerts go ONLINE (HTTPS / TLS): the app's danger screen through Supabase Realtime (active_alerts) and the HTTPS check
// (alerts-active), plus the Expo push. Outgoing alert SMS are off unless SMS_ALERTS_ENABLED=true AND the person ticked
// SMS for this alert; exercises (simulations) never use SMS.
//
// POST /send-alert { recommendationId, messages?, zones?, channels?, confirm? } — admin/analyst "Send alert" on an AI
//   recommendation (Alerts page). Event must be analyst-confirmed; a real (non-exercise) alert also needs
//   ALERTS_LIVE=true and confirm "SEND"; simulations reach test accounts only.
// POST /send-alert { compose: { eventId, level, zones, text: {en, fr}, channels?, confirm? } } — the Alerts page
//   composer, same guard and the same online delivery.
// POST /send-alert { alertId } — called by the alerts trigger for a queued alert: rules alerts (automatic mode) and
//   approvals are delivered online; the SMS part runs only when allowed (see above).
import { serve, json, readJson, HttpError, env } from '../_shared/http.ts';
import { db, requireInternalOrUser, requireUser, rpc } from '../_shared/db.ts';
import { alertMessage } from '../_shared/alerts.ts';
import { sendSms, smsAlertsEnabled } from '../_shared/smsadapter.ts';
import { appFanOut } from '../_shared/appfanout.ts';
import { sendExerciseAlert } from '../_shared/exercise.ts';
import { fieldErrors, z } from '../_shared/schemas.ts';
import { deliverAlertOnline, sendComposed, sendDemoBroadcast, sendRecommendation } from '../_shared/recommend.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';

type Recipient = { id: string; phone: string; phone_masked: string; language: string; role: string; test_number: boolean };

const EnFr = (max: number) => z.object({ en: z.string().trim().min(3).max(max), fr: z.string().trim().min(3).max(max) });
const ChannelList = z.array(z.enum(['inapp', 'push', 'sms', 'danger'])).min(1).max(4).optional();
const SendRecommendation = z.object({
  recommendationId: z.string().uuid(),
  messages: z.object({
    title: EnFr(120).optional(), body: EnFr(500).optional(), sms: EnFr(160).optional(),
    safety_tips: z.object({ en: z.array(z.string().trim().min(3).max(160)).min(1).max(5), fr: z.array(z.string().trim().min(3).max(160)).min(1).max(5) }).optional(),
  }).strict().optional(),
  zones: z.array(z.string().min(2).max(40)).min(1).max(12).optional(),
  channels: ChannelList,
  confirm: z.string().max(10).optional(),
}).strict();
const Compose = z.object({
  compose: z.object({
    eventId: z.string().uuid(), level: z.number().int().min(3).max(5), zones: z.array(z.string().min(2).max(40)).min(1).max(12),
    text: EnFr(480), channels: ChannelList, confirm: z.string().max(10).optional(),
  }).strict(),
}).strict();

const Demo = z.object({ demo: z.object({ level: z.number().int().min(3).max(5).default(4) }).strict() }).strict();

serve(async (req) => {
  const b = (await readJson(req) ?? {}) as { alertId?: string; recommendationId?: string; compose?: unknown; demo?: unknown };
  // Alerts page "Demo alert": [EXERCISE] danger alert to every signed-in app user, online only.
  if (b.demo !== undefined) {
    const staff = await requireUser(req, ['admin', 'analyst']);
    const parsed = Demo.safeParse(b);
    if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
    await rateLimit('demoBroadcast', staff.id);
    return json(await sendDemoBroadcast(parsed.data.demo.level, { id: staff.id, email: staff.email, role: staff.role }), 201);
  }
  if (typeof b.recommendationId === 'string') {
    const staff = await requireUser(req, ['admin', 'analyst']);
    const parsed = SendRecommendation.safeParse(b);
    if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
    return json(await sendRecommendation(parsed.data, { id: staff.id, email: staff.email, role: staff.role }), 201);
  }
  if (b.compose !== undefined) {
    const staff = await requireUser(req, ['admin', 'analyst']);
    const parsed = Compose.safeParse(b);
    if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
    return json(await sendComposed(parsed.data.compose, { id: staff.id, email: staff.email, role: staff.role }), 201);
  }
  await requireInternalOrUser(req, ['admin', 'analyst']);
  if (!b.alertId) throw new HttpError(400, 'validation_failed', [{ field: 'alertId', message: 'required' }]);

  // Claim the alert: only one sender ever processes it.
  const { data: a } = await db().from('alerts').update({ status: 'sent', sent_at: new Date().toISOString() })
    .eq('id', b.alertId).eq('status', 'queued').select('*').maybeSingle();
  if (!a) return json({ skipped: 'not_queued' });
  const channels = (a.channels ?? []) as string[];
  const smsWanted = channels.includes('sms') && smsAlertsEnabled() && !a.exercise;

  const { data: ev } = a.event_id ? await db().from('events').select('origin_time, confidence, level').eq('id', a.event_id).maybeSingle() : { data: null };
  const { data: zoneRows } = await db().from('zones').select('id, name');
  const zoneNames = (a.zones as string[]).map((id) => zoneRows?.find((z) => z.id === id)?.name ?? id);
  const p = { level: a.level ?? ev?.level ?? 1, confidence: a.confidence ?? ev?.confidence ?? 0, zones: zoneNames, originTime: ev ? Date.parse(ev.origin_time) : Date.now() };
  const kind = a.kind as 'alert' | 'responder_pending' | 'responder' | 'all_clear' | 'stand_down';
  const messages = { en: a.messages?.en ?? alertMessage(kind, 'en', p), fr: a.messages?.fr ?? alertMessage(kind, 'fr', p) };

  // A danger alert already delivered online (recommendation / composer) is queued only for its SMS part.
  if (a.payload && a.expires_at) {
    const sms = smsWanted ? await smsToZone(a, kind, messages, p) : { recipients: 0, delivered: 0, blocked: 0, failed: 0 };
    await db().from('alerts').update({ delivered: sms.delivered }).eq('id', a.id);
    return json({ alertId: a.id, online: 'already_delivered', sms: smsWanted ? sms : 'off' });
  }
  // Simulation runs: "[EXERCISE]", online to test accounts only, never SMS, never the public feed.
  if (a.exercise) return json(await sendExerciseAlert(a));

  let online: { users: number; devices: number } | null = null;
  if (kind === 'alert') {
    online = await deliverAlertOnline(a, messages, zoneNames);
    // The public feed (app_messages) as before, for the app's inbox and its offline cache.
    if (channels.includes('app') || channels.includes('push') || channels.includes('inapp')) {
      await appFanOut({ id: a.id, kind, level: a.level, confidence: a.confidence, zones: a.zones, provenance: a.provenance, eventId: a.event_id }, messages, zoneNames);
    }
  }
  const sms = smsWanted ? await smsToZone(a, kind, messages, p) : { recipients: 0, delivered: 0, blocked: 0, failed: 0 };
  await db().from('alerts').update({ delivered: sms.delivered + (online?.devices ?? 0), messages, message: messages.en,
    status: sms.failed && !sms.delivered && !online ? 'failed' : 'sent' }).eq('id', a.id);
  if (kind === 'alert' && a.event_id) await db().from('events').update({ alert_sent: true, alert_sent_at: new Date().toISOString() }).eq('id', a.event_id);
  return json({ alertId: a.id, kind, online, sms: smsWanted ? sms : 'off' });
});

/** Optional SMS part (SMS_ALERTS_ENABLED=true and ticked): residents (and responders) of the zones, by language. */
// deno-lint-ignore no-explicit-any
async function smsToZone(a: any, kind: string, messages: { en: string; fr: string }, p: { level: number; confidence: number; zones: string[]; originTime: number }) {
  const languages = env('ALERT_LANGUAGES', 'en,fr').split(',').map((s) => s.trim()).filter((l) => l === 'en' || l === 'fr');
  const residents = kind === 'alert' || kind === 'all_clear';
  const roles = residents ? (a.auto && kind === 'alert' ? ['resident', 'responder'] : ['resident']) : ['responder'];
  const recipients = await rpc<Recipient[]>('subscribers_for', { p_zones: a.zones, p_roles: roles });
  const responderText = { en: alertMessage('responder', 'en', p), fr: alertMessage('responder', 'fr', p) };
  let delivered = 0, blocked = 0, failed = 0;
  for (const r of recipients) {
    const lang = (languages.includes(r.language) ? r.language : 'en') as 'en' | 'fr';
    const body = kind === 'alert' && r.role === 'responder' ? responderText[lang] : messages[lang];
    const s = await sendSms(r.phone, body, { reason: r.role === 'responder' ? 'responder' : 'alert', alertId: a.id, language: lang, provenance: a.provenance });
    if (s.status === 'sent' || s.status === 'mocked') delivered++; else if (s.status === 'blocked_not_test') blocked++; else failed++;
  }
  return { recipients: recipients.length, delivered, blocked, failed };
}
