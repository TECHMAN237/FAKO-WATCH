// Simulation planner → fusion engine, offline. Run with: bun test supabase/functions/tests
import { describe, expect, test } from 'bun:test';
import { buildPlan, DEFAULT_PARAMS, displacementMmFromG, LATE_GAP_S, LATE_START_S, normalizeParams, PRESETS, SimParams, SimPlan } from '../_shared/simplan.ts';
import { FusionInput, runFusion } from '../_shared/fusion.ts';
import { FKO_SENSORS, ZONES } from '../_shared/network.ts';
import { SHAKING_TO_MMI } from '../_shared/intensity.ts';
// Offline copy of the events simulation-start reads from seismic_replay_events (scripts/build_sim_seed.ts).
import { XB_SEED } from './fixtures/xb_seed.ts';

const NOW = Date.UTC(2026, 11, 8, 10, 0, 0);

function fusionInput(plan: SimPlan): FusionInput {
  const sensors = [
    ...FKO_SENSORS.map((s) => ({ id: s.code, code: s.code, type: s.type, lat: s.lat, lon: s.lon, elevationM: s.elevationM, status: 'online' as const, faultFlag: false, noiseLevel: null })),
    ...XB_SEED.stations.map((s) => ({ id: s.stationId, code: s.stationId, type: 'station' as const, lat: s.latitude, lon: s.longitude, elevationM: s.elevationM, status: 'archived' as const, faultFlag: false, noiseLevel: null })),
  ];
  const picks = plan.picks.map((p) => {
    const r = p.reading as any;
    return { id: r.readingId, sensorId: p.stationId, pArrival: Date.parse(r.pArrival), sArrival: r.sArrival ? Date.parse(r.sArrival) : null,
      amplitude: r.amplitude.value, pgvCmS: r.pgvCmS ?? null, pgaCmS2: null, provenance: p.provenance };
  });
  const scopes = plan.scope ? [{ id: 'scope-1', sensorId: plan.scope.deviceCode, measuredAt: plan.scope.expectedAt, uncertaintyS: 1, peakMm: plan.scope.displacementMm, provenance: 'virtual' }] : [];
  const reports = plan.reports.map((r) => ({
    id: r.label + ':' + r.phone, reporterId: r.phone, zoneId: r.zoneId, lat: null, lon: null, feltAt: r.feltAt, shaking: r.shaking, mmi: SHAKING_TO_MMI[r.shaking],
    baseWeight: 0.5, flags: r.kind === 'duplicate' ? ['duplicate'] : [], status: r.kind === 'duplicate' ? 'duplicate' : 'pending',
    analystReviewed: false, trustedObserver: false, visibleSigns: [], provenance: 'simulated_report',
  }));
  const zones = ZONES.map((z) => ({ id: z.id, name: z.name, lat: z.lat, lon: z.lon, elevationM: z.elevationM, band: z.band, siteCorrection: z.siteCorrection }));
  return { sensors, picks, scopes, reports, zones, existing: [], now: plan.originMs + 120_000 };
}

function run(p: Partial<SimParams>) {
  const plan = buildPlan({ ...DEFAULT_PARAMS, ...p }, NOW, '7f3a9c1e-0000-4000-8000-000000000001', undefined, undefined, XB_SEED);
  const out = runFusion(fusionInput(plan));
  const main = out.events.slice().sort((a, b) => (b.stationCount + b.seismoscopeCount) - (a.stationCount + a.seismoscopeCount))[0];
  return { plan, out, main };
}

