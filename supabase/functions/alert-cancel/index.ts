// POST /alert-cancel { alertId, reason? } — admin/analyst "Send all clear": cancels an active danger alert and pushes
// { type: 'danger_alert_cancel', alert_id } to every phone that got it, which stops alarms still ringing. Audited.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { requireUser } from '../_shared/db.ts';
import { fieldErrors, z } from '../_shared/schemas.ts';
import { cancelDangerAlert } from '../_shared/recommend.ts';

const Body = z.object({ alertId: z.string().uuid(), reason: z.string().trim().max(300).optional() }).strict();

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const staff = await requireUser(req, ['admin', 'analyst']);
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  try {
    return json(await cancelDangerAlert(parsed.data.alertId, { id: staff.id, email: staff.email, role: staff.role }, parsed.data.reason));
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/not active|not a danger alert/i.test(m)) throw new HttpError(409, 'not_active', undefined, 'This danger alert is not active (already cancelled or not sent).');
    throw e;
  }
});
