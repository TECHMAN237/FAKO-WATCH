// POST /ingest-station — station readings (PRD ING-SEIS, §14.2). One reading, an array, or { readings: [...] } (≤ 500).
// Auth: per-device key (Authorization: Bearer <key> or x-device-key); every reading's station must match the key.
// Idempotent on readingId. Times stored in UTC with the original offset. 201 → { accepted, duplicates, ids }.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { authenticateDevice, db, SensorRow } from '../_shared/db.ts';
import { fieldErrors, parseTimestamp, SeismicReading, z } from '../_shared/schemas.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const body = await readJson(req) as unknown;
  const items = Array.isArray(body) ? body : (body as { readings?: unknown[] })?.readings ?? [body];
  if (items.length === 0) throw new HttpError(400, 'validation_failed', [{ field: '(root)', message: 'no readings' }]);
  if (items.length > 500) throw new HttpError(413, 'batch_too_large');

  const parsed = z.array(SeismicReading).safeParse(items);
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));

  // Authenticate each station once; nothing is stored unless every reading is valid.
  const sensors = new Map<string, SensorRow>();
  for (const code of new Set(parsed.data.map((r) => r.stationId))) sensors.set(code, await authenticateDevice(req, code, 'station'));

  const rows = parsed.data.map((r, i) => {
    const se = sensors.get(r.stationId)!;
    const p = parseTimestamp(r.pArrival);
    const s = r.sArrival ? parseTimestamp(r.sArrival) : null;
    if (s && s.ms <= p.ms) throw new HttpError(400, 'validation_failed', [{ field: `${i}.sArrival`, message: 'sArrival must be after pArrival' }]);
    const unit = r.amplitude.unit;
    const pgv = r.pgvCmS ?? (unit === 'cm_s' ? r.amplitude.value : unit === 'um_s' ? r.amplitude.value / 10000 : null);
    const pga = r.pgaCmS2 ?? (unit === 'cm_s2' ? r.amplitude.value : null);
    // Synthetic sensors can never produce data labelled as real.
    const provenance = se.provenance === 'simulator' ? 'simulator' : (r.source === 'replay' || se.provenance === 'real_xb_2005_2007') ? 'replay' : (r.source ?? 'station');
    return {
      reading_id: r.readingId, sensor_id: se.id, region_id: se.region_id,
      recorded_at: r.recordedAt ? new Date(parseTimestamp(r.recordedAt).ms).toISOString() : null,
      p_arrival: new Date(p.ms).toISOString(), s_arrival: s ? new Date(s.ms).toISOString() : null,
      amplitude: r.amplitude.value, amplitude_unit: unit, pgv_cm_s: pgv, pga_cm_s2: pga,
      dominant_freq_hz: r.dominantFrequencyHz ?? null, clock_source: r.clockSource ?? null,
      original_offset_minutes: p.offsetMinutes, buffered: r.buffered ?? false, provenance, raw: r,
    };
  });

  const { data, error } = await db().from('seismic_readings').upsert(rows, { onConflict: 'reading_id', ignoreDuplicates: true }).select('id, reading_id');
  if (error) throw new Error(error.message);
  const now = new Date().toISOString();
  await db().from('sensors').update({ last_seen: now, status: 'online' }).in('id', [...sensors.values()].map((s) => s.id));
  const accepted = data?.length ?? 0;
  return json({ accepted, duplicates: rows.length - accepted, ids: (data ?? []).map((d) => ({ readingId: d.reading_id, id: d.id })), receivedAt: now }, 201);
});
