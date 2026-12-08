import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { MOCK_ACTIVITY_STATUS, MOCK_NOTIFICATIONS } from '@/data/mock';
import { raiseCriticalAlertAsync } from '@/services/alerts/feedAlerts';
import { CONTENT_BACKEND, getContentService } from '@/services/content/ContentService';
import { pickNewCritical } from '@/services/content/publicFeed';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import { ACTIVITY_CLASSIFICATION, ACTIVITY_MEANING, ActivityStatus, AppNotification } from '@/types/models';
import { useAuth } from './AuthProvider';
import { useNetwork } from './NetworkProvider';

/** Poll interval while the app is in the foreground (no push needed, works in Expo Go). */
const POLL_MS = 30_000;
const MAX_REMEMBERED_IDS = 500;

const IS_MOCK = CONTENT_BACKEND === 'mock';

/** Shown before the first live answer: calm, no percentage. */
const INITIAL_ACTIVITY: ActivityStatus = IS_MOCK
  ? MOCK_ACTIVITY_STATUS
  : { level: 1, classification: ACTIVITY_CLASSIFICATION[1], confidence: null, summary: ACTIVITY_MEANING[1], updatedAt: new Date().toISOString(), zoneIds: [] };

interface ContentContextValue {
  activity: ActivityStatus;
  activityLoading: boolean;
  notifications: AppNotification[];
  notificationsLoading: boolean;
  unreadCount: number;
  /** True when offline or when the last refresh failed: the data shown is the cached copy. */
  stale: boolean;
  /** When the content was last fetched successfully (ISO), or null. */
  lastFetchedAt: string | null;
  refresh: () => Promise<void>;
  markRead: (id: string) => void;
  markAllRead: () => void;
}

const ContentContext = createContext<ContentContextValue | null>(null);

function remember(ids: Iterable<string>): string[] {
  return Array.from(ids).slice(-MAX_REMEMBERED_IDS);
}

/**
 * Activity status and notification inbox. Polls the public feed every 30 s while the app is in the
 * foreground and on app focus, caches it for offline display (PRD §7.7 / §7.9), keeps read state by
 * message id, and opens the critical alert screen for a NEW critical message (level 5, confidence ≥ 90, as on the server).
 */
