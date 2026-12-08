// Unit tests for the deterministic core. Run: bun test supabase/functions/tests
import { describe, expect, test } from 'bun:test';
import { haversineKm, mulberry32, gaussian } from '../_shared/geo.ts';
import { locate, uncertaintyRadiusKm } from '../_shared/locate.ts';
import { DEFAULT_SETTINGS, FusionInput, PickIn, ReportIn, runFusion, ScopeIn, SensorIn } from '../_shared/fusion.ts';
import { mmiFromPgv } from '../_shared/intensity.ts';
import { parseSms, smsReply } from '../_shared/sms.ts';
import { DEFAULT_RULES, updateTrust, validateReport, ZoneRef } from '../_shared/reports.ts';
import { decideAlerts, DEFAULT_RULE, alertMessage, smsSegments } from '../_shared/alerts.ts';
import { ussdStep } from '../_shared/ussd.ts';
import { FKO_SENSORS, ZONES } from '../_shared/network.ts';
import { synthPicks } from '../_shared/synthetic.ts';

const STATIONS = FKO_SENSORS.filter((s) => s.type === 'station');
const model = { vpKmS: DEFAULT_SETTINGS.vpKmS, vsKmS: DEFAULT_SETTINGS.vsKmS };
const T0 = Date.UTC(2026, 11, 7, 18, 14, 0);
const EVENT = { lat: 4.205, lon: 9.165, depthKm: 5, originMs: T0, pgvAt10Km: 4 };

function locPicks(stations = STATIONS, sigma = 0, seed = 1, withS = true) {
  return stations.map((st, i) => {
    const k = synthPicks(EVENT, st, { sigmaS: sigma, seed: seed * 100 + i, withS });
    return { lat: st.lat, lon: st.lon, elevationM: st.elevationM, p: (k.pArrival - T0) / 1000, s: k.sArrival === null ? null : (k.sArrival - T0) / 1000 };
  });
}

describe('locate_epicenter (grid search)', () => {
  test('noise-free synthetic event, 5 stations with P and S: within 1 km and origin within 0.5 s', () => {
    const sol = locate(locPicks(), { model, grid: DEFAULT_SETTINGS.grid });
    expect(haversineKm(sol.lat, sol.lon, EVENT.lat, EVENT.lon)).toBeLessThan(1);
    expect(Math.abs(sol.originTime)).toBeLessThan(0.5);
    expect(Math.abs(sol.depthKm - EVENT.depthKm)).toBeLessThanOrEqual(2);
  });
  test('3 stations, depth fixed at 5 km (PRD COR-02 criterion 1): within 1 km', () => {
    const three = [STATIONS[0], STATIONS[2], STATIONS[4]];
    const sol = locate(locPicks(three), { model, grid: DEFAULT_SETTINGS.grid, fixedDepthKm: 5 });
    expect(haversineKm(sol.lat, sol.lon, EVENT.lat, EVENT.lon)).toBeLessThan(1);
  });
  test('P picks only (like the real XB data), 4 stations: within 2 km', () => {
    const sol = locate(locPicks(STATIONS.slice(0, 4), 0, 1, false), { model, grid: DEFAULT_SETTINGS.grid, fixedDepthKm: 5 });
    expect(haversineKm(sol.lat, sol.lon, EVENT.lat, EVENT.lon)).toBeLessThan(2);
  });
  test('±0.2 s pick noise over 20 runs: median error under 3 km; radius at least 1 km', () => {
    const errs: number[] = [];
    for (let run = 0; run < 20; run++) {
      const sol = locate(locPicks(STATIONS, 0.2, run + 7), { model, grid: DEFAULT_SETTINGS.grid });
      errs.push(haversineKm(sol.lat, sol.lon, EVENT.lat, EVENT.lon));
    }
    errs.sort((a, b) => a - b);
    expect(errs[10]).toBeLessThan(3);
    const picks = locPicks();
    const best = locate(picks, { model, grid: DEFAULT_SETTINGS.grid });
    const r = uncertaintyRadiusKm(picks, { model, grid: DEFAULT_SETTINGS.grid }, best, { runs: 20, pickSigmaS: 0.2, minRadiusKm: 1, seed: 42 });
    expect(r).toBeGreaterThanOrEqual(1);
  });
});

