// AI-recommended danger alerts: the recommendation engine (deterministic, the LLM never decides) and the dispatch of
// a recommendation as a danger alert. EN/FR only.
//
// evaluateRecommendation(eventId) runs after each new AI analysis and after a simulation stop:
//   criteria from SQL recommendation_criteria() (≥ N analyses, latest engine confidence ≥ X %, agreement ≥ Y on
//   verdict + level over the last N, Level ≥ the rule's minimum, event confirmed by the engine);
//   when all are met → one pending alert_recommendations row per event (idempotent), with the conclusion and a
//   DRAFT_PUBLIC_ALERT draft; in 'automatic' mode, if the existing alert rules also match, it is sent right away
//   (still exercise-only for simulations).
// sendRecommendation() creates the alerts row (severity 'danger', expires_at, payload) and delivers it ONLINE
// (danger_alert_fanout): the active_alerts row (Supabase Realtime + the HTTPS check alerts-active) and, unless
// unticked, the Expo push (exercise → test devices only). SMS only when SMS_ALERTS_ENABLED=true, the person ticked
// it, and the alert is not an exercise (then through the existing send-alert SMS path).
// Wording: a confidence that the event is real and stable, never a probability of an eruption.
import { db, rpc } from './db.ts';
import { env, HttpError } from './http.ts';
import { alertMessage, decideAlerts, DEFAULT_RULE, levelName } from './alerts.ts';
import { runTask } from './ai/index.ts';
import { loadEventContext } from './ai/context-loader.ts';
import type { DraftPublicAlertOut } from './ai/schemas.ts';
import { smsAlertsEnabled } from './smsadapter.ts';

export type Lang = 'en' | 'fr';
/** inapp: the app's danger screen through Realtime + the HTTPS check (always on) · push: Expo push · sms: off by default. */
export type Channel = 'inapp' | 'push' | 'sms';
export interface DraftMessage {
  title: Record<Lang, string>; body: Record<Lang, string>; sms: Record<Lang, string>; safety_tips: Record<Lang, string[]>;
}
export interface Actor { id: string; email?: string | null; role: string }
export interface SendInput {
  recommendationId: string; messages?: Partial<DraftMessage>; zones?: string[]; channels?: string[]; confirm?: string;
}

/** Pure: the channels of a send. In-app is always on; 'danger' (older clients) means push. Default: in-app + push. */
export function normalizeChannels(input?: readonly string[] | null): Channel[] {
  const set = new Set<Channel>(['inapp']);
  for (const c of input?.length ? input : ['inapp', 'push']) {
    if (c === 'push' || c === 'danger') set.add('push');
    else if (c === 'sms') set.add('sms');
  }
  return (['inapp', 'push', 'sms'] as const).filter((c) => set.has(c));
}

/** Pure: SMS for an outgoing alert needs SMS_ALERTS_ENABLED=true and is never used for an exercise. */
export function checkChannels(p: { channels: readonly Channel[]; exercise: boolean; smsEnabled: boolean }): { status: number; code: string; message: string } | null {
  if (!p.channels.includes('sms')) return null;
  if (p.exercise) return { status: 400, code: 'sms_not_for_exercise', message: 'Exercises are never sent by SMS. Untick SMS.' };
  if (!p.smsEnabled) return { status: 403, code: 'sms_alerts_disabled', message: 'SMS alerts are off (SMS_ALERTS_ENABLED is not true). Untick SMS.' };
  return null;
}

const EXPIRES_MS = 2 * 3600_000;
const EXERCISE = { en: '[EXERCISE] ', fr: '[EXERCICE] ' } as const;
const prefix = (s: string, lang: Lang, exercise: boolean) => (!exercise || /^\[EXERCI[SC]E\]/.test(s) ? s : EXERCISE[lang] + s);

