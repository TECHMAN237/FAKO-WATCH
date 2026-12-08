// Template outputs built only from the engine's values. Used when the model is unavailable, too slow, or its
// answer fails a check. They follow the same schemas as the model's answers.
import { alertMessage } from '../alerts.ts';
import { expectedVerdict, looksLikeInjection, numbersInText } from './validate.ts';
import type { Json } from './context-builder.ts';
import type { Language } from './tasks.ts';
import type { AskAiOut, DraftPublicAlertOut, ExplainEventOut, ExtractReportTagsOut, WeeklySummaryOut } from './schemas.ts';

/** Keeps whole sentences up to `max` characters (never cuts a word in the middle). */
export function fitSentences(text: string, max: number): string {
  if (text.length <= max) return text;
  const parts = text.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [text];
  let out = '';
  for (const s of parts) { if ((out + s).trim().length > max) break; out += s; }
  out = out.trim();
  return out || text.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
}

const VERDICT_LABEL = { real_tremor: 'Real tremor', likely_tremor: 'Likely tremor', unverified: 'Unverified signal', noise: 'Noise' } as const;
const conf = (c: number) => (c >= 80 ? 'high confidence' : c >= 50 ? 'moderate confidence' : 'low confidence');

export function explainFallback(ctx: Json, language: Language): ExplainEventOut {
  const e = ctx.event, b = e.score_breakdown ?? {};
  const verdict = expectedVerdict(e);
  const st: Json[] = ctx.stations ?? [], sc: Json[] = (ctx.seismoscopes ?? []).filter((s: Json) => s.peak_mm !== undefined);
  const felt: string[] = (ctx.reports_summary?.by_zone ?? []).filter((z: Json) => z.felt_validated).map((z: Json) => z.zone);
  const review: Json[] = (ctx.reports_detail ?? []).filter((r: Json) => r.status === 'review');
  const sim = ctx.run?.is_simulation;
  const ev = `[${e.id}]`;
  const summary = [
    `Level ${e.level} (${e.level_label}) event ${ev}, status ${e.status}, ${conf(e.confidence)} (${e.confidence}).`,
    e.lat !== null ? `Located by ${e.location_method === 'triangulation' ? 'triangulation' : 'centroid fallback'} at ${e.lat}, ${e.lon} (radius ${e.radius_km} km).` : 'No location yet.',
    `Score: stations ${b.stations}, seismoscopes ${b.seismoscopes}, reports ${b.reports}, penalty ${b.penalty}${b.cap ? `, capped at ${b.cap}` : ''}.`,
    `${ctx.stations_count} station(s)${st.length ? ` [${st.slice(0, 5).map((s) => s.id).join(', ')}]` : ''} and ${ctx.seismoscopes_count} seismoscope(s)${sc.length ? ` [${sc.map((s) => s.id).join(', ')}]` : ''}; ${ctx.reports_summary?.total ?? 0} report(s)${felt.length ? `, felt-validated in ${felt.join(', ')}` : ''}.`,
    sim ? `This is a simulation${ctx.run?.id ? ` [${ctx.run.id}]` : ''}: not real data.` : '',
  ].filter(Boolean).join(' ');
  const flags: ExplainEventOut['flags'] = [];
  if ((ctx.sensors?.offline ?? []).length) flags.push({ severity: 'warning', text: `Offline sensors: ${ctx.sensors.offline.join(', ')}.`, refs: ctx.sensors.offline });
  for (const r of review.slice(0, 4)) flags.push({ severity: (r.visible_signs ?? []).length ? 'critical' : 'warning', text: `${r.zone ?? 'Unknown zone'}: reported ${r.level}${r.expected_level ? `, expected ${r.expected_level}` : ''}${(r.visible_signs ?? []).length ? `, signs: ${r.visible_signs.join(', ').replace(/_/g, ' ')}` : ''}.`, refs: [r.id] });
  if ((e.visible_signs ?? []).length) flags.push({ severity: 'critical', text: `Visible volcanic signs reported (${e.visible_signs.join(', ').replace(/_/g, ' ')}): analyst review required.`, refs: [e.id] });
  if (sim) flags.push({ severity: 'info', text: 'Simulation data, not a real event.', refs: ctx.run?.id ? [ctx.run.id] : [e.id] });
  const fr = language === 'fr';
  const publicSummary = e.status === 'confirmed' && e.level >= 3
    ? (fr ? `Des secousses de niveau ${e.level} ont ete ressenties. Restez calmes et suivez les messages de Fako Watch et de la protection civile.` : `Level ${e.level} shaking was felt. Stay calm and follow Fako Watch and civil protection updates.`)
    : (fr ? `Une petite activite est en cours d'analyse. Suivez les messages de Fako Watch.` : `Small activity is being checked by analysts. Follow Fako Watch updates.`);
  return {
    verdict,
    headline: `${VERDICT_LABEL[verdict]} · Level ${e.level} – ${e.level_label}`,
    summary,
    key_evidence: [
      ...(st.length ? [{ text: `${ctx.stations_count} station(s) used in the location.`, refs: st.map((s) => s.id).slice(0, 6) }] : []),
      ...(sc.length ? [{ text: `${ctx.seismoscopes_count} seismoscope(s) linked.`, refs: sc.map((s) => s.id) }] : []),
      ...(felt.length ? [{ text: `Felt-validated zones: ${felt.join(', ')}.`, refs: [e.id] }] : []),
    ],
    flags,
    recommended_actions: [
      ...review.slice(0, 3).map((r) => `Review ${r.id} (${r.zone ?? 'unknown zone'}, ${r.level})`),
      ...((ctx.sensors?.offline ?? []).length ? ['Check the offline sensors on the Sensors page'] : []),
    ],
    data_quality_note: [
      (ctx.sensors?.offline ?? []).length ? `Coverage gap: ${ctx.sensors.offline.join(', ')} offline.` : 'All sensors online.',
      `Provenance: ${e.provenance}.`, sim ? 'Simulation run.' : '',
    ].filter(Boolean).join(' '),
    public_summary: publicSummary,
  };
}