describe('intensity', () => {
  test('PGV 2.0 cm/s gives MMI 4.2 (PRD COR-04 criterion 3)', () => {
    expect(Math.round(mmiFromPgv(2.0) * 10) / 10).toBe(4.2);
  });
});

// ── Fusion: confidence, status, level ──────────────────────────────────────
const sensors: SensorIn[] = FKO_SENSORS.map((s, i) => ({ id: 's' + i, code: s.code, type: s.type, lat: s.lat, lon: s.lon, elevationM: s.elevationM, status: 'online', faultFlag: false, noiseLevel: null }));
const stationSensors = sensors.filter((s) => s.type === 'station');
const scopeSensors = sensors.filter((s) => s.type === 'seismoscope');
const zonesIn = ZONES.map((z) => ({ id: z.id, name: z.name, lat: z.lat, lon: z.lon, elevationM: z.elevationM, band: z.band, siteCorrection: z.siteCorrection }));

function picksFor(n: number): PickIn[] {
  return stationSensors.slice(0, n).map((s, i) => {
    const k = synthPicks(EVENT, { lat: s.lat, lon: s.lon, elevationM: s.elevationM ?? 0 }, { seed: i + 1 });
    return { id: 'p' + i, sensorId: s.id, pArrival: k.pArrival, sArrival: k.sArrival, amplitude: null, pgvCmS: k.pgvCmS, pgaCmS2: null, provenance: 'simulator' };
  });
}
function scope(n = 1): ScopeIn[] {
  return scopeSensors.slice(0, n).map((s, i) => ({ id: 'x' + i, sensorId: s.id, measuredAt: T0 + 3000, uncertaintyS: 2, peakMm: 3, provenance: 'simulator' }));
}
let rid = 0;
function reports(zoneId: string, count: number, shaking: ReportIn['shaking'], opts: Partial<ReportIn> = {}): ReportIn[] {
  const mmi = { none: 1, light: 3, moderate: 4, strong: 6, severe: 7 }[shaking];
  return Array.from({ length: count }, () => {
    rid++;
    return { id: 'r' + rid, reporterId: 'u' + rid, zoneId, lat: null, lon: null, feltAt: T0 + 20_000, shaking, mmi, baseWeight: 0.5, flags: [], status: 'pending', analystReviewed: false, trustedObserver: false, visibleSigns: [], provenance: 'simulator', ...opts };
  });
}
function fuse(p: PickIn[], x: ScopeIn[], r: ReportIn[], extra: Partial<FusionInput> = {}) {
  return runFusion({ sensors, picks: p, scopes: x, reports: r, zones: zonesIn, existing: [], now: T0 + 120_000, ...extra });
}

