// Evidence paths in the private bucket report-evidence. The server fixes every path.
//   citizen (signed in):   <userId>/<reportId>/<n>-<fileName>
//   demo / web form:       <reportId>/<n>-<fileName>   (admin submit-report, unchanged)
// submit-report and create-evidence-upload-url compute the same path for the same file, so a file can be
// uploaded before the report is sent (offline queue) or later on Wi-Fi (PRD RES-01).

export const EVIDENCE_BUCKET = 'report-evidence';
export const AVATAR_BUCKET = 'avatars';
export const SIGNED_UPLOAD_TTL_S = 7200; // Supabase signed upload URLs are valid for 2 hours

export function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
}

export function mediaFileName(m: { type: 'image' | 'video'; fileName?: string; mediaId?: string }, index: number): string {
  return safeName(m.fileName ?? `${m.type}-${m.mediaId ?? index}`);
}

/** index is 1-based. */
export function evidencePath(reportId: string, index: number, m: { type: 'image' | 'video'; fileName?: string; mediaId?: string },
                             userId: string | null): string {
  const file = `${index}-${mediaFileName(m, index)}`;
  return userId ? `${userId}/${reportId}/${file}` : `${reportId}/${file}`;
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export function avatarPath(userId: string, contentType: string, now = Date.now()): string | null {
  const ext = EXT[contentType.toLowerCase()];
  return ext ? `${userId}/avatar-${now}.${ext}` : null;
}
