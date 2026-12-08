// POST /unregister-device — stops pushes to this phone (call it on sign-out, before the session is cleared).
// Idempotent: an unknown or already inactive token is not an error.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { UnregisterDeviceRequest } from '../_shared/mobile/contract.ts';
import { requireCitizen } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const c = await requireCitizen(req);
  await rateLimit('device', c.userId);
  const parsed = UnregisterDeviceRequest.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const { data, error } = await db().from('devices')
    .update({ active: false, deactivated_at: new Date().toISOString() })
    .eq('push_token', parsed.data.pushToken).eq('user_id', c.userId).eq('active', true).select('id');
  if (error) throw new Error(`devices update: ${error.message}`);
  return json({ ok: true, deactivated: data?.length ?? 0 });
});
