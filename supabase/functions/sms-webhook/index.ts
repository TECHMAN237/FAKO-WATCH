// POST /sms-webhook?key=<SMS_WEBHOOK_SECRET> — inbound coded SMS (PRD RES-03).
// Accepts Twilio (form From/Body), Africa's Talking (form from/text), "SMS Gateway for Android"
// (JSON {event:'sms:received', payload:{phoneNumber, message}}) and the simulator (JSON {from, text}).
// Parses FAKO <level> <ZONE> [RUMBLE|BOOM] [GAS|ASH|ROCK|LAVA], stores the report, replies through the SMS adapter.
import { serve, json, text, HttpError, env } from '../_shared/http.ts';
import { isInternal } from '../_shared/db.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { parseSms, smsReply } from '../_shared/sms.ts';
import { ingestReport, loadZones } from '../_shared/ingest.ts';
import { sendSms } from '../_shared/smsadapter.ts';

function feltAtFromTime(t: { h: number; m: number } | null): number {
  const now = Date.now();
  if (!t) return now;
  const d = new Date(now + 3600_000); // Douala local date (UTC+1)
  let ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), t.h, t.m) - 3600_000;
  if (ms > now + 300_000) ms -= 24 * 3600_000;
  return ms;
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const key = new URL(req.url).searchParams.get('key');
  const secret = env('SMS_WEBHOOK_SECRET');
  if (!(secret && key === secret) && !(await isInternal(req))) throw new HttpError(401, 'unauthorized');

  let from = '', body = '', msgId: string | null = null, simulated = false, twilio = false;
  const ct = req.headers.get('content-type') ?? '';
  if (ct.includes('application/json')) {
    // deno-lint-ignore no-explicit-any
    const b: any = await req.json().catch(() => { throw new HttpError(400, 'invalid_json'); });
    if (b?.event === 'sms:received' && b.payload) { from = b.payload.phoneNumber ?? b.payload.sender ?? ''; body = b.payload.message ?? b.payload.text ?? ''; msgId = b.payload.messageId ?? b.id ?? null; }
    else { from = b.from ?? b.From ?? b.phoneNumber ?? ''; body = b.text ?? b.Body ?? b.message ?? ''; msgId = b.id ?? b.messageId ?? null; }
    simulated = b?.simulated === true;
  } else {
    const f = await req.formData();
    twilio = f.has('MessageSid');
    from = String(f.get('From') ?? f.get('from') ?? '');
    body = String(f.get('Body') ?? f.get('text') ?? '');
    msgId = String(f.get('MessageSid') ?? f.get('id') ?? '') || null;
  }
  const e164 = normalizePhone(from);
  if (!e164) throw new HttpError(400, 'invalid_phone');
  const zones = await loadZones();
  const p = parseSms(body, zones.map((z) => ({ id: z.id, name: z.name, aliases: z.aliases })), env('SMS_KEYWORD', 'FAKO'));
  const provenance = simulated ? 'simulator' : 'device';
  let reply: string;
  let stored: Record<string, unknown> | null = null;
  if (!p.ok) {
    reply = smsReply('format', p.lang); // nothing stored (RES-03 criterion 3)
  } else {
    const r = await ingestReport({
      channel: 'sms', e164, verification: 'network', provenance, clientReportId: msgId ? `sms-${msgId}`.slice(0, 64) : null,
      zoneId: p.zoneId, lat: null, lon: null, feltAtMs: feltAtFromTime(p.time), offsetMinutes: p.time ? 60 : null, sentAtMs: null,
      clientQueued: false, shaking: p.shaking, sounds: p.sounds, signs: p.signs, freeText: null, rawText: body.slice(0, 480),
      durationS: null, language: p.lang,
    });
    stored = { reportId: r.id, status: r.status, flags: r.flags };
    reply = r.flags.includes('rate_limited') ? smsReply('rate_limited', p.lang)
      : r.flags.includes('no_location') ? smsReply('no_zone', p.lang)
      : smsReply('ok', p.lang, { shaking: p.shaking, zone: r.zoneName ?? undefined });
  }
  const sent = await sendSms(e164, reply, { reason: 'ack', language: p.lang, provenance });
  if (twilio) return text('<Response></Response>', 200, 'text/xml');
  return json({ ok: p.ok, stored, reply, replyStatus: sent.status });
});
