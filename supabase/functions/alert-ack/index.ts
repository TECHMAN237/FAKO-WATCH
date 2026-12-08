// POST /alert-ack { alertId, status, pushToken? } — the app reports a danger alert on this phone:
// delivered (received) → opened (screen shown) → stopped (alarm stopped) → acknowledged_safe ("I'm safe").
// Signed-in citizen (Bearer access token; pushToken picks the device), or without a session a known active push
// token. Statuses only move forward; each timestamp is set once (record_alert_ack). Admins follow alert_deliveries live.
import { serve, json, readJson, HttpError, bearer } from '../_shared/http.ts';
import { db, rpc } from '../_shared/db.ts';
import { citizenFromToken } from '../_shared/mobile/auth.ts';
import { fieldErrors, z } from '../_shared/schemas.ts';

const Body = z.object({
  alertId: z.string().uuid(),
  status: z.enum(['delivered', 'opened', 'stopped', 'acknowledged_safe']),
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

  let q = db().from('devices').select('id').eq('active', true);
  if (citizen) q = q.eq('user_id', citizen.userId);
  if (b.pushToken) q = q.eq('push_token', b.pushToken);
  const { data: devices, error } = await q.limit(10);
  if (error) throw new Error(error.message);
  if (!devices?.length) throw new HttpError(404, 'unknown_device', undefined, 'This phone is not registered for alerts.');

  const { data: alert } = await db().from('alerts').select('id, severity').eq('id', b.alertId).maybeSingle();
  if (!alert || alert.severity !== 'danger') throw new HttpError(404, 'not_found', undefined, 'No such danger alert.');
  // Prefer the device the alert was sent to.
  const ids = devices.map((d) => d.id);
  const { data: targeted } = await db().from('alert_deliveries').select('device_id').eq('alert_id', b.alertId).in('device_id', ids).limit(1);
  const deviceId = targeted?.[0]?.device_id ?? ids[0];
  const row = await rpc<Record<string, unknown>>('record_alert_ack', { p_alert: b.alertId, p_device: deviceId, p_status: b.status });
  return json({ ok: true, status: row?.status ?? b.status });
});
