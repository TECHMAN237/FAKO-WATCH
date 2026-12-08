// Fako Watch fusion engine: deterministic code, never the LLM.
// Pure function: same inputs → same outputs. The fusion-run Edge Function loads the inputs,
// calls runFusion(), and applies the result in one database transaction.
//
// Rules follow the PRD v1.1 defaults (COR-01..05, INN-01, §7.3). Every number is a setting.
//   detect_candidates : ≥ minInstrumentDetections instrument detections (stations or a station + a
//                       seismoscope) inside candidateWindowS. A single-station trigger is noise.
//                       ≥ crowdMinReporters different reporters in one zone within crowdWindowS
//                       open a crowd-only candidate.
//   locate_epicenter  : grid search on P and S residuals (locate.ts) with ≥ 3 stations; depth fixed
//                       with exactly 3. Otherwise the centroid of the contributing sensors
//                       (locationMethod "centroid_fallback", radius ≥ centroidMinRadiusKm).
//   link_seismoscopes : |measuredAt − (origin + R/Vs)| ≤ timeUncertaintyS + seismoscopeExtraS, within seismoscopeMaxKm.
//   link_reports      : feltAt in [origin − reportBeforeS, origin + reportAfterS], within reportMaxKm.
//                       Expected MMI from the attenuation model in intensity.ts. Reported MMI ≥ expected +
//                       implausibleDelta → flag implausible_intensity, weight × implausibleWeight, status review.
//   compute_confidence: min(100, S + K + min(30, E) − P), S = 40 with ≥ 2 stations, K = 30 with ≥ 1 seismoscope,
//                       E = 15 trusted observer + 15 per felt-validated zone, P = 10 when half the linked
//                       reports are implausible. No instrument → capped at 40. A stale/offline station within
//                       coverageKm → provisional, capped at coverageCap. Duplicates are never linked (count once).
//   level             : PRD §7.3 rules (instrumental MMI from PGV/PGA, reported intensities by zone).

import { bearingDeg, compass, haversineKm, hashString, hypocentralKm, round, weightedMedian } from './geo.ts';
import { GridBox, LocPick, locate, LocateOptions, Solution, uncertaintyRadiusKm } from './locate.ts';
import { attenuate, mmiFromDisplacementMm, mmiFromPga, mmiFromPgv, mmiToShakingIndex, roman, Shaking, SHAKING_BY_INDEX } from './intensity.ts';

export interface FusionSettings {
  vpKmS: number; vsKmS: number; grid: GridBox;
  fixedDepthKmWith3Stations: number; defaultDepthKm: number;
  pickSigmaS: number; monteCarloRuns: number; minRadiusKm: number; centroidMinRadiusKm: number;
  candidateWindowS: number; minInstrumentDetections: number; noiseFactor: number; stationResidualMaxS: number;
  seismoscopeExtraS: number; seismoscopeMaxKm: number;
  reportBeforeS: number; reportAfterS: number; reportMaxKm: number;
  crowdMinReporters: number; crowdWindowS: number; crowdRejectAfterS: number;
  feltMinReporters: number; feltMinShare: number;
  implausibleDelta: number; implausibleWeight: number;
  coverageKm: number; coverageCap: number;
  matchOriginS: number; matchDistanceKm: number;
  confStations: number; confSeismoscopes: number; confEyewitnessMax: number; confPerFeltZone: number;
  confTrustedObserver: number; confPenalty: number; crowdOnlyCap: number;
  affectedMinMmi: number;
}

export const DEFAULT_SETTINGS: FusionSettings = {
  vpKmS: 6.0, vsKmS: 3.47, // Vp/Vs = 1.73 (PRD COR-02)
  grid: { minLat: 4.0, maxLat: 4.4, minLon: 9.0, maxLon: 9.45, stepDeg: 0.005, maxDepthKm: 20, depthStepKm: 1 },
  fixedDepthKmWith3Stations: 5, defaultDepthKm: 5,
  pickSigmaS: 0.2, monteCarloRuns: 50, minRadiusKm: 1, centroidMinRadiusKm: 10,
  candidateWindowS: 60, minInstrumentDetections: 2, noiseFactor: 3, stationResidualMaxS: 2,
  seismoscopeExtraS: 120, seismoscopeMaxKm: 30,
  reportBeforeS: 120, reportAfterS: 600, reportMaxKm: 40,
  crowdMinReporters: 5, crowdWindowS: 600, crowdRejectAfterS: 1800,
  feltMinReporters: 5, feltMinShare: 0.6,
  implausibleDelta: 2, implausibleWeight: 0.3,
  coverageKm: 30, coverageCap: 85,
  matchOriginS: 30, matchDistanceKm: 30,
  // Confidence = stations 40 + seismoscopes 30 + reports 30 (product spec; the PRD v1.1 placeholder was 50/20/30).
  confStations: 40, confSeismoscopes: 30, confEyewitnessMax: 30, confPerFeltZone: 15,
  confTrustedObserver: 15, confPenalty: 10, crowdOnlyCap: 40,
  affectedMinMmi: 4,
};

