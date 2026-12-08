// fusion-run pipeline: load window → runFusion (pure) → apply atomically → evaluate alerts → explain.
import { db, rpc } from './db.ts';
import { FusionInput, runFusion } from './fusion.ts';
import { AlertRule, alertMessage, decideAlerts, DEFAULT_RULE } from './alerts.ts';
import { runTask } from './ai/index.ts';
import { loadEventContext } from './ai/context-loader.ts';
import type { ExplainEventOut } from './ai/schemas.ts';
import { hashString } from './geo.ts';
import { evaluateRecommendation } from './recommend.ts';

/** At most one AI analysis every 5 s per event (mission rule); a newer update waits for the gap instead of being lost. */
export const ANALYSIS_MIN_GAP_MS = 5000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

export async function runFusionWindow(fromIso: string, toIso: string, reason: string) {
  const started = Date.now();
  const locked = await rpc<boolean>('fusion_acquire_lock', { p_seconds: 90 });
  if (!locked) return { skipped: 'busy', reason };
  let summary: Record<string, unknown> = { reason, from: fromIso, to: toIso };
  try {
    const input = await rpc<Omit<FusionInput, 'now'> & { settings: FusionInput['settings'] | null }>('get_fusion_input', { p_region: 'fako', p_from: fromIso, p_to: toIso });
    const out = runFusion({ ...input, settings: input.settings ?? {}, now: Date.now() });
    const applied = await rpc<{ eventIds: Record<string, string>; changed: string[] }>('apply_fusion_result', {
      p_region: 'fako',
      p_result: { events: out.events, reportUpdates: out.reportUpdates, noisePickIds: out.noisePickIds, orphanEventIds: out.orphanEventIds },
    });
    // Simulation runs: an event made from a run's data carries the run_id (alerts on it become exercises).
    const eventIds = Object.values(applied.eventIds ?? {});
    if (eventIds.length) await rpc('tag_event_runs', { p_ids: eventIds }).catch((e) => console.error('tag_event_runs', e));
    const followUps: Record<string, unknown>[] = [];
    for (const id of applied.changed) {
      const alerts = await evaluateAlertsFor(id);
      const ai = await explainIfNeeded(id);
      followUps.push({ id, alerts, ai });
    }
    summary = { ...summary, events: out.events.length, changed: applied.changed.length, reports: out.reportUpdates.length,
      noise: out.noisePickIds.length, followUps, ms: Date.now() - started };
    return summary;
  } catch (e) {
    summary = { ...summary, error: e instanceof Error ? e.message : String(e) };
    throw e;
  } finally {
    await rpc('fusion_release_lock', { p_result: summary });
  }
}

export async function activeRule(): Promise<AlertRule> {
  const { data } = await db().from('alert_rules').select('*').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (!data) return DEFAULT_RULE;
  return { minConfidence: data.min_confidence, minLevel: data.min_level, minSources: data.min_sources, duplicateWindowS: data.duplicate_window_s,
    swarmFactor: data.swarm_factor, autoMaxLevel: data.auto_max_level, pageMmi: data.page_mmi };
}

const NOTIFY_FAMILY: Record<string, string> = {
  crowd_only_review: 'notify:crowd', instrument_only_page: 'notify:page', analyst_page: 'notify:page', approval_needed: 'notify:approval',
};

/** evaluate-alerts: applies the active alert rule to one event. */
export async function evaluateAlertsFor(eventId: string) {
  const { data: ev } = await db().from('events').select('*').eq('id', eventId).maybeSingle();
  if (!ev) return [];
  const rule = await activeRule();
  const [{ data: prevAlerts }, { data: prevNotes }, { data: zones }] = await Promise.all([
    db().from('alerts').select('kind, level, created_at, status').eq('event_id', eventId),
    db().from('notifications').select('kind, created_at').eq('event_id', eventId),
    db().from('zones').select('id, name'),
  ]);
  const support = ev.source_support ?? {};
  const sourceTypes = (support.stations > 0 ? 1 : 0) + (support.seismoscopes > 0 ? 1 : 0) + (support.feltZones > 0 || support.trustedObserver ? 1 : 0);
  const previous = [
    ...(prevAlerts ?? []).map((a) => ({ kind: a.kind, level: a.level ?? 0, createdAt: Date.parse(a.created_at), status: a.status })),
    ...(prevNotes ?? []).map((n) => ({ kind: NOTIFY_FAMILY[n.kind] ?? n.kind, level: 0, createdAt: Date.parse(n.created_at), status: 'sent' })),
  ];
  const actions = decideAlerts({
    id: ev.id, level: ev.level, confidence: ev.confidence, status: ev.status, classification: ev.classification ?? '',
    instrumental: !!support.instrumental, ground: !!support.ground, sourceTypes, predictedMaxMmi: ev.predicted_max_mmi,
    affectedZones: ev.affected_zones ?? [], previous, now: Date.now(),
  }, rule);

  const names = (ids: string[]) => ids.map((id) => zones?.find((z) => z.id === id)?.name ?? id);
  const done: string[] = [];
  // 'ai_recommended' mode (default): the rules no longer send public or responder alerts on their own; the
  // recommendation engine (recommend.ts) proposes a danger alert and a person sends it. Staff notifications stay.
  const { data: modeRow } = await db().from('alert_rules').select('mode').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  const humanApproval = (modeRow?.mode ?? 'ai_recommended') === 'ai_recommended';
  for (const a of actions) {
    if (humanApproval && a.type !== 'notify') { done.push(`${a.type}:held_for_recommendation`); continue; }
    if (a.type === 'notify') {
      await db().from('notifications').insert({
        kind: a.kind, severity: a.kind === 'approval_needed' || a.kind === 'instrument_only_page' ? 'critical' : 'warning',
        title: { crowd_only_review: 'Crowd-only cluster to review', instrument_only_page: 'Instrument-only event: decide whether to alert',
          analyst_page: 'Strong event below the approval threshold', approval_needed: 'Alert waiting for approval' }[a.kind],
        body: `${ev.code}: ${a.text}`, event_id: ev.id, dedupe_key: `${a.kind}:${ev.id}:${ev.level}`, provenance: ev.provenance === 'simulator' ? 'simulator' : 'device',
      }).select('id').maybeSingle();
      done.push(a.kind);
      continue;
    }
    const kind = a.type === 'responder_pending' ? 'responder_pending' : 'alert';
    const p = { level: a.level, confidence: ev.confidence, zones: names(a.zones), originTime: Date.parse(ev.origin_time) };
    const messages = { en: alertMessage(kind, 'en', p), fr: alertMessage(kind, 'fr', p) };
    await db().from('alerts').insert({
      event_id: ev.id, kind, level: a.level, confidence: ev.confidence, zones: a.zones,
      channels: kind === 'alert' ? ['sms', 'app'] : ['sms'], messages, message: messages.en,
      status: a.type === 'pending_approval' ? 'pending_approval' : 'queued', auto: a.type !== 'pending_approval',
      provenance: ev.provenance === 'simulator' ? 'simulator' : 'device',
    });
    done.push(a.type);
  }
  return done;
}

