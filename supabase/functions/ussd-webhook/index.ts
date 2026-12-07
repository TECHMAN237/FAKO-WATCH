// POST /ussd-webhook?key=<SMS_WEBHOOK_SECRET> — USSD menu (zone → level → sound → signs → confirm).
// Same request format as USSD aggregators (form or JSON: sessionId, serviceCode, phoneNumber, text = "1*3*2*1*2*1").
// Simulated for the demo; a real provider only needs this URL. A session abandoned before "Send" stores nothing.
import { serve, text, HttpError, env } from '../_shared/http.ts';
import { db, isInternal, rpc } from '../_shared/db.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { ussdStep } from '../_shared/ussd.ts';
import { ingestReport, loadZones } from '../_shared/ingest.ts';
import { levelName } from '../_shared/alerts.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const key = new URL(req.url).searchParams.get('key');
  if (!(env('SMS_WEBHOOK_SECRET') && key === env('SMS_WEBHOOK_SECRET')) && !(await isInternal(req))) throw new HttpError(401, 'unauthorized');

  // deno-lint-ignore no-explicit-any
  let b: any;
  if ((req.headers.get('content-type') ?? '').includes('application/json')) b = await req.json();
  else b = Object.fromEntries((await req.formData()).entries());
  const sessionId = String(b.sessionId ?? '');
  const e164 = normalizePhone(String(b.phoneNumber ?? ''));
  const path = String(b.text ?? '');
  if (!sessionId || !e164) throw new HttpError(400, 'validation_failed', [{ field: 'sessionId/phoneNumber', message: 'required' }]);

  const hash = await rpc<string>('phone_hash', { p_e164: e164 });
  const { data: reporter } = await db().from('reporters').select('language').eq('phone_hash', hash).maybeSingle();
  const lang = (reporter?.language === 'fr' ? 'fr' : 'en') as 'en' | 'fr';
  const zones = await loadZones();
  let activity = '';
  if (path === '2') {
    const feed = await rpc<{ level: number; confidence: number | null }>('get_public_feed', { p_zone: null });
    activity = lang === 'fr'
      ? `Fako Watch: niveau ${feed.level} sur 5${feed.confidence ? `, fiable a ${feed.confidence}%` : ''}.`
      : `Fako Watch: Level ${feed.level} of 5 (${levelName(feed.level)})${feed.confidence ? `, ${feed.confidence}% sure` : ''}.`;
  }
  const step = ussdStep(path, zones.map((z) => ({ id: z.id, name: z.name, ussdIndex: z.ussdIndex ?? 99 })), lang, activity);
  await db().from('ussd_sessions').upsert({ session_id: sessionId, phone_hash: hash, state: step.state, path, completed: !!step.complete, updated_at: new Date().toISOString() });

  let response = step.response;
  if (step.complete) {
    const r = await ingestReport({
      channel: 'ussd', e164, verification: 'network', provenance: b.simulated === true || b.simulated === 'true' ? 'simulator' : 'device',
      clientReportId: `ussd-${sessionId}`.slice(0, 64), zoneId: step.complete.zoneId, lat: null, lon: null, feltAtMs: Date.now(),
      offsetMinutes: null, sentAtMs: null, clientQueued: false, shaking: step.complete.shaking, sounds: step.complete.sounds,
      signs: step.complete.signs, freeText: null, rawText: `USSD ${String(b.serviceCode ?? '')} ${path}`.trim().slice(0, 480), durationS: null, language: lang,
    });
    if (r.flags.includes('rate_limited')) response = lang === 'fr' ? 'END Limite atteinte (3 par heure). Enregistre mais ne compte pas.' : 'END Limit reached (3 per hour). Logged but not counted.';
  }
  return text(response);
});
