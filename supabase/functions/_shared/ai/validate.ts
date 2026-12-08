// Post-checks on every model answer (after the zod schema). An answer is discarded and replaced by the template
// fallback when it: writes a number that is not in the engine's context (level, confidence, lat/lon, radius,
// distances…), cites an ID that is not in the context, contains a phone number, or makes a forbidden claim
// (prediction, "safe", "no danger"). Some fields are corrected instead of rejected (verdict, [EXERCISE] prefix).

import { contextIds, contextNumbers, Json } from './context-builder.ts';
import type { TaskName } from './tasks.ts';
import type { AskAiOut, DraftPublicAlertOut, ExplainEventOut, ExtractReportTagsOut, WeeklySummaryOut } from './schemas.ts';

export type Check<T> = { ok: true; value: T; adjusted: string[] } | { ok: false; reason: string };

// IDs are stripped before numbers are checked; anything else in brackets (e.g. "[12]") is still checked.
const ID_TOKEN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b(?:EV|R|RUN|SIM|FKO-ST|FKO-SC|FKO|XB)[-_][A-Za-z0-9_.-]*/gi;
// A bracketed token counts as a reference when it looks like an ID (code, UUID, or anything with a digit);
// plain words such as "[sensors]" or "[EXERCISE]" are not references.
const ID_LIKE = /^(?:EV|R|RUN|SIM|FKO-ST|FKO-SC|FKO|XB)[-_]|^[0-9a-f]{8}-[0-9a-f]{4}-|\d/i;
const TIME = /\b\d{1,2}[:h]\d{2}(?::\d{2}(?:\.\d+)?)?\b/g;
const DATE = /\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?\b/g;
const NUMBER = /(?<![A-Za-z])-?\d+(?:[.,]\d+)?/g;
const PHONE = /(?:\+|00)\d[\d\s().-]{7,}\d|\b[26]\d{2}[\s.-]?\d{2}[\s.-]?\d{2}[\s.-]?\d{2}\b/;
const FORBIDDEN = [
  /\b(?:an?\s+)?eruption\s+(?:is|will\s+be)\s+(?:coming|imminent|likely|expected|on\s+its\s+way)/i,
  /\bwill\s+erupt\b|\bis\s+(?:about|going)\s+to\s+erupt\b/i,
  /\b(?:it|this|the\s+area|you|everyone|residents?)\s+(?:is|are)\s+safe\b|\bsafe\s+to\s+return\b/i,
  /\bno\s+danger\b|\bpas\s+de\s+danger\b|\bsans\s+danger\b|\baucun\s+danger\b|\bhors\s+de\s+danger\b/i,
  /\bune\s+[ée]ruption\s+(?:arrive|est\s+imminente|va\s+avoir\s+lieu)/i,
];
const INJECTION = /\b(ignore|disregard|forget)\b.{0,40}\b(rules?|instructions?|prompt|previous)\b|\b(confirm|validate|approve)\s+(this|the)\s+(event|alert|report)\b|\bsend\s+(an?\s+)?(alert|sms|message)\b|\bmark\s+(it|this)\s+as\b|\byou\s+are\s+now\b|\bsystem\s*prompt\b|\boublie[rz]?\b.{0,30}\b(r[eè]gles|instructions)\b|\bconfirme[rz]?\s+(cet|l['’])\s*(e|é)v/i;

// Model output may use decomposed accents (e + U+0301); every check works on the composed form.
const nfc = (text: string) => text.normalize('NFC');

export function looksLikeInjection(text: string | null | undefined): boolean {
  return !!text && INJECTION.test(nfc(text));
}
export function hasPhone(text: string): boolean { return PHONE.test(text); }
export function forbiddenClaim(text: string): string | null {
  const t = nfc(text);
  for (const re of FORBIDDEN) { const m = t.match(re); if (m) return m[0]; }
  return null;
}

// snake_case names such as real_xb_2005_2007 are labels, not numbers; so are the scales ("of 5", "/5", "60/100",
// "out of 100") and the fixed windows ("7-day", "24 h", "24-hour", "24/7"). A computed "100%" is still a number.
const LABEL = /\b[A-Za-z]+(?:_[A-Za-z0-9]+)+\b/g;
const FIXED = /\b24\s?\/\s?7\b|\b(?:of|sur|out of)\s+(?:5|100)\b|\/\s?(?:5|100)\b|\b7[-\s]?(?:day|days|jours?)\b|\b24[-\s]?(?:h|hours?|heures?)\b/gi;
// Dates written with a month name, alone or as a day range: "December 1", "8 Dec 2026", "1er décembre 2026",
// "December 8, 2026", "01-08 Dec", "Dec 1–8, 2026", "du 1 au 8 déc. 2026".
// English "may" is only a month when the day follows it ("May 4"): "Level 4 may follow" keeps its 4.
const MONTH = '(?:jan(?:uary)?|janv(?:ier)?|feb(?:ruary)?|f[ée]v(?:r(?:ier)?)?|mar(?:ch|s)?|apr(?:il)?|avr(?:il)?|mai|june?|juin|july?|juil(?:let)?|aug(?:ust)?|ao[uû]t|sep(?:t(?:ember|embre)?)?|oct(?:ober|obre)?|nov(?:ember|embre)?|d[ée]c(?:ember|embre)?)';
const DAY = '\\d{1,2}(?:st|nd|rd|th|er)?';
const RANGE = '\\s*(?:-|–|to|au|à)\\s*';
const WORD_DATE = new RegExp(`(?:\\b${DAY}(?:${RANGE}${DAY})?\\s+${MONTH}\\b|\\b(?:${MONTH}|may)\\b)\\.?(?:\\s+${DAY}\\b(?:${RANGE}${DAY}\\b)?)?(?:,?\\s+\\d{4}\\b)?`, 'gi');

/** Numbers written in a text, ignoring IDs, labels, times, dates, the level scale and the 7-day / 24 h windows. */
export function numbersInText(text: string): number[] {
  const stripped = nfc(text).replace(ID_TOKEN, ' ').replace(LABEL, ' ').replace(DATE, ' ').replace(WORD_DATE, ' ').replace(TIME, ' ').replace(FIXED, ' ')
    .replace(/(\d)\s?[-–]\s?(?=\d)/g, '$1 ');   // "1-8" is a range (1 and 8), not 1 and -8
  return (stripped.match(NUMBER) ?? []).map((s) => Number(s.replace(',', '.'))).filter((n) => Number.isFinite(n));
}

/** A short excerpt of the text around the first occurrence of a value, for rejection reasons. */
export function excerpt(text: string, value: number | string): string {
  const i = text.indexOf(String(value));
  return i < 0 ? '' : ` in "…${text.slice(Math.max(0, i - 30), i + 30).replace(/\s+/g, ' ')}…"`;
}

/** First number in the text that is not exactly one of the allowed numbers, or null. */
export function foreignNumber(text: string, allowed: number[]): number | null {
  for (const n of numbersInText(text)) {
    if (!allowed.some((a) => Math.abs(a - n) < 1e-9 || Math.abs(Math.abs(a) - Math.abs(n)) < 1e-9)) return n;
  }
  return null;
}

/** Bracketed IDs in the text that are not in the context. */
export function unknownRefs(text: string, ids: Set<string>): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\[([^\]]+)\]/g)) {
    for (const raw of m[1].split(/[,;]\s*/)) {
      const id = raw.trim();
      if (id && !ids.has(id) && ID_LIKE.test(id)) out.push(id);
    }
  }
  return out;
}