/** Pure: may this send go out? Returns an HttpError-like code, or null. Exported for the tests. */
export function checkSendAllowed(p: {
  status: string; system: boolean; analystConfirmed: boolean; exercise: boolean; alertsLive: boolean; confirm?: string;
}): { status: number; code: string; message: string } | null {
  if (p.status !== 'pending') return { status: 409, code: 'not_pending', message: 'This recommendation is not pending any more.' };
  if (!p.system && !p.analystConfirmed) return { status: 409, code: 'event_not_confirmed', message: 'Confirm the event first (Events page or the Confirm event shortcut).' };
  if (!p.exercise) {
    if (!p.alertsLive) return { status: 403, code: 'alerts_not_live', message: 'Real alerts need ALERTS_LIVE=true on the server.' };
    if (!p.system && p.confirm !== 'SEND') return { status: 400, code: 'type_send', message: 'Type SEND to confirm a real alert.' };
  }
  return null;
}

/** Pure: the push data the app receives (and the fallback poll returns). Exported for the tests. */
export function buildDangerPayload(p: {
  alertId: string; level: number; exercise: boolean; eventId: string | null; expiresAt: string; messages: DraftMessage;
}) {
  const ex = p.exercise;
  return {
    type: 'danger_alert', alert_id: p.alertId, level: p.level, is_exercise: ex,
    title: { en: prefix(p.messages.title.en, 'en', ex), fr: prefix(p.messages.title.fr, 'fr', ex) },
    body: { en: prefix(p.messages.body.en, 'en', ex), fr: prefix(p.messages.body.fr, 'fr', ex) },
    safety_tips: { en: p.messages.safety_tips.en.slice(0, 5), fr: p.messages.safety_tips.fr.slice(0, 5) },
    expires_at: p.expiresAt, event_id: p.eventId,
  };
}

/** Template draft from the engine values, when the AI draft is unavailable. */
export function templateDraft(level: number, zones: string[], exercise: boolean): DraftMessage {
  const where = zones.length ? zones.join(', ') : 'Fako';
  const draft: DraftMessage = {
    title: { en: `Danger: Level ${level} shaking`, fr: `Danger : secousses de niveau ${level}` },
    body: {
      en: `Level ${level} of 5 (${levelName(level, 'en')}) shaking confirmed in ${where}. Go to an open place, away from walls and trees. Wait for the next message.`,
      fr: `Secousses de niveau ${level} sur 5 (${levelName(level, 'fr')}) confirmées à ${where}. Rejoignez un espace dégagé, loin des murs et des arbres. Attendez le prochain message.`,
    },
    sms: {
      en: `FAKO ALERT L${level}/5 ${where}: go to an open place, away from walls. Wait for the next message.`.slice(0, 160),
      fr: `ALERTE FAKO N${level}/5 ${where}: rejoignez un espace degage, loin des murs. Attendez le prochain message.`.slice(0, 160),
    },
    safety_tips: {
      en: ['Go outside to an open place, away from walls, trees and power lines.', 'Do not use lifts.', 'Keep your phone on for the next message.'],
      fr: ['Sortez vers un espace dégagé, loin des murs, des arbres et des lignes électriques.', 'N’utilisez pas les ascenseurs.', 'Gardez votre téléphone allumé pour le prochain message.'],
    },
  };
  if (exercise) for (const l of ['en', 'fr'] as const) { draft.title[l] = prefix(draft.title[l], l, true); draft.sms[l] = prefix(draft.sms[l], l, true).slice(0, 160); }
  return draft;
}

