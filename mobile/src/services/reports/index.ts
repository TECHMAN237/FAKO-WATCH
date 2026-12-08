import { MockReportService } from './MockReportService';
import { ReportService } from './ReportService';
import { SupabaseReportService } from './SupabaseReportService';

/**
 * Report backend. Defaults to the live Supabase backend; set EXPO_PUBLIC_REPORT_BACKEND=mock
 * (in `.env`, then restart Expo) to use the offline mock instead.
 */
export type ReportBackend = 'mock' | 'supabase';

export const REPORT_BACKEND: ReportBackend = process.env.EXPO_PUBLIC_REPORT_BACKEND === 'mock' ? 'mock' : 'supabase';

let instance: ReportService | null = null;

export function getReportService(): ReportService {
  if (!instance) instance = REPORT_BACKEND === 'mock' ? new MockReportService() : new SupabaseReportService();
  return instance;
}

export * from './ReportService';