export interface SensorIn {
  id: string; code: string; type: 'station' | 'seismoscope';
  lat: number; lon: number; elevationM: number | null;
  /** 'archived' = replayed historical station, never counted as a coverage gap. */
  status: 'online' | 'stale' | 'offline' | 'archived'; faultFlag: boolean; noiseLevel: number | null;
}
// frozen (from get_fusion_input): the source is linked to an event that started before this window, or the event
// itself started before it. The window holds only part of that event's data, so runFusion leaves it as it is.
export interface PickIn {
  id: string; sensorId: string; pArrival: number; sArrival: number | null;
  amplitude: number | null; pgvCmS: number | null; pgaCmS2: number | null; provenance: string; frozen?: boolean;
}
export interface ScopeIn {
  id: string; sensorId: string; measuredAt: number; uncertaintyS: number; peakMm: number; provenance: string; frozen?: boolean;
}
export interface ReportIn {
  id: string; reporterId: string; zoneId: string | null; lat: number | null; lon: number | null;
  feltAt: number; shaking: Shaking; mmi: number; baseWeight: number; flags: string[]; status: string;
  analystReviewed: boolean; trustedObserver: boolean; visibleSigns: string[]; provenance: string; frozen?: boolean;
}
export interface ZoneIn {
  id: string; name: string; lat: number; lon: number; elevationM: number | null; band: string; siteCorrection: number;
}
export interface ExistingEvent {
  id: string; code: string | null; originTime: number; lat: number | null; lon: number | null;
  status: string; classification: string | null; analystOverride: boolean; analystLevel: number | null;
  locationHash: string | null;
  location: { lat: number; lon: number; depthKm: number | null; radiusKm: number; rmsS: number | null; method: string; originTime: number } | null;
  sourceIds: string[]; crowdZoneId: string | null; frozen?: boolean;
}
export interface FusionInput {
  sensors: SensorIn[]; picks: PickIn[]; scopes: ScopeIn[]; reports: ReportIn[]; zones: ZoneIn[];
  existing: ExistingEvent[]; settings?: Partial<FusionSettings>; now: number;
}

export interface Check { ok: boolean; text: string }
export interface LinkOut {
  sourceType: 'station' | 'seismoscope' | 'report'; sourceId: string; sensorId: string | null;
  distanceKm: number | null; residualS: number | null; expectedMmi: number | null; expectedLevel: number | null;
  observedMmi: number | null; matches: boolean; note: string | null;
}
export interface ZoneIntensity {
  zoneId: string; name: string; elevationBand: string; reporters: number; feltShare: number | null;
  medianMmi: number | null; predictedMmi: number | null; feltValidated: boolean; implausibleCount: number;
}
export interface EventOut {
  matchId: string | null; key: string; originTime: number; lat: number; lon: number; depthKm: number | null;
  radiusKm: number; locationMethod: 'triangulation' | 'centroid_fallback'; rmsS: number | null; locationHash: string;
  level: number; confidence: number; status: 'confirmed' | 'unverified' | 'rejected' | 'noise';
  classification: 'instrumental_only' | 'felt' | 'crowd_only'; provisional: boolean;
  sourceSupport: { instrumental: boolean; ground: boolean; stations: number; seismoscopes: number; reports: number; feltZones: number; trustedObserver: boolean };
  scoreBreakdown: { stations: number; seismoscopes: number; eyewitness: number; penalty: number; cap: number | null; capReason: string | null; total: number };
  intensityByZone: ZoneIntensity[]; affectedZones: string[]; visibleSigns: string[];
  linkedReportCount: number; stationCount: number; seismoscopeCount: number;
  predictedMaxMmi: number | null; instrumentalMaxMmi: number | null;
  offlineNearby: string[]; links: LinkOut[]; provenance: string; crowdZoneId: string | null;
}
export interface ReportUpdate {
  id: string; status: string; eventId: string | null; eventKey: string | null; flags: string[]; weight: number;
  fusionChecks: Check[]; trustMatch: boolean;
}
export interface FusionOutput { events: EventOut[]; reportUpdates: ReportUpdate[]; noisePickIds: string[]; orphanEventIds: string[] }

interface Draft {
  key: string; picks: PickIn[]; scopes: { x: ScopeIn; distKm: number; dtS: number; mmi: number }[];
  reports: { r: ReportIn; distKm: number; dtS: number }[];
  origin: number; lat: number; lon: number; depthKm: number | null; radiusKm: number;
  method: 'triangulation' | 'centroid_fallback'; rmsS: number | null; locationHash: string;
  residualByPick: Map<string, number>; droppedPicks: Set<string>; crowdZoneId: string | null; matchId: string | null;
}

const BAD_FLAGS = new Set(['out_of_region', 'rate_limited', 'late', 'unverified', 'no_location']);

export function mergeSettings(partial?: Partial<FusionSettings>): FusionSettings {
  return { ...DEFAULT_SETTINGS, ...(partial ?? {}), grid: { ...DEFAULT_SETTINGS.grid, ...((partial?.grid as Partial<GridBox>) ?? {}) } };
}

