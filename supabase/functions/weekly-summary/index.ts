// POST /weekly-summary — WEEKLY_SUMMARY of the week's confirmed real events (never simulations or unverified
// events). Called by pg_cron on Monday 07:01 UTC, one minute after the mobile backend creates the weekly app
// message: rewrites that message's body_en / body_fr with the checked AI text (kind, zones, data, titles untouched).
import { serve, json } from '../_shared/http.ts';
import { db, requireInternalOrUser } from '../_shared/db.ts';
import { runTask } from '../_shared/ai/index.ts';
import { loadWeeklyContext } from '../_shared/ai/context-loader.ts';
import type { WeeklySummaryOut } from '../_shared/ai/schemas.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const ctx = await loadWeeklyContext();
  const r = await runTask<WeeklySummaryOut>('WEEKLY_SUMMARY', { context: ctx, audience: 'public', timeoutMs: 6000 });
  const { data: msg } = await db().from('app_messages').select('id').eq('kind', 'weekly')
    .gte('created_at', new Date(Date.now() - 3 * 3600_000).toISOString()).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (msg) await db().from('app_messages').update({ body_en: r.output.en, body_fr: r.output.fr }).eq('id', msg.id);
  return json({ summary: r.output, source: r.source, rejected: r.rejected, updatedMessage: msg?.id ?? null, context: ctx });
});
