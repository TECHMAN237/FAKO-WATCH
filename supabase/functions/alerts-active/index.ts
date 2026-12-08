// GET /alerts-active — the app's HTTPS check for danger alerts (citizen session, Bearer access token).
// Returns the active, unexpired danger alerts this account may receive (its zones; exercises only for test accounts)
// that it has not answered "I'm safe" to, and the ones cancelled in the last 2 h (so a phone that missed the all clear
// stops ringing). The app calls it on start, on resume, after reconnecting and every 30 s in the foreground; with
// the push and Supabase Realtime it is one of three online paths, deduplicated by alert id in the app.
// Also records whether this account is a test account (its phone is in SMS_TEST_NUMBERS / SMS_DEMO_NUMBERS).
import { serve, json, HttpError } from '../_shared/http.ts';
import { db, rpc } from '../_shared/db.ts';
import { requireCitizen } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';
import { testNumbers } from '../_shared/smsadapter.ts';
import { fieldErrors, z } from '../_shared/schemas.ts';

// No body; only an optional client marker in the query string (validated, ignored otherwise). forceFunctionRegion is
// Supabase's regional invocation (run next to the database).
const Query = z.object({
  reason: z.enum(['start', 'resume', 'reconnect', 'interval', 'manual']).optional(),
  forceFunctionRegion: z.string().regex(/^[a-z]{2}-[a-z]+-\d$/).optional(),
}).strict();

serve(async (req) => {
  if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
  const parsed = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const c = await requireCitizen(req);
  await rateLimit('alertsActive', c.userId);

  if (testNumbers().has(c.e164)) {
    await db().from('test_accounts').upsert({ user_id: c.userId, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
  } else {
    await db().from('test_accounts').delete().eq('user_id', c.userId);
  }
  const r = await rpc<{ alerts: unknown[]; cancelled: string[]; serverTime: string }>('active_danger_alerts_for', { p_user: c.userId });
  return json(r, 200, { 'Cache-Control': 'no-store' });
});
