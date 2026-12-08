// POST /test-emergency-alert — dashboard "Test Emergency Alert" (admin or analyst).
// Creates a DEMO critical alert with a simulated approval (recorded in alert_decisions), then delivers it ONLY to:
//   • SMS (only when SMS_ALERTS_ENABLED=true and asked): the test numbers (SMS_TEST_NUMBERS + SMS_DEMO_NUMBERS), "DEMO" in every message;
//   • push: devices of the app accounts whose phone is one of those test numbers (emergency sound), as a personal
//     DEMO notification in their inbox.
// It never writes app_messages (the public feed), never queues the alert, and never reaches real subscribers.
// Idempotent: send the same Idempotency-Key header (or body.idempotencyKey) to get the first result back.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireUser, rpc } from '../_shared/db.ts';
import { fieldErrors, z } from '../_shared/schemas.ts';
import { alertMessage } from '../_shared/alerts.ts';
import { sendSms, smsAlertsEnabled, testNumbers } from '../_shared/smsadapter.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';
import { ZONE_IDS } from '../_shared/mobile/contract.ts';

const Body = z.object({
  zones: z.array(z.enum(ZONE_IDS)).min(1).max(9).default(['buea']),
  level: z.number().int().min(1).max(5).default(5),
  // SMS is ignored unless SMS_ALERTS_ENABLED=true.
  channels: z.array(z.enum(['sms', 'push'])).min(1).default(['push']),
  idempotencyKey: z.string().min(8).max(100).optional(),
}).strict();

/** DEMO texts (GSM-7 for SMS: no accents). Exported for tests. */
export function demoMessages(p: { level: number; zones: string[]; originTime: number }) {
  const base = { level: p.level, confidence: 100, zones: p.zones, originTime: p.originTime };
  return {
    en: `DEMO - TEST, NOT A REAL ALERT. ${alertMessage('alert', 'en', base)}`,
    fr: `DEMO - TEST, PAS UNE VRAIE ALERTE. ${alertMessage('alert', 'fr', base)}`,
  };
}

if (import.meta.main) {
  serve(async (req) => {
    if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
    const staff = await requireUser(req, ['admin', 'analyst']);
    const parsed = Body.safeParse(await readJson(req).catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
    const b = parsed.data;
    const key = req.headers.get('idempotency-key') ?? b.idempotencyKey ?? null;

    if (key) {
      const { data: prev } = await db().from('alerts').select('id, recipients, delivered, created_at').eq('idempotency_key', key).maybeSingle();
      if (prev) return json({ alertId: prev.id, demo: true, repeated: true, recipients: prev.recipients, delivered: prev.delivered });
    }
    await rateLimit('testAlert', staff.id);

    const { data: zoneRows } = await db().from('zones').select('id, name');
    const names = b.zones.map((id) => zoneRows?.find((zr) => zr.id === id)?.name ?? id);
    const messages = demoMessages({ level: b.level, zones: names, originTime: Date.now() });
    const now = new Date().toISOString();

    const { data: alert, error } = await db().from('alerts').insert({
      kind: 'alert', level: b.level, confidence: 100, zones: b.zones, channels: b.channels.map((c) => (c === 'push' ? 'app' : c)),
      messages, message: messages.en, status: 'sent', sent_at: now, auto: false, severity: 'critical', demo: true,
      sent_by: staff.id, approved_by: staff.id, approved_at: now, provenance: 'simulator', idempotency_key: key,
    }).select('*').single();
    if (error) {
      if (error.code === '23505' && key) return json({ demo: true, repeated: true, idempotencyKey: key }, 200);
      throw new Error(`alerts insert: ${error.message}`);
    }
    await db().from('alert_decisions').insert({
      alert_id: alert.id, decision: 'test_sent', actor_id: staff.id, actor_role: staff.role, severity: 'critical',
      level: b.level, confidence: 100, zones: b.zones, demo: true, note: 'Test Emergency Alert: simulated approval, test recipients only',
    });

    const phones = [...testNumbers()];
    const sms = { recipients: 0, sent: 0, mocked: 0, failed: 0, blocked: 0, off: !smsAlertsEnabled() };
    // Outgoing alert SMS (even DEMO ones to test numbers) only when SMS_ALERTS_ENABLED=true.
    if (b.channels.includes('sms') && smsAlertsEnabled()) {
      // Language of each test number when it is also a subscriber; English otherwise.
      const subs = await rpc<{ phone: string; language: string }[]>('subscribers_for', { p_zones: ['all', ...b.zones], p_roles: ['resident', 'responder', 'analyst'] });
      const lang = new Map(subs.map((s) => [s.phone, s.language === 'fr' ? 'fr' : 'en'] as const));
      for (const phone of phones) {
        const l = lang.get(phone) ?? 'en';
        const r = await sendSms(phone, messages[l], { reason: 'demo', alertId: alert.id, language: l, provenance: 'simulator' });
        sms.recipients++;
        if (r.status === 'sent') sms.sent++; else if (r.status === 'mocked') sms.mocked++;
        else if (r.status === 'blocked_not_test') sms.blocked++; else sms.failed++;
      }
    }
    const push = b.channels.includes('push')
      ? await rpc<{ users: number; devices: number }>('demo_alert_fanout', { p_alert_id: alert.id, p_phones: phones })
      : { users: 0, devices: 0 };

    await db().from('alerts').update({ recipients: sms.recipients + push.devices, delivered: sms.sent + sms.mocked + push.devices }).eq('id', alert.id);
    return json({ alertId: alert.id, demo: true, severity: 'critical', level: b.level, zones: b.zones, sms, push,
      note: phones.length ? undefined : 'No test numbers: set SMS_TEST_NUMBERS or SMS_DEMO_NUMBERS.' }, 201);
  });
}