function reportPoint(r: ReportIn, zones: Map<string, ZoneIn>): { lat: number; lon: number } | null {
  if (r.lat !== null && r.lon !== null) return { lat: r.lat, lon: r.lon };
  const z = r.zoneId ? zones.get(r.zoneId) : undefined;
  return z ? { lat: z.lat, lon: z.lon } : null;
}

export function runFusion(input: FusionInput): FusionOutput {
  const s = mergeSettings(input.settings);
  const model = { vpKmS: s.vpKmS, vsKmS: s.vsKmS };
  const sensors = new Map(input.sensors.map((x) => [x.id, x]));
  const zones = new Map(input.zones.map((z) => [z.id, z]));
  const noisePickIds: string[] = [];
  // Frozen events and their sources stay out of this pass entirely: not regrouped into new events, not re-scored,
  // not reset to pending, never orphaned (see the frozen note above PickIn).
  const existing = input.existing.filter((e) => !e.frozen);
  const reportsIn = input.reports.filter((r) => !r.frozen);

  // ── 1. Usable detections ──────────────────────────────────────────────────
  const picks = input.picks.filter((p) => {
    if (p.frozen) return false;
    const se = sensors.get(p.sensorId);
    if (!se || se.type !== 'station' || se.faultFlag) return false;
    if (se.noiseLevel && p.amplitude !== null && p.amplitude < s.noiseFactor * se.noiseLevel) { noisePickIds.push(p.id); return false; }
    return true;
  }).sort((a, b) => a.pArrival - b.pArrival || a.id.localeCompare(b.id));
  const scopes = input.scopes.filter((x) => {
    if (x.frozen) return false;
    const se = sensors.get(x.sensorId);
    return !!se && se.type === 'seismoscope' && !se.faultFlag;
  }).sort((a, b) => a.measuredAt - b.measuredAt || a.id.localeCompare(b.id));

  // ── 2. detect_candidates ──────────────────────────────────────────────────
  const W = s.candidateWindowS * 1000;
  const usedPick = new Set<string>();
  const clusters: PickIn[][] = [];
  for (const p0 of picks) {
    if (usedPick.has(p0.id)) continue;
    const bySensor = new Map<string, PickIn>();
    for (const p of picks) {
      if (p.pArrival < p0.pArrival || usedPick.has(p.id)) continue;
      if (p.pArrival - p0.pArrival > W) break;
      if (!bySensor.has(p.sensorId)) bySensor.set(p.sensorId, p);
    }
    const group = [...bySensor.values()];
    const nearScopes = new Set(scopes.filter((x) =>
      x.measuredAt >= p0.pArrival - (x.uncertaintyS * 1000) - 5000 &&
      x.measuredAt <= p0.pArrival + W + x.uncertaintyS * 1000).map((x) => x.sensorId));
    if (group.length + nearScopes.size >= s.minInstrumentDetections) {
      clusters.push(group);
      group.forEach((p) => usedPick.add(p.id));
    } else {
      usedPick.add(p0.id);
      noisePickIds.push(p0.id); // single-station trigger (COR-05): stored, never an event
    }
  }

  // ── 3. locate_epicenter ───────────────────────────────────────────────────
  const existingById = new Map(existing.map((e) => [e.id, e]));
  const claimed = new Set<string>();
  const drafts: Draft[] = clusters.map((group) => buildInstrumentDraft(group, s, model, sensors, existing, claimed));

  // ── 4. link_seismoscopes (each record → the event with the smallest time difference) ──
  const linkedScope = new Set<string>();
  for (const x of scopes) {
    const se = sensors.get(x.sensorId)!;
    let best: { d: Draft; distKm: number; dtS: number } | null = null;
    for (const d of drafts) {
      const distKm = haversineKm(d.lat, d.lon, se.lat, se.lon);
      if (distKm > s.seismoscopeMaxKm + (d.method === 'centroid_fallback' ? d.radiusKm : 0)) continue;
      const expected = d.origin + (hypocentralKm(d.lat, d.lon, d.depthKm ?? s.defaultDepthKm, se.lat, se.lon, se.elevationM ?? 0) / s.vsKmS) * 1000;
      const dtS = (x.measuredAt - expected) / 1000;
      if (Math.abs(dtS) > x.uncertaintyS + s.seismoscopeExtraS) continue;
      if (!best || Math.abs(dtS) < Math.abs(best.dtS)) best = { d, distKm, dtS };
    }
    if (best) {
      best.d.scopes.push({ x, distKm: best.distKm, dtS: best.dtS, mmi: mmiFromDisplacementMm(x.peakMm) });
      linkedScope.add(x.id);
    }
  }
  // Seismoscope-only candidates: ≥ minInstrumentDetections devices inside one window.
  const freeScopes = scopes.filter((x) => !linkedScope.has(x.id));
  const usedFree = new Set<string>();
  for (const x0 of freeScopes) {
    if (usedFree.has(x0.id)) continue;
    const group = new Map<string, ScopeIn>();
    for (const x of freeScopes) {
      if (usedFree.has(x.id) || x.measuredAt < x0.measuredAt) continue;
      if (x.measuredAt - x0.measuredAt > W + (x0.uncertaintyS + x.uncertaintyS) * 1000) break;
      if (!group.has(x.sensorId)) group.set(x.sensorId, x);
    }
    if (group.size < s.minInstrumentDetections) continue;
    const xs = [...group.values()];
    xs.forEach((x) => usedFree.add(x.id));
    const pts = xs.map((x) => sensors.get(x.sensorId)!);
    const lat = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
    const lon = pts.reduce((a, p) => a + p.lon, 0) / pts.length;
    const radiusKm = Math.max(s.centroidMinRadiusKm, ...pts.map((p) => haversineKm(lat, lon, p.lat, p.lon)));
    const origin = Math.min(...xs.map((x) => x.measuredAt));
    const key = 'scope:' + hashString(xs.map((x) => x.id).sort().join('|')).toString(36);
    const d: Draft = {
      key, picks: [], scopes: xs.map((x) => { const se = sensors.get(x.sensorId)!; return { x, distKm: haversineKm(lat, lon, se.lat, se.lon), dtS: (x.measuredAt - origin) / 1000, mmi: mmiFromDisplacementMm(x.peakMm) }; }),
      reports: [], origin, lat: round(lat, 5), lon: round(lon, 5), depthKm: null, radiusKm: round(radiusKm, 1), method: 'centroid_fallback',
      rmsS: null, locationHash: key, residualByPick: new Map(), droppedPicks: new Set(), crowdZoneId: null, matchId: null,
    };
    d.matchId = matchExisting(d, existing, claimed, s);
    drafts.push(d);
  }

  // ── 5. link_reports (each report → the event with the smallest time difference) ──
  const eligible = reportsIn.filter((r) => r.status !== 'duplicate' && r.status !== 'rejected' && !r.flags.some((f) => BAD_FLAGS.has(f)));
  const linkedReport = new Set<string>();
  for (const r of eligible) {
    const pt = reportPoint(r, zones);
    if (!pt) continue;
    let best: { d: Draft; distKm: number; dtS: number } | null = null;
    for (const d of drafts) {
      const dtS = (r.feltAt - d.origin) / 1000;
      if (dtS < -s.reportBeforeS || dtS > s.reportAfterS) continue;
      const distKm = haversineKm(d.lat, d.lon, pt.lat, pt.lon);
      if (distKm > s.reportMaxKm) continue;
      if (!best || Math.abs(dtS) < Math.abs(best.dtS)) best = { d, distKm, dtS };
    }
    if (best) { best.d.reports.push({ r, distKm: best.distKm, dtS: best.dtS }); linkedReport.add(r.id); }
  }

  // ── 6. Crowd-only candidates from reports that no instrument event explains ──
  const crowdPool = eligible.filter((r) => !linkedReport.has(r.id) && r.zoneId).sort((a, b) => a.feltAt - b.feltAt || a.id.localeCompare(b.id));
  const byZone = new Map<string, ReportIn[]>();
  for (const r of crowdPool) { const arr = byZone.get(r.zoneId!) ?? []; arr.push(r); byZone.set(r.zoneId!, arr); }
  for (const [zoneId, list] of byZone) {
    const used = new Set<string>();
    for (const r0 of list) {
      if (used.has(r0.id)) continue;
      const win = list.filter((r) => !used.has(r.id) && r.feltAt >= r0.feltAt && r.feltAt - r0.feltAt <= s.crowdWindowS * 1000);
      const reporters = new Set(win.map((r) => r.reporterId));
      if (reporters.size < s.crowdMinReporters) continue;
      win.forEach((r) => { used.add(r.id); linkedReport.add(r.id); });
      const z = zones.get(zoneId)!;
      const times = win.map((r) => r.feltAt).sort((a, b) => a - b);
      const origin = times[Math.floor(times.length / 2)];
      const key = 'crowd:' + zoneId + ':' + hashString(win.map((r) => r.id).sort().join('|')).toString(36);
      const d: Draft = {
        key, picks: [], scopes: [], reports: win.map((r) => ({ r, distKm: 0, dtS: (r.feltAt - origin) / 1000 })),
        origin, lat: z.lat, lon: z.lon, depthKm: null, radiusKm: s.centroidMinRadiusKm, method: 'centroid_fallback',
        rmsS: null, locationHash: key, residualByPick: new Map(), droppedPicks: new Set(), crowdZoneId: zoneId, matchId: null,
      };
      d.matchId = matchExisting(d, existing, claimed, s);
      drafts.push(d);
    }
  }

  // ── 7. Score every event ──────────────────────────────────────────────────
  const events: EventOut[] = [];
  const updates = new Map<string, ReportUpdate>();
  for (const d of drafts) {
    const ev = scoreDraft(d, s, sensors, zones, input.sensors, existingById.get(d.matchId ?? ''), input.now);
    events.push(ev.event);
    for (const u of ev.updates) updates.set(u.id, u);
  }

  // Reports that are not linked any more go back to pending (or keep their review reason).
  for (const r of reportsIn) {
    if (updates.has(r.id) || r.analystReviewed) continue;
    if (r.status === 'duplicate' || r.status === 'rejected') continue;
    const flags = r.flags.filter((f) => f !== 'implausible_intensity' && f !== 'crowd_only');
    const review = r.visibleSigns.length > 0 || flags.includes('gps_zone_mismatch') || flags.includes('suspicious_burst');
    updates.set(r.id, {
      id: r.id, status: review ? 'review' : 'pending', eventId: null, eventKey: null, flags, weight: r.baseWeight,
      fusionChecks: [{ ok: true, text: 'No matching event yet.' }], trustMatch: false,
    });
  }

  const matched = new Set(events.map((e) => e.matchId).filter(Boolean) as string[]);
  const orphanEventIds = existing.filter((e) => !matched.has(e.id) && !e.analystOverride).map((e) => e.id);
  return { events, reportUpdates: [...updates.values()], noisePickIds, orphanEventIds };
}

