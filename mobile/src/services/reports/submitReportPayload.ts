import type {
  EyewitnessReport,
  Language,
  ReportMedia,
  ReportOutcome,
  ReportServerStatus,
  ShakingLevel,
  SoundType,
  VisibleSign,
  ZoneId,
} from '@/types/models';

/**
 * Pure mapping between the app's EyewitnessReport and the `submit-report` Edge Function
 * (PRD §14.4, camelCase). No runtime imports, so it can be checked outside the app.
 */

export interface SubmitReportMediaBody {
  mediaId?: string;
  type: 'image' | 'video';
  fileName?: string;
  contentType?: string;
  sizeBytes?: number;
  durationMs?: number;
}

export interface SubmitReportBody {
  reportId: string;
  phone: string;
  channel: 'app';
  zoneId: ZoneId;
  gps: { latitude: number; longitude: number; accuracyM?: number } | null;
  /** When the person felt it (never the send time). */
  feltAt: string;
  createdAt: string;
  /** Phone clock at this attempt; the server uses it to correct clock skew. */
  sentAt: string;
  clientQueued: boolean;
  shaking: ShakingLevel;
  sounds: SoundType[];
  visibleSigns: VisibleSign[];
  description?: string;
  language?: Language;
  media: SubmitReportMediaBody[];
}

export interface SubmitReportUpload {
  mediaId: string | null;
  path: string | null;
  signedUrl: string | null;
  token: string | null;
}

export interface SubmitReportResponse {
  serverId: string;
  reportId: string;
  acceptedAt: string;
  status: ReportServerStatus;
  flags: string[];
  checks: { ok: boolean; text: string }[];
  zoneId: string | null;
  repeated: boolean;
  uploads: SubmitReportUpload[];
}

export interface ApiErrorBody {
  error?: { code?: string; message?: string };
  details?: unknown;
}

export const MAX_DESCRIPTION_CHARS = 500;
export const MAX_MEDIA_FILES = 4;

export function toSubmitReportBody(
  report: EyewitnessReport,
  options: { phone: string; sentAt?: Date; clientQueued?: boolean },
): SubmitReportBody {
  const description = report.description.trim().slice(0, MAX_DESCRIPTION_CHARS);
  const gps = report.gps
    ? {
        latitude: report.gps.latitude,
        longitude: report.gps.longitude,
        ...(typeof report.gps.accuracy === 'number' && report.gps.accuracy >= 0 ? { accuracyM: report.gps.accuracy } : {}),
      }
    : null;
  return {
    reportId: report.id,
    phone: options.phone,
    channel: 'app',
    zoneId: report.zoneId,
    gps,
    feltAt: report.feltAt,
    createdAt: report.createdAt,
    sentAt: (options.sentAt ?? new Date()).toISOString(),
    clientQueued: options.clientQueued ?? report.clientQueued === true,
    shaking: report.shaking,
    sounds: report.sounds,
    visibleSigns: report.visibleSigns,
    ...(description ? { description } : {}),
    ...(report.language ? { language: report.language } : {}),
    media: report.media.slice(0, MAX_MEDIA_FILES).map(toMediaBody),
  };
}

function toMediaBody(media: ReportMedia): SubmitReportMediaBody {
  const body: SubmitReportMediaBody = { mediaId: media.id.slice(0, 64), type: media.type };
  // Keep the end of long names so the extension survives (server limit: 120 characters).
  if (media.fileName) body.fileName = media.fileName.slice(-120);
  const contentType = mediaContentType(media);
  if (contentType) body.contentType = contentType;
  if (typeof media.fileSize === 'number') body.sizeBytes = Math.round(media.fileSize);
  if (typeof media.durationMs === 'number') body.durationMs = Math.round(media.durationMs);
  return body;
}

const EXTENSION_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  '3gp': 'video/3gpp',
};

/** MIME type from the picker, or guessed from the file name / URI extension. */
export function mediaContentType(media: ReportMedia): string | undefined {
  if (media.mimeType) return media.mimeType.slice(0, 60);
  const source = media.fileName ?? media.uri;
  const extension = source.split('?')[0].split('.').pop()?.toLowerCase();
  return extension ? EXTENSION_TYPES[extension] : undefined;
}

/** Server status → what the app shows. `pending` stays "received" (undefined outcome) until it is linked. */
export function outcomeFromStatus(status: ReportServerStatus): ReportOutcome | undefined {
  switch (status) {
    case 'linked':
      return 'counts_toward_event';
    case 'review':
      return 'needs_review';
    case 'duplicate':
    case 'rejected':
      return 'logged_only';
    case 'pending':
    default:
      return undefined;
  }
}

/** 5xx, 408 and 429 are temporary; any other 4xx means the server refused the report as sent. */
export function isRetryableHttpStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}
