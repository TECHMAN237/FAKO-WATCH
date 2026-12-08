// Synthetic station picks and seismoscope records for one event (provenance "simulator", never real).
// Usage: bun scripts/simulate_seismoscopes.ts [--lat 4.19 --lon 9.20 --depth 6 --pgv 6] [--buffered]
// Seismoscopes are sent as one batch, as an offline queue replay would be.
import { FKO_SENSORS } from '../supabase/functions/_shared/network.ts';
import { SynthEvent, synthDisplacementMm, synthPicks } from '../supabase/functions/_shared/synthetic.ts';
import { hypocentralKm } from '../supabase/functions/_shared/geo.ts';
import { arg, call, deviceKeys, flag, iso, log } from './lib.ts';

export async function sendStationPicks(ev: SynthEvent, runId: string, except: string[] = []): Promise<number> {
  const keys = deviceKeys();
  let ok = 0;
  for (const [i, st] of FKO_SENSORS.filter((s) => s.type === 'station' && !except.includes(s.code)).entries()) {
    const k = synthPicks(ev, st, { sigmaS: 0.05, seed: 11 + i });
    const r = await call('ingest-station', {
      schemaVersion: '1.0', readingId: `${runId}-${st.code}`, regionId: 'fako', stationId: st.code,
      location: { latitude: st.lat, longitude: st.lon, elevationM: st.elevationM }, recordedAt: iso(k.pArrival), clockSource: 'gnss',
      pArrival: iso(k.pArrival), sArrival: k.sArrival === null ? null : iso(k.sArrival),
      amplitude: { value: k.pgvCmS, unit: 'cm_s' }, pgvCmS: k.pgvCmS, dominantFrequencyHz: 4.5, mode: 'parametric', source: 'simulator',
    }, { Authorization: `Bearer ${keys[st.code]}` });
    if (r.status === 201) ok++; else log(`station ${st.code} → ${r.status} ${r.text.slice(0, 160)}`);
  }
  return ok;
}

export async function sendSeismoscopes(ev: SynthEvent, runId: string, buffered = false): Promise<number> {
  const keys = deviceKeys();
  const scopes = FKO_SENSORS.filter((s) => s.type === 'seismoscope');
  let ok = 0;
  // One request per device (each device has its own key); each request is a batch like an offline-queue replay.
  for (const sc of scopes) {
    const r = hypocentralKm(ev.lat, ev.lon, ev.depthKm, sc.lat, sc.lon, sc.elevationM);
    const at = ev.originMs + (r / 3.47) * 1000;
    const res = await call('ingest-seismoscope', [{
      schemaVersion: '1.0', readingId: `${runId}-${sc.code}`, regionId: 'fako', deviceId: sc.code, deviceType: 'low_cost_digital',
      recordedAt: iso(Math.round(at)), timeUncertaintyS: 1, peakDisplacementMm: synthDisplacementMm(ev, sc),
      direction: { majorAxisAzimuthDeg: 45, label: 'NE-SW' }, source: 'simulator', buffered,
    }], { Authorization: `Bearer ${keys[sc.code]}` });
    if (res.status === 201) ok++; else log(`seismoscope ${sc.code} → ${res.status} ${res.text.slice(0, 160)}`);
  }
  return ok;
}

if (import.meta.main) {
  const ev: SynthEvent = { lat: Number(arg('lat', '4.19')), lon: Number(arg('lon', '9.20')), depthKm: Number(arg('depth', '6')), originMs: Date.now() - 30_000, pgvAt10Km: Number(arg('pgv', '6')) };
  const runId = 'sim' + Date.now().toString(36);
  log(`stations: ${await sendStationPicks(ev, runId)} / 5`);
  log(`seismoscopes: ${await sendSeismoscopes(ev, runId, flag('buffered'))} / 3`);
}