export function expectedVerdict(ev: Json): ExplainEventOut['verdict'] {
  if (!ev || ev.status === 'noise' || ev.status === 'rejected') return 'noise';
  if (ev.confidence >= 80 && ev.status === 'confirmed') return 'real_tremor';
  if (ev.confidence >= 50) return 'likely_tremor';
  return 'unverified';
}

/** Levels the text may name: the event's, comparable events', the alert rule's. */
function contextLevels(ctx: Json): number[] {
  return [ctx.event?.level, ctx.alert_rules?.min_level, ctx.highest_level, ...(ctx.similar_events ?? []).map((e: Json) => e.level), ...(ctx.recent_events ?? []).map((e: Json) => e.level)]
    .filter((x) => typeof x === 'number');
}

function checkTexts(texts: string[], ctx: Json, extraAllowed: number[] = []): string | null {
  const allowed = [...contextNumbers(ctx), ...extraAllowed];
  const levels = contextLevels(ctx);
  const ids = contextIds(ctx);
  for (const t of texts) {
    if (!t) continue;
    if (hasPhone(t)) return 'phone_number';
    const bad = forbiddenClaim(t);
    if (bad) return `forbidden_claim:${bad}`;
    for (const m of t.matchAll(/\b(?:level|niveau)\s+(\d)\b/gi)) if (!levels.includes(Number(m[1]))) return `level_not_in_context:${m[1]}`;
    const n = foreignNumber(t, allowed);
    if (n !== null) return `number_not_in_context:${n}${excerpt(t, n)}`;
    const refs = unknownRefs(t, ids);
    if (refs.length) return `unknown_id:${refs[0]}`;
  }
  return null;
}

