// POST /create-evidence-upload-url — signed upload URL for one photo or video of a report (citizen app).
// Path: report-evidence/<userId>/<reportId>/<index>-<fileName>, the same path submit-report reserves, so a file can
// be uploaded before the report is sent (offline queue) or later on Wi-Fi (PRD RES-01).
// Checks the type, size and duration limits (app_config 'mobile_evidence_limits'); the bucket enforces type and size too.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { EvidenceUploadRequest } from '../_shared/mobile/contract.ts';
import { requireCitizen } from '../_shared/mobile/auth.ts';
import { checkMedia, evidenceLimits, MEDIA_ERROR_TEXT, rateLimit } from '../_shared/mobile/limits.ts';
import { EVIDENCE_BUCKET, evidencePath, SIGNED_UPLOAD_TTL_S } from '../_shared/mobile/evidence.ts';

const STATUS: Record<string, number> = { file_too_large: 413, unsupported_media_type: 415, video_too_long: 400 };

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const c = await requireCitizen(req);
  await rateLimit('uploadUrl', c.userId);
  const parsed = EvidenceUploadRequest.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const b = parsed.data;

  const limits = await evidenceLimits();
  if (b.index > limits.maxFiles) throw new HttpError(400, 'too_many_files', undefined, `At most ${limits.maxFiles} files per report.`);
  const err = checkMedia(b, limits);
  if (err) throw new HttpError(STATUS[err] ?? 400, err, { limits }, MEDIA_ERROR_TEXT[err]);

  const path = evidencePath(b.reportId, b.index, b, c.userId);
  // If the report was already sent, it must be this user's and the file one of its reserved paths.
  const { data: rep, error: repErr } = await db().from('reports').select('user_id, evidence_paths')
    .eq('client_report_id', b.reportId).maybeSingle();
  if (repErr) throw new Error(repErr.message);
  if (rep) {
    if (rep.user_id !== c.userId) throw new HttpError(409, 'client_id_conflict', undefined, 'This report id is already used. Generate a new one.');
    if (!(rep.evidence_paths as string[]).includes(path)) {
      throw new HttpError(409, 'not_in_report', { path }, 'This file is not part of the report: send the same position and file name as in submit-report.');
    }
  }

  const { data, error } = await db().storage.from(EVIDENCE_BUCKET).createSignedUploadUrl(path, { upsert: true });
  if (error) throw new Error(`signed upload url: ${error.message}`);
  return json({ bucket: EVIDENCE_BUCKET, path, signedUrl: data.signedUrl, token: data.token, expiresInS: SIGNED_UPLOAD_TTL_S });
});
