import { MockReportService } from './MockReportService';
import { ReportService } from './ReportService';

let instance: ReportService | null = null;

export function getReportService(): ReportService {
  if (!instance) instance = new MockReportService();
  return instance;
}

export * from './ReportService';