async function makeDraft(eventId: string, zoneNames: string[], level: number, exercise: boolean): Promise<{ draft: DraftMessage; source: string }> {
  try {
    const ctx = await loadEventContext(eventId, { targetZones: zoneNames.length ? zoneNames : undefined });
    if (ctx) {
      const r = await runTask<DraftPublicAlertOut>('DRAFT_PUBLIC_ALERT', { context: ctx, audience: 'public', timeoutMs: 8000 });
      const o = r.output;
      return { draft: { title: o.title, body: o.body, sms: o.sms, safety_tips: o.safety_tips }, source: r.source };
    }
  } catch (e) { console.error('recommendation draft', e); }
  return { draft: templateDraft(level, zoneNames, exercise), source: 'template:engine' };
}

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export async function evaluateRecommendation(eventId: string, reason = 'analysis'): Promise<Row> {
  const c = await rpc<Row | null>('recommendation_criteria', { p_event: eventId });
  if (!c) return { ready: false, reason: 'no_event' };
  const { data: existing } = await db().from('alert_recommendations').select('*').eq('event_id', eventId).maybeSingle();
  if (!c.ready) {
    // Keep a pending card's numbers current; never withdraw it automatically (a person decides).
    if (existing?.status === 'pending') await db().from('alert_recommendations').update({ criteria_snapshot: c, updated_at: new Date().toISOString() }).eq('id', existing.id);
    return { ready: false, criteria: c };
  }
  if (existing && existing.status !== 'pending') return { ready: true, recommendationId: existing.id, status: existing.status };

  const { data: ev } = await db().from('events').select('id, code, level, confidence, status, classification, lat, lon, radius_km, affected_zones, station_count, seismoscope_count, linked_report_count, ai_summary, ai_flags, run_id, origin_time, analyst_override, provenance')
    .eq('id', eventId).single();
  const { data: zoneRows } = await db().from('zones').select('id, name');
  const zoneIds: string[] = ev.affected_zones ?? [];
  const zoneNames = zoneIds.map((id) => zoneRows?.find((z) => z.id === id)?.name ?? id);
  const exercise = !!ev.run_id;
  const conclusion = {
    verdict: c.latestVerdict, level: ev.level, levelName: levelName(ev.level, 'en'), confidence: ev.confidence, status: ev.status,
    classification: ev.classification, epicenter: ev.lat == null ? null : { lat: ev.lat, lon: ev.lon }, radiusKm: ev.radius_km,
    zones: zoneIds, zoneNames, originTime: ev.origin_time,
    sources: { stations: ev.station_count, seismoscopes: ev.seismoscope_count, reports: ev.linked_report_count },
    aiSummary: ev.ai_summary, flags: ev.ai_flags ?? [], analyses: c.analyses, agreement: c.agreement, trend: c.trend,
  };
  const needDraft = !existing || existing.conclusion?.level !== ev.level || !existing.draft;
  const drafted = needDraft ? await makeDraft(eventId, zoneNames, ev.level, exercise) : null;
  const row = {
    event_id: eventId, run_id: ev.run_id, is_exercise: exercise, status: 'pending', mode: c.mode,
    criteria_snapshot: c, conclusion, analyst_confirmed: !!(ev.analyst_override && ev.status === 'confirmed'), updated_at: new Date().toISOString(),
    ...(drafted ? { draft: { ...drafted.draft, source: drafted.source } } : {}),
  };
  const { data: rec, error } = await db().from('alert_recommendations').upsert(row, { onConflict: 'event_id' }).select('*').single();
  if (error) throw new Error(`alert_recommendations upsert: ${error.message}`);
  if (!existing) {
    await rpc('audit', { p_action: 'recommendation_created', p_target_type: 'alert_recommendation', p_target: rec.id,
      p_details: { eventId, eventCode: ev.code, reason, criteria: { analyses: c.analyses, confidence: c.latestConfidence, agreement: c.agreement }, exercise } }).catch(() => undefined);
    if (ev.run_id) {
      await rpc('sim_step', { p_run: ev.run_id, p_key: 'recommendation_ready', p_state: 'ok',
        p_label: `Alert recommendation ready: ${c.analyses} analyses, ${c.latestConfidence}% (engine), agreement ${Math.round(c.agreement * 100)}% · Alerts page`,
        p_detail: { recommendationId: rec.id, eventId } }).catch(() => undefined);
    }
  }

  // Automatic mode: send when the existing alert rules also match (exercise-only for simulations).
  if (c.mode === 'automatic' && rec.status === 'pending') {
    const rule = await activeAlertRule();
    const support = await db().from('events').select('source_support, predicted_max_mmi').eq('id', eventId).single();
    const s = support.data?.source_support ?? {};
    const actions = decideAlerts({
      id: ev.id, level: ev.level, confidence: ev.confidence, status: ev.status, classification: ev.classification ?? '',
      instrumental: !!s.instrumental, ground: !!s.ground,
      sourceTypes: (s.stations > 0 ? 1 : 0) + (s.seismoscopes > 0 ? 1 : 0) + (s.feltZones > 0 || s.trustedObserver ? 1 : 0),
      predictedMaxMmi: support.data?.predicted_max_mmi ?? null, affectedZones: zoneIds, previous: [], now: Date.now(),
    }, rule);
    if (actions.some((a) => a.type === 'alert' || a.type === 'pending_approval')) {
      const sent = await sendRecommendation({ recommendationId: rec.id }, null).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
      return { ready: true, recommendationId: rec.id, automatic: sent };
    }
  }
  return { ready: true, recommendationId: rec.id, status: rec.status };
}

