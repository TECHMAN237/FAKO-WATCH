// GET /my-reports?limit=&before=&lang= — the signed-in citizen's reports (app reports, and SMS/USSD reports sent
// from the same phone), newest first, with a friendly status and the public event they are linked to.
import { serve, json, HttpError } from '../_shared/http.ts';
import { rpc } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { MyReportsQuery } from '../_shared/mobile/contract.ts';
import { requireCitizen } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';
import { statusLabel } from '../_shared/mobile/i18n.ts';

interface Row {
  id: string; feltAt: string; status: string;
  event: { levelLabel: string; levelLabelFr: string; zoneLabel: string; zoneLabelFr: string; [k: string]: unknown } | null;
  [k: string]: unknown;
}

serve(async (req) => {
  if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
  const c = await requireCitizen(req);
  await rateLimit('read', c.userId);
  const parsed = MyReportsQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const q = parsed.data;
  const lang = q.lang ?? c.language;

  const rows = await rpc<Row[]>('mobile_my_reports', { p_user_id: c.userId, p_limit: q.limit, p_before: q.before ?? null });
  const items = rows.map((r) => {
    const { event, ...rest } = r;
    return {
      ...rest,
      statusLabel: statusLabel(r.status, lang),
      event: event ? {
        id: event.id, originTime: event.originTime, level: event.level, status: event.status,
        levelLabel: lang === 'fr' ? event.levelLabelFr : event.levelLabel,
        zoneLabel: lang === 'fr' ? event.zoneLabelFr : event.zoneLabel,
      } : null,
    };
  });
  return json({ items, nextBefore: items.length === q.limit ? items[items.length - 1].feltAt : null });
});
