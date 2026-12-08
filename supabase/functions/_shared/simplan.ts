// Simulation planner (pure, no database): turns the dashboard's "Run simulation" choices into a timed plan —
// station readings, the seismoscope command for the Wokwi device, and eyewitness reports (genuine + fakes).
// simulation-start executes the plan in real time through the normal ingestion code; unit tests run it through
// runFusion() directly. Nothing here is real data except the XB picks, which are only re-timed.
//
// Scenarios
//   replay_xb : one real archived XB event (Wiens & Nyblade 2005), re-timed so its origin is `leadS` from now.
//               Amplitudes are the real ones (micro-earthquakes, not felt). Provenance real_xb_2005_2007.
//               The events come from the database (seismic_replay_events, see _shared/replay.ts) and are passed in
//               as a ReplaySeed; this file reads no data file.
//   synthetic : chosen epicentre and target level; P/S arrivals at the FKO stations from Vp 6.0 / Vs 3.5 km/s with
//               ±0.2 s noise, PGV falling as 1/R. Provenance synthetic_physics_based.

import { bearingDeg, haversineKm, hashString, hypocentralKm, mulberry32 } from './geo.ts';
import { FKO_SENSORS, NetSensor, NetZone, ZONES } from './network.ts';
import { attenuate, mmiFromPgv, mmiToShakingIndex, Shaking, SHAKING_BY_INDEX, SHAKING_TO_MMI } from './intensity.ts';
import { synthPicks } from './synthetic.ts';
import { locate } from './locate.ts';
import { DEFAULT_SETTINGS } from './fusion.ts';

/** Real archived events for the replay scenario (rows of seismic_replay_stations / seismic_replay_events). */
export interface ReplayStation { stationId: string; latitude: number; longitude: number; elevationM: number }
export interface ReplayEvent {
  eventRef: string; triggerTime: string; stations: readonly string[]; pickQuality: Record<string, string>; pickSpreadS: number | null;
  /** SeismicReading records exactly as in data/processed/seismic_readings.json. */
  readings: readonly ({ readingId: string; stationId: string; pArrival: string; pgvCmS?: number | null } & Record<string, unknown>)[];
}
export interface ReplaySeed { citation: string; doi: string | null; source: string; stations: readonly ReplayStation[]; events: readonly ReplayEvent[] }

export const VP = 6.0, VS = 3.5, PICK_SIGMA_S = 0.2;
export const WOKWI_DEVICE = 'FKO-SC01';
export const SHAKE_FREQ_HZ = 4, SHAKE_DURATION_S = 3;
/** Below this the Wokwi firmware (0.03 g trigger) would not detect anything. */
export const MIN_SHAKE_G = 0.04, MAX_SHAKE_G = 0.6;

export const PRESETS: Record<string, { lat: number; lon: number; depthKm: number; label: string }> = {
  east_flank: { lat: 4.190, lon: 9.215, depthKm: 6, label: 'East flank (above Buea)' },
  summit: { lat: 4.203, lon: 9.170, depthKm: 7, label: 'Summit' },
  north_west: { lat: 4.270, lon: 9.100, depthKm: 6, label: 'North-west flank' },
};

/**
 * Target level → what the source must produce (PRD §7.3 rules in fusion.ts):
 *   2–4: expected MMI in the nearest town (light ≈ III, moderate ≈ IV, strong ≈ VI);
 *   5  : MMI VIII at the nearest station (instrumental max ≥ VIII).
 * The PGV at 10 km is solved per epicentre, so every preset reaches its level.
 */
const TARGET_TOWN_MMI: Record<number, number> = { 2: 3.0, 3: 4.4, 4: 5.8 };
const TARGET_STATION_MMI_L5 = 8.3;
/** Levels 2–3 need at most 2 felt-validated towns (3 or more make it Level 4). */
const MAX_FELT_TOWNS_LOW_LEVEL = 2;

