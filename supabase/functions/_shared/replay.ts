// Real archived events for the "Replay real XB event" scenario, read from the database (no local file):
// seismic_replay_stations + seismic_replay_events, loaded from data/processed by scripts/seed_replay_events.ts.
import { db } from './db.ts';
import type { ReplaySeed } from './simplan.ts';

export const REPLAY_SOURCE = 'seismic_replay_events';
const TTL_MS = 60_000;
let cache: { at: number; seed: ReplaySeed } | null = null;

/** The replay seed from the database (cached 60 s per worker). Events with no readings are left out. */
export async function loadReplaySeed(): Promise<ReplaySeed> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.seed;
  const [st, ev] = await Promise.all([
    db().from('seismic_replay_stations').select('station_id, latitude, longitude, elevation_m').order('station_id'),
    db().from('seismic_replay_events').select('event_ref, trigger_time, stations, pick_quality, pick_spread_s, readings, citation, doi')
      .eq('provenance', 'real_xb_2005_2007').order('trigger_time'),
  ]);
  if (st.error) throw new Error(`seismic_replay_stations: ${st.error.message}`);
  if (ev.error) throw new Error(`seismic_replay_events: ${ev.error.message}`);
  const events = (ev.data ?? []).filter((e) => Array.isArray(e.readings) && e.readings.length > 0);
  const seed: ReplaySeed = {
    source: REPLAY_SOURCE,
    citation: events[0]?.citation ?? '',
    doi: events[0]?.doi ?? null,
    stations: (st.data ?? []).map((s) => ({ stationId: s.station_id, latitude: s.latitude, longitude: s.longitude, elevationM: s.elevation_m ?? 0 })),
    events: events.map((e) => ({
      eventRef: e.event_ref, triggerTime: e.trigger_time, stations: e.stations ?? [], pickQuality: e.pick_quality ?? {},
      pickSpreadS: e.pick_spread_s, readings: e.readings,
    })),
  };
  cache = { at: Date.now(), seed };
  return seed;
}
