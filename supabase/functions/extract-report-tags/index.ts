// POST /extract-report-tags { reportId } or { text } — EXTRACT_REPORT_TAGS on a report's free text (untrusted).
// Stores the full answer in reports.ai_tags, merges duration / sound / signs, and sends the report to analyst
// review (with a notification) when it contains an urgent volcanic sign or suspicious content such as an
// instruction aimed at the system. Called by a trigger for every new report with free text.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireInternalOrUser } from '../_shared/db.ts';
import { runTask } from '../_shared/ai/index.ts';
import { buildReportContext } from '../_shared/ai/context-builder.ts';
import { loadReportContext } from '../_shared/ai/context-loader.ts';
import { toReportSigns } from '../_shared/ai.ts';
import type { ExtractReportTagsOut } from '../_shared/ai/schemas.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { reportId?: string; text?: string };
  if (b.text !== undefined) {
    const ctx = buildReportContext({ id: '00000000-0000-0000-0000-000000000000', freeText: String(b.text), shaking: 'unknown', sounds: [], visibleSigns: [], zone: null });
    const r = await runTask<ExtractReportTagsOut>('EXTRACT_REPORT_TAGS', { context: ctx, timeoutMs: 4000 });
    return json({ tags: r.output, source: r.source, rejected: r.rejected });
  }
  if (!b.reportId) throw new HttpError(400, 'validation_failed', [{ field: 'reportId', message: 'reportId or text required' }]);
  const loaded = await loadReportContext(b.reportId);
  if (!loaded) throw new HttpError(404, 'not_found');
  const { ctx, row } = loaded;
  if (!ctx.report.free_text) return json({ reportId: row.id, skipped: 'no_text' });
  const r = await runTask<ExtractReportTagsOut>('EXTRACT_REPORT_TAGS', { context: ctx, timeoutMs: 4000 });
  const t = r.output;

  const signs = [...new Set([...(row.visible_signs ?? []), ...toReportSigns(t.visible_signs)])];
  const sounds = [...new Set([...(row.sounds ?? []), ...(t.sound === 'rumble' || t.sound === 'boom' ? [t.sound] : [])])];
  const flags = new Set<string>(row.flags ?? []);
  if (t.suspicious_content) flags.add('suspicious_content');
  const needsReview = (t.urgent_volcanic_sign || t.suspicious_content) && ['pending', 'linked'].includes(row.status);
  await db().from('reports').update({
    ai_tags: { ...t, source: r.source, rejected: r.rejected, adjusted: r.adjusted },
    duration_s: row.duration_s ?? t.duration_s, sounds, sound: sounds.includes('boom') ? 'boom' : sounds[0] ?? null,
    visible_signs: signs, flags: [...flags], tags_source: r.source.startsWith('template') ? 'regex' : 'gemini',
    ...(needsReview ? { status: 'review' } : {}),
  }).eq('id', row.id);
  if (t.suspicious_content) {
    await db().from('notifications').insert({ kind: 'suspicious_report', severity: 'warning', title: 'Suspicious report text',
      body: t.notes || 'The report text contains instructions, spam or an obvious prank.', report_id: row.id, dedupe_key: `suspicious:${row.id}` });
  }
  if (t.urgent_volcanic_sign) {
    await db().from('notifications').insert({ kind: 'visible_signs', severity: 'warning', title: 'Volcanic sign in a report description',
      body: t.visible_signs.join(', ').replace(/_/g, ' '), report_id: row.id, dedupe_key: `signs-tags:${row.id}` });
  }
  return json({ reportId: row.id, tags: t, source: r.source, rejected: r.rejected, review: needsReview });
});
