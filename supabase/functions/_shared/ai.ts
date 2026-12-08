// Compatibility facade over the AI agent in ./ai/ (system prompt, tasks, schemas, context builder, checks).
// Keeps the exports used elsewhere: extractTags (ingest.ts), explainEvent (older pipeline code), askAi.
import { runTask } from './ai/index.ts';
import { buildEventContext, buildReportContext, Json } from './ai/context-builder.ts';
import type { AskAiOut, ExplainEventOut, ExtractReportTagsOut } from './ai/schemas.ts';
import { extractFallback } from './ai/fallbacks.ts';

export interface Tags { durationS: number | null; sound: 'none' | 'rumble' | 'boom' | null; visibleSigns: string[] }

/** App and database names for visible signs: the AI uses gas_smell/ash/…, reports store gas_smoke/ash_dust/…. */
export function toReportSigns(signs: string[]): string[] {
  const map: Record<string, string> = { gas_smell: 'gas_smoke', smoke: 'gas_smoke', ash: 'ash_dust', rockfall: 'rockfall', lava: 'lava' };
  return [...new Set(signs.map((s) => map[s]).filter(Boolean))];
}

export function toTags(o: ExtractReportTagsOut): Tags {
  return { durationS: o.duration_s, sound: o.sound === 'rumble' || o.sound === 'boom' ? o.sound : o.sound === 'none' ? 'none' : null, visibleSigns: toReportSigns(o.visible_signs) };
}

/** Rules-only extraction (no network). */
export function regexTags(text: string): Tags {
  return toTags(extractFallback(buildReportContext({ id: '00000000-0000-0000-0000-000000000000', freeText: text, shaking: 'unknown', sounds: [], visibleSigns: [], zone: null })));
}

/** EXTRACT_REPORT_TAGS on a free text. Same return shape as before ({ tags, source }), plus the full answer. */
export async function extractTags(text: string, app: { shaking?: string; sounds?: string[]; visibleSigns?: string[]; zone?: string | null } = {}):
  Promise<{ tags: Tags; source: 'gemini' | 'regex'; full: ExtractReportTagsOut }> {
  const ctx = buildReportContext({ id: '00000000-0000-0000-0000-000000000000', freeText: text, shaking: app.shaking ?? 'unknown', sounds: app.sounds ?? [], visibleSigns: app.visibleSigns ?? [], zone: app.zone ?? null });
  const r = await runTask<ExtractReportTagsOut>('EXTRACT_REPORT_TAGS', { context: ctx, timeoutMs: 4000 });
  return { tags: toTags(r.output), source: r.source.startsWith('template') ? 'regex' : 'gemini', full: r.output };
}

/** EXPLAIN_EVENT from an event JSON alone (no DB). The pipeline uses the richer DB context (ai/context-loader.ts). */
export async function explainEvent(ev: Json): Promise<{ summary: string; flags: string[]; source: string; analysis: ExplainEventOut }> {
  const ctx = buildEventContext({ now: Date.now(), event: ev, sensors: [], reports: [], swarm: null, similar: [], rule: null, run: null });
  const r = await runTask<ExplainEventOut>('EXPLAIN_EVENT', { context: ctx });
  return { summary: r.output.summary, flags: r.output.flags.map((f) => f.text), source: r.source, analysis: r.output };
}

export async function askAi(question: string, context: { event: Json | null; recent: Json[] }): Promise<{ answer: string; usedIds: string[]; source: string }> {
  const ctx = context.event
    ? buildEventContext({ now: Date.now(), event: context.event, sensors: [], reports: [], swarm: null, similar: context.recent, rule: null, run: null })
    : { now_utc: new Date().toISOString(), run: null, recent_events: context.recent.map((e) => ({ id: e.code, level: e.level, confidence: e.confidence, status: e.status })) };
  const r = await runTask<AskAiOut>('ASK_AI', { context: ctx, question });
  return { answer: r.output.answer, usedIds: r.output.sources, source: r.source };
}
