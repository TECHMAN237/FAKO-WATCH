// POST /extract-report-tags { reportId } or { text } — duration, sound and visible signs from free text
// (Gemini strict JSON schema, regex fallback). Signs found in a stored report send it to analyst review.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireInternalOrUser } from '../_shared/db.ts';
import { extractTags } from '../_shared/ai.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { reportId?: string; text?: string };
  if (b.text !== undefined) return json(await extractTags(String(b.text)));
  if (!b.reportId) throw new HttpError(400, 'validation_failed', [{ field: 'reportId', message: 'reportId or text required' }]);
  const { data: r } = await db().from('reports').select('id, free_text, raw_text, sounds, visible_signs, duration_s, status').eq('id', b.reportId).maybeSingle();
  if (!r) throw new HttpError(404, 'not_found');
  const t = await extractTags(r.free_text ?? r.raw_text ?? '');
  const signs = [...new Set([...(r.visible_signs ?? []), ...t.tags.visibleSigns])];
  const sounds = [...new Set([...(r.sounds ?? []), ...(t.tags.sound && t.tags.sound !== 'none' ? [t.tags.sound] : [])])];
  const newSigns = signs.length > (r.visible_signs ?? []).length;
  await db().from('reports').update({
    visible_signs: signs, sounds, sound: sounds.includes('boom') ? 'boom' : sounds[0] ?? null,
    duration_s: r.duration_s ?? t.tags.durationS, tags_source: t.source,
    ...(newSigns && ['pending', 'linked'].includes(r.status) ? { status: 'review' } : {}),
  }).eq('id', r.id);
  if (newSigns) await db().from('notifications').insert({ kind: 'visible_signs', severity: 'warning', title: 'Visible signs found in a report description', body: signs.join(', ').replace(/_/g, ' '), report_id: r.id, dedupe_key: `signs-tags:${r.id}` });
  return json({ reportId: r.id, ...t, visibleSigns: signs, sounds });
});