function pickKey(p: PickIn): string { return `${p.id}:${p.pArrival}:${p.sArrival ?? ''}`; }

function buildInstrumentDraft(
  group: PickIn[], s: FusionSettings, model: { vpKmS: number; vsKmS: number },
  sensors: Map<string, SensorIn>, existing: ExistingEvent[], claimed: Set<string>,
): Draft {
  const locationHash = hashString(group.map(pickKey).sort().join('|')).toString(36);
  const d: Draft = {
    key: 'inst:' + locationHash, picks: group, scopes: [], reports: [], origin: group[0].pArrival,
    lat: 0, lon: 0, depthKm: null, radiusKm: s.centroidMinRadiusKm, method: 'centroid_fallback', rmsS: null,
    locationHash, residualByPick: new Map(), droppedPicks: new Set(), crowdZoneId: null, matchId: null,
  };
  d.matchId = matchExisting(d, existing, claimed, s);
  const prev = existing.find((e) => e.id === d.matchId);
  if (prev && prev.locationHash === locationHash && prev.location) {
    // Same picks as last run: reuse the stored solution (keeps fusion-run cheap and idempotent).
    Object.assign(d, { lat: prev.location.lat, lon: prev.location.lon, depthKm: prev.location.depthKm, radiusKm: prev.location.radiusKm, rmsS: prev.location.rmsS, method: prev.location.method, origin: prev.location.originTime });
    if (d.method === 'triangulation') residualsFor(d, s, model, sensors);
    return d;
  }

  let active = [...group];
  if (active.length >= 3) {
    const ref = active[0].pArrival;
    const toLoc = (ps: PickIn[]): LocPick[] => ps.map((p) => {
      const se = sensors.get(p.sensorId)!;
      return { lat: se.lat, lon: se.lon, elevationM: se.elevationM ?? 0, p: (p.pArrival - ref) / 1000, s: p.sArrival === null ? null : (p.sArrival - ref) / 1000 };
    });
    let sol: Solution | null = null;
    let opts: LocateOptions | null = null;
    while (active.length >= 3) {
      opts = { model, grid: s.grid, fixedDepthKm: active.length === 3 ? s.fixedDepthKmWith3Stations : null };
      sol = locate(toLoc(active), opts);
      if (sol.rmsS <= s.stationResidualMaxS || active.length === 3) break;
      // Drop the worst pick and try again.
      let worst = 0;
      sol.residuals.forEach((r, i) => {
        const w = Math.max(Math.abs(r.p), Math.abs(r.s ?? 0));
        const cur = Math.max(Math.abs(sol!.residuals[worst].p), Math.abs(sol!.residuals[worst].s ?? 0));
        if (w > cur) worst = i;
      });
      d.droppedPicks.add(active[worst].id);
      active = active.filter((_, i) => i !== worst);
    }
    if (sol && opts && sol.rmsS <= s.stationResidualMaxS) {
      const radiusKm = uncertaintyRadiusKm(toLoc(active), opts, sol, {
        runs: s.monteCarloRuns, pickSigmaS: s.pickSigmaS, minRadiusKm: s.minRadiusKm, seed: hashString(locationHash),
      });
      Object.assign(d, { lat: sol.lat, lon: sol.lon, depthKm: sol.depthKm, radiusKm, rmsS: round(sol.rmsS, 3), method: 'triangulation', origin: Math.round(ref + sol.originTime * 1000) });
      residualsFor(d, s, model, sensors);
      return d;
    }
    d.droppedPicks.clear();
  }
  // centroid_fallback
  const pts = group.map((p) => sensors.get(p.sensorId)!);
  const lat = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
  const lon = pts.reduce((a, p) => a + p.lon, 0) / pts.length;
  const radiusKm = Math.max(s.centroidMinRadiusKm, ...pts.map((p) => haversineKm(lat, lon, p.lat, p.lon)));
  const origin = Math.min(...group.map((p) => {
    const se = sensors.get(p.sensorId)!;
    return p.pArrival - (hypocentralKm(lat, lon, s.defaultDepthKm, se.lat, se.lon, se.elevationM ?? 0) / s.vpKmS) * 1000;
  }));
  Object.assign(d, { lat: round(lat, 5), lon: round(lon, 5), depthKm: null, radiusKm: round(radiusKm, 1), method: 'centroid_fallback', rmsS: null, origin: Math.round(origin) });
  return d;
}

