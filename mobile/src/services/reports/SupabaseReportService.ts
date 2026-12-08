import { FUNCTIONS_URL, SUPABASE_PUBLISHABLE_KEY, fetchWithTimeout } from '@/services/backend/config';
import { EyewitnessReport, ReportMedia, ReportServerStatus } from '@/types/models';
import { ReportService, ReportSubmitError, SubmitReportResult } from './ReportService';
import {
  ApiErrorBody,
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

/**
 * Sends reports to the `submit-report` Edge Function.
 *
 * Demo mode: the backend runs with REPORTER_VERIFICATION=mock, so the reporter's phone number
 * travels in the body (no user JWT yet). Text goes first; photos and videos are uploaded
 * afterwards to the signed URLs the server returns, and an upload problem never fails the report.
 */
export class SupabaseReportService implements ReportService {
  async submit(report: EyewitnessReport): Promise<SubmitReportResult> {
    if (!report.reporterPhone) {
      throw new ReportSubmitError('Sign in with your phone number to send this report.', 'phone_required', false);
    }
    const body = toSubmitReportBody(report, { phone: report.reporterPhone, sentAt: new Date() });

    let response: Response;
    try {
      response = await fetchWithTimeout(
        `${FUNCTIONS_URL}/submit-report`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY },
          body: JSON.stringify(body),
        },
        SUBMIT_TIMEOUT_MS,
      );
    } catch {
      throw new ReportSubmitError('Could not reach the Fako Watch server.', 'network', true);
    }

    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = (payload as ApiErrorBody | null)?.error;
      throw new ReportSubmitError(
        error?.message ?? `The server answered with status ${response.status}.`,
        error?.code ?? `http_${response.status}`,
        isRetryableHttpStatus(response.status),
        response.status,
      );
    }

    const result = payload as Partial<SubmitReportResponse> | null;
    if (!result || typeof result.serverId !== 'string') {
      // Accepted but unreadable answer: resending the same reportId is safe (idempotent).
      throw new ReportSubmitError('The server sent an unexpected answer.', 'bad_response', true, response.status);
    }
    const status = SERVER_STATUSES.includes(result.status as ReportServerStatus) ? (result.status as ReportServerStatus) : undefined;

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

  async listMine(): Promise<EyewitnessReport[]> {
    // `my-reports` is not deployed yet: the app keeps its own history (ReportsProvider).
    return [];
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
