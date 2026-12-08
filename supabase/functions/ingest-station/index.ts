// POST /ingest-station — station readings (PRD ING-SEIS, §14.2). One reading, an array, or { readings: [...] } (≤ 500).
// Auth: per-device key (Authorization: Bearer <key> or x-device-key); every reading's station must match the key.
// Idempotent on readingId. Times stored in UTC with the original offset. 201 → { accepted, duplicates, ids }.
// The validation and storage code is shared with simulation-start (_shared/stations.ts).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { authenticateDevice } from '../_shared/db.ts';
import { ingestStationReadings } from '../_shared/stations.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const body = await readJson(req) as unknown;
  const items = Array.isArray(body) ? body : (body as { readings?: unknown[] })?.readings ?? [body];
  return json(await ingestStationReadings(items, (code) => authenticateDevice(req, code, 'station')), 201);
});
