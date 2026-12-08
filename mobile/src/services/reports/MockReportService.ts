import { MOCK_REPORTS } from '@/data/mock';
import { EyewitnessReport } from '@/types/models';
import { createId } from '@/utils/id';
import { ReportService, SubmitReportResult } from './ReportService';

export class MockReportService implements ReportService {
  async submit(report: EyewitnessReport): Promise<SubmitReportResult> {
    await wait(1200);
    if (!report.zoneId) throw new Error('Zone is required');
    return { serverId: createId('srv'), acceptedAt: new Date().toISOString(), outcome: report.outcome ?? 'needs_review' };
  }

  async listMine(userId: string): Promise<EyewitnessReport[]> {
    await wait(300);
    return MOCK_REPORTS.filter((r) => r.userId === userId);
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