/**
 * explain-event (EXPLAIN_EVENT), only when the numbers the explanation depends on have changed.
 * Context from the database (ai/context-loader.ts); the answer is checked against the engine's numbers and
 * replaced by a template when it differs. ai_flags keeps plain strings for older clients; ai_analysis holds all.
 */
export async function explainIfNeeded(eventId: string, force = false, language: 'en' | 'fr' = 'en', opts: { trigger?: string; final?: boolean } = {}) {
  const ev = await rpc<Record<string, any>>('event_json', { p_id: eventId, p_full: true });
  if (!ev || ev.status === 'noise') return 'skipped';
  const inputHash = hashString(JSON.stringify([ev.level, ev.confidence, ev.status, ev.classification, ev.stationCount, ev.seismoscopeCount,
    ev.linkedReportCount, ev.provisional, ev.visibleSigns, ev.confidenceBreakdown, ev.uncertaintyRadiusKm, language])).toString(36);
  const { data: row } = await db().from('events').select('ai_input_hash, run_id').eq('id', eventId).maybeSingle();
  if (!force && row?.ai_input_hash === inputHash) return 'unchanged';
  if (!opts.final) {
    const { data: last } = await db().from('ai_analyses').select('created_at').eq('event_id', eventId).order('seq', { ascending: false }).limit(1).maybeSingle();
    if (last) await sleep(ANALYSIS_MIN_GAP_MS - (Date.now() - Date.parse(last.created_at)));
    // After a Stop, the only fusion-triggered analysis of the run is the final one (simulation-stop); a person's
    // "Update AI analysis" still refreshes the event (the database stores no extra analysis row for a stopped run).
    if (row?.run_id && opts.trigger !== 'manual') {
      const { data: run } = await db().from('simulation_runs').select('status').eq('id', row.run_id).maybeSingle();
      if (run && (run.status === 'stopping' || run.status === 'stopped')) return 'run_stopped';
    }
  }
  const ctx = await loadEventContext(eventId);
  if (!ctx) return 'skipped';
  // Runs in the background after fusion: the event context is large, so it gets a longer budget per attempt.
  const t0 = Date.now();
  const r = await runTask<ExplainEventOut>('EXPLAIN_EVENT', { context: ctx, language, audience: 'analyst', timeoutMs: 10000 });
  await db().from('events').update({
    ai_summary: r.output.summary, ai_flags: r.output.flags.map((f) => f.text), ai_source: r.source, ai_input_hash: inputHash, ai_updated_at: new Date().toISOString(),
    ai_analysis: { ...r.output, source: r.source, rejected: r.rejected, adjusted: r.adjusted, language },
  }).eq('id', eventId);
  // One row per analysis: the engine's values are snapshotted by the database, never taken from the AI. A rejected
  // or timed-out answer is stored as the template it was replaced with, flagged (source "template:…").
  await rpc('record_ai_analysis', {
    p_event: eventId, p_verdict: r.output.verdict, p_summary: r.output.summary, p_flags: r.output.flags, p_source: r.source,
    p_rejected: r.rejected, p_latency_ms: Date.now() - t0, p_input_hash: inputHash, p_trigger: opts.trigger ?? (force ? 'manual' : 'fusion'),
  }).catch((e) => console.error('record_ai_analysis', e));
  await evaluateRecommendation(eventId, opts.final ? 'final_analysis' : 'analysis').catch((e) => console.error('evaluateRecommendation', e));
  return r.source;
}