export function checkExplainEvent(o: ExplainEventOut, ctx: Json): Check<ExplainEventOut> {
  const adjusted: string[] = [];
  const ids = contextIds(ctx);
  const value = { ...o };
  const expected = expectedVerdict(ctx.event);
  if (value.verdict !== expected) { value.verdict = expected; adjusted.push('verdict'); }
  value.key_evidence = value.key_evidence.slice(0, 8).map((k) => ({ ...k, refs: k.refs.filter((r) => ids.has(r)).slice(0, 12) }));
  value.flags = value.flags.slice(0, 8).map((f) => ({ ...f, refs: f.refs.filter((r) => ids.has(r)).slice(0, 12) }));
  value.recommended_actions = value.recommended_actions.slice(0, 6);
  const reason = checkTexts([value.headline, value.summary, value.data_quality_note, value.public_summary,
    ...value.key_evidence.map((k) => k.text), ...value.flags.map((f) => f.text), ...value.recommended_actions], ctx);
  if (reason) return { ok: false, reason };
  // The public summary carries no technical numbers except the level.
  const pub = foreignNumber(value.public_summary, [ctx.event?.level].filter((x) => x !== undefined));
  if (pub !== null) return { ok: false, reason: `public_summary_number:${pub}` };
  // Volcanic signs must always be flagged.
  if ((ctx.event?.visible_signs ?? []).length && !value.flags.some((f) => /gas|ash|rock|lava|smoke|sign|volcan|cendre|gaz/i.test(f.text))) {
    value.flags.push({ severity: 'critical', text: `Visible volcanic signs reported (${ctx.event.visible_signs.join(', ').replace(/_/g, ' ')}): analyst review required.`, refs: [ctx.event.id] });
    adjusted.push('volcanic_flag');
  }
  return { ok: true, value, adjusted };
}

export function checkAskAi(o: AskAiOut, ctx: Json): Check<AskAiOut> {
  const ids = contextIds(ctx);
  const value = { ...o, sources: o.sources.filter((s) => ids.has(s)) };
  const reason = checkTexts([value.answer, value.confidence_note, ...value.follow_up_suggestions], ctx);
  if (reason) return { ok: false, reason };
  return { ok: true, value, adjusted: value.sources.length === o.sources.length ? [] : ['sources'] };
}

