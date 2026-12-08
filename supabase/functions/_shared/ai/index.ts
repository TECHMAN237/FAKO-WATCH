// Runs one AI task end to end: prompt → Gemini → zod → post-checks → answer, or the template fallback.
// The returned `source` says which one was used: the model name, or "template:<reason>".
import { SYSTEM_PROMPT } from './system-prompt.ts';
import { Audience, buildUserPrompt, Language, systemInstruction, TaskName } from './tasks.ts';
import { GEMINI_SCHEMAS, ZOD } from './schemas.ts';
import { POSTCHECK } from './validate.ts';
import { askFallback, draftFallback, explainFallback, extractFallback, fitSentences, weeklyFallback } from './fallbacks.ts';
import type { Json } from './context-builder.ts';

export interface TaskResult<T> { output: T; source: string; adjusted: string[]; rejected: string | null; ms: number }

// deno-lint-ignore no-explicit-any
export function fallbackFor(task: TaskName, ctx: Json, language: Language, reason: string): any {
  switch (task) {
    case 'EXPLAIN_EVENT': return explainFallback(ctx, language);
    case 'ASK_AI': return askFallback(ctx, reason);
    case 'EXTRACT_REPORT_TAGS': return extractFallback(ctx);
    case 'DRAFT_PUBLIC_ALERT': return draftFallback(ctx);
    case 'WEEKLY_SUMMARY': return weeklyFallback(ctx);
  }
}

/** Validates a raw model answer exactly as runTask does (exported for the tests). */
// deno-lint-ignore no-explicit-any
export function validateAnswer(task: TaskName, raw: unknown, ctx: Json): { ok: true; value: any; adjusted: string[] } | { ok: false; reason: string } {
  const repaired: string[] = [];
  // The weekly SMS teaser may be cut at a sentence boundary instead of losing the whole answer. Public alert SMS are
  // never cut: a draft that is too long falls back to the template, so no safety instruction is lost.
  // deno-lint-ignore no-explicit-any
  const r = raw as any;
  if (task === 'WEEKLY_SUMMARY' && r && typeof r.sms_en === 'string' && r.sms_en.length > 160) {
    const cut = fitSentences(r.sms_en, 160);
    if (cut) { raw = { ...r, sms_en: cut }; repaired.push('sms_en_shortened'); }
  }
  const parsed = ZOD[task].safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'schema:' + parsed.error.issues.slice(0, 2).map((i) => `${i.path.join('.')} ${i.message}`).join('; ') };
  const v = POSTCHECK[task](parsed.data, ctx);
  return v.ok ? { ...v, adjusted: [...repaired, ...v.adjusted] } : v;
}

export async function runTask<T>(task: TaskName, opts: { context: Json; language?: Language; audience?: Audience; question?: string; timeoutMs?: number }): Promise<TaskResult<T>> {
  const language = opts.language ?? 'en', audience = opts.audience ?? 'analyst';
  const { callGemini } = await import('./gemini.ts');
  const r = await callGemini(systemInstruction(SYSTEM_PROMPT, task), buildUserPrompt(task, language, audience, opts.context, opts.question), GEMINI_SCHEMAS[task], opts.timeoutMs ?? 5000);
  if (!r.ok) return { output: fallbackFor(task, opts.context, language, r.reason), source: `template:${r.reason}`, adjusted: [], rejected: null, ms: r.ms };
  const v = validateAnswer(task, r.value, opts.context);
  if (!v.ok) {
    console.warn(`[ai] ${task} answer rejected: ${v.reason}`);
    return { output: fallbackFor(task, opts.context, language, 'rejected'), source: 'template:rejected', adjusted: [], rejected: v.reason, ms: r.ms };
  }
  return { output: v.value as T, source: r.model, adjusted: v.adjusted, rejected: null, ms: r.ms };
}

export type { TaskName, Language, Audience };
