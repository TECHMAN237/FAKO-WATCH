// Output schemas per task: zod (validation of every Gemini answer) and the Gemini responseSchema (OpenAPI subset).
import { z } from './zod.ts';
import type { TaskName } from './tasks.ts';

const Ref = z.string().min(1).max(40);

export const ExplainEvent = z.object({
  verdict: z.enum(['real_tremor', 'likely_tremor', 'unverified', 'noise']),
  headline: z.string().min(3).max(120),
  summary: z.string().min(20).max(1400),
  // Long lists are truncated after validation (validate.ts) instead of rejecting the whole answer.
  key_evidence: z.array(z.object({ text: z.string().min(3).max(400), refs: z.array(Ref).max(80) })).max(20),
  flags: z.array(z.object({ severity: z.enum(['info', 'warning', 'critical']), text: z.string().min(3).max(400), refs: z.array(Ref).max(80) })).max(20),
  recommended_actions: z.array(z.string().min(3).max(240)).max(12),
  data_quality_note: z.string().max(500),
  public_summary: z.string().min(10).max(400),
});
export type ExplainEventOut = z.infer<typeof ExplainEvent>;

export const AskAi = z.object({
  answer: z.string().min(5).max(2000),
  sources: z.array(Ref).max(20),
  confidence_note: z.string().max(400),
  follow_up_suggestions: z.array(z.string().min(3).max(160)).max(3),
});
export type AskAiOut = z.infer<typeof AskAi>;

export const ExtractReportTags = z.object({
  duration_s: z.number().min(0).max(3600).nullable(),
  sound: z.enum(['none', 'rumble', 'boom', 'other', 'unknown']),
  visible_signs: z.array(z.enum(['gas_smell', 'ash', 'rockfall', 'lava', 'smoke', 'cracks'])).max(6),
  damage_mentioned: z.boolean(),
  injuries_mentioned: z.boolean(),
  urgent_volcanic_sign: z.boolean(),
  language_detected: z.enum(['en', 'fr', 'pcm', 'other']),
  suspicious_content: z.boolean(),
  conflict_with_app_answers: z.string().max(300).nullable(),
  notes: z.string().max(300),
});
export type ExtractReportTagsOut = z.infer<typeof ExtractReportTags>;

const EnFr = (max: number) => z.object({ en: z.string().min(3).max(max), fr: z.string().min(3).max(max) });
export const DraftPublicAlert = z.object({
  title: EnFr(120),
  body: EnFr(300),
  sms: EnFr(160),
  safety_tips: z.object({ en: z.array(z.string().min(3).max(160)).min(1).max(5), fr: z.array(z.string().min(3).max(160)).min(1).max(5) }),
  requires_human_approval: z.literal(true),
});
export type DraftPublicAlertOut = z.infer<typeof DraftPublicAlert>;

export const WeeklySummary = z.object({ en: z.string().min(10).max(400), fr: z.string().min(10).max(400), sms_en: z.string().min(10).max(160) });
export type WeeklySummaryOut = z.infer<typeof WeeklySummary>;

export const ZOD: Record<TaskName, z.ZodTypeAny> = {
  EXPLAIN_EVENT: ExplainEvent, ASK_AI: AskAi, EXTRACT_REPORT_TAGS: ExtractReportTags, DRAFT_PUBLIC_ALERT: DraftPublicAlert, WEEKLY_SUMMARY: WeeklySummary,
};

// ── Gemini responseSchema (types in upper case, OpenAPI subset) ─────────────
const S = (description?: string) => ({ type: 'STRING', ...(description ? { description } : {}) });
const ARR = (items: unknown) => ({ type: 'ARRAY', items });
const OBJ = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'OBJECT', properties, required });
const enFr = () => OBJ({ en: S(), fr: S() });

export const GEMINI_SCHEMAS: Record<TaskName, Record<string, unknown>> = {
  EXPLAIN_EVENT: OBJ({
    verdict: { type: 'STRING', enum: ['real_tremor', 'likely_tremor', 'unverified', 'noise'] },
    headline: S('max 12 words'),
    summary: S('3-5 sentences citing IDs in square brackets'),
    key_evidence: ARR(OBJ({ text: S(), refs: ARR(S()) })),
    flags: ARR(OBJ({ severity: { type: 'STRING', enum: ['info', 'warning', 'critical'] }, text: S(), refs: ARR(S()) })),
    recommended_actions: ARR(S()),
    data_quality_note: S(),
    public_summary: S('2 calm sentences for citizens, task language'),
  }),
  ASK_AI: OBJ({ answer: S(), sources: ARR(S()), confidence_note: S(), follow_up_suggestions: ARR(S()) }),
  EXTRACT_REPORT_TAGS: OBJ({
    duration_s: { type: 'NUMBER', nullable: true },
    sound: { type: 'STRING', enum: ['none', 'rumble', 'boom', 'other', 'unknown'] },
    visible_signs: ARR({ type: 'STRING', enum: ['gas_smell', 'ash', 'rockfall', 'lava', 'smoke', 'cracks'] }),
    damage_mentioned: { type: 'BOOLEAN' }, injuries_mentioned: { type: 'BOOLEAN' }, urgent_volcanic_sign: { type: 'BOOLEAN' },
    language_detected: { type: 'STRING', enum: ['en', 'fr', 'pcm', 'other'] },
    suspicious_content: { type: 'BOOLEAN' },
    conflict_with_app_answers: { type: 'STRING', nullable: true },
    notes: S(),
  }),
  DRAFT_PUBLIC_ALERT: OBJ({
    title: enFr(), body: enFr(), sms: enFr(),
    safety_tips: OBJ({ en: ARR(S()), fr: ARR(S()) }),
    requires_human_approval: { type: 'BOOLEAN' },
  }),
  WEEKLY_SUMMARY: OBJ({ en: S(), fr: S(), sms_en: S() }),
};
