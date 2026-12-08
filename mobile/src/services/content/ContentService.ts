import { MOCK_ACTIVITY_STATUS, MOCK_ALERTS, MOCK_NOTIFICATIONS, MOCK_WEEKLY_REPORTS } from '@/data/mock';
import { REST_URL, SUPABASE_PUBLISHABLE_KEY, fetchWithTimeout } from '@/services/backend/config';
import { criticalAlertTexts } from '@/services/alerts/criticalAlert';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import { ActivityStatus, Alert, AppNotification, Language, WeeklyReport, ZoneId } from '@/types/models';
import {
  PublicFeed,
  PublicFeedMessage,
  feedMessageToAlert,
  feedMessageToWeeklyReport,
  feedToActivityStatus,
  feedToNotifications,
  isPublicFeed,
  toActivityLevel,
} from './publicFeed';

export interface ContentQuery {
  /** The user's zone, or null for every zone. */
  zoneId: ZoneId | null;
  language: Language;
}

export interface ContentSnapshot {
  activity: ActivityStatus;
  notifications: AppNotification[];
}

/**
 * Read-only content the service publishes to residents: current activity, alerts,
 * weekly reports and the notification inbox.
 */
export interface ContentService {
  fetchSnapshot(query: ContentQuery): Promise<ContentSnapshot>;
  getAlert(id: string, language: Language): Promise<Alert | null>;
  getWeeklyReport(id: string, language: Language): Promise<WeeklyReport | null>;
}

class MockContentService implements ContentService {
  async fetchSnapshot(): Promise<ContentSnapshot> {
    await wait(300);
    return { activity: MOCK_ACTIVITY_STATUS, notifications: MOCK_NOTIFICATIONS };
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

/** Live public feed (`rpc/get_public_feed`, publishable key, no sign-in). The last feed is cached for offline use. */
class SupabaseContentService implements ContentService {
  private lastFeed: PublicFeed | null = null;

  async fetchSnapshot(query: ContentQuery): Promise<ContentSnapshot> {
    const response = await fetchWithTimeout(`${REST_URL}/rpc/get_public_feed`, {
      method: 'POST',
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_zone: query.zoneId }),
    });
    if (!response.ok) throw new Error(`public feed answered ${response.status}`);
    const feed: unknown = await response.json();
    if (!isPublicFeed(feed)) throw new Error('public feed: unexpected answer');
    this.lastFeed = feed;
    void localStore.set(STORAGE_KEYS.publicFeed, feed);
    return { activity: feedToActivityStatus(feed), notifications: feedToNotifications(feed, query.language) };
  }

  private async findMessage(id: string): Promise<PublicFeedMessage | null> {
    if (!this.lastFeed) this.lastFeed = await localStore.get<PublicFeed>(STORAGE_KEYS.publicFeed);
    return this.lastFeed?.messages?.find((m) => m.id === id) ?? null;
  }

  async getAlert(id: string, language: Language): Promise<Alert | null> {
    const m = await this.findMessage(id);
    if (!m) return null;
    // The feed has no "what to do": use the app's generic advice for the level (same as the alert screen).
    return feedMessageToAlert(m, [criticalAlertTexts(toActivityLevel(m.level), language, false).advice]);
  }

  async getWeeklyReport(id: string, language: Language): Promise<WeeklyReport | null> {
    const m = await this.findMessage(id);
    if (!m) return null;
    return feedMessageToWeeklyReport(m, [criticalAlertTexts(toActivityLevel(m.level), language, false).advice]);
  }
}

/**
 * Content backend. Defaults to the live public feed; set EXPO_PUBLIC_CONTENT_BACKEND=mock
 * (in `.env`, then restart Expo) to use the mock content instead.
 */
export type ContentBackend = 'mock' | 'supabase';
export const CONTENT_BACKEND: ContentBackend = process.env.EXPO_PUBLIC_CONTENT_BACKEND === 'mock' ? 'mock' : 'supabase';

let instance: ContentService | null = null;
export function getContentService(): ContentService {
  if (!instance) instance = CONTENT_BACKEND === 'mock' ? new MockContentService() : new SupabaseContentService();
  return instance;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