function residualsFor(d: Draft, s: FusionSettings, model: { vpKmS: number; vsKmS: number }, sensors: Map<string, SensorIn>) {
  for (const p of d.picks) {
    const se = sensors.get(p.sensorId)!;
    const r = hypocentralKm(d.lat, d.lon, d.depthKm ?? s.defaultDepthKm, se.lat, se.lon, se.elevationM ?? 0);
    d.residualByPick.set(p.id, round((p.pArrival - d.origin) / 1000 - r / model.vpKmS, 3));
  }
}

function matchExisting(d: Draft, existing: ExistingEvent[], claimed: Set<string>, s: FusionSettings): string | null {
  const free = existing.filter((e) => !claimed.has(e.id));
  let hit: ExistingEvent | undefined;
  const ids = new Set(d.picks.map((p) => p.id));
  if (ids.size > 0) {
    let bestOverlap = 0;
    for (const e of free) {
      const overlap = e.sourceIds.filter((x) => ids.has(x)).length;
      if (overlap > bestOverlap) { bestOverlap = overlap; hit = e; }
    }
  }
  if (!hit && d.crowdZoneId) {
    hit = free.find((e) => e.crowdZoneId === d.crowdZoneId && Math.abs(e.originTime - d.origin) <= s.crowdWindowS * 1000);
  }
  if (!hit) {
    hit = free.find((e) => Math.abs(e.originTime - d.origin) <= s.matchOriginS * 1000 &&
      (e.lat === null || e.lon === null || d.lat === 0 || haversineKm(e.lat, e.lon!, d.lat, d.lon) <= s.matchDistanceKm) &&
      (d.crowdZoneId === null) === (e.crowdZoneId === null));
  }
  if (!hit) return null;
  claimed.add(hit.id);
  return hit.id;
}

