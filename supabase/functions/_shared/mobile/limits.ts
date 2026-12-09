// Rate limits (fixed windows in public.rate_limits) and evidence limits (app_config 'mobile_evidence_limits').
import { HttpError } from '../http.ts';
import { db, rpc } from '../db.ts';

export const RATE = {
  submitReport: { max: 10, windowS: 60 },
  uploadUrl: { max: 30, windowS: 3600 },
  profile: { max: 20, windowS: 60 },
  device: { max: 20, windowS: 60 },
  read: { max: 120, windowS: 60 },
  deleteAccount: { max: 3, windowS: 86400 },
  publicFeed: { max: 60, windowS: 60 },
  testAlert: { max: 5, windowS: 600 },
  // Danger alerts: the app checks every 30 s in the foreground plus on start, resume and reconnect; acks are a handful per alert.
  alertsActive: { max: 20, windowS: 60 },
  alertAck: { max: 60, windowS: 60 },
  // Phones without an account, per IP: a room of phones on one Wi-Fi shares one IP (about 3 calls a minute each).
  alertsActiveAnon: { max: 1200, windowS: 60 },
  alertAckAnon: { max: 1200, windowS: 60 },
  deviceAnon: { max: 300, windowS: 60 },
  // Alerts page "Demo alert" to every app user.
  demoBroadcast: { max: 10, windowS: 600 },
  // Demo sign-in (any number + the shared code), per IP: a room of people on one Wi-Fi shares one IP.
  phoneSignIn: { max: 60, windowS: 60 },
} as const;

/** Counts one request; throws 429 rate_limited when the window is full. */
export async function rateLimit(bucket: keyof typeof RATE, subject: string): Promise<void> {
  const { max, windowS } = RATE[bucket];
  const r = await rpc<{ allowed: boolean; remaining: number; resetAt: string }>('rate_limit_take',
    { p_bucket: bucket, p_subject: subject, p_max: max, p_window_s: windowS });
  if (!r.allowed) throw new HttpError(429, 'rate_limited', { resetAt: r.resetAt }, 'Too many requests. Try again later.');
}

export interface EvidenceLimits {
  maxFiles: number; imageMaxBytes: number; videoMaxBytes: number; videoMaxDurationS: number;
  imageTypes: string[]; videoTypes: string[];
}

export const DEFAULT_EVIDENCE_LIMITS: EvidenceLimits = {
  maxFiles: 4, imageMaxBytes: 10 * 1024 * 1024, videoMaxBytes: 60 * 1024 * 1024, videoMaxDurationS: 60,
  imageTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'],
  videoTypes: ['video/mp4', 'video/quicktime', 'video/3gpp'],
};

let cached: { at: number; value: EvidenceLimits } | null = null;
export async function evidenceLimits(): Promise<EvidenceLimits> {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const { data } = await db().from('app_config').select('value').eq('key', 'mobile_evidence_limits').maybeSingle();
  let value = DEFAULT_EVIDENCE_LIMITS;
  try { if (data?.value) value = { ...DEFAULT_EVIDENCE_LIMITS, ...JSON.parse(data.value) }; } catch { /* keep defaults */ }
  cached = { at: Date.now(), value };
  return value;
}

export interface MediaDescription { type: 'image' | 'video'; contentType?: string; sizeBytes?: number; durationMs?: number }

/** null when the file is acceptable, otherwise an error code (PRD FLT-03: the file is rejected, the report is kept). */
export function checkMedia(m: MediaDescription, limits: EvidenceLimits = DEFAULT_EVIDENCE_LIMITS): string | null {
  const ct = m.contentType?.toLowerCase();
  if (ct !== undefined) {
    const allowed = m.type === 'image' ? limits.imageTypes : limits.videoTypes;
    if (!allowed.includes(ct)) return 'unsupported_media_type';
  }
  if (m.sizeBytes !== undefined) {
    const max = m.type === 'image' ? limits.imageMaxBytes : limits.videoMaxBytes;
    if (m.sizeBytes > max) return 'file_too_large';
  }
  if (m.type === 'video' && m.durationMs !== undefined && m.durationMs > limits.videoMaxDurationS * 1000) return 'video_too_long';
  return null;
}

export const MEDIA_ERROR_TEXT: Record<string, string> = {
  unsupported_media_type: 'This file type is not accepted. Use a JPEG, PNG, WebP or HEIC photo, or an MP4, MOV or 3GP video.',
  file_too_large: 'This file is too large (photos up to 10 MB, videos up to 60 MB).',
  video_too_long: 'Videos can be at most 60 seconds long.',
};
