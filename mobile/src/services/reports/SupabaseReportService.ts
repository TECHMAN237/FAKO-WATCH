import { ZONES } from '@/data/zones';
import { fetchWithTimeout } from '@/services/backend/config';
import { ApiError, callFunction, getBackendSession } from '@/services/backend/session';
import { EyewitnessReport, Language, ReportMedia, ReportServerStatus, ShakingLevel, SoundType, VisibleSign, ZoneId } from '@/types/models';
import { ReportService, ReportSubmitError, SubmitReportResult } from './ReportService';
import {
  SubmitReportResponse,
  SubmitReportUpload,
  isRetryableHttpStatus,
  mediaContentType,
  outcomeFromStatus,
  toSubmitReportBody,
} from './submitReportPayload';

const SERVER_STATUSES: readonly ReportServerStatus[] = ['pending', 'linked', 'review', 'duplicate', 'rejected'];
/** The server reads the description with an AI model before answering: allow it time (seen ~18 s). */
const SUBMIT_TIMEOUT_MS = 45_000;

/** One item of `my-reports` (docs/mobile-api.md §3.6). */
interface MyReportItem {
  id: string;
  clientId?: string | null;
  channel?: string | null;
  feltAt: string;
  receivedAt?: string | null;
  neighbourhood?: string | null;
  shakingLevel?: string | null;
  sounds?: string[] | null;
  visibleSigns?: string[] | null;
  freeText?: string | null;
  status?: string | null;
  statusLabel?: string | null;
  event?: { id?: string | null } | null;
}

const KNOWN_ZONES = new Set<string>(ZONES.map((z) => z.id));
const SHAKING: readonly ShakingLevel[] = ['none', 'light', 'moderate', 'strong', 'severe'];
const SOUNDS: readonly SoundType[] = ['rumble', 'boom'];
const SIGNS: readonly VisibleSign[] = ['gas_smoke', 'ash_dust', 'rockfall'];
const CHANNELS = ['app', 'web', 'sms', 'ussd'] as const;

function toServerStatus(value: unknown): ReportServerStatus | undefined {
  return SERVER_STATUSES.includes(value as ReportServerStatus) ? (value as ReportServerStatus) : undefined;
}

/** `my-reports` item → the app's report. Matched to the local report by `id` = the client report id. */
export function myReportToReport(item: MyReportItem, userId: string): EyewitnessReport {
  const status = toServerStatus(item.status);
  const channel = CHANNELS.find((c) => c === item.channel);
  return {
    id: item.clientId || `srv_${item.id}`,
    userId,
    zoneId: item.neighbourhood && KNOWN_ZONES.has(item.neighbourhood) ? (item.neighbourhood as ZoneId) : 'other',
    feltAt: item.feltAt,
    shaking: SHAKING.includes(item.shakingLevel as ShakingLevel) ? (item.shakingLevel as ShakingLevel) : 'none',
    sounds: (item.sounds ?? []).filter((s): s is SoundType => SOUNDS.includes(s as SoundType)),
    visibleSigns: (item.visibleSigns ?? []).filter((s): s is VisibleSign => SIGNS.includes(s as VisibleSign)),
    description: item.freeText ?? '',
    media: [],
    createdAt: item.receivedAt ?? item.feltAt,
    submittedAt: item.receivedAt ?? undefined,
    syncStatus: 'synced',
    serverId: item.id,
    serverStatus: status,
    statusLabel: item.statusLabel ?? undefined,
    outcome: status ? outcomeFromStatus(status) : undefined,
    linkedEventId: item.event?.id ?? undefined,
    channel,
  };
}

/**
 * Sends reports to the `submit-report` Edge Function with the signed-in citizen's session
 * (docs/mobile-api.md §3.1); the server then takes the phone from the session. Without a session
 * (offline development sign-in) the phone travels in the body (REPORTER_VERIFICATION=mock).
 * Text goes first; photos and videos are uploaded afterwards to the signed URLs the server returns,
 * and an upload problem never fails the report.
 */
export class SupabaseReportService implements ReportService {
  async submit(report: EyewitnessReport): Promise<SubmitReportResult> {
    const phone = getBackendSession()?.phone ?? report.reporterPhone;
    if (!phone) {
      throw new ReportSubmitError('Sign in with your phone number to send this report.', 'phone_required', false);
    }
    const body = toSubmitReportBody(report, { phone, sentAt: new Date() });

    let result: Partial<SubmitReportResponse> | null;
    try {
      result = await callFunction<Partial<SubmitReportResponse> | null>('submit-report', { method: 'POST', body, timeoutMs: SUBMIT_TIMEOUT_MS });
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.isNetwork) throw new ReportSubmitError(error.message, 'network', true);
        // 401: the session must be renewed (sign in again); the report waits in the queue meanwhile.
        throw new ReportSubmitError(error.message, error.code, isRetryableHttpStatus(error.status) || error.status === 401, error.status);
      }
      throw new ReportSubmitError('Could not reach the Fako Watch server.', 'network', true);
    }

    if (!result || typeof result.serverId !== 'string') {
      // Accepted but unreadable answer: resending the same reportId is safe (idempotent).
      throw new ReportSubmitError('The server sent an unexpected answer.', 'bad_response', true);
    }
    const status = toServerStatus(result.status);

    if (report.media.length > 0 && Array.isArray(result.uploads)) {
      void uploadEvidence(report.media, result.uploads);
    }

    return {
      serverId: result.serverId,
      acceptedAt: result.acceptedAt ?? new Date().toISOString(),
      status,
      outcome: status ? outcomeFromStatus(status) : undefined,
      flags: result.flags ?? [],
      repeated: result.repeated === true,
    };
  }

  /** The signed-in user's reports, newest first (app reports and SMS/USSD reports of the same phone). */
  async listMine(userId: string, language: Language = 'en'): Promise<EyewitnessReport[]> {
    if (!getBackendSession()) return [];
    const res = await callFunction<{ items?: MyReportItem[] }>('my-reports', {
      method: 'GET',
      query: { limit: 50, lang: language },
      requireAuth: true,
    });
    return (res.items ?? []).filter((i) => i && typeof i.id === 'string' && typeof i.feltAt === 'string').map((i) => myReportToReport(i, userId));
  }
}

/** Uploads each file to its signed URL, one at a time. Failures are logged, never thrown. */
async function uploadEvidence(media: ReportMedia[], uploads: SubmitReportUpload[]): Promise<void> {
  for (let i = 0; i < uploads.length; i++) {
    const ticket = uploads[i];
    const item = media.find((m) => m.id === ticket?.mediaId) ?? media[i];
    if (!ticket?.signedUrl || !item) continue;
    try {
      const file = await fetch(item.uri);
      const bytes = await file.arrayBuffer();
      const put = await fetchWithTimeout(
        ticket.signedUrl,
        {
          method: 'PUT',
          headers: { 'Content-Type': mediaContentType(item) ?? 'application/octet-stream' },
          body: bytes,
        },
        120_000,
      );
      if (!put.ok) console.warn(`[reports] evidence upload ${i + 1} refused (${put.status})`);
    } catch (error) {
      console.warn(`[reports] evidence upload ${i + 1} failed`, error);
    }
  }
}