describe('compute_confidence (INN-01)', () => {
  test('3 stations + 1 seismoscope + trusted observer + 2 felt zones → 100 (40/30/30/0)', () => {
    const rs = [...reports('buea', 6, 'moderate'), ...reports('molyko', 6, 'moderate'), ...reports('bokwango', 1, 'moderate', { trustedObserver: true })];
    const out = fuse(picksFor(3), scope(1), rs);
    expect(out.events).toHaveLength(1);
    const e = out.events[0];
    expect(e.scoreBreakdown).toMatchObject({ stations: 40, seismoscopes: 30, eyewitness: 30, penalty: 0 });
    expect(e.confidence).toBe(100);
    expect(e.status).toBe('confirmed');
    expect(e.classification).toBe('felt');
  });
  test('2 stations + 1 trusted observer → 55 (40 + 15)', () => {
    const out = fuse(picksFor(2), [], reports('bokwango', 1, 'strong', { trustedObserver: true }));
    expect(out.events[0].confidence).toBe(55);
    expect(out.events[0].locationMethod).toBe('centroid_fallback');
    expect(out.events[0].radiusKm).toBeGreaterThanOrEqual(10);
  });
  test('reports alone (3 felt zones, no instrument) → crowd_only, unverified, capped at 40', () => {
    const rs = [...reports('limbe', 6, 'severe'), ...reports('tiko', 6, 'severe'), ...reports('mutengene', 6, 'severe')];
    const out = fuse([], [], rs);
    for (const e of out.events) {
      expect(e.classification).toBe('crowd_only');
      expect(e.status).toBe('unverified');
      expect(e.confidence).toBeLessThanOrEqual(40);
      expect(e.level).toBeLessThanOrEqual(2);
    }
  });
  test('a single station trigger is noise: no event', () => {
    const out = fuse(picksFor(1), [], []);
    expect(out.events).toHaveLength(0);
    expect(out.noisePickIds).toEqual(['p0']);
  });
  test('4 stations, no reports → confirmed, instrumental_only, Level 2, ground support false', () => {
    const e = fuse(picksFor(4), [], []).events[0];
    expect(e.status).toBe('confirmed');
    expect(e.classification).toBe('instrumental_only');
    expect(e.level).toBe(2);
    expect(e.sourceSupport.ground).toBe(false);
  });
  test('an offline station near the epicentre makes the event provisional and caps confidence', () => {
    const s2 = sensors.map((s) => (s.code === 'FKO-ST01' ? { ...s, status: 'offline' as const } : s));
    const rs = [...reports('buea', 6, 'moderate'), ...reports('molyko', 6, 'moderate')];
    const out = runFusion({ sensors: s2, picks: picksFor(5).slice(1), scopes: scope(1), reports: rs, zones: zonesIn, existing: [], now: T0 + 60_000 });
    expect(out.events[0].provisional).toBe(true);
    expect(out.events[0].confidence).toBeLessThanOrEqual(DEFAULT_SETTINGS.coverageCap);
  });
  test('a report far above the expected level is flagged implausible and goes to review', () => {
    const far = reports('limbe', 1, 'severe')[0];
    const out = fuse(picksFor(5), scope(1), [...reports('buea', 6, 'moderate'), far]);
    const u = out.reportUpdates.find((x) => x.id === far.id)!;
    expect(u.flags).toContain('implausible_intensity');
    expect(u.status).toBe('review');
    expect(u.fusionChecks.some((c) => !c.ok && c.text.includes('expected'))).toBe(true);
  });
  test('idempotent: the same input gives the same events', () => {
    const rs = reports('buea', 6, 'moderate');
    const a = fuse(picksFor(5), scope(1), rs), b = fuse(picksFor(5), scope(1), rs);
    expect(JSON.stringify(a.events)).toBe(JSON.stringify(b.events));
  });
});

// ── Report validation: dedup, trust ──────────────────────────────────────
const zoneRefs: ZoneRef[] = ZONES.map((z) => ({ id: z.id, name: z.name, lat: z.lat, lon: z.lon, radiusKm: z.radiusKm }));
const baseDraft = { channel: 'app' as const, zoneId: 'buea', lat: null, lon: null, feltAt: T0, sentAt: null, receivedAt: T0 + 60_000, shaking: 'moderate' as const, visibleSigns: [] };
const who = { verified: true, trust: 0.5, trustedObserver: false };