async function activeAlertRule() {
  const { data } = await db().from('alert_rules').select('*').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (!data) return DEFAULT_RULE;
  return { minConfidence: data.min_confidence, minLevel: data.min_level, minSources: data.min_sources, duplicateWindowS: data.duplicate_window_s,
    swarmFactor: data.swarm_factor, autoMaxLevel: data.auto_max_level, pageMmi: data.page_mmi };
}

/** actor null = automatic mode (the system). */
export async function sendRecommendation(input: SendInput, actor: Actor | null): Promise<Row> {
  // One query for the recommendation and its event (the send path is latency-critical: "Send alert" → alarm).
  const { data: rec } = await db().from('alert_recommendations')
    .select('*, event:events(id, code, level, confidence, status, analyst_override, run_id, affected_zones, origin_time)')
    .eq('id', input.recommendationId).maybeSingle();
  if (!rec || !rec.event) throw new HttpError(404, 'not_found', undefined, 'No such recommendation.');
  const ev = rec.event as Row;
  const exercise = !!(rec.is_exercise || ev.run_id);
  const refusal = checkSendAllowed({
    status: rec.status, system: actor === null, analystConfirmed: !!(ev.analyst_override && ev.status === 'confirmed'),
    exercise, alertsLive: env('ALERTS_LIVE', 'false') === 'true', confirm: input.confirm,
  });
  if (refusal) throw new HttpError(refusal.status, refusal.code, undefined, refusal.message);
  // Automatic sends never go out for a run being stopped (the database would create that alert cancelled anyway):
  // the recommendation stays pending for a person.
  if (actor === null && ev.run_id) {
    const { data: run } = await db().from('simulation_runs').select('status').eq('id', ev.run_id).maybeSingle();
    if (run && ['stopping', 'stopped'].includes(run.status)) return { skipped: 'run_stopped', recommendationId: rec.id };
  }

  const draft: DraftMessage = { ...(rec.draft ?? templateDraft(ev.level, [], exercise)) };
  const m = input.messages ?? {};
  const messages: DraftMessage = {
    title: { ...draft.title, ...(m.title ?? {}) }, body: { ...draft.body, ...(m.body ?? {}) }, sms: { ...draft.sms, ...(m.sms ?? {}) },
    safety_tips: { ...draft.safety_tips, ...(m.safety_tips ?? {}) },
  };
  const zones = (input.zones?.length ? input.zones : ev.affected_zones ?? []).filter((z: string) => typeof z === 'string' && z.length <= 40);
  if (!zones.length) throw new HttpError(400, 'validation_failed', [{ field: 'zones', message: 'at least one zone' }]);
  // Automatic mode never uses SMS; a person may tick it only when SMS_ALERTS_ENABLED=true (never for an exercise).
  const channels = normalizeChannels(actor ? input.channels : ['inapp', 'push']);
  const chRefusal = checkChannels({ channels, exercise, smsEnabled: smsAlertsEnabled() });
  if (chRefusal) throw new HttpError(chRefusal.status, chRefusal.code, undefined, chRefusal.message);

  const sent = await createDangerAlert({ ev, exercise, level: ev.level, zones, channels, messages, actor, recommendationId: rec.id });
  // Delivered already (the fan-out committed); the bookkeeping runs in parallel.
  const now = new Date().toISOString();
  await Promise.all([
    db().from('alert_recommendations').update({ status: 'sent', alert_id: sent.alertId, decided_by: actor?.id ?? null, decided_at: now, updated_at: now }).eq('id', rec.id),
    rpc('audit', { p_action: 'recommendation_sent', p_target_type: 'alert', p_target: sent.alertId, p_actor: actor?.id ?? null,
      p_details: { recommendationId: rec.id, eventId: ev.id, eventCode: ev.code, exercise, zones, channels, mode: actor ? 'ai_recommended' : 'automatic', devices: sent.push.devices } }).catch(() => undefined),
    logSent(ev, exercise, actor, sent),
  ]);
  return { ...sent, recommendationId: rec.id };
}

