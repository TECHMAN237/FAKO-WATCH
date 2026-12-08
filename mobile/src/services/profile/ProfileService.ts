import { ZONES, zoneName } from '@/data/zones';
import { fetchWithTimeout } from '@/services/backend/config';
import { ApiError, callFunction } from '@/services/backend/session';
import { Language, User, UserRole, ZoneId } from '@/types/models';

/** `upsert-profile` (docs/mobile-api.md §3.3). */
export interface ServerProfile {
  userId: string;
  phoneMasked?: string | null;
  displayName?: string | null;
  avatarPath?: string | null;
  avatarUrl?: string | null;
  preferredLanguage?: string | null;
  homeNeighbourhood?: string | null;
  alertZones?: string[] | null;
  role?: string | null;
  trustedObserver?: boolean | null;
  trustScore?: number | null;
  reportsCount?: number | null;
  confirmedReportsCount?: number | null;
  smsAlerts?: boolean | null;
  createdAt?: string | null;
}

interface ProfileResponse {
  profile: ServerProfile;
  avatarUpload?: { signedUrl?: string | null; path?: string | null } | null;
}

export interface ProfilePatch {
  displayName?: string;
  preferredLanguage?: Language;
  homeNeighbourhood?: ZoneId;
  alertZones?: ZoneId[];
}

const KNOWN_ZONES = new Set<string>(ZONES.map((z) => z.id));
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

function toZone(value: string | null | undefined): ZoneId | undefined {
  return value && KNOWN_ZONES.has(value) ? (value as ZoneId) : undefined;
}

function toRole(role: string | null | undefined, trusted: boolean): UserRole {
  if (role === 'admin' || role === 'analyst') return role;
  return trusted ? 'observer' : 'resident';
}

/**
 * Server profile → the app's User. `previous` keeps what only lives on the phone (the location
 * label shown on the profile, a photo picked before the upload finished).
 */
export function profileToUser(profile: ServerProfile, phone: string, previous?: User | null): User {
  const zoneId = toZone(profile.homeNeighbourhood) ?? previous?.zoneId;
  const trusted = profile.trustedObserver === true;
  return {
    id: profile.userId,
    phoneNumber: phone,
    phoneVerified: true,
    fullName: profile.displayName ?? undefined,
    photoUri: profile.avatarUrl ?? previous?.photoUri,
    zoneId,
    locationLabel: previous?.locationLabel ?? (zoneId && zoneId !== 'other' ? `${zoneName(zoneId)}, Cameroon` : undefined),
    language: profile.preferredLanguage === 'fr' ? 'fr' : 'en',
    role: toRole(profile.role, trusted),
    trustedObserver: trusted,
    alertSubscriptions: (profile.alertZones ?? []).map(toZone).filter((z): z is ZoneId => Boolean(z)),
    createdAt: profile.createdAt ?? previous?.createdAt ?? new Date().toISOString(),
  };
}

export async function fetchProfile(): Promise<ServerProfile> {
  const res = await callFunction<ProfileResponse>('upsert-profile', { method: 'GET', requireAuth: true });
  return res.profile;
}

export async function saveProfile(patch: ProfilePatch): Promise<ServerProfile> {
  const res = await callFunction<ProfileResponse>('upsert-profile', { method: 'POST', body: patch, requireAuth: true });
  return res.profile;
}

const AVATAR_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** Uploads a profile photo: reserve a path with upsert-profile, PUT the file, read the new profile back. */
export async function uploadAvatar(uri: string, mimeType?: string | null, fileName?: string | null): Promise<ServerProfile> {
  const file = await fetch(uri);
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > AVATAR_MAX_BYTES) {
    throw new ApiError('This photo is too large. Choose a photo under 2 MB.', 413, 'file_too_large');
  }
  const extension = (fileName ?? uri).split('?')[0].split('.').pop()?.toLowerCase() ?? '';
  const contentType = mimeType && /^image\/(jpeg|png|webp)$/.test(mimeType) ? mimeType : AVATAR_TYPES[extension] ?? 'image/jpeg';

  const res = await callFunction<ProfileResponse>('upsert-profile', {
    method: 'POST',
    body: { avatar: { contentType, sizeBytes: bytes.byteLength } },
    requireAuth: true,
  });
  const signedUrl = res.avatarUpload?.signedUrl;
  if (!signedUrl) throw new ApiError('The server did not accept the photo.', 500, 'no_upload_url');

  let put: Response;
  try {
    put = await fetchWithTimeout(signedUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes }, 60_000);
  } catch {
    throw new ApiError('Could not reach the Fako Watch server.', 0, 'network');
  }
  if (!put.ok) throw new ApiError(`The photo upload was refused (${put.status}).`, put.status, 'upload_failed');
  return fetchProfile();
}