function solvePgvAt10Km(level: number, ep: { lat: number; lon: number; depthKm: number }, stations: NetSensor[], zones: NetZone[]): number {
  const st = stations.map((s) => hypocentralKm(ep.lat, ep.lon, ep.depthKm, s.lat, s.lon, s.elevationM)).sort((a, b) => a - b)[0];
  const town = zones.filter((z) => z.id !== 'other')
    .map((z) => ({ z, r: hypocentralKm(ep.lat, ep.lon, ep.depthKm, z.lat, z.lon, z.elevationM) })).sort((a, b) => a.r - b.r)[0];
  const at = (pgv10: number) => {
    const ref = mmiFromPgv(pgv10 * (10 / Math.max(st, 1)));
    return level >= 5 ? ref : attenuate(ref, st, town.r, town.z.siteCorrection);
  };
  const target = level >= 5 ? TARGET_STATION_MMI_L5 : TARGET_TOWN_MMI[level];
  let lo = Math.log(0.001), hi = Math.log(2000);
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (at(Math.exp(mid)) < target) lo = mid; else hi = mid; }
  return round(Math.exp(hi), 4);
}

export interface SimParams {
  scenario: 'replay_xb' | 'synthetic';
  preset?: string | null;
  epicenter?: { lat: number; lon: number } | null;
  depthKm?: number | null;
  level?: number | null;
  xbEventRef?: string | null;
  includeWokwi: boolean;
  includeReports: boolean;
  nReports: number;
  fakeRatio: number;
  allowVirtual: boolean;
  leadS: number;
  reportWindowS: number;
  /** Genuine reports sent after the first wave, one every LATE_GAP_S, in towns the crowd already validated. */
  lateReports: number;
}

export const DEFAULT_PARAMS: SimParams = {
  scenario: 'synthetic', preset: 'east_flank', epicenter: null, depthKm: null, level: 3, xbEventRef: null,
  // Reports arrive 15–30 s after the origin, then 6 late ones every 6 s (36–66 s): a default run (10 s lead) ends in
  // about 100 s with fusion and the AI analyses.
  includeWokwi: true, includeReports: true, nReports: 20, fakeRatio: 0.15, allowVirtual: true, leadS: 10, reportWindowS: 30, lateReports: 6,
};
/** Late reports start this long after the report window and are this far apart (≥ the 5 s gap between AI analyses). */
export const LATE_START_S = 6;
export const LATE_GAP_S = 6;

export interface PlannedPick {
  due: number; stationId: string; provenance: 'real_xb_2005_2007' | 'synthetic_physics_based';
  /** SeismicReading body, exactly what ingest-station accepts. */
  reading: Record<string, unknown>;
}
export interface PlannedScope {
  deviceCode: string; lat: number; lon: number; expectedAt: number; distanceKm: number;
  amplitudeG: number; physicalG: number; floorApplied: boolean; azimuthDeg: number; displacementMm: number; direction: string;
}
export type ReportKind = 'genuine' | 'duplicate' | 'far_above' | 'far_no_backing';
export interface PlannedReport {
  due: number; label: string; kind: ReportKind; channel: 'app' | 'sms'; phone: string; zoneId: string; shaking: Shaking;
  feltAt: number; expectedMmi: number | null; expect: 'linked' | 'review' | 'duplicate';
}
export interface SimPlan {
  scenario: SimParams['scenario']; originMs: number;
  epicenter: { lat: number; lon: number; depthKm: number; source: 'chosen' | 'xb_relocated' };
  level: number | null; pgvAt10Km: number | null;
  xb: { eventRef: string; citation: string; originalOrigin: string; shiftS: number; source: string } | null;
  picks: PlannedPick[]; scope: PlannedScope | null; reports: PlannedReport[];
}

const isoOf = (ms: number) => new Date(Math.round(ms)).toISOString();
const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

/** Peak displacement (mm) the firmware estimates from a peak acceleration, assuming a 4 Hz dominant frequency. */
export function displacementMmFromG(g: number, freqHz = SHAKE_FREQ_HZ): number {
  return round((g * 9.80665) / (2 * Math.PI * freqHz) ** 2 * 1000, 3);
}