describe('validate_report', () => {
  test('second report from the same reporter within 10 min (any channel) is a duplicate with weight 0', () => {
    const v = validateReport({ ...baseDraft, channel: 'sms' }, who, { previousFeltAt: [T0 - 4 * 60_000], reportsLast24h: 1, smsUssdLastHour: 0 }, zoneRefs);
    expect(v.status).toBe('duplicate');
    expect(v.weight).toBe(0);
    expect(v.flags).toContain('duplicate');
  });
  test('a report 30 min after the previous one is not a duplicate', () => {
    const v = validateReport(baseDraft, who, { previousFeltAt: [T0 - 30 * 60_000], reportsLast24h: 1, smsUssdLastHour: 0 }, zoneRefs);
    expect(v.status).toBe('pending');
    expect(v.lat).toBeCloseTo(4.153, 3);
  });
  test('4th SMS in one hour is rate limited (logged only)', () => {
    const v = validateReport({ ...baseDraft, channel: 'sms' }, who, { previousFeltAt: [], reportsLast24h: 3, smsUssdLastHour: 3 }, zoneRefs);
    expect(v.status).toBe('rejected');
    expect(v.flags).toContain('rate_limited');
  });
  test('out of region and future times are rejected; visible signs always go to review', () => {
    expect(validateReport({ ...baseDraft, zoneId: null, lat: 3.85, lon: 11.5 }, who, { previousFeltAt: [], reportsLast24h: 0, smsUssdLastHour: 0 }, zoneRefs).flags).toContain('out_of_region');
    expect(validateReport({ ...baseDraft, feltAt: T0 + 3600_000 }, who, { previousFeltAt: [], reportsLast24h: 0, smsUssdLastHour: 0 }, zoneRefs).status).toBe('rejected');
    expect(validateReport({ ...baseDraft, visibleSigns: ['gas_smoke'] }, who, { previousFeltAt: [], reportsLast24h: 0, smsUssdLastHour: 0 }, zoneRefs).status).toBe('review');
  });
  test('GPS far from the chosen zone: zone from GPS, weight halved, review', () => {
    const v = validateReport({ ...baseDraft, zoneId: 'limbe', lat: 4.1535, lon: 9.2405 }, who, { previousFeltAt: [], reportsLast24h: 0, smsUssdLastHour: 0 }, zoneRefs);
    expect(v.zoneId).toBe('buea');
    expect(v.flags).toContain('gps_zone_mismatch');
    expect(v.weight).toBe(0.25);
  });
  test('phone clock 12 min fast: felt time corrected', () => {
    const v = validateReport({ ...baseDraft, sentAt: T0 + 60_000 + 12 * 60_000 }, who, { previousFeltAt: [], reportsLast24h: 0, smsUssdLastHour: 0 }, zoneRefs, DEFAULT_RULES);
    expect(v.feltAt).toBe(T0 - 12 * 60_000);
    expect(v.flags).toContain('clock_corrected');
  });
});

describe('trust score', () => {
  test('0.5 + instrument match → 0.55; analyst rejection → −0.1; bounds 0.1–1; observers 1', () => {
    expect(updateTrust(0.5, 'match')).toBe(0.55);
    expect(updateTrust(0.5, 'analyst_reject')).toBe(0.4);
    expect(updateTrust(0.98, 'match')).toBe(1);
    expect(updateTrust(0.15, 'analyst_reject')).toBe(0.1);
    expect(updateTrust(0.3, 'analyst_reject', true)).toBe(1);
  });
});