interface CreateDanger {
  ev: Row; exercise: boolean; level: number; zones: string[]; channels: Channel[]; messages: DraftMessage; actor: Actor | null;
  recommendationId: string | null;
}

/**
 * The alerts row (severity 'danger', expires in 2 h) and its online delivery: active_alerts (Realtime + HTTPS check)
 * and the Expo push when ticked. status 'queued' only when SMS was allowed and ticked: the alerts trigger then runs
 * send-alert's SMS path for it.
 */
async function createDangerAlert(c: CreateDanger) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EXPIRES_MS).toISOString();
  const sms = c.channels.includes('sms');
  // The id is chosen here so the payload is built before the insert: insert + fan-out = two database calls.
  const alertId = crypto.randomUUID();
  const payload = buildDangerPayload({ alertId, level: c.level, exercise: c.exercise, eventId: c.ev.id, expiresAt, messages: c.messages });
  const { error } = await db().from('alerts').insert({
    id: alertId, event_id: c.ev.id, kind: 'alert', level: c.level, confidence: c.ev.confidence, zones: c.zones,
    channels: c.channels, messages: { en: c.messages.sms.en, fr: c.messages.sms.fr }, message: c.messages.sms.en,
    status: sms ? 'queued' : 'sent', sent_at: sms ? null : now.toISOString(), severity: 'danger', auto: c.actor === null,
    sent_by: c.actor?.id ?? null, approved_by: c.actor?.id ?? null, approved_at: c.actor ? now.toISOString() : null,
    expires_at: expiresAt, recommendation_id: c.recommendationId, provenance: c.exercise ? 'simulator' : 'device', payload,
  });
  if (error) throw new Error(`alerts insert: ${error.message}`);
  // checkSendAllowed already refused a real alert without ALERTS_LIVE, so a real one here goes to its zones.
  const push = await rpc<{ users: number; devices: number }>('danger_alert_fanout', { p_alert_id: alertId, p_payload: payload, p_push: c.channels.includes('push'), p_test_only: false });
  return { alertId, exercise: c.exercise, zones: c.zones, channels: c.channels, push, sms, expiresAt, sentAt: now.toISOString() };
}

async function logSent(ev: Row, exercise: boolean, actor: Actor | null, sent: { alertId: string; channels: Channel[]; push: { devices: number } }) {
  if (!ev.run_id) return;
  const how = [sent.channels.includes('push') ? `push to ${sent.push.devices} test phone(s)` : null, 'in-app (Realtime + HTTPS check)'].filter(Boolean).join(' + ');
  await rpc('sim_step', { p_run: ev.run_id, p_key: 'danger_alert_sent', p_state: 'ok',
    p_label: `${exercise ? '[EXERCISE] ' : ''}Danger alert Level ${ev.level} sent online${actor ? ` by ${actor.email ?? actor.role}` : ' automatically'}: ${how}; no SMS`,
    p_detail: { alertId: sent.alertId, devices: sent.push.devices, channels: sent.channels } }).catch(() => undefined);
}