describe('simulation planner', () => {
  test('params are validated and clamped', () => {
    const p = normalizeParams({ scenario: 'synthetic', level: 9, nReports: 500, fakeRatio: 2 });
    expect(p.level).toBe(5);
    expect(p.nReports).toBe(40);
    expect(p.fakeRatio).toBe(0.5);
    expect(() => normalizeParams({ scenario: 'bogus' })).toThrow();
    expect(() => normalizeParams({ epicenter: { lat: 5, lon: 9.2 } })).toThrow();
  });

  test('replay events come from the seed passed in (the database at run time), never from a bundled file', () => {
    expect(normalizeParams({ scenario: 'replay_xb', xbEventRef: XB_SEED.events[1].eventRef }, XB_SEED).xbEventRef).toBe(XB_SEED.events[1].eventRef);
    expect(normalizeParams({ scenario: 'replay_xb', xbEventRef: 'not-a-real-event' }, XB_SEED).xbEventRef).toBe(XB_SEED.events[0].eventRef);
    expect(normalizeParams({ scenario: 'replay_xb' }, null).xbEventRef).toBeNull();
    const p = normalizeParams({ scenario: 'replay_xb' }, XB_SEED);
    expect(() => buildPlan(p, NOW, '7f3a9c1e-0000-4000-8000-000000000002')).toThrow(/seismic_replay_events/);
    expect(() => buildPlan(p, NOW, '7f3a9c1e-0000-4000-8000-000000000002', undefined, undefined, { ...XB_SEED, events: [] })).toThrow();
  });

  test('displacement estimate matches the firmware formula (a / (2π·4 Hz)²)', () => {
    expect(displacementMmFromG(0.12)).toBeCloseTo(1.863, 2);
  });

  test('synthetic run: 5 stations in time order, one Wokwi command after the origin, reports with fakes', () => {
    const { plan } = run({});
    expect(plan.picks.length).toBe(5);
    expect(plan.picks.every((p, i) => i === 0 || p.due >= plan.picks[i - 1].due)).toBe(true);
    expect(plan.scope!.expectedAt).toBeGreaterThan(plan.originMs);
    expect(plan.scope!.amplitudeG).toBeGreaterThanOrEqual(0.04);
    expect(plan.reports.length).toBe(20 + DEFAULT_PARAMS.lateReports);
    expect(plan.reports.filter((r) => r.kind !== 'genuine').length).toBe(3);
    // The whole run must fit in the Edge Function budget: last report ≤ lead + window + late phase + 2 s.
    const lateEnd = LATE_START_S + (DEFAULT_PARAMS.lateReports - 1) * LATE_GAP_S;
    expect(Math.max(...plan.reports.map((r) => r.due)) - NOW).toBeLessThanOrEqual((DEFAULT_PARAMS.leadS + DEFAULT_PARAMS.reportWindowS + lateEnd + 2) * 1000);
  });

  test('late reports: after the first wave, ≥ 6 s apart, only in towns the crowd already validated', () => {
    const { plan } = run({});
    const late = plan.reports.filter((r) => r.label.includes('-late-'));
    expect(late.length).toBe(DEFAULT_PARAMS.lateReports);
    const firstWaveEnd = Math.max(...plan.reports.filter((r) => !r.label.includes('-late-')).map((r) => r.due));
    expect(Math.min(...late.map((r) => r.due))).toBeGreaterThan(firstWaveEnd);
    late.slice(1).forEach((r, i) => expect(r.due - late[i].due).toBeGreaterThanOrEqual((LATE_GAP_S - 1) * 1000));
    const firstWave = plan.reports.filter((r) => r.kind === 'genuine' && !r.label.includes('-late-'));
    for (const r of late) expect(firstWave.filter((g) => g.zoneId === r.zoneId).length).toBeGreaterThanOrEqual(5);
    expect(run({ lateReports: 0 }).plan.reports.length).toBe(20);
  });

  for (const preset of Object.keys(PRESETS)) {
    for (const level of [2, 3, 4, 5]) {
      test(`synthetic ${preset} level ${level} → one confirmed felt event at that level`, () => {
        const { main, out, plan } = run({ preset, level });
        expect(main.status).toBe('confirmed');
        expect(main.stationCount).toBe(5);
        expect(main.seismoscopeCount).toBe(1);
        expect(main.level).toBe(level);
        expect(main.classification).toBe(level >= 2 ? 'felt' : 'instrumental_only');
        for (const r of plan.reports.filter((x) => x.kind !== 'genuine' && x.kind !== 'duplicate')) {
          const u = out.reportUpdates.find((x) => x.id === r.label + ':' + r.phone)!;
          expect(u.status).toBe(r.expect);
        }
      });
    }
  }

  test('level 3 → automatic alert path, level 4 → approval path', async () => {
    const { decideAlerts, DEFAULT_RULE } = await import('../_shared/alerts.ts');
    for (const [level, type] of [[3, 'alert'], [4, 'pending_approval']] as const) {
      const { main } = run({ level });
      const sourceTypes = (main.sourceSupport.stations > 0 ? 1 : 0) + (main.sourceSupport.seismoscopes > 0 ? 1 : 0) + (main.sourceSupport.feltZones > 0 ? 1 : 0);
      const actions = decideAlerts({ id: 'x', level: main.level, confidence: main.confidence, status: main.status, classification: main.classification,
        instrumental: main.sourceSupport.instrumental, ground: main.sourceSupport.ground, sourceTypes, predictedMaxMmi: main.predictedMaxMmi,
        affectedZones: main.affectedZones, previous: [], now: NOW }, DEFAULT_RULE);
      expect(actions.some((a) => a.type === type)).toBe(true);
    }
  });

  test('replay XB: real picks re-timed only, real amplitudes, Wokwi amplitude raised to the detection floor', () => {
    for (const ev of XB_SEED.events) {
      const { plan, main } = run({ scenario: 'replay_xb', xbEventRef: ev.eventRef });
      expect(plan.picks.length).toBe(ev.readings.length);
      for (const p of plan.picks) {
        const orig = ev.readings.find((r) => r.readingId === (p.reading as any).replayOf)!;
        expect((p.reading as any).amplitude).toEqual(orig.amplitude);
        expect((p.reading as any).pgvCmS).toBe(orig.pgvCmS);
        expect(p.provenance).toBe('real_xb_2005_2007');
      }
      // Relative timing kept exactly.
      const rel = (xs: number[]) => xs.map((x) => x - xs[0]);
      expect(rel(plan.picks.map((p) => Date.parse((p.reading as any).pArrival)))).toEqual(
        rel(ev.readings.map((r) => Date.parse(r.pArrival)).sort((a, b) => a - b)));
      expect(plan.scope!.floorApplied).toBe(true);
      // Not felt: the honest outcome is an instrument-only event, no alert level.
      expect(main.classification).not.toBe('felt');
    }
  });
});