/** 8-way label of a horizontal direction (deg from north). */
export function compass8(deg: number): string {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

interface RefStation { lat: number; lon: number; elevationM: number; mmi: number; pgv: number; r: number }

/** Expected MMI at a place from the nearest instrument (same attenuation as fusion.ts). */
function expectedMmiAt(ref: RefStation | null, ep: { lat: number; lon: number; depthKm: number }, z: NetZone): number | null {
  if (!ref) return null;
  return attenuate(ref.mmi, ref.r, hypocentralKm(ep.lat, ep.lon, ep.depthKm, z.lat, z.lon, z.elevationM), z.siteCorrection);
}

export function buildPlan(p: SimParams, nowMs: number, runId: string, sensors: NetSensor[] = FKO_SENSORS, zones: NetZone[] = ZONES,
  replay: ReplaySeed | null = null): SimPlan {
  const tag = 'sim' + runId.replace(/-/g, '').slice(0, 8);
  const seed = hashString(runId);
  const originMs = nowMs + p.leadS * 1000;
  let epicenter: SimPlan['epicenter'];
  let picks: PlannedPick[] = [];
  let ref: RefStation | null = null;
  let xb: SimPlan['xb'] = null;
  let level: number | null = null, pgv10: number | null = null;

  if (p.scenario === 'replay_xb') {
    if (!replay || !replay.events.length) throw new Error('No real replay events: seed seismic_replay_events first (bun scripts/seed_replay_events.ts)');
    const ev = replay.events.find((e) => e.eventRef === p.xbEventRef) ?? replay.events[0];
    const st = new Map(replay.stations.map((s) => [s.stationId, s]));
    const rs = ev.readings.map((r) => ({ r, s: st.get(r.stationId)! })).filter((x) => x.s);
    const p0 = Math.min(...rs.map((x) => Date.parse(x.r.pArrival)));
    // Where and when the archived event happened, by the same grid search the fusion engine uses.
    const sol = locate(rs.map((x) => ({ lat: x.s.latitude, lon: x.s.longitude, elevationM: x.s.elevationM, p: (Date.parse(x.r.pArrival) - p0) / 1000, s: null })),
      { model: { vpKmS: DEFAULT_SETTINGS.vpKmS, vsKmS: DEFAULT_SETTINGS.vsKmS }, grid: DEFAULT_SETTINGS.grid, fixedDepthKm: DEFAULT_SETTINGS.fixedDepthKmWith3Stations });
    const originalOrigin = p0 + sol.originTime * 1000;
    const shift = originMs - originalOrigin;
    epicenter = { lat: sol.lat, lon: sol.lon, depthKm: sol.depthKm, source: 'xb_relocated' };
    xb = { eventRef: ev.eventRef, citation: replay.citation, originalOrigin: isoOf(originalOrigin), shiftS: Math.round(shift / 1000), source: replay.source };
    picks = rs.map(({ r, s }) => {
      const pa = Date.parse(r.pArrival) + shift;
      return {
        due: pa, stationId: r.stationId, provenance: 'real_xb_2005_2007' as const,
        reading: {
          ...r, readingId: `${tag}-${r.readingId}`.slice(0, 64), recordedAt: isoOf(pa), pArrival: isoOf(pa), sArrival: null,
          source: 'replay', replayOf: r.readingId, originalPArrival: r.pArrival, citation: replay.doi ?? replay.citation,
        },
      };
    });
    const withMmi = rs.filter((x) => x.r.pgvCmS != null).map((x) => ({
      lat: x.s.latitude, lon: x.s.longitude, elevationM: x.s.elevationM, mmi: mmiFromPgv(x.r.pgvCmS as number), pgv: x.r.pgvCmS as number,
      r: hypocentralKm(sol.lat, sol.lon, sol.depthKm, x.s.latitude, x.s.longitude, x.s.elevationM),
    })).sort((a, b) => a.r - b.r);
    ref = withMmi[0] ?? null;
  } else {
    const pre = PRESETS[p.preset ?? ''] ?? PRESETS.east_flank;
    const lat = p.epicenter?.lat ?? pre.lat, lon = p.epicenter?.lon ?? pre.lon;
    level = Math.min(5, Math.max(2, Math.round(p.level ?? 3)));
    epicenter = { lat, lon, depthKm: p.depthKm ?? pre.depthKm, source: 'chosen' };
    const stations = sensors.filter((s) => s.type === 'station');
    pgv10 = solvePgvAt10Km(level, epicenter, stations, zones);
    const ev = { lat, lon, depthKm: epicenter.depthKm, originMs, pgvAt10Km: pgv10 };
    picks = stations.map((s, i) => {
      const k = synthPicks(ev, s, { vp: VP, vs: VS, sigmaS: PICK_SIGMA_S, seed: seed + i });
      return {
        due: k.sArrival ?? k.pArrival, stationId: s.code, provenance: 'synthetic_physics_based' as const,
        reading: {
          schemaVersion: '1.0', readingId: `${tag}-${s.code}`, regionId: 'fako', stationId: s.code,
          location: { latitude: s.lat, longitude: s.lon, elevationM: s.elevationM }, recordedAt: isoOf(k.pArrival), clockSource: 'gnss',
          pArrival: isoOf(k.pArrival), sArrival: k.sArrival === null ? null : isoOf(k.sArrival),
          amplitude: { value: k.pgvCmS, unit: 'cm_s' }, pgvCmS: k.pgvCmS, dominantFrequencyHz: 4.5, mode: 'parametric', source: 'simulator',
          model: { vpKmS: VP, vsKmS: VS, pickNoiseS: PICK_SIGMA_S, pgvAt10Km: pgv10 },
        },
      };
    });
    ref = stations.map((s) => {
      const r = hypocentralKm(lat, lon, epicenter.depthKm, s.lat, s.lon, s.elevationM);
      const pgv = pgv10! * (10 / Math.max(r, 1));
      return { lat: s.lat, lon: s.lon, elevationM: s.elevationM, mmi: mmiFromPgv(pgv), pgv, r };
    }).sort((a, b) => a.r - b.r)[0];
  }
  picks.sort((a, b) => a.due - b.due);

  // Seismoscope command for the Wokwi device: fire at the expected S arrival, amplitude falling with distance.
  let scope: PlannedScope | null = null;
  const dev = sensors.find((s) => s.code === WOKWI_DEVICE);
  if (p.includeWokwi && dev) {
    const r = hypocentralKm(epicenter.lat, epicenter.lon, epicenter.depthKm, dev.lat, dev.lon, dev.elevationM);
    // Same 1/R decay as the synthetic picks; for the replay, scaled from the nearest real XB station.
    const pgvHere = pgv10 !== null ? pgv10 * (10 / Math.max(r, 1)) : ref ? ref.pgv * (Math.max(ref.r, 1) / Math.max(r, 1)) : 0;
    const physicalG = (2 * Math.PI * SHAKE_FREQ_HZ * pgvHere) / 980.665;
    const amplitudeG = round(Math.min(MAX_SHAKE_G, Math.max(MIN_SHAKE_G, physicalG)), 3);
    const az = bearingDeg(epicenter.lat, epicenter.lon, dev.lat, dev.lon);
    scope = {
      deviceCode: dev.code, lat: dev.lat, lon: dev.lon, expectedAt: Math.round(originMs + (r / VS) * 1000), distanceKm: round(r, 2),
      amplitudeG, physicalG: round(physicalG, 5), floorApplied: physicalG < MIN_SHAKE_G, azimuthDeg: Math.round(az),
      displacementMm: displacementMmFromG(amplitudeG), direction: compass8(az),
    };
  }

  const maxFelt = level !== null && level <= 3 ? MAX_FELT_TOWNS_LOW_LEVEL : Infinity;
  const reports = p.includeReports ? planReports(p, originMs, epicenter, ref, zones, seed, maxFelt) : [];
  return { scenario: p.scenario, originMs, epicenter, level, pgvAt10Km: pgv10, xb, picks, scope, reports };
}

function planReports(p: SimParams, originMs: number, ep: SimPlan['epicenter'], ref: RefStation | null, zones: NetZone[], seed: number, maxFelt: number): PlannedReport[] {
  const rng = mulberry32(seed ^ 0x5eed);
  const n = Math.max(0, Math.min(60, Math.round(p.nReports)));
  const nFake = Math.min(n, Math.round(n * Math.max(0, Math.min(0.5, p.fakeRatio))));
  const nGenuine = n - nFake;
  const runDigits = String(seed % 10000).padStart(4, '0');
  let idx = 0;
  const phone = () => `+9996${runDigits}${String(++idx).padStart(3, '0')}`;
  const win = Math.max(20, Math.min(90, p.reportWindowS));
  const feltAt = (k: number, total: number) => Math.round(originMs + (15 + (win - 15) * (total <= 1 ? 0 : k / (total - 1))) * 1000 + rng() * 1500);

  const places = zones.filter((z) => z.id !== 'other').map((z) => ({
    z, dist: haversineKm(ep.lat, ep.lon, z.lat, z.lon), mmi: expectedMmiAt(ref, ep, z),
  })).sort((a, b) => a.dist - b.dist);
  const idxOf = (m: number | null) => (m === null ? 0 : mmiToShakingIndex(m));

  // Genuine: up to 6 per town, nearest towns first. 5 distinct reporters validate a town as "felt" (fusion.ts),
  // so beyond `maxFelt` towns each town gets at most 4 reports.
  const genuine: (Omit<PlannedReport, 'due' | 'feltAt'> & { k: number })[] = [];
  let zi = 0, inZone = 0;
  for (let i = 0; i < nGenuine; i++) {
    const quota = zi < maxFelt ? 6 : 4;
    if (inZone >= quota && zi < places.length - 1) { zi++; inZone = 0; }
    const place = places[zi];
    const e = idxOf(place.mmi);
    const shaking = SHAKING_BY_INDEX[inZone === 5 ? Math.max(0, e - 1) : e];
    genuine.push({ label: `${place.z.id}-${inZone + 1}`, kind: 'genuine', channel: i % 5 === 4 ? 'sms' : 'app', phone: phone(), zoneId: place.z.id,
      shaking, expectedMmi: place.mmi === null ? null : round(place.mmi, 1), expect: 'linked', k: inZone * 100 + zi });
    inZone++;
  }
  // Interleave towns in time so the stream looks like a real crowd.
  const order = genuine.sort((a, b) => a.k - b.k).map(({ k: _k, ...g }) => g);
  const out: PlannedReport[] = order.map((g, k) => { const t = feltAt(k, order.length + nFake); return { ...g, feltAt: t, due: t }; });

  // Fakes: a duplicate, one far above the expected level nearby, one far away without instrument backing.
  const kinds: ReportKind[] = ['duplicate', 'far_above', 'far_no_backing'];
  for (let f = 0; f < nFake; f++) {
    const kind = kinds[f % kinds.length];
    const k = order.length + f;
    if (kind === 'duplicate' && out.length > 0) {
      const src = out[f % out.length];
      // Re-sent a few seconds after the original (same phone, other channel), never after the report window.
      const t = Math.min(Math.max(src.feltAt + 8_000, feltAt(k, order.length + nFake)), originMs + (win + 1.5) * 1000);
      out.push({ ...src, label: `duplicate-of-${src.label}`, kind, channel: src.channel === 'app' ? 'sms' : 'app', feltAt: t, due: t, expect: 'duplicate' });
      continue;
    }
    if (kind === 'far_no_backing' || (kind === 'duplicate' && out.length === 0)) {
      const place = places[places.length - 1];
      const shaking: Shaking = 'strong';
      const implausible = place.mmi !== null && SHAKING_TO_MMI[shaking] >= place.mmi + DEFAULT_SETTINGS.implausibleDelta;
      const t = feltAt(k, order.length + nFake);
      out.push({ label: `far-${place.z.id}-no-instrument`, kind: 'far_no_backing', channel: 'app', phone: phone(), zoneId: place.z.id, shaking,
        expectedMmi: place.mmi === null ? null : round(place.mmi, 1), expect: implausible ? 'review' : 'linked', feltAt: t, due: t });
      continue;
    }
    // far_above: the populated zone where "severe" is furthest above what the instruments predict.
    const near = places.slice(0, Math.max(1, Math.min(places.length, zi + 1)));
    const place = near.reduce((a, b) => ((a.mmi ?? 0) <= (b.mmi ?? 0) ? a : b));
    const implausible = place.mmi !== null && SHAKING_TO_MMI.severe >= place.mmi + DEFAULT_SETTINGS.implausibleDelta;
    const t = feltAt(k, order.length + nFake);
    out.push({ label: `${place.z.id}-far-above-expected`, kind: 'far_above', channel: 'app', phone: phone(), zoneId: place.z.id, shaking: 'severe',
      expectedMmi: place.mmi === null ? null : round(place.mmi, 1), expect: implausible ? 'review' : 'linked', feltAt: t, due: t });
  }

  // Late reports: people who report after the first wave, only in towns the crowd already validated (≥ 5 genuine
  // reporters), with the shaking expected there. The evidence keeps growing while the level and the confidence stay the
  // same, so the AI re-reads a settled event several times: the recommendation needs 4 analyses that agree. Synthetic
  // runs only (the replayed XB micro-earthquakes were not felt).
  const perTown = new Map<string, number>();
  for (const g of order) perTown.set(g.zoneId, (perTown.get(g.zoneId) ?? 0) + 1);
  const validated = places.filter((pl) => (perTown.get(pl.z.id) ?? 0) >= 5 && idxOf(pl.mmi) > 0);
  const nLate = p.scenario === 'synthetic' && validated.length ? Math.max(0, Math.min(10, Math.round(p.lateReports))) : 0;
  for (let i = 0; i < nLate; i++) {
    const place = validated[i % validated.length];
    const t = Math.round(originMs + (win + LATE_START_S + i * LATE_GAP_S) * 1000 + rng() * 800);
    out.push({ label: `${place.z.id}-late-${i + 1}`, kind: 'genuine', channel: i % 3 === 2 ? 'sms' : 'app', phone: phone(), zoneId: place.z.id,
      shaking: SHAKING_BY_INDEX[idxOf(place.mmi)], expectedMmi: place.mmi === null ? null : round(place.mmi, 1), expect: 'linked', feltAt: t, due: t });
  }
  return out.sort((a, b) => a.due - b.due);
}

/** Validates and completes dashboard input. Throws Error(message) on bad input. */
export function normalizeParams(input: Record<string, unknown>, replay: ReplaySeed | null = null): SimParams {
  const b = input as Partial<SimParams> & Record<string, unknown>;
  const scenario = b.scenario === 'replay_xb' ? 'replay_xb' : b.scenario === 'synthetic' || b.scenario === undefined ? 'synthetic' : null;
  if (!scenario) throw new Error('scenario must be replay_xb or synthetic');
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  let epicenter: SimParams['epicenter'] = null;
  if (b.epicenter && typeof b.epicenter === 'object') {
    const e = b.epicenter as { lat?: unknown; lon?: unknown };
    const lat = num(e.lat, NaN), lon = num(e.lon, NaN);
    const g = DEFAULT_SETTINGS.grid;
    if (!(lat >= g.minLat && lat <= g.maxLat && lon >= g.minLon && lon <= g.maxLon)) throw new Error(`epicenter must be inside ${g.minLat}–${g.maxLat} N, ${g.minLon}–${g.maxLon} E`);
    epicenter = { lat, lon };
  }
  const preset = typeof b.preset === 'string' && PRESETS[b.preset] ? b.preset : DEFAULT_PARAMS.preset;
  const refs = (replay?.events ?? []).map((e) => e.eventRef);
  const xbEventRef = typeof b.xbEventRef === 'string' && refs.includes(b.xbEventRef) ? b.xbEventRef : refs[0] ?? null;
  return {
    scenario, preset, epicenter, xbEventRef,
    depthKm: b.depthKm == null ? null : Math.min(20, Math.max(1, num(b.depthKm, 6))),
    level: Math.min(5, Math.max(2, Math.round(num(b.level, 3)))),
    includeWokwi: bool(b.includeWokwi, true), includeReports: bool(b.includeReports, true),
    nReports: Math.min(40, Math.max(0, Math.round(num(b.nReports, DEFAULT_PARAMS.nReports)))),
    fakeRatio: Math.min(0.5, Math.max(0, num(b.fakeRatio, DEFAULT_PARAMS.fakeRatio))),
    allowVirtual: bool(b.allowVirtual, true),
    leadS: Math.min(30, Math.max(5, num(b.leadS, DEFAULT_PARAMS.leadS))),
    reportWindowS: Math.min(90, Math.max(20, num(b.reportWindowS, DEFAULT_PARAMS.reportWindowS))),
    lateReports: Math.min(10, Math.max(0, Math.round(num(b.lateReports, DEFAULT_PARAMS.lateReports)))),
  };
}

export function xbEvents(replay: ReplaySeed | null) {
  return (replay?.events ?? []).map((e) => ({ eventRef: e.eventRef, triggerTime: e.triggerTime, stations: e.stations, pickQuality: e.pickQuality }));
}
