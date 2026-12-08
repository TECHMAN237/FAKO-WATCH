import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { MOCK_ACTIVITY_STATUS, MOCK_MESSAGES } from '@/data/mock';
import { raiseCriticalAlertAsync } from '@/services/alerts/feedAlerts';
import { CONTENT_BACKEND, getContentService } from '@/services/content/ContentService';
import { pickNewCritical } from '@/services/content/publicFeed';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import { ACTIVITY_CLASSIFICATION, ACTIVITY_MEANING, ActivityStatus, AppMessage } from '@/types/models';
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
  messages: AppMessage[];
  messagesLoading: boolean;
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
 * Activity status and Message inbox. Polls the public feed every 30 s while the app is in the
 * foreground and on app focus, caches it for offline display (PRD §7.7 / §7.9), keeps read state by
 * message id, and opens the critical alert screen for a NEW critical message (level 5, confidence ≥ 90, as on the server).
 */
export function ContentProvider({ children }: { children: React.ReactNode }) {
  const service = useMemo(() => getContentService(), []);
  const { isOnline, reconnectCount } = useNetwork();
  const { user } = useAuth();
  const zoneId = user?.zoneId && user.zoneId !== 'other' ? user.zoneId : null;
  const language = user?.language ?? 'en';
  /** Signing in or out switches between the public messages and the signed-in inbox. */
  const accountId = user?.id ?? null;

  const [activity, setActivity] = useState<ActivityStatus>(INITIAL_ACTIVITY);
  const [activityLoading, setActivityLoading] = useState(true);
  const [messages, setMessages] = useState<AppMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(true);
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
      const [cachedActivity, cachedMessages, cachedRead, cachedSeen, cachedFetchedAt] = await Promise.all([
        localStore.get<ActivityStatus>(STORAGE_KEYS.activityStatus),
        localStore.get<AppMessage[]>(STORAGE_KEYS.messages),
        localStore.get<string[]>(STORAGE_KEYS.messagesRead),
        localStore.get<string[]>(STORAGE_KEYS.feedSeen),
        localStore.get<string>(STORAGE_KEYS.contentFetchedAt),
      ]);
      if (cancelled) return;
      readIds.current = new Set(cachedRead ?? []);
      seenIds.current = cachedSeen ? new Set(cachedSeen) : null;
      if (cachedActivity) setActivity({ ...cachedActivity, confidence: cachedActivity.confidence ?? null });
      if (cachedMessages) setMessages(cachedMessages.map((n) => ({ ...n, read: n.read || readIds.current.has(n.id) })));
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
    setMessagesLoading(true);
    try {
      const snapshot = await service.fetchSnapshot({ zoneId, language });
      const inbox = snapshot.messages.map((n) => ({ ...n, read: n.read || readIds.current.has(n.id) }));
      const fetchedAt = new Date().toISOString();
      setActivity(snapshot.activity);
      setMessages(inbox);
      setLastFetchedAt(fetchedAt);
      setFetchFailed(false);
      void localStore.set(STORAGE_KEYS.activityStatus, snapshot.activity);
      void localStore.set(STORAGE_KEYS.messages, inbox);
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
      if (IS_MOCK) setMessages((current) => (current.length ? current : MOCK_MESSAGES));
    } finally {
      inFlight.current = false;
      setActivityLoading(false);
      setMessagesLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- accountId: refetch the inbox on sign-in/out
  }, [service, zoneId, language, accountId]);

  // Poll while online and in the foreground; refresh at once when the app comes back to the foreground.
  useEffect(() => {
    if (!hydrated) return;
    if (isOnline === false) {
      setActivityLoading(false);
      setMessagesLoading(false);
      if (IS_MOCK) setMessages((current) => (current.length ? current : MOCK_MESSAGES));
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

  const saveRead = useCallback((next: AppMessage[]) => {
    void localStore.set(STORAGE_KEYS.messages, next);
    void localStore.set(STORAGE_KEYS.messagesRead, remember(readIds.current));
  }, []);

  const markRead = useCallback(
    (id: string) => {
      readIds.current.add(id);
      setMessages((current) => {
        const next = current.map((n) => (n.id === id ? { ...n, read: true } : n));
        saveRead(next);
        return next;
      });
      void service.markRead([id]);
    },
    [saveRead, service],
  );

  const markAllRead = useCallback(() => {
    setMessages((current) => {
      current.forEach((n) => readIds.current.add(n.id));
      const next = current.map((n) => ({ ...n, read: true }));
      saveRead(next);
      return next;
    });
    void service.markRead('all');
  }, [saveRead, service]);

  const unreadCount = useMemo(() => messages.filter((n) => !n.read).length, [messages]);
  const stale = isOnline === false || fetchFailed;

  const value = useMemo<ContentContextValue>(
    () => ({ activity, activityLoading, messages, messagesLoading, unreadCount, stale, lastFetchedAt, refresh, markRead, markAllRead }),
    [activity, activityLoading, messages, messagesLoading, unreadCount, stale, lastFetchedAt, refresh, markRead, markAllRead],
  );

  return <ContentContext.Provider value={value}>{children}</ContentContext.Provider>;
}

export function useContent(): ContentContextValue {
  const ctx = useContext(ContentContext);
  if (!ctx) throw new Error('useContent must be used inside ContentProvider');
  return ctx;
}
