// POST /ingest-seismoscope — seismoscope records (PRD ING-SCOPE, §14.3), single or batched (offline queue replay, ≤ 500).
// Idempotent thanks to unique (sensor_id, measured_at). Updates sensors.last_seen.
// Readings from the Wokwi firmware are stored with provenance "wokwi"; a reading that answers a device command
// joins the command's simulation run. Shared code: _shared/scopes.ts.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { authenticateDevice } from '../_shared/db.ts';
import { ingestSeismoscopeReadings } from '../_shared/scopes.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const body = await readJson(req) as unknown;
  const items = Array.isArray(body) ? body : (body as { readings?: unknown[] })?.readings ?? [body];
  return json(await ingestSeismoscopeReadings(items, (code) => authenticateDevice(req, code, 'seismoscope')), 201);
});