function scoreDraft(
  d: Draft, s: FusionSettings, sensors: Map<string, SensorIn>, zones: Map<string, ZoneIn>,
  allSensors: SensorIn[], prev: ExistingEvent | undefined, now: number,
): { event: EventOut; updates: ReportUpdate[] } {
  const depth = d.depthKm ?? s.defaultDepthKm;
  const links: LinkOut[] = [];

  // Stations
  const stationIds = new Set<string>();
  const instrumentalMmis: { mmi: number; distKm: number }[] = [];
  for (const p of d.picks) {
    const se = sensors.get(p.sensorId)!;
    const res = d.residualByPick.get(p.id) ?? null;
    const dropped = d.droppedPicks.has(p.id);
    const matches = !dropped && (d.method !== 'triangulation' || res === null || Math.abs(res) <= s.stationResidualMaxS);
    const distKm = hypocentralKm(d.lat, d.lon, depth, se.lat, se.lon, se.elevationM ?? 0);
    const mmi = p.pgvCmS !== null ? mmiFromPgv(p.pgvCmS) : p.pgaCmS2 !== null ? mmiFromPga(p.pgaCmS2) : null;
    if (matches) {
      stationIds.add(p.sensorId);
      if (mmi !== null) instrumentalMmis.push({ mmi, distKm });
    }
    links.push({ sourceType: 'station', sourceId: p.id, sensorId: p.sensorId, distanceKm: round(haversineKm(d.lat, d.lon, se.lat, se.lon), 2), residualS: res, expectedMmi: null, expectedLevel: null, observedMmi: mmi === null ? null : round(mmi, 1), matches, note: dropped ? 'Residual too large: excluded from the location' : null });
  }
  // Seismoscopes
  const scopeIds = new Set<string>();
  const scopeMmis: { mmi: number; distKm: number }[] = [];
  for (const sc of d.scopes) {
    const se = sensors.get(sc.x.sensorId)!;
    scopeIds.add(sc.x.sensorId);
    scopeMmis.push({ mmi: sc.mmi, distKm: hypocentralKm(d.lat, d.lon, depth, se.lat, se.lon, se.elevationM ?? 0) });
    links.push({ sourceType: 'seismoscope', sourceId: sc.x.id, sensorId: sc.x.sensorId, distanceKm: round(sc.distKm, 2), residualS: round(sc.dtS, 2), expectedMmi: null, expectedLevel: null, observedMmi: sc.mmi, matches: true, note: null });
  }

  // Expected intensity: nearest instrument with an intensity is the reference (COR-03).
  const refs = (instrumentalMmis.length ? instrumentalMmis : scopeMmis).slice().sort((a, b) => a.distKm - b.distKm);
  const ref = refs[0] ?? null;
  const predictAt = (lat: number, lon: number, elevM: number | null, site: number): number | null =>
    ref ? round(attenuate(ref.mmi, ref.distKm, hypocentralKm(d.lat, d.lon, depth, lat, lon, elevM ?? 0), site), 1) : null;

  // Reports: plausibility against the expected intensity.
  const updates: ReportUpdate[] = [];
  const crowdOnly = stationIds.size + scopeIds.size < s.minInstrumentDetections;
  const reportRows = d.reports.map(({ r, distKm, dtS }) => {
    const z = r.zoneId ? zones.get(r.zoneId) : undefined;
    const pt = r.lat !== null && r.lon !== null ? { lat: r.lat, lon: r.lon, elev: z?.elevationM ?? null } : z ? { lat: z.lat, lon: z.lon, elev: z.elevationM } : null;
    const expected = pt ? predictAt(pt.lat, pt.lon, pt.elev, z?.siteCorrection ?? 0) : null;
    const implausible = expected !== null && r.mmi >= expected + s.implausibleDelta;
    const flags = r.flags.filter((f) => f !== 'implausible_intensity' && f !== 'crowd_only');
    if (implausible) flags.push('implausible_intensity');
    if (crowdOnly) flags.push('crowd_only');
    const weight = round(r.baseWeight * (implausible ? s.implausibleWeight : 1), 3);
    return { r, distKm, dtS, expected, implausible, flags, weight };
  });

  // Felt validation per zone (COR-03): distinct reporters, weighted felt share and weighted median MMI.
  const zoneRows = new Map<string, typeof reportRows>();
  for (const row of reportRows) {
    if (!row.r.zoneId) continue;
    const arr = zoneRows.get(row.r.zoneId) ?? []; arr.push(row); zoneRows.set(row.r.zoneId, arr);
  }
  const intensityByZone: ZoneIntensity[] = [];
  const feltZones: string[] = [];
  const zoneIds = new Set<string>([...zoneRows.keys()]);
  if (ref) for (const z of zones.values()) {
    if (z.id === 'other') continue;
    const p = predictAt(z.lat, z.lon, z.elevationM, z.siteCorrection);
    if (p !== null && p >= s.affectedMinMmi) zoneIds.add(z.id);
  }
  for (const zoneId of [...zoneIds].sort()) {
    const z = zones.get(zoneId);
    if (!z) continue;
    const rows = zoneRows.get(zoneId) ?? [];
    const counted = new Map<string, (typeof rows)[number]>();
    for (const row of rows) if (!row.implausible && !row.flags.includes('suspicious_burst') && !counted.has(row.r.reporterId)) counted.set(row.r.reporterId, row);
    const cs = [...counted.values()];
    const wTotal = cs.reduce((a, c) => a + c.weight, 0);
    const feltShare = wTotal > 0 ? cs.filter((c) => c.r.shaking !== 'none').reduce((a, c) => a + c.weight, 0) / wTotal : null;
    const median = weightedMedian(cs.map((c) => ({ value: c.r.mmi, weight: c.weight })));
    const validated = cs.length >= s.feltMinReporters && feltShare !== null && feltShare >= s.feltMinShare;
    if (validated) feltZones.push(zoneId);
    intensityByZone.push({
      zoneId, name: z.name, elevationBand: z.band, reporters: cs.length, feltShare: feltShare === null ? null : round(feltShare, 2),
      medianMmi: median, predictedMmi: predictAt(z.lat, z.lon, z.elevationM, z.siteCorrection), feltValidated: validated,
      implausibleCount: rows.filter((row) => row.implausible).length,
    });
  }

  const trustedObserver = reportRows.some((row) => row.r.trustedObserver && row.r.shaking !== 'none' && !row.implausible);
  const trustedMmi = Math.max(0, ...reportRows.filter((row) => row.r.trustedObserver && !row.implausible).map((row) => row.r.mmi));
  const instrumental = !crowdOnly;
  const ground = feltZones.length > 0 || trustedObserver;

  // compute_confidence (INN-01)
  const S = stationIds.size >= 2 ? s.confStations : 0;
  const K = scopeIds.size >= 1 ? s.confSeismoscopes : 0;
  const E = Math.min(s.confEyewitnessMax, (trustedObserver ? s.confTrustedObserver : 0) + s.confPerFeltZone * feltZones.length);
  const implausibleCount = reportRows.filter((r) => r.implausible).length;
  const P = reportRows.length > 0 && implausibleCount >= reportRows.length / 2 ? s.confPenalty : 0;
  let total = Math.min(100, S + K + E - P);
  let cap: number | null = null, capReason: string | null = null;
  if (S === 0 && K === 0) { cap = s.crowdOnlyCap; capReason = 'No instrument support'; total = Math.min(total, cap); }
  const offlineNearby = allSensors.filter((se) => se.type === 'station' && (se.status === 'stale' || se.status === 'offline') &&
    haversineKm(d.lat, d.lon, se.lat, se.lon) <= s.coverageKm).map((se) => se.code).sort();
  const provisional = offlineNearby.length > 0;
  if (provisional && total > s.coverageCap) { cap = s.coverageCap; capReason = `Coverage incomplete: ${offlineNearby.join(', ')} not online`; total = s.coverageCap; }
  total = Math.max(0, Math.round(total));

  // Activity Level (PRD §7.3)
  const zoneMedians = intensityByZone.filter((z) => z.feltValidated && z.medianMmi !== null).map((z) => z.medianMmi!);
  const groundMmi = Math.max(0, ...zoneMedians, trustedObserver ? trustedMmi : 0);
  const instrumentalMax = instrumentalMmis.length ? round(Math.max(...instrumentalMmis.map((m) => m.mmi)), 1) : null;
  const predictedMax = intensityByZone.reduce<number | null>((m, z) => z.predictedMmi === null ? m : Math.max(m ?? 0, z.predictedMmi), null);
  let level = 2;
  if (instrumental && ground) {
    if ((instrumentalMax ?? 0) >= 8 || (predictedMax ?? 0) >= 8) level = 5;
    else if (feltZones.length >= 3 || groundMmi >= 6) level = 4;
    else if (groundMmi >= 4) level = 3;
    else level = 2;
  }

  const classification: EventOut['classification'] = instrumental ? (ground ? 'felt' : 'instrumental_only') : 'crowd_only';
  let status: EventOut['status'] = 'unverified';
  if (instrumental && ((d.method === 'triangulation' && stationIds.size >= 3) || ground)) status = 'confirmed';
  const flaggedShare = reportRows.length ? reportRows.filter((r) => r.flags.some((f) => f !== 'crowd_only')).length / reportRows.length : 0;
  if (!instrumental && now - d.origin > s.crowdRejectAfterS * 1000 && flaggedShare > 0.5) status = 'rejected';
  if (prev?.analystOverride) {
    status = prev.status as EventOut['status'];
    if (prev.analystLevel) level = prev.analystLevel;
  }

  // Report links, statuses and checks.
  for (const row of reportRows) {
    const expectedLevel = row.expected === null ? null : mmiToShakingIndex(row.expected);
    links.push({ sourceType: 'report', sourceId: row.r.id, sensorId: null, distanceKm: round(row.distKm, 2), residualS: round(row.dtS, 1), expectedMmi: row.expected, expectedLevel, observedMmi: row.r.mmi, matches: !row.implausible, note: row.implausible ? 'implausible_intensity' : null });
    const checks: Check[] = [];
    const where = `${round(row.distKm, 1)} km from the ${crowdOnly ? 'cluster centre' : 'epicentre'}`;
    const when = `${row.dtS >= 0 ? 'felt ' + round(row.dtS / 60, 1) + ' min after' : 'felt ' + round(-row.dtS / 60, 1) + ' min before'} the origin time`;
    checks.push({ ok: true, text: `Linked to the event: ${when}, ${where}.` });
    if (row.expected !== null) {
      const exp = SHAKING_BY_INDEX[expectedLevel!];
      checks.push(row.implausible
        ? { ok: false, text: `Reported ${row.r.shaking} (MMI ${roman(row.r.mmi)}) is far above the expected ${exp} (MMI ${roman(row.expected)}) at this distance: needs review.` }
        : { ok: true, text: `Reported ${row.r.shaking} (MMI ${roman(row.r.mmi)}) fits the expected ${exp} (MMI ${roman(row.expected)}).` });
    }
    if (crowdOnly) checks.push({ ok: false, text: 'No instrument confirms this cluster yet: analyst review.' });
    const review = row.implausible || crowdOnly || row.r.visibleSigns.length > 0 || row.flags.includes('gps_zone_mismatch') || row.flags.includes('suspicious_burst');
    updates.push({
      id: row.r.id, status: row.r.analystReviewed ? row.r.status : review ? 'review' : 'linked', eventId: d.matchId, eventKey: d.key,
      flags: row.flags, weight: row.weight, fusionChecks: checks, trustMatch: instrumental && !row.implausible && row.r.shaking !== 'none',
    });
  }

  const provs = new Set<string>([...d.picks.map((p) => p.provenance), ...d.scopes.map((x) => x.x.provenance), ...d.reports.map((r) => r.r.provenance)]);
  const provenance = provs.size === 1 ? [...provs][0] : provs.size === 0 ? 'device' : 'mixed';
  const signs = [...new Set(reportRows.filter((r) => !r.implausible).flatMap((r) => r.r.visibleSigns))].sort();
  const affectedZones = intensityByZone.filter((z) => z.feltValidated || (z.predictedMmi ?? 0) >= s.affectedMinMmi).map((z) => z.zoneId);

  return {
    event: {
      matchId: d.matchId, key: d.key, originTime: d.origin, lat: d.lat, lon: d.lon, depthKm: d.depthKm, radiusKm: d.radiusKm,
      locationMethod: d.method, rmsS: d.rmsS, locationHash: d.locationHash, level, confidence: total, status, classification, provisional,
      sourceSupport: { instrumental, ground, stations: stationIds.size, seismoscopes: scopeIds.size, reports: reportRows.length, feltZones: feltZones.length, trustedObserver },
      scoreBreakdown: { stations: S, seismoscopes: K, eyewitness: E, penalty: P, cap, capReason, total },
      intensityByZone, affectedZones, visibleSigns: signs, linkedReportCount: reportRows.length,
      stationCount: stationIds.size, seismoscopeCount: scopeIds.size, predictedMaxMmi: predictedMax, instrumentalMaxMmi: instrumentalMax,
      offlineNearby, links, provenance, crowdZoneId: d.crowdZoneId,
    },
    updates,
  };
}

/** Plain-language position, e.g. "6 km NE of the summit". */
export function describePosition(lat: number, lon: number, summit = { lat: 4.2, lon: 9.17 }): string {
  const km = haversineKm(summit.lat, summit.lon, lat, lon);
  if (km < 1) return 'at the summit';
  return `${Math.round(km)} km ${compass(bearingDeg(summit.lat, summit.lon, lat, lon))} of the summit`;
}
