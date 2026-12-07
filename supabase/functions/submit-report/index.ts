// POST /submit-report — eyewitness report from the app or the web form (PRD ING-EYE, §14.4).
// Body follows the app's 5 questions: where (zoneId/gps), shaking, tell us more (sounds, signs, description),
// evidence (media list → signed upload URLs), date and time (feltAt). Idempotent on reportId.
// Identity: resolveReporter(). In demo mode (REPORTER_VERIFICATION=mock) the phone comes in the body.
import { serve, json, readJson, HttpError, env } from '../_shared/http.ts';
import { db } from '../_shared/db.ts';
import { AppReport, fieldErrors, parseTimestamp } from '../_shared/schemas.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { ingestReport } from '../_shared/ingest.ts';

type Body = ReturnType<typeof AppReport.parse>;

/** Who is reporting. The mobile backend adds the signed-in citizen (JWT) path here. */
async function resolveReporter(_req: Request, body: Body): Promise<{ e164: string; verification: 'mock' | 'otp' }> {
  if (env('REPORTER_VERIFICATION', 'mock') === 'mock') {
    if (!body.phone) throw new HttpError(401, 'phone_required');
    const e164 = normalizePhone(body.phone);
    if (!e164) throw new HttpError(400, 'invalid_phone', [{ field: 'phone', message: 'not a valid phone number' }]);
    return { e164, verification: 'mock' };
  }
  throw new HttpError(401, 'sign_in_required');
}

function safeName(s: string): string { return s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60); }

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const parsed = AppReport.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const b = parsed.data;
  const who = await resolveReporter(req, b);
  const felt = parseTimestamp(b.feltAt);

  // Evidence paths are fixed by the server: report-evidence/<reportId>/<n>-<name>
  const paths = b.media.map((m, i) => `${b.reportId}/${i + 1}-${safeName(m.fileName ?? `${m.type}-${m.mediaId ?? i + 1}`)}`);

  const r = await ingestReport({
    channel: b.channel ?? 'app', e164: who.e164, verification: who.verification, provenance: b.simulated ? 'simulator' : 'device',
    clientReportId: b.reportId, zoneId: b.zoneId ?? null, lat: b.gps?.latitude ?? null, lon: b.gps?.longitude ?? null,
    feltAtMs: felt.ms, offsetMinutes: felt.offsetMinutes, sentAtMs: b.sentAt ? parseTimestamp(b.sentAt).ms : null,
    clientQueued: b.clientQueued ?? false, shaking: b.shaking, sounds: b.sounds, signs: b.visibleSigns,
    freeText: b.description?.trim() || null, rawText: null, durationS: b.durationS ?? null, language: b.language ?? null,
    evidencePaths: paths,
  });

  // Signed upload URLs (private bucket). Media upload never blocks the report (PRD RES-01: text first).
  const uploads: { mediaId: string | null; path: string; signedUrl: string | null; token: string | null }[] = [];
  for (let i = 0; i < paths.length; i++) {
    const { data, error } = await db().storage.from('report-evidence').createSignedUploadUrl(paths[i]);
    uploads.push({ mediaId: b.media[i].mediaId ?? null, path: paths[i], signedUrl: error ? null : data.signedUrl, token: error ? null : data.token });
  }

  return json({
    serverId: r.id, reportId: b.reportId, acceptedAt: r.receivedAt, status: r.status, flags: r.flags, checks: r.checks,
    zoneId: r.zoneId, repeated: r.repeated, uploads,
  }, r.repeated ? 200 : 201);
});
