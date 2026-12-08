// POST /phone-sign-in { phone, code } — hackathon demo sign-in for the app (user decision, 2026-12-08): ANY phone
// number with the shared code (DEMO_LOGIN_CODE, default 12345678) gets a normal Supabase session, with no SMS.
// - First use creates the citizen account (the auth.users triggers create its profile and link its reporter).
// - The account is marked as a test account, so exercise alerts reach it too.
// - Staff accounts (admin, analyst, responder) can never sign in this way: the shared code must not open the dashboard.
// - Rate-limited per IP. Turn off: update app_config set value = 'off' where key = 'demo_phone_login'.
// The session comes from Supabase Auth itself (a one-time random password set server-side, never stored or returned).
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { serve, json, readJson, HttpError, env } from '../_shared/http.ts';
import { db, rpc } from '../_shared/db.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { clientKey } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';
import { fieldErrors, z } from '../_shared/schemas.ts';

const Body = z.object({ phone: z.string().trim().min(8).max(20), code: z.string().trim().regex(/^\d{4,10}$/) }).strict();
const APP_ROLES = ['citizen', 'observer'];

/** Constant-time comparison of the code. */
function sameCode(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** A key the Auth API accepts for a sign-in (the public one; the service key never leaves the server anyway). */
function publicKey(): string {
  const legacy = Deno.env.get('SUPABASE_ANON_KEY');
  if (legacy) return legacy;
  const keys = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (keys) {
    const parsed = JSON.parse(keys) as Record<string, string>;
    return parsed.default ?? Object.values(parsed)[0];
  }
  throw new Error('No public key in the Edge Function environment');
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const e164 = normalizePhone(parsed.data.phone);
  if (!e164) throw new HttpError(400, 'invalid_phone', undefined, 'This phone number was not accepted. Check it and try again.');
  await rateLimit('phoneSignIn', await clientKey(req));

  const { data: cfg } = await db().from('app_config').select('value').eq('key', 'demo_phone_login').maybeSingle();
  if ((cfg?.value ?? 'on') === 'off') throw new HttpError(403, 'demo_login_off', undefined, 'Demo sign-in is turned off.');
  if (!sameCode(parsed.data.code, env('DEMO_LOGIN_CODE', '12345678'))) {
    throw new HttpError(400, 'invalid_code', undefined, 'This code is not correct.');
  }

  // One-time password for this sign-in only (Supabase Auth issues the session).
  const password = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const rows = await rpc<{ id: string; role: string | null }[]>('auth_user_by_phone', { p_phone: e164.slice(1) });
  let userId: string;
  if (rows?.length) {
    const found = rows[0];
    if (found.role && !APP_ROLES.includes(found.role)) {
      throw new HttpError(403, 'staff_account', undefined, 'This number belongs to a staff account. Sign in on the dashboard instead.');
    }
    const { error } = await db().auth.admin.updateUserById(found.id, { password, phone_confirm: true });
    if (error) throw new Error(`account update: ${error.message}`);
    userId = found.id;
  } else {
    const { data, error } = await db().auth.admin.createUser({ phone: e164, phone_confirm: true, password, app_metadata: { role: 'citizen' } });
    if (error || !data.user) throw new Error(`account creation: ${error?.message ?? 'no user'}`);
    userId = data.user.id;
  }

  // A throwaway client: the shared service client must never carry a user session.
  const auth = createClient(Deno.env.get('SUPABASE_URL')!, publicKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: signed, error: signErr } = await auth.auth.signInWithPassword({ phone: e164, password });
  if (signErr || !signed.session) throw new Error(`sign-in: ${signErr?.message ?? 'no session'}`);

  // Demo accounts receive exercise alerts too.
  await db().from('test_accounts').upsert({ user_id: userId, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
  const s = signed.session;
  return json({ access_token: s.access_token, refresh_token: s.refresh_token, expires_in: s.expires_in, expires_at: s.expires_at,
    token_type: s.token_type, user: { id: s.user.id, phone: s.user.phone } }, 200, { 'Cache-Control': 'no-store' });
});
