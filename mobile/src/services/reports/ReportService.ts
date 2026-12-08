import { EyewitnessReport, Language, ReportOutcome, ReportServerStatus } from '@/types/models';

export interface SubmitReportResult {
  serverId: string;
  acceptedAt: string;
  /** What the app shows. Undefined while the server has not matched the report yet (`pending`). */
  outcome?: ReportOutcome;
  status?: ReportServerStatus;
  flags?: string[];
  /** True when the server had already received this report id (idempotent resend). */
  repeated?: boolean;
}

/**
 * Thrown by a ReportService when a report could not be submitted.
 * `retryable` false means the server refused it (4xx other than 408/429): the queue must not
 * retry it automatically. Any other error thrown by a service is treated as retryable.
 */
export class ReportSubmitError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryable: boolean,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'ReportSubmitError';
  }
}

/**
 * Backend contract for eyewitness reports. The frontend queues reports locally and the
 * sync service pushes them through this interface when the device is online.
 * `submit` must be idempotent on `report.id`.
 */
export interface ReportService {
  submit(report: EyewitnessReport): Promise<SubmitReportResult>;
  /** The user's reports as the server sees them (status, linked event). Empty when not signed in. */
  listMine(userId: string, language?: Language): Promise<EyewitnessReport[]>;
}
