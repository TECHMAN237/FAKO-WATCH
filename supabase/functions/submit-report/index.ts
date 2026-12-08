// POST /submit-report — eyewitness report from the app or the web form (PRD ING-EYE, §14.4).
// Body follows the app's 5 questions: where (zoneId/gps), shaking, tell us more (sounds, signs, description),
// evidence (media list → signed upload URLs), date and time (feltAt). Idempotent on reportId.
// Identity: resolveReporter().
//   • Signed-in citizen (mobile app): Authorization: Bearer <user access token>. The phone comes from the
//     verified session (never from the body); the report gets user_id and the reporter is verified by 'otp'.
//   • Demo / web form (REPORTER_VERIFICATION=mock): the phone comes in the body.
import { serve, json, readJson, HttpError, env, bearer } from '../_shared/http.ts';
import { db } from '../_shared/db.ts';
import { AppReport, fieldErrors, parseTimestamp } from '../_shared/schemas.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { ingestReport } from '../_shared/ingest.ts';
import { citizenFromToken } from '../_shared/mobile/auth.ts';
import { checkMedia, evidenceLimits, MEDIA_ERROR_TEXT, rateLimit } from '../_shared/mobile/limits.ts';
import { EVIDENCE_BUCKET, evidencePath, SIGNED_UPLOAD_TTL_S } from '../_shared/mobile/evidence.ts';

type Body = ReturnType<typeof AppReport.parse>;
interface Who { e164: string; verification: 'mock' | 'otp'; userId: string | null; language: 'en' | 'fr' | null }

/** Who is reporting: the signed-in citizen first, then the demo phone in the body. */
async function resolveReporter(req: Request, body: Body): Promise<Who> {
  const citizen = await citizenFromToken(bearer(req));
  if (citizen) {
    await rateLimit('submitReport', citizen.userId);
    return { e164: citizen.e164, verification: 'otp', userId: citizen.userId, language: body.language ?? citizen.language };
  }
  if (env('REPORTER_VERIFICATION', 'mock') === 'mock') {
    if (!body.phone) throw new HttpError(401, 'phone_required');
    const e164 = normalizePhone(body.phone);
    if (!e164) throw new HttpError(400, 'invalid_phone', [{ field: 'phone', message: 'not a valid phone number' }]);
    return { e164, verification: 'mock', userId: null, language: body.language ?? null };
  }
  throw new HttpError(401, 'sign_in_required');
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const parsed = AppReport.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const b = parsed.data;
  const who = await resolveReporter(req, b);
  const felt = parseTimestamp(b.feltAt);

  // Evidence paths are fixed by the server (see _shared/mobile/evidence.ts). Files over the limits are
  // rejected one by one; the report is always kept (PRD FLT-03).
  const limits = await evidenceLimits();
  const media = b.media.map((m, i) => ({ m, index: i + 1, error: checkMedia(m, limits) }));
  const accepted = media.filter((x) => x.error === null).map((x) => ({ ...x, path: evidencePath(b.reportId, x.index, x.m, who.userId) }));

  const r = await ingestReport({
    channel: b.channel ?? 'app', e164: who.e164, verification: who.verification, provenance: b.simulated ? 'simulator' : 'device',
    clientReportId: b.reportId, zoneId: b.zoneId ?? null, lat: b.gps?.latitude ?? null, lon: b.gps?.longitude ?? null,
    feltAtMs: felt.ms, offsetMinutes: felt.offsetMinutes, sentAtMs: b.sentAt ? parseTimestamp(b.sentAt).ms : null,
    clientQueued: b.clientQueued ?? false, shaking: b.shaking, sounds: b.sounds, signs: b.visibleSigns,
    freeText: b.description?.trim() || null, rawText: null, durationS: b.durationS ?? null, language: who.language,
    evidencePaths: accepted.map((x) => x.path), userId: who.userId,
  });

  // Signed upload URLs (private bucket). Media upload never blocks the report (PRD RES-01: text first).
  const uploads: { mediaId: string | null; index: number; path: string | null; signedUrl: string | null; token: string | null;
                   expiresInS: number | null; error: { code: string; message: string } | null }[] = [];
  for (const x of media) {
    const mediaId = x.m.mediaId ?? null;
    if (x.error) {
      uploads.push({ mediaId, index: x.index, path: null, signedUrl: null, token: null, expiresInS: null,
                     error: { code: x.error, message: MEDIA_ERROR_TEXT[x.error] ?? x.error } });
      continue;
    }
    const path = evidencePath(b.reportId, x.index, x.m, who.userId);
    const { data, error } = await db().storage.from(EVIDENCE_BUCKET).createSignedUploadUrl(path, { upsert: true });
    uploads.push({ mediaId, index: x.index, path, signedUrl: error ? null : data.signedUrl, token: error ? null : data.token,
                   expiresInS: error ? null : SIGNED_UPLOAD_TTL_S, error: error ? { code: 'upload_url_failed', message: 'Try again later.' } : null });
  }

  return json({
    serverId: r.id, reportId: b.reportId, acceptedAt: r.receivedAt, status: r.status, flags: r.flags, checks: r.checks,
    zoneId: r.zoneId, repeated: r.repeated, uploads,
  }, r.repeated ? 200 : 201);
});
