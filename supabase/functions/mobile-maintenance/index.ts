// POST /mobile-maintenance — daily clean-up (pg_cron 'mobile-maintenance', 03:30 UTC). Internal or admin only.
//   • devices: deactivate rejected tokens and phones idle for 90 days (devices_cleanup)
//   • evidence: delete files older than the retention (365 days), uploads never attached to a report (7 days)
//     and photos over the size limit; their paths are removed from the reports.
import { serve, json } from '../_shared/http.ts';
import { db, requireInternalOrUser, rpc } from '../_shared/db.ts';
import { EVIDENCE_BUCKET } from '../_shared/mobile/evidence.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin']);
  const devices = await rpc<Record<string, number>>('devices_cleanup');

  const candidates = await rpc<{ name: string; reason: 'expired' | 'orphan' | 'oversize' }[]>('evidence_cleanup_candidates', { p_limit: 1000 });
  const removed: string[] = [];
  for (let i = 0; i < candidates.length; i += 100) {
    const names = candidates.slice(i, i + 100).map((c) => c.name);
    const { data, error } = await db().storage.from(EVIDENCE_BUCKET).remove(names);
    if (error) { console.error(`[mobile-maintenance] storage remove: ${error.message}`); continue; }
    removed.push(...(data ?? []).map((o) => o.name));
  }
  const reportsUpdated = removed.length ? await rpc<number>('evidence_forget', { p_paths: removed }) : 0;
  const byReason = candidates.filter((c) => removed.includes(c.name))
    .reduce<Record<string, number>>((acc, c) => ({ ...acc, [c.reason]: (acc[c.reason] ?? 0) + 1 }), {});
  return json({ devices, evidence: { removed: removed.length, byReason, reportsUpdated } });
});