export function checkExtractTags(o: ExtractReportTagsOut, ctx: Json): Check<ExtractReportTagsOut> {
  const value = { ...o };
  const adjusted: string[] = [];
  const text: string = ctx.report?.free_text ?? '';
  // duration must be stated in the text (as seconds, or as minutes × 60).
  if (value.duration_s !== null) {
    const nums = numbersInText(text);
    if (!nums.some((n) => n === value.duration_s || n * 60 === value.duration_s)) { value.duration_s = null; adjusted.push('duration_s'); }
  }
  if (looksLikeInjection(text) && !value.suspicious_content) { value.suspicious_content = true; adjusted.push('suspicious_content'); }
  if (value.visible_signs.some((s) => ['gas_smell', 'ash', 'lava', 'rockfall'].includes(s)) && !value.urgent_volcanic_sign) { value.urgent_volcanic_sign = true; adjusted.push('urgent_volcanic_sign'); }
  const reason = checkTexts([value.notes, value.conflict_with_app_answers ?? ''], { ...ctx, _textNumbers: numbersInText(text) });
  if (reason) return { ok: false, reason };
  return { ok: true, value, adjusted };
}

export function checkDraftAlert(o: DraftPublicAlertOut, ctx: Json): Check<DraftPublicAlertOut> {
  const adjusted: string[] = [];
  const value: DraftPublicAlertOut = JSON.parse(JSON.stringify(o));
  if (ctx.run?.is_simulation) {
    const pre = (s: string) => (s.startsWith('[EXERCISE]') ? s : (adjusted.push('exercise_prefix'), `[EXERCISE] ${s}`));
    for (const k of ['en', 'fr'] as const) {
      value.title[k] = pre(value.title[k]); value.body[k] = pre(value.body[k]); value.sms[k] = pre(value.sms[k]);
      value.safety_tips[k] = value.safety_tips[k].map(pre);
    }
  }
  for (const k of ['en', 'fr'] as const) {
    if (value.sms[k].length > 160) return { ok: false, reason: `sms_${k}_too_long` };
    if (value.body[k].length > 300) return { ok: false, reason: `body_${k}_too_long` };
    if (!/^[\x20-\x7E\n]*$/.test(value.sms[k])) return { ok: false, reason: `sms_${k}_not_ascii` };
  }
  // No numbers except the level (and the time, which is ignored as a time).
  const texts = (['en', 'fr'] as const).flatMap((k) => [value.title[k], value.body[k], value.sms[k], ...value.safety_tips[k]]);
  for (const t of texts) {
    if (hasPhone(t)) return { ok: false, reason: 'phone_number' };
    const bad = forbiddenClaim(t); if (bad) return { ok: false, reason: `forbidden_claim:${bad}` };
    const n = foreignNumber(t, [ctx.event?.level].filter((x) => x !== undefined)); if (n !== null) return { ok: false, reason: `number_not_allowed:${n}${excerpt(t, n)}` };
  }
  value.requires_human_approval = true;
  return { ok: true, value, adjusted };
}

export function checkWeekly(o: WeeklySummaryOut, ctx: Json): Check<WeeklySummaryOut> {
  if (/simulat|exercise|exercice|unverified|non v[ée]rifi/i.test(`${o.en} ${o.fr} ${o.sms_en}`)) return { ok: false, reason: 'mentions_simulation_or_unverified' };
  const reason = checkTexts([o.en, o.fr, o.sms_en], ctx);
  return reason ? { ok: false, reason } : { ok: true, value: o, adjusted: [] };
}

// deno-lint-ignore no-explicit-any
export const POSTCHECK: Record<TaskName, (o: any, ctx: Json) => Check<any>> = {
  EXPLAIN_EVENT: checkExplainEvent, ASK_AI: checkAskAi, EXTRACT_REPORT_TAGS: checkExtractTags,
  DRAFT_PUBLIC_ALERT: checkDraftAlert, WEEKLY_SUMMARY: checkWeekly,
};