// ── SMS parser ───────────────────────────────────────────────────────────
const smsZones = ZONES.map((z) => ({ id: z.id, name: z.name, aliases: z.aliases }));
describe('SMS parser', () => {
  test('FAKO 3 BUEA BOOM GAS (RES-03 criterion 1)', () => {
    expect(parseSms('FAKO 3 BUEA BOOM GAS', smsZones)).toMatchObject({ ok: true, shaking: 'strong', zoneId: 'buea', sounds: ['boom'], signs: ['gas_smoke'] });
  });
  test('"fako 2" has no zone (the sender profile fills it)', () => {
    expect(parseSms('fako 2', smsZones)).toMatchObject({ ok: true, shaking: 'moderate', zoneId: null });
  });
  test('HELLO is not a report', () => {
    expect(parseSms('HELLO', smsZones)).toMatchObject({ ok: false, reason: 'no_keyword' });
  });
  test('any order, words, French and accents', () => {
    expect(parseSms('Fako  gaz  Molyko  fort', smsZones)).toMatchObject({ ok: true, shaking: 'strong', zoneId: 'molyko', signs: ['gas_smoke'], lang: 'fr' });
    expect(parseSms('fako très fort limbé grondement cendres', smsZones)).toMatchObject({ ok: true, shaking: 'severe', zoneId: 'limbe', sounds: ['rumble'], signs: ['ash_dust'], lang: 'fr' });
    expect(parseSms('FAKO victoria rumble 4 ash T1814', smsZones)).toMatchObject({ ok: true, shaking: 'severe', zoneId: 'limbe', time: { h: 18, m: 14 } });
    expect(parseSms('FAKO BUEA', smsZones)).toMatchObject({ ok: false, reason: 'no_level' });
  });
  test('replies fit one SMS', () => {
    for (const lang of ['en', 'fr'] as const) for (const k of ['ok', 'format', 'rate_limited', 'no_zone'] as const) {
      expect(smsSegments(smsReply(k, lang, { shaking: 'strong', zone: 'Buea' })).segments).toBe(1);
    }
  });
});

// ── Alert rules ──────────────────────────────────────────────────────────
const evBase = { id: 'e1', level: 3, confidence: 80, status: 'confirmed', classification: 'felt', instrumental: true, ground: true, sourceTypes: 3, predictedMaxMmi: 5, affectedZones: ['buea'], previous: [], now: T0 };
describe('alert rules (INN-03)', () => {
  test('crowd-only → analyst review only, never an alert (FLT-01)', () => {
    const a = decideAlerts({ ...evBase, instrumental: false, classification: 'crowd_only', status: 'unverified' }, DEFAULT_RULE);
    expect(a.map((x) => x.type)).toEqual(['notify']);
  });
  test('instrument-only with predicted MMI VI → page the analyst, no alert (FLT-02)', () => {
    const a = decideAlerts({ ...evBase, ground: false, classification: 'instrumental_only', level: 2, predictedMaxMmi: 6 }, DEFAULT_RULE);
    expect(a).toEqual([expect.objectContaining({ type: 'notify', kind: 'instrument_only_page' })]);
  });
  test('Level 3 with instrumental and ground support → automatic alert', () => {
    expect(decideAlerts(evBase, DEFAULT_RULE)).toEqual([expect.objectContaining({ type: 'alert', level: 3, auto: true })]);
  });
  test('Level 4 at 82% → pending approval + responder pending SMS + analyst notified, no public alert', () => {
    const types = decideAlerts({ ...evBase, level: 4, confidence: 82 }, DEFAULT_RULE).map((x) => x.type);
    expect(types).toEqual(['pending_approval', 'responder_pending', 'notify']);
  });
  test('Level 4 at 60% → Level 3 actions and an analyst page', () => {
    const a = decideAlerts({ ...evBase, level: 4, confidence: 60 }, DEFAULT_RULE);
    expect(a[0]).toMatchObject({ type: 'alert', level: 3 });
    expect(a[1]).toMatchObject({ type: 'notify', kind: 'analyst_page' });
  });
  test('the same alert is not created twice; a raised threshold applies at once', () => {
    expect(decideAlerts({ ...evBase, previous: [{ kind: 'alert', level: 3, createdAt: T0 - 1000, status: 'sent' }] }, DEFAULT_RULE)).toEqual([]);
    expect(decideAlerts({ ...evBase, level: 4, confidence: 72 }, { ...DEFAULT_RULE, minConfidence: 75 })[0]).toMatchObject({ type: 'alert', level: 3 });
  });
  test('messages are GSM-7 and at most 2 SMS', () => {
    for (const lang of ['en', 'fr'] as const) for (const kind of ['alert', 'responder_pending', 'responder', 'all_clear', 'stand_down'] as const) {
      const m = alertMessage(kind, lang, { level: 4, confidence: 85, zones: ['Buea', 'Muea', 'Molyko'], originTime: T0 });
      const seg = smsSegments(m);
      expect(seg.gsm7).toBe(true);
      expect(seg.segments).toBeLessThanOrEqual(2);
    }
  });
});

