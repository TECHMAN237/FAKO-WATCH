// POST /ingest-seismoscope — seismoscope records (PRD ING-SCOPE, §14.3), single or batched (offline queue replay, ≤ 500).
// Idempotent thanks to unique (sensor_id, measured_at). Updates sensors.last_seen.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { authenticateDevice, db, SensorRow } from '../_shared/db.ts';
import { fieldErrors, parseTimestamp, SeismoscopeReading, z } from '../_shared/schemas.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const body = await readJson(req) as unknown;
  const items = Array.isArray(body) ? body : (body as { readings?: unknown[] })?.readings ?? [body];
  if (items.length === 0) throw new HttpError(400, 'validation_failed', [{ field: '(root)', message: 'no readings' }]);
  if (items.length > 500) throw new HttpError(413, 'batch_too_large');
  const parsed = z.array(SeismoscopeReading).safeParse(items);
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));

  const sensors = new Map<string, SensorRow>();
  for (const code of new Set(parsed.data.map((r) => r.deviceId))) sensors.set(code, await authenticateDevice(req, code, 'seismoscope'));

  const rows = parsed.data.map((r) => {
    const se = sensors.get(r.deviceId)!;
    const t = parseTimestamp(r.recordedAt);
    const dir = typeof r.direction === 'string' ? { label: r.direction, az: null } : r.direction ? { label: r.direction.label ?? null, az: r.direction.majorAxisAzimuthDeg } : { label: null, az: null };
    const provenance = se.provenance === 'simulator' ? 'simulator' : (r.source ?? 'device');
    return {
      reading_id: r.readingId ?? null, sensor_id: se.id, region_id: se.region_id, measured_at: new Date(t.ms).toISOString(),
      time_uncertainty_s: r.timeUncertaintyS ?? (r.deviceType === 'mechanical' ? 300 : 1),
      peak_displacement_mm: r.peakDisplacementMm, direction: dir.label, azimuth_deg: dir.az,
      provenance, buffered: r.buffered ?? false, raw: r,
    };
  });
  const { data, error } = await db().from('seismoscope_readings').upsert(rows, { onConflict: 'sensor_id,measured_at', ignoreDuplicates: true }).select('id, measured_at');
  if (error) throw new Error(error.message);
  const now = new Date().toISOString();
  await db().from('sensors').update({ last_seen: now, status: 'online' }).in('id', [...sensors.values()].map((s) => s.id));
  const accepted = data?.length ?? 0;
  return json({ accepted, duplicates: rows.length - accepted, ids: (data ?? []).map((d) => d.id), receivedAt: now }, 201);
});
