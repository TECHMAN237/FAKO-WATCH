// POST /alert-ack { alertId, status, via?, pushToken? } — the app reports a danger alert on this phone, over HTTPS:
// delivered (received) → opened (screen shown) → stopped (alarm stopped) → acknowledged_safe ("I'm safe").
// via: the online path that brought it (push | realtime | https); the app sends one "delivered" per path it saw, so
// the Alerts page shows push / Realtime / HTTPS check counts. Signed-in citizen (Bearer access token; pushToken picks
// the device), or without a session a known active push token. Statuses only move forward; each timestamp is set once
// (record_alert_ack). Admins follow alert_deliveries live. Rate-limited per account.
import { serve, json, readJson, HttpError, bearer } from '../_shared/http.ts';
import { db, rpc } from '../_shared/db.ts';
import { citizenFromToken } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';
import { fieldErrors, z } from '../_shared/schemas.ts';

const Body = z.object({
  alertId: z.string().uuid(),
  status: z.enum(['delivered', 'opened', 'stopped', 'acknowledged_safe']),
  via: z.enum(['push', 'realtime', 'https']).optional(),
  pushToken: z.string().min(10).max(4096).optional(),
}).strict();

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const b = parsed.data;
  const token = bearer(req);
  const citizen = token ? await citizenFromToken(token, false).catch(() => null) : null;
  if (!citizen && !b.pushToken) throw new HttpError(401, 'sign_in_required');

  // The account (signed in, or the owner of a known push token) and, when known, this phone's device row.
  let userId = citizen?.userId ?? null;
  let deviceId: string | null = null;
  if (b.pushToken) {
    let q = db().from('devices').select('id, user_id').eq('active', true).eq('push_token', b.pushToken);
    if (userId) q = q.eq('user_id', userId);
    const { data: dev } = await q.maybeSingle();
    if (dev) { deviceId = dev.id; userId = userId ?? dev.user_id; }
  }
  if (!userId) throw new HttpError(404, 'unknown_device', undefined, 'This phone is not registered for alerts.');
  await rateLimit('alertAck', userId);

  const { data: alert } = await db().from('alerts').select('id, expires_at').eq('id', b.alertId).maybeSingle();
  if (!alert || !alert.expires_at) throw new HttpError(404, 'not_found', undefined, 'No such danger alert.');
  try {
    const row = await rpc<Record<string, unknown>>('record_alert_ack', { p_alert: b.alertId, p_user: userId, p_device: deviceId, p_status: b.status, p_via: b.via ?? null });
    return json({ ok: true, status: row?.status ?? b.status });
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/not a recipient/i.test(m)) throw new HttpError(403, 'not_a_recipient', undefined, 'This alert was not sent to this account.');
    throw e;
  }
});
