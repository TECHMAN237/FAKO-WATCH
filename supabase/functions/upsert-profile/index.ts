// GET  /upsert-profile — the signed-in citizen's profile (masked phone, Trusted Observer, avatar signed URL).
// POST /upsert-profile — updates display name, language, home neighbourhood, alert zones; optional avatar
//                        (returns a signed upload URL for avatars/<userId>/avatar-<time>.<ext>).
// The home neighbourhood and language also update the user's devices and the reporter used by SMS (RES-03).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, rpc } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { Profile, UpsertProfileRequest } from '../_shared/mobile/contract.ts';
import { requireCitizen } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';
import { AVATAR_BUCKET, avatarPath, SIGNED_UPLOAD_TTL_S } from '../_shared/mobile/evidence.ts';

const AVATAR_LIMITS = { maxBytes: 2 * 1024 * 1024, types: ['image/jpeg', 'image/png', 'image/webp'] };

async function withAvatarUrl(p: Profile): Promise<Profile> {
  if (!p.avatarPath) return { ...p, avatarUrl: null };
  const { data } = await db().storage.from(AVATAR_BUCKET).createSignedUrl(p.avatarPath, 3600);
  return { ...p, avatarUrl: data?.signedUrl ?? null };
}

serve(async (req) => {
  const c = await requireCitizen(req);
  await rateLimit('profile', c.userId);
  const current = await rpc<Profile | null>('mobile_profile', { p_user_id: c.userId });
  if (!current) throw new HttpError(404, 'not_found');
  if (req.method === 'GET') return json({ profile: await withAvatarUrl(current) });
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');

  const parsed = UpsertProfileRequest.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const b = parsed.data;

  const patch: Record<string, unknown> = {};
  if (b.displayName !== undefined) patch.displayName = b.displayName;
  if (b.preferredLanguage !== undefined) patch.preferredLanguage = b.preferredLanguage;
  if (b.homeNeighbourhood !== undefined) patch.homeNeighbourhood = b.homeNeighbourhood;
  if (b.alertZones !== undefined) patch.alertZones = [...new Set(b.alertZones)];
  if (b.smsAlerts !== undefined) patch.smsAlerts = b.smsAlerts;
  if (b.removeAvatar) patch.avatarPath = null;

  let avatarUpload: { bucket: string; path: string; signedUrl: string; token: string; expiresInS: number } | null = null;
  if (b.avatar) {
    const type = b.avatar.contentType.toLowerCase();
    if (!AVATAR_LIMITS.types.includes(type)) throw new HttpError(415, 'unsupported_media_type', undefined, 'Use a JPEG, PNG or WebP photo.');
    if (b.avatar.sizeBytes > AVATAR_LIMITS.maxBytes) throw new HttpError(413, 'file_too_large', undefined, 'The photo must be 2 MB or less.');
    const path = avatarPath(c.userId, type)!;
    const { data, error } = await db().storage.from(AVATAR_BUCKET).createSignedUploadUrl(path, { upsert: true });
    if (error) throw new Error(`signed upload url: ${error.message}`);
    avatarUpload = { bucket: AVATAR_BUCKET, path, signedUrl: data.signedUrl, token: data.token, expiresInS: SIGNED_UPLOAD_TTL_S };
    patch.avatarPath = path;
  }

  const profile = await rpc<Profile>('mobile_update_profile', { p_user_id: c.userId, p_patch: patch });
  if ('avatarPath' in patch && current.avatarPath && current.avatarPath !== profile.avatarPath) {
    await db().storage.from(AVATAR_BUCKET).remove([current.avatarPath]); // best effort; the old photo is no longer referenced
  }
  return json({ profile: await withAvatarUrl(profile), avatarUpload });
});