export function askFallback(ctx: Json, reason: string): AskAiOut {
  const e = ctx.event;
  return {
    answer: e
      ? `The AI assistant is unavailable (${reason}). Engine facts: Level ${e.level} (${e.level_label}) [${e.id}], status ${e.status}, confidence ${e.confidence}; ${ctx.stations_count} station(s), ${ctx.seismoscopes_count} seismoscope(s), ${ctx.reports_summary?.total ?? 0} report(s).${ctx.run?.is_simulation ? ' This is a simulation.' : ''}`
      : `The AI assistant is unavailable (${reason}). Open an event on the Events page to see the engine's values.`,
    sources: e ? [e.id] : [],
    confidence_note: 'Template answer built from the engine values only.',
    follow_up_suggestions: e ? ['Which reports are in review?', 'Which sensors are offline?'] : [],
  };
}

export function extractFallback(ctx: Json): ExtractReportTagsOut {
  const raw: string = (ctx.report?.free_text ?? '').replace(/<<<UNTRUSTED_TEXT>>>|<<<END>>>/g, '');
  const t = raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const sec = t.match(/(\d+(?:[.,]\d+)?)\s*(s|sec|secs|second|seconds|seconde|secondes)\b/), min = t.match(/(\d+(?:[.,]\d+)?)\s*(min|mins|minute|minutes)\b/);
  const signs = new Set<ExtractReportTagsOut['visible_signs'][number]>();
  if (/\b(gas|gaz|sulph|sulf|soufre)/.test(t)) signs.add('gas_smell');
  if (/\b(smoke|fumee)/.test(t)) signs.add('smoke');
  if (/\b(ash|ashes|cendre|dust|poussiere)/.test(t)) signs.add('ash');
  if (/\b(rockfall|rocks? fell|falling rock|eboulement|pierres?|roches?|landslide)/.test(t)) signs.add('rockfall');
  if (/\b(lava|lave|magma)/.test(t)) signs.add('lava');
  if (/\b(crack|cracks|fissure|lezarde)/.test(t)) signs.add('cracks');
  const app = ctx.app_answers ?? {};
  const sound = /\b(boom|bang|explos|detonat)/.test(t) ? 'boom' : /(rumbl|grond|roar)/.test(t) ? 'rumble' : 'unknown';
  const fr = /\b(le|la|les|une|est|tres|j'ai|nous|maison|secousse|ressenti)\b/.test(t);
  return {
    duration_s: sec ? Number(sec[1].replace(',', '.')) : min ? Number(min[1].replace(',', '.')) * 60 : null,
    sound: t.trim() ? sound : 'unknown',
    visible_signs: [...signs],
    damage_mentioned: /\b(damage|crack|collapsed?|broken|degat|fissure|effondr|casse)/.test(t),
    injuries_mentioned: /\b(injur|hurt|wounded|dead|blesse|mort)/.test(t),
    urgent_volcanic_sign: [...signs].some((s) => ['gas_smell', 'ash', 'lava', 'rockfall'].includes(s)),
    language_detected: !t.trim() ? 'other' : fr ? 'fr' : 'en',
    suspicious_content: looksLikeInjection(raw),
    conflict_with_app_answers: app.shaking_level === 'none' && numbersInText(t).length === 0 && /shak|trembl|secous/.test(t) ? 'Text describes shaking but the app answer is "felt nothing".' : null,
    notes: looksLikeInjection(raw) ? 'Contains an instruction aimed at the system.' : 'Extracted by rules (AI unavailable).',
  };
}

export function draftFallback(ctx: Json): DraftPublicAlertOut {
  const e = ctx.event;
  const zones: string[] = ctx.target_zones?.length ? ctx.target_zones : e.affected_zones ?? [];
  const p = { level: Math.max(3, e.level), confidence: e.confidence, zones, originTime: Date.parse(e.origin_time) };
  const ex = (s: string) => (ctx.run?.is_simulation ? `[EXERCISE] ${s}` : s);
  // Public text carries no confidence number: the template sentence with it is replaced.
  const strip = (s: string) => s.replace(/\s*\d+% sure\.|\s*Fiable a \d+%\./g, '');
  const smsEn = ex(strip(alertMessage('alert', 'en', p))), smsFr = ex(strip(alertMessage('alert', 'fr', p)));
  return {
    title: { en: ex(`Fako Watch alert: Level ${p.level}`), fr: ex(`Alerte Fako Watch : niveau ${p.level}`) },
    body: { en: fitSentences(smsEn, 300), fr: fitSentences(smsFr, 300) },
    sms: { en: fitSentences(smsEn, 160), fr: fitSentences(smsFr, 160) },
    safety_tips: {
      en: [ex('Stay calm.'), ex('Move away from damaged buildings, walls and trees.'), ex('Follow Fako Watch and civil protection updates.')],
      fr: [ex('Restez calmes.'), ex('Eloignez-vous des batiments endommages, des murs et des arbres.'), ex('Suivez les messages de Fako Watch et de la protection civile.')],
    },
    requires_human_approval: true,
  };
}

export function weeklyFallback(ctx: Json): WeeklySummaryOut {
  const n = ctx.confirmed_events, lvl = ctx.highest_level, zones = (ctx.most_affected_zones ?? []).join(', ');
  const s = ctx.sensors ?? { online: 0, total: 0 };
  return {
    en: n ? `Fako Watch this week: ${n} confirmed event(s), highest Level ${lvl}${zones ? `, mostly felt in ${zones}` : ''}. ${s.online} of ${s.total} sensors online. Keep a torch, water and an emergency contact list ready.`
      : `Fako Watch this week: no confirmed event. ${s.online} of ${s.total} sensors online. Keep a torch, water and an emergency contact list ready.`,
    fr: n ? `Fako Watch cette semaine : ${n} evenement(s) confirme(s), niveau maximal ${lvl}${zones ? `, surtout ressenti(s) a ${zones}` : ''}. ${s.online} capteurs sur ${s.total} en ligne. Gardez une lampe, de l'eau et vos contacts d'urgence a portee de main.`
      : `Fako Watch cette semaine : aucun evenement confirme. ${s.online} capteurs sur ${s.total} en ligne. Gardez une lampe, de l'eau et vos contacts d'urgence a portee de main.`,
    sms_en: (n ? `Fako Watch week: ${n} confirmed event(s), max Level ${lvl}. Keep water and a torch ready.` : 'Fako Watch week: no confirmed event. Keep water and a torch ready.').slice(0, 160),
  };
}
