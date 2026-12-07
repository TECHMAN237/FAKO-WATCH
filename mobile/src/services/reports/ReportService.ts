import { EyewitnessReport } from '@/types/models';

export interface SubmitReportResult {
  serverId: string;
  acceptedAt: string;
}

/**
 * Backend contract for eyewitness reports. The frontend queues reports locally and the
 * sync service pushes them through this interface when the device is online.
 */
export interface ReportService {
  submit(report: EyewitnessReport): Promise<SubmitReportResult>;
  listMine(userId: string): Promise<EyewitnessReport[]>;
}