export function ContentProvider({ children }: { children: React.ReactNode }) {
  const service = useMemo(() => getContentService(), []);
  const { isOnline, reconnectCount } = useNetwork();
  const { user } = useAuth();
  const zoneId = user?.zoneId && user.zoneId !== 'other' ? user.zoneId : null;
  const language = user?.language ?? 'en';

  const [activity, setActivity] = useState<ActivityStatus>(INITIAL_ACTIVITY);
  const [activityLoading, setActivityLoading] = useState(true);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [notificationsLoading, setNotificationsLoading] = useState(true);
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(null);
  const [fetchFailed, setFetchFailed] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  const readIds = useRef<Set<string>>(new Set());
  /** Null until the first successful poll after install: that poll is the baseline (no alert). */
  const seenIds = useRef<Set<string> | null>(null);
  const inFlight = useRef(false);

  // Load the cache first, then refresh from the service.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [cachedActivity, cachedNotifications, cachedRead, cachedSeen, cachedFetchedAt] = await Promise.all([
        localStore.get<ActivityStatus>(STORAGE_KEYS.activityStatus),
        localStore.get<AppNotification[]>(STORAGE_KEYS.notifications),
        localStore.get<string[]>(STORAGE_KEYS.notificationsRead),
        localStore.get<string[]>(STORAGE_KEYS.feedSeen),
        localStore.get<string>(STORAGE_KEYS.contentFetchedAt),
      ]);
      if (cancelled) return;
      readIds.current = new Set(cachedRead ?? []);
      seenIds.current = cachedSeen ? new Set(cachedSeen) : null;
      if (cachedActivity) setActivity({ ...cachedActivity, confidence: cachedActivity.confidence ?? null });
      if (cachedNotifications) setNotifications(cachedNotifications.map((n) => ({ ...n, read: n.read || readIds.current.has(n.id) })));
      setLastFetchedAt(cachedFetchedAt ?? null);
      setHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setActivityLoading(true);
    setNotificationsLoading(true);
    try {
      const snapshot = await service.fetchSnapshot({ zoneId, language });
      const inbox = snapshot.notifications.map((n) => ({ ...n, read: n.read || readIds.current.has(n.id) }));
      const fetchedAt = new Date().toISOString();
      setActivity(snapshot.activity);
      setNotifications(inbox);
      setLastFetchedAt(fetchedAt);
      setFetchFailed(false);
      void localStore.set(STORAGE_KEYS.activityStatus, snapshot.activity);
      void localStore.set(STORAGE_KEYS.notifications, inbox);
      void localStore.set(STORAGE_KEYS.contentFetchedAt, fetchedAt);

      // New critical message while the app is open → full-screen alert. First poll = baseline.
      const critical = AppState.currentState === 'active' ? pickNewCritical(inbox, seenIds.current) : null;
      const seen = new Set(seenIds.current ?? []);
      inbox.forEach((n) => seen.add(n.id));
      seenIds.current = seen;
      void localStore.set(STORAGE_KEYS.feedSeen, remember(seen));
      if (critical?.activityLevel) {
        void raiseCriticalAlertAsync({
          level: critical.activityLevel,
          demo: critical.exercise === true,
          messageId: critical.id,
          title: critical.title,
          message: critical.body,
          sentAt: critical.sentAt,
        });
      }
    } catch (error) {
      console.warn('[content] refresh failed', error);
      setFetchFailed(true);
      if (IS_MOCK) setNotifications((current) => (current.length ? current : MOCK_NOTIFICATIONS));
    } finally {
      inFlight.current = false;
      setActivityLoading(false);
      setNotificationsLoading(false);
    }
  }, [service, zoneId, language]);

  // Poll while online and in the foreground; refresh at once when the app comes back to the foreground.
  useEffect(() => {
    if (!hydrated) return;
    if (isOnline === false) {
      setActivityLoading(false);
      setNotificationsLoading(false);
      if (IS_MOCK) setNotifications((current) => (current.length ? current : MOCK_NOTIFICATIONS));
      return;
    }
    void refresh();
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, POLL_MS);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [hydrated, isOnline, reconnectCount, refresh]);

  const saveRead = useCallback((next: AppNotification[]) => {
    void localStore.set(STORAGE_KEYS.notifications, next);
    void localStore.set(STORAGE_KEYS.notificationsRead, remember(readIds.current));
  }, []);

  const markRead = useCallback(
    (id: string) => {
      readIds.current.add(id);
      setNotifications((current) => {
        const next = current.map((n) => (n.id === id ? { ...n, read: true } : n));
        saveRead(next);
        return next;
      });
    },
    [saveRead],
  );

  const markAllRead = useCallback(() => {
    setNotifications((current) => {
      current.forEach((n) => readIds.current.add(n.id));
      const next = current.map((n) => ({ ...n, read: true }));
      saveRead(next);
      return next;
    });
  }, [saveRead]);

  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);
  const stale = isOnline === false || fetchFailed;

  const value = useMemo<ContentContextValue>(
    () => ({ activity, activityLoading, notifications, notificationsLoading, unreadCount, stale, lastFetchedAt, refresh, markRead, markAllRead }),
    [activity, activityLoading, notifications, notificationsLoading, unreadCount, stale, lastFetchedAt, refresh, markRead, markAllRead],
  );

  return <ContentContext.Provider value={value}>{children}</ContentContext.Provider>;
}

export function useContent(): ContentContextValue {
  const ctx = useContext(ContentContext);
  if (!ctx) throw new Error('useContent must be used inside ContentProvider');
  return ctx;
}
