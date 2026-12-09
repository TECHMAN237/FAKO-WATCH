// POST /register-device — saves the push token of this phone (upsert by token). Signed in: the device belongs to the
// citizen (language and neighbourhood default to the profile). Without a session: the device has no account
// (user_id null) and still receives every danger alert (20261209090000_alerts_all_devices).
// Call it at start, after sign-in and whenever Expo returns a new token.
import { serve, json, readJson, HttpError, bearer } from '../_shared/http.ts';
import { db } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { RegisterDeviceRequest } from '../_shared/mobile/contract.ts';
import { citizenFromToken, clientKey } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';
import { isExpoToken } from '../_shared/push.ts';
import { testNumbers } from '../_shared/smsadapter.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const token = bearer(req);
  const c = token ? await citizenFromToken(token, false).catch(() => null) : null;
  if (c) await rateLimit('device', c.userId);
  else await rateLimit('deviceAnon', await clientKey(req));
  const parsed = RegisterDeviceRequest.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const b = parsed.data;
  if (b.provider === 'expo' && !isExpoToken(b.pushToken)) {
    throw new HttpError(400, 'invalid_push_token', [{ field: 'pushToken', message: 'expected ExponentPushToken[...]' }], 'This is not an Expo push token.');
  }

  // One row per token: a phone that changes account moves its token to the new account; a phone that registers
  // without a session is detached from any account.
  // is_test: the account's phone is a test number (SMS_TEST_NUMBERS / SMS_DEMO_NUMBERS).
  const isTest = !!c && testNumbers().has(c.e164);
  const { data, error } = await db().from('devices').upsert({
    user_id: c?.userId ?? null, push_token: b.pushToken, provider: b.provider, platform: b.platform, is_test: isTest,
    language: b.language ?? c?.language ?? 'en',
    neighbourhood: b.neighbourhood !== undefined ? b.neighbourhood : (c?.homeNeighbourhood ?? null),
    app_version: b.appVersion ?? null, active: true, failure_count: 0, last_error: null,
    last_seen: new Date().toISOString(), deactivated_at: null,
  }, { onConflict: 'push_token' }).select('id, provider, platform, language, neighbourhood, app_version, active, last_seen, created_at').single();
  if (error) throw new Error(`devices upsert: ${error.message}`);
  if (c && isTest) await db().from('test_accounts').upsert({ user_id: c.userId, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
  return json({ device: {
    id: data.id, provider: data.provider, platform: data.platform, language: data.language, neighbourhood: data.neighbourhood,
    appVersion: data.app_version, active: data.active, lastSeen: data.last_seen, createdAt: data.created_at, signedIn: !!c,
  } });
});
