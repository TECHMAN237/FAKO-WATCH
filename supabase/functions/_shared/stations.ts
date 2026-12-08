// Station readings: one code path for ingest-station (HTTP, device key) and simulation-start (replay in a run).
// Validation, unit handling, provenance rules and the idempotent upsert are the same for both.
import { HttpError } from './http.ts';
import { db, SensorRow } from './db.ts';
import { fieldErrors, parseTimestamp, SeismicReading, z } from './schemas.ts';

export interface IngestOptions {
  /** Simulation run the readings belong to (simulation-start only). */
  runId?: string | null;
  /** Provenance forced by a simulation run (real_xb_2005_2007 or synthetic_physics_based). */
  provenance?: string | null;
}

export interface StationIngestResult { accepted: number; duplicates: number; ids: { readingId: string; id: string }[]; receivedAt: string }

/** Validates and stores station readings. `sensorFor` authenticates (HTTP) or looks up (simulation) each station. */
export async function ingestStationReadings(items: unknown[], sensorFor: (code: string) => Promise<SensorRow>, opts: IngestOptions = {}): Promise<StationIngestResult> {
  if (items.length === 0) throw new HttpError(400, 'validation_failed', [{ field: '(root)', message: 'no readings' }]);
  if (items.length > 500) throw new HttpError(413, 'batch_too_large');

  const parsed = z.array(SeismicReading).safeParse(items);
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));

  // Authenticate each station once; nothing is stored unless every reading is valid.
  const sensors = new Map<string, SensorRow>();
  for (const code of new Set(parsed.data.map((r) => r.stationId))) sensors.set(code, await sensorFor(code));

  const rows = parsed.data.map((r, i) => {
    const se = sensors.get(r.stationId)!;
    const p = parseTimestamp(r.pArrival);
    const s = r.sArrival ? parseTimestamp(r.sArrival) : null;
    if (s && s.ms <= p.ms) throw new HttpError(400, 'validation_failed', [{ field: `${i}.sArrival`, message: 'sArrival must be after pArrival' }]);
    const unit = r.amplitude.unit;
    const pgv = r.pgvCmS ?? (unit === 'cm_s' ? r.amplitude.value : unit === 'um_s' ? r.amplitude.value / 10000 : null);
    const pga = r.pgaCmS2 ?? (unit === 'cm_s2' ? r.amplitude.value : null);
    // Synthetic sensors can never produce data labelled as real.
    const provenance = opts.provenance
      ?? (se.provenance === 'simulator' ? 'simulator' : (r.source === 'replay' || se.provenance === 'real_xb_2005_2007') ? 'replay' : (r.source ?? 'station'));
    return {
      reading_id: r.readingId, sensor_id: se.id, region_id: se.region_id,
      recorded_at: r.recordedAt ? new Date(parseTimestamp(r.recordedAt).ms).toISOString() : null,
      p_arrival: new Date(p.ms).toISOString(), s_arrival: s ? new Date(s.ms).toISOString() : null,
      amplitude: r.amplitude.value, amplitude_unit: unit, pgv_cm_s: pgv, pga_cm_s2: pga,
      dominant_freq_hz: r.dominantFrequencyHz ?? null, clock_source: r.clockSource ?? null,
      original_offset_minutes: p.offsetMinutes, buffered: r.buffered ?? false, provenance, raw: r,
      run_id: opts.runId ?? null,
    };
  });

  const { data, error } = await db().from('seismic_readings').upsert(rows, { onConflict: 'reading_id', ignoreDuplicates: true }).select('id, reading_id');
  if (error) throw new Error(error.message);
  const now = new Date().toISOString();
  // Archived XB stations stay "archived": a replay must not show them as online today.
  const live = [...sensors.values()].filter((s) => s.provenance !== 'real_xb_2005_2007').map((s) => s.id);
  if (live.length) await db().from('sensors').update({ last_seen: now, status: 'online' }).in('id', live);
  const accepted = data?.length ?? 0;
  return { accepted, duplicates: rows.length - accepted, ids: (data ?? []).map((d) => ({ readingId: d.reading_id, id: d.id })), receivedAt: now };
}

/** Sensor lookup for trusted server code (simulation runs): no device key, but the type is still checked. */
export async function sensorByCode(code: string, type?: 'station' | 'seismoscope'): Promise<SensorRow> {
  const { data, error } = await db().from('sensors').select('id, code, type, lat, lon, elevation_m, provenance, ingest_key_hash, region_id').eq('code', code).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(400, 'unknown_device', { code });
  if (type && data.type !== type) throw new HttpError(400, 'wrong_device_type', { expected: type, got: data.type });
  return data as SensorRow;
}
