// Builds the <context> JSON sent to the model. Pure functions (the DB loading is in context-loader.ts).
// - Personal data is never included: no phone numbers, no names, no GPS of reporters (zone only).
// - Free text is wrapped in <<<UNTRUSTED_TEXT>>>…<<<END>>> and stripped of the markers themselves.
// - Numbers are pre-rounded here so the model can quote them exactly (validate.ts rejects any other number).
// - At most 30 reports in detail, plus a summary of all of them.

import { mmiToShakingIndex, SHAKING_BY_INDEX } from '../intensity.ts';

// deno-lint-ignore no-explicit-any
export type Json = any;

export const LEVEL_LABEL = ['', 'Calm', 'Small activity', 'Noticeable', 'Strong', 'Dangerous'];
export const MAX_REPORTS_DETAIL = 30;

export function reportRef(uuid: string): string {
  return 'R-' + uuid.replace(/-/g, '').slice(0, 6).toUpperCase();
}

const r1 = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
const r2 = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x * 100) / 100);
const r3 = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x * 1000) / 1000);
const PHONE = /(\+?\d[\d\s().-]{7,}\d)/g;

/** Untrusted user text: markers removed, phone-like sequences masked, length capped, then wrapped. */
export function wrapUntrusted(text: string | null | undefined, max = 500): string | null {
  if (!text || !text.trim()) return null;
  const clean = text.replace(/<<<\s*(UNTRUSTED_TEXT|END)\s*>>>/gi, ' ').replace(PHONE, '[number removed]').replace(/\s+/g, ' ').trim().slice(0, max);
  return `<<<UNTRUSTED_TEXT>>>${clean}<<<END>>>`;
}