export interface ComposeInput { eventId: string; level: number; zones: string[]; text: Record<Lang, string>; channels?: string[]; confirm?: string }

/**
 * Alerts page composer: the analyst's own EN/FR text, sent online like a recommendation (same guard: an
 * analyst-confirmed event; a real alert also needs ALERTS_LIVE=true and typing SEND; a critical level needs an admin).
 */
export async function sendComposed(input: ComposeInput, actor: Actor): Promise<Row> {
  const [{ data: ev }, { data: rule }, { data: zoneRows }] = await Promise.all([
    db().from('events').select('id, code, level, confidence, status, analyst_override, run_id, affected_zones, origin_time').eq('id', input.eventId).maybeSingle(),
    db().from('alert_rules').select('critical_level, critical_confidence').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle(),
    db().from('zones').select('id, name'),
  ]);
  if (!ev) throw new HttpError(404, 'not_found', undefined, 'No such event.');
  const exercise = !!ev.run_id;
  const refusal = checkSendAllowed({ status: 'pending', system: false, analystConfirmed: !!(ev.analyst_override && ev.status === 'confirmed'),
    exercise, alertsLive: env('ALERTS_LIVE', 'false') === 'true', confirm: input.confirm });
  if (refusal) throw new HttpError(refusal.status, refusal.code, undefined, refusal.message);
  if (input.level >= (rule?.critical_level ?? 5) && ev.confidence >= (rule?.critical_confidence ?? 90) && actor.role !== 'admin') {
    throw new HttpError(403, 'admin_required', undefined, 'A critical alert can only be sent by an administrator.');
  }
  const channels = normalizeChannels(input.channels);
  const chRefusal = checkChannels({ channels, exercise, smsEnabled: smsAlertsEnabled() });
  if (chRefusal) throw new HttpError(chRefusal.status, chRefusal.code, undefined, chRefusal.message);
  const zoneNames = input.zones.map((id) => zoneRows?.find((z) => z.id === id)?.name ?? id);
  const t = templateDraft(input.level, zoneNames, exercise);
  const messages: DraftMessage = { title: t.title, body: { en: input.text.en, fr: input.text.fr }, sms: { en: input.text.en, fr: input.text.fr }, safety_tips: t.safety_tips };
  const sent = await createDangerAlert({ ev, exercise, level: input.level, zones: input.zones, channels, messages, actor, recommendationId: null });
  await Promise.all([
    rpc('audit', { p_action: 'alert_composed_sent', p_target_type: 'alert', p_target: sent.alertId, p_actor: actor.id,
      p_details: { eventId: ev.id, eventCode: ev.code, exercise, level: input.level, zones: input.zones, channels, devices: sent.push.devices } }).catch(() => undefined),
    logSent({ ...ev, level: input.level }, exercise, actor, sent),
  ]);
  return sent;
}

/**
 * Alerts page "Demo alert" (always available): a DEMO danger alert, labelled [EXERCISE] / [EXERCICE] with the app's
 * EXERCISE banner, sent ONLINE to every signed-in app user (zones {all}: Realtime + HTTPS check + push to every
 * registered phone). Never SMS. No event needed. Admin or analyst; audited.
 */