// ── USSD ─────────────────────────────────────────────────────────────────
const ussdZones = ZONES.map((z) => ({ id: z.id, name: z.name, ussdIndex: z.ussdIndex }));
describe('USSD menu', () => {
  test('full path stores a report; abandoned or cancelled sessions store nothing', () => {
    expect(ussdStep('', ussdZones).response.startsWith('CON')).toBe(true);
    expect(ussdStep('1*1*3*3*2', ussdZones).complete).toBeNull();
    expect(ussdStep('1*1*3*3*2*2', ussdZones)).toMatchObject({ complete: null, state: 'cancelled' });
    expect(ussdStep('1*1*3*3*2*1', ussdZones).complete).toEqual({ zoneId: 'buea', shaking: 'strong', sounds: ['boom'], signs: ['gas_smoke'] });
    expect(ussdStep('1*42', ussdZones).response.startsWith('END')).toBe(true);
  });
});

// ── Fusion windows: an event that started before the window is frozen (2026-12-08 ghost events) ──
describe('frozen events at the edge of the fusion window', () => {
  // The cron window starts after the event: its picks and the event row are not loaded, but its reports (15 min margin)
  // and its seismoscope reading (10 min margin) are, already linked to it.
  const oldEvent = () => ({
    scopes: scope(1).map((x) => ({ ...x, frozen: true })),
    reports: [...reports('buea', 6, 'moderate'), ...reports('molyko', 6, 'moderate')].map((r) => ({ ...r, status: 'linked', frozen: true })),
  });
  test('reports of an event older than the window: no new crowd-only event, reports untouched', () => {
    const { scopes, reports: rs } = oldEvent();
    const out = fuse([], scopes, rs);
    expect(out.events).toHaveLength(0);
    expect(out.reportUpdates).toHaveLength(0);
    expect(out.orphanEventIds).toHaveLength(0);
  });
  test('the same input without the frozen flags is what produced the ghost events', () => {
    const { scopes, reports: rs } = oldEvent();
    const out = fuse([], scopes.map((x) => ({ ...x, frozen: false })), rs.map((r) => ({ ...r, frozen: false })));
    expect(out.events.length).toBeGreaterThan(0);
    expect(out.events.every((e) => e.classification === 'crowd_only')).toBe(true);
  });
  test('an event that started just before the window is neither re-scored from its partial picks nor orphaned', () => {
    const picks = picksFor(5).map((p, i) => ({ ...p, frozen: i < 2 })); // only the later picks fall in the window
    const frozenEvent = {
      id: 'ev-old', code: 'EV-OLD', originTime: T0, lat: EVENT.lat, lon: EVENT.lon, status: 'confirmed', classification: 'felt',
      analystOverride: false, analystLevel: null, locationHash: 'x', location: null, sourceIds: picks.map((p) => p.id), crowdZoneId: null, frozen: true,
    };
    const out = fuse(picks.map((p) => ({ ...p, frozen: true })), [], [], { existing: [frozenEvent] });
    expect(out.events.find((e) => e.matchId === 'ev-old')).toBeUndefined();
    expect(out.orphanEventIds).not.toContain('ev-old');
    expect(out.events).toHaveLength(0);
  });
  test('nothing frozen (an insert window around the event): unchanged behaviour, one confirmed event', () => {
    const rs = [...reports('buea', 6, 'moderate'), ...reports('molyko', 6, 'moderate')].map((r) => ({ ...r, frozen: false }));
    const out = fuse(picksFor(3).map((p) => ({ ...p, frozen: false })), scope(1), rs);
    expect(out.events).toHaveLength(1);
    expect(out.events[0].status).toBe('confirmed');
  });
});

// guard against an unused import warning in some runners
void mulberry32; void gaussian;
