// GET /notifications-list?type=&limit=&before= — the citizen's inbox: public messages for their zones (alerts,
// activity, weekly reports, all clear) and personal notifications (report_update), newest first, in their language.
import { serve, json, HttpError } from '../_shared/http.ts';
import { rpc } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { InboxItem, NotificationsListQuery } from '../_shared/mobile/contract.ts';
import { requireCitizen } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';

serve(async (req) => {
  if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
  const c = await requireCitizen(req);
  await rateLimit('read', c.userId);
  const parsed = NotificationsListQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const q = parsed.data;
  const r = await rpc<{ items: InboxItem[]; unreadCount: number }>('mobile_notifications',
    { p_user_id: c.userId, p_type: q.type ?? null, p_limit: q.limit, p_before: q.before ?? null });
  return json({
    items: r.items,
    unreadCount: r.unreadCount,
    nextBefore: r.items.length === q.limit ? r.items[r.items.length - 1].createdAt : null,
  });
});
