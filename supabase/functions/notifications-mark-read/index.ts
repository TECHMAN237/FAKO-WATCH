// POST /notifications-mark-read { ids?: uuid[], all?: true } — marks inbox items read (public and personal).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { rpc } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { MarkReadRequest } from '../_shared/mobile/contract.ts';
import { requireCitizen } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const c = await requireCitizen(req);
  await rateLimit('read', c.userId);
  const parsed = MarkReadRequest.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const r = await rpc<{ marked: number }>('mobile_mark_read',
    { p_user_id: c.userId, p_ids: parsed.data.ids ?? [], p_all: parsed.data.all === true });
  return json({ ok: true, marked: r.marked });
});