export async function sendDemoBroadcast(level: number, actor: Actor): Promise<Row> {
  const t = templateDraft(level, ['Fako'], true);
  const name = { en: levelName(level, 'en'), fr: levelName(level, 'fr') };
  const messages: DraftMessage = {
    title: { en: `[EXERCISE] DEMO danger alert: Level ${level} shaking`, fr: `[EXERCICE] Alerte de démonstration : secousses de niveau ${level}` },
    body: {
      en: `DEMO, not a real alert. Level ${level} of 5 (${name.en}) shaking in Fako. Go to an open place, away from walls and trees. Wait for the next message.`,
      fr: `DÉMONSTRATION, pas une vraie alerte. Secousses de niveau ${level} sur 5 (${name.fr}) dans le Fako. Rejoignez un espace dégagé, loin des murs et des arbres. Attendez le prochain message.`,
    },
    sms: t.sms, safety_tips: t.safety_tips,
  };
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EXPIRES_MS).toISOString();
  const alertId = crypto.randomUUID();
  const payload = buildDangerPayload({ alertId, level, exercise: true, eventId: null, expiresAt, messages });
  const { error } = await db().from('alerts').insert({
    id: alertId, event_id: null, kind: 'alert', level, confidence: 100, zones: ['all'], channels: ['inapp', 'push'],
    messages: { en: messages.sms.en, fr: messages.sms.fr }, message: messages.sms.en, status: 'sent', sent_at: now.toISOString(),
    severity: 'danger', demo: true, exercise: false, auto: false, sent_by: actor.id, approved_by: actor.id, approved_at: now.toISOString(),
    expires_at: expiresAt, provenance: 'simulator', payload,
  });
  if (error) throw new Error(`alerts insert: ${error.message}`);
  const push = await rpc<{ users: number; devices: number }>('danger_alert_fanout', { p_alert_id: alertId, p_payload: payload, p_push: true, p_test_only: false });
  await rpc('audit', { p_action: 'demo_broadcast_sent', p_target_type: 'alert', p_target: alertId, p_actor: actor.id,
    p_details: { level, zones: ['all'], devices: push.devices, channels: ['inapp', 'push'] } }).catch(() => undefined);
  return { alertId, demo: true, level, zones: ['all'], channels: ['inapp', 'push'], push, sms: false, expiresAt, sentAt: now.toISOString() };
}

/**
 * Online delivery of an alert made by the rules (automatic mode) or approved from "Waiting for approval": same
 * danger payload (title and tips from the template, the alert's message as the body), active_alerts + push.
 */
// deno-lint-ignore no-explicit-any
export async function deliverAlertOnline(a: any, text: Record<Lang, string>, zoneNames: string[]): Promise<{ users: number; devices: number }> {
  const exercise = !!a.exercise;
  const t = templateDraft(a.level ?? 3, zoneNames, exercise);
  const messages: DraftMessage = { title: t.title, body: { en: text.en, fr: text.fr }, sms: { en: text.en, fr: text.fr }, safety_tips: t.safety_tips };
  const expiresAt = new Date(Date.now() + EXPIRES_MS).toISOString();
  const payload = buildDangerPayload({ alertId: a.id, level: a.level ?? 3, exercise, eventId: a.event_id ?? null, expiresAt, messages });
  await db().from('alerts').update({ payload, expires_at: expiresAt }).eq('id', a.id);
  // A real rules alert while ALERTS_LIVE is off reaches test accounts only (the SMS adapter's rule, now online).
  const testOnly = !exercise && env('ALERTS_LIVE', 'false') !== 'true';
  return await rpc<{ users: number; devices: number }>('danger_alert_fanout', { p_alert_id: a.id, p_payload: payload, p_push: true, p_test_only: testOnly });
}

/** The public alert text for a rules alert (same as send-alert's SMS templates). */
export function ruleAlertText(level: number, confidence: number, zoneNames: string[], originTime: number): Record<Lang, string> {
  const p = { level, confidence, zones: zoneNames, originTime };
  return { en: alertMessage('alert', 'en', p), fr: alertMessage('alert', 'fr', p) };
}

/** "All clear": cancels a danger alert and stops alarms still ringing. */
export async function cancelDangerAlert(alertId: string, actor: Actor, reason?: string): Promise<Row> {
  const r = await rpc<Row>('danger_alert_cancel_fanout', { p_alert_id: alertId, p_by: actor.id });
  await rpc('audit', { p_action: 'alert_cancelled', p_target_type: 'alert', p_target: alertId, p_actor: actor.id, p_details: { reason: reason ?? null, devices: r.devices } }).catch(() => undefined);
  return r;
}
