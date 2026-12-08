import { MOCK_ACTIVITY_STATUS, MOCK_ALERTS, MOCK_MESSAGES, MOCK_WEEKLY_REPORTS } from '@/data/mock';
import { REST_URL, SUPABASE_PUBLISHABLE_KEY, fetchWithTimeout } from '@/services/backend/config';
import { callFunction, getBackendSession } from '@/services/backend/session';
import { criticalAlertTexts } from '@/services/alerts/criticalAlert';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import { ActivityStatus, Alert, AppMessage, Language, WeeklyReport, ZoneId } from '@/types/models';
import {
  InboxItem,
  PublicFeed,
  PublicFeedMessage,
  feedMessageToAlert,
  feedMessageToWeeklyReport,
  feedToActivityStatus,
  feedToMessages,
  inboxItemToAppMessage,
  inboxItemToFeedMessage,
  isInboxItem,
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
  messages: AppMessage[];
  /** True when the messages (and their read state) come from the signed-in inbox. */
  serverInbox?: boolean;
}

/**
 * Read-only content the service publishes to residents: current activity, alerts,
 * weekly reports and the Message inbox.
 */
export interface ContentService {
  fetchSnapshot(query: ContentQuery): Promise<ContentSnapshot>;
  getAlert(id: string, language: Language): Promise<Alert | null>;
  getWeeklyReport(id: string, language: Language): Promise<WeeklyReport | null>;
  /** Stores read state on the server when signed in. Never throws. */
  markRead(ids: string[] | 'all'): Promise<void>;
}

class MockContentService implements ContentService {
  async fetchSnapshot(): Promise<ContentSnapshot> {
    await wait(300);
    return { activity: MOCK_ACTIVITY_STATUS, messages: MOCK_MESSAGES };
  }
  async getAlert(id: string): Promise<Alert | null> {
    await wait(150);
    return MOCK_ALERTS.find((a) => a.id === id) ?? null;
  }
  async getWeeklyReport(id: string): Promise<WeeklyReport | null> {
    await wait(150);
    return MOCK_WEEKLY_REPORTS.find((w) => w.id === id) ?? null;
  }
  async markRead(): Promise<void> {}
}

/**
 * Activity level: the public feed (`rpc/get_public_feed`, no sign-in).
 * Messages: the signed-in inbox (`notifications-list`: public messages for the user's zones and
 * personal updates on their reports, with read state on the server), or the public feed's
 * messages when signed out. Both are cached for offline use.
 */
class SupabaseContentService implements ContentService {
  private lastFeed: PublicFeed | null = null;
  private lastInbox: InboxItem[] | null = null;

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
    const activity = feedToActivityStatus(feed);

    if (getBackendSession()) {
      try {
        const inbox = await callFunction<{ items?: unknown[] }>('notifications-list', {
          method: 'GET',
          query: { limit: 50, lang: query.language },
          requireAuth: true,
        });
        const items = (inbox.items ?? []).filter(isInboxItem);
        this.lastInbox = items;
        void localStore.set(STORAGE_KEYS.inbox, items);
        const messages = items.map((i) => inboxItemToAppMessage(i, query.language)).sort((a, b) => b.sentAt.localeCompare(a.sentAt));
        return { activity, messages, serverInbox: true };
      } catch (error) {
        console.warn('[content] signed-in inbox unavailable, showing the public messages', error);
      }
    }
    return { activity, messages: feedToMessages(feed, query.language) };
  }

  private async findMessage(id: string): Promise<PublicFeedMessage | null> {
    if (!this.lastInbox) this.lastInbox = await localStore.get<InboxItem[]>(STORAGE_KEYS.inbox);
    const fromInbox = this.lastInbox?.find((i) => i.id === id);
    if (fromInbox) return inboxItemToFeedMessage(fromInbox);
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

  async markRead(ids: string[] | 'all'): Promise<void> {
    if (!getBackendSession() || (ids !== 'all' && ids.length === 0)) return;
    try {
      await callFunction('notifications-mark-read', { method: 'POST', body: ids === 'all' ? { all: true } : { ids }, requireAuth: true });
    } catch (error) {
      console.warn('[content] read state not saved on the server', error);
    }
  }
}

/**
 * Content backend. Defaults to the live backend; set EXPO_PUBLIC_CONTENT_BACKEND=mock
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
