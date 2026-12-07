import { MOCK_ACTIVITY_STATUS, MOCK_ALERTS, MOCK_NOTIFICATIONS, MOCK_WEEKLY_REPORTS } from '@/data/mock';
import { ActivityStatus, Alert, AppNotification, WeeklyReport } from '@/types/models';

/**
 * Read-only content the service publishes to residents: current activity, alerts,
 * weekly reports and the notification inbox. Backed by mock data until the backend exists.
 */
export interface ContentService {
  getActivityStatus(): Promise<ActivityStatus>;
  listNotifications(): Promise<AppNotification[]>;
  getAlert(id: string): Promise<Alert | null>;
  getWeeklyReport(id: string): Promise<WeeklyReport | null>;
}

class MockContentService implements ContentService {
  async getActivityStatus(): Promise<ActivityStatus> {
    await wait(300);
    return MOCK_ACTIVITY_STATUS;
  }
  async listNotifications(): Promise<AppNotification[]> {
    await wait(300);
    return MOCK_NOTIFICATIONS;
  }
  async getAlert(id: string): Promise<Alert | null> {
    await wait(150);
    return MOCK_ALERTS.find((a) => a.id === id) ?? null;
  }
  async getWeeklyReport(id: string): Promise<WeeklyReport | null> {
    await wait(150);
    return MOCK_WEEKLY_REPORTS.find((w) => w.id === id) ?? null;
  }
}

let instance: ContentService | null = null;
export function getContentService(): ContentService {
  if (!instance) instance = new MockContentService();
  return instance;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