/** "HH:MM:SS.s" in UTC, like the station picks in the spec. */
export function utcClock(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${Math.floor(d.getUTCMilliseconds() / 100)}`;
}

export function shakingWord(mmi: number | null | undefined): string | null {
  return mmi === null || mmi === undefined ? null : SHAKING_BY_INDEX[mmiToShakingIndex(mmi)];
}

export interface SensorLite { code: string; type: 'station' | 'seismoscope'; status: string; lastSeen: string | null; provenance: string }
export interface ReportLite {
  id: string; zone: string | null; shaking: string; expectedMmi: number | null; distanceKm: number | null; sound: string | null;
  visibleSigns: string[]; status: string; flags: string[]; trustedObserver: boolean; newReporter: boolean; channel: string;
  provenance: string; freeText: string | null; linked: boolean;
}
export interface RunLite { code: string; scenario: string | null }

export interface EventContextInput {
  now: number;
  event: Json;                 // event_json(id, true)
  sensors: SensorLite[];
  reports: ReportLite[];       // reports of this event (linked or flagged)
  swarm: { eventsLastHour: number; eventsLast24h: number; hourlyMean7d: number; dailyMean7d: number; threshold: number } | null;
  similar: Json[];             // event_json(id, false) of comparable events
  rule: { min_confidence: number; min_level: number; min_sources: number } | null;
  run: RunLite | null;
  targetZones?: string[];      // DRAFT_PUBLIC_ALERT: zone names
}

export function isSimulatedEvent(ev: Json, run: RunLite | null): boolean {
  return !!run || ev?.simulated === true || ['simulator', 'wokwi', 'virtual', 'simulated_report', 'synthetic_physics_based'].includes(ev?.provenance);
}

export function buildEventContext(i: EventContextInput): Json {
  const ev = i.event;
  const b = ev.confidenceBreakdown ?? {};
  const offline = i.sensors.filter((s) => s.status !== 'online' && s.provenance !== 'real_xb_2005_2007');
  const simulated = isSimulatedEvent(ev, i.run);
  const detail = i.reports.slice(0, MAX_REPORTS_DETAIL);
  const byZone = (ev.intensityByZone ?? []).map((z: Json) => ({
    zone: z.name, count: z.reporters, median_level: z.reporters ? shakingWord(z.medianMmi) : null,
    expected_level: shakingWord(z.predictedMmi), felt_validated: !!z.feltValidated,
  }));
  const ctx: Json = {
    now_utc: new Date(i.now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    run: { id: i.run?.code ?? null, is_simulation: simulated, scenario: i.run?.scenario ?? (simulated ? 'simulator' : null) },
    event: {
      id: ev.code, origin_time: (ev.originTime ?? '').replace(/\.\d{3}Z$/, 'Z'),
      lat: r3(ev.epicentre?.latitude), lon: r3(ev.epicentre?.longitude), radius_km: r1(ev.uncertaintyRadiusKm), depth_km: r1(ev.depthKm),
      location_method: ev.locationMethod, level: ev.level, level_label: LEVEL_LABEL[ev.level] ?? '', confidence: ev.confidence,
      status: ev.status, classification: ev.classification,
      score_breakdown: { stations: b.stations ?? 0, seismoscopes: b.seismoscopes ?? 0, reports: b.eyewitness ?? 0, penalty: b.penalty ?? 0, ...(b.cap ? { cap: b.cap, cap_reason: b.capReason } : {}) },
      provisional: !!ev.provisional, visible_signs: ev.visibleSigns ?? [], provenance: ev.provenance,
      affected_zones: ev.affectedZones ?? [],
    },
    stations_count: (ev.stations ?? []).filter((s: Json) => s.matches).length,
    stations: (ev.stations ?? []).map((s: Json) => ({
      id: s.code, distance_km: r1(s.distanceKm), p_arrival: utcClock(s.pArrival), s_arrival: utcClock(s.sArrival),
      amplitude: s.pgvCmS !== null && s.pgvCmS !== undefined ? r2(s.pgvCmS) : s.amplitude, unit: s.pgvCmS !== null && s.pgvCmS !== undefined ? 'cm/s (PGV)' : (s.amplitudeUnit ?? 'counts'),
      residual_s: r2(s.residualS), used_in_location: !!s.matches, provenance: s.provenance,
    })),
    seismoscopes_count: (ev.seismoscopes ?? []).length,
    seismoscopes: [
      ...(ev.seismoscopes ?? []).map((s: Json) => ({ id: s.code, peak_mm: r2(s.peakDisplacementMm), direction: s.direction ?? null, distance_km: r1(s.distanceKm), provenance: s.provenance })),
      ...offline.filter((s) => s.type === 'seismoscope').map((s) => ({ id: s.code, status: s.status, offline_for_min: s.lastSeen ? Math.round((i.now - Date.parse(s.lastSeen)) / 60000) : null })),
    ],
    reports_summary: {
      total: i.reports.length,
      linked: i.reports.filter((r) => r.status === 'linked').length,
      review: i.reports.filter((r) => r.status === 'review').length,
      duplicate: i.reports.filter((r) => r.status === 'duplicate').length,
      rejected: i.reports.filter((r) => r.status === 'rejected').length,
      by_zone: byZone,
      ...(i.reports.length > MAX_REPORTS_DETAIL ? { detail_note: `Only the first ${MAX_REPORTS_DETAIL} reports are listed in detail.` } : {}),
    },
    reports_detail: detail.map((r) => ({
      id: reportRef(r.id), zone: r.zone, level: r.shaking, expected_level: shakingWord(r.expectedMmi), distance_km: r1(r.distanceKm),
      sound: r.sound ?? 'none', visible_signs: r.visibleSigns, status: r.status, flags: r.flags,
      trust: r.trustedObserver ? 'trusted observer' : r.newReporter ? 'new reporter' : 'regular reporter', channel: r.channel,
      provenance: r.provenance, free_text: wrapUntrusted(r.freeText),
    })),
    sensors: {
      online: i.sensors.filter((s) => s.status === 'online' && s.provenance !== 'real_xb_2005_2007').length,
      total: i.sensors.filter((s) => s.provenance !== 'real_xb_2005_2007').length,
      offline: offline.map((s) => s.code),
    },
    swarm: i.swarm ? {
      events_last_hour: i.swarm.eventsLastHour, events_last_24h: i.swarm.eventsLast24h,
      rate_vs_7day_baseline: i.swarm.dailyMean7d > 0 ? r1(i.swarm.eventsLast24h / i.swarm.dailyMean7d) : null,
      threshold: i.swarm.threshold,
    } : null,
    similar_events: i.similar.slice(0, 5).map((e: Json) => ({
      id: e.code, origin_time: (e.originTime ?? '').replace(/\.\d{3}Z$/, 'Z'), level: e.level, confidence: e.confidence,
      lat: r3(e.epicentre?.latitude), lon: r3(e.epicentre?.longitude), reports: e.linkedReportCount, status: e.status,
    })),
    alert_rules: i.rule,
  };
  if (i.targetZones) ctx.target_zones = i.targetZones;
  return ctx;
}

export function buildReportContext(r: { id: string; freeText: string | null; shaking: string; sounds: string[]; visibleSigns: string[]; zone: string | null }) {
  return {
    report: { id: reportRef(r.id), zone: r.zone, free_text: wrapUntrusted(r.freeText) },
    app_answers: { shaking_level: r.shaking, sounds: r.sounds, visible_signs: r.visibleSigns },
  };
}

export function buildWeeklyContext(w: { weekStart: string; weekEnd: string; events: Json[]; sensors: SensorLite[] }) {
  const real = w.events.filter((e) => e.status === 'confirmed' && !isSimulatedEvent(e, null));
  const zones = new Map<string, number>();
  for (const e of real) for (const z of e.affectedZones ?? []) zones.set(z, (zones.get(z) ?? 0) + 1);
  const live = w.sensors.filter((s) => s.provenance !== 'real_xb_2005_2007');
  return {
    week: { start: w.weekStart, end: w.weekEnd },
    confirmed_events: real.length,
    highest_level: real.reduce((m, e) => Math.max(m, e.level), 0) || null,
    highest_level_label: LEVEL_LABEL[real.reduce((m, e) => Math.max(m, e.level), 0)] || null,
    most_affected_zones: [...zones.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([z]) => z),
    events: real.slice(0, 10).map((e) => ({ id: e.code, level: e.level, origin_time: (e.originTime ?? '').replace(/\.\d{3}Z$/, 'Z') })),
    sensors: { online: live.filter((s) => s.status === 'online').length, total: live.length },
  };
}

/** Every ID the model may cite. */
export function contextIds(ctx: Json): Set<string> {
  const ids = new Set<string>();
  const walk = (v: Json, key?: string) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
    else if (typeof v === 'string' && (key === 'id' || /^(EV|R|RUN|SIM|FKO|XB)[-_]/.test(v))) ids.add(v);
  };
  walk(ctx);
  return ids;
}

/** Every number in the context (the only numbers the model may write). Strings like "1.4×" or times are not numbers here. */
export function contextNumbers(ctx: Json): number[] {
  const out: number[] = [];
  const walk = (v: Json) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    else if (typeof v === 'number' && Number.isFinite(v)) out.push(v);
  };
  walk(ctx);
  return out;
}
