import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { MOCK_ACTIVITY_STATUS, MOCK_MESSAGES } from '@/data/mock';
import { getContentService } from '@/services/content/ContentService';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import { ActivityStatus, AppMessage } from '@/types/models';
import { useNetwork } from './NetworkProvider';

interface ContentContextValue {
  activity: ActivityStatus;
  activityLoading: boolean;
  messages: AppMessage[];
  messagesLoading: boolean;
  unreadCount: number;
  refresh: () => Promise<void>;
  markRead: (id: string) => void;
  markAllRead: () => void;
}

const ContentContext = createContext<ContentContextValue | null>(null);

/**
 * Caches the activity status and Message inbox locally so the app keeps showing the
 * last known messages when offline (PRD §7.7 / §7.9).
 */
export function ContentProvider({ children }: { children: React.ReactNode }) {
  const service = useMemo(() => getContentService(), []);
  const { isOnline, reconnectCount } = useNetwork();
  const [activity, setActivity] = useState<ActivityStatus>(MOCK_ACTIVITY_STATUS);
  const [activityLoading, setActivityLoading] = useState(true);
  const [messages, setMessages] = useState<AppMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(true);
  const [hydrated, setHydrated] = useState(false);

  // Load cache first, then refresh from the service.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [cachedActivity, cachedMessages] = await Promise.all([
        localStore.get<ActivityStatus>(STORAGE_KEYS.activityStatus),
        localStore.get<AppMessage[]>(STORAGE_KEYS.messages),
      ]);
      if (cancelled) return;
      if (cachedActivity) setActivity(cachedActivity);
      if (cachedMessages) setMessages(cachedMessages);
      setHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = useCallback(async () => {
    setActivityLoading(true);
    setMessagesLoading(true);
    try {
      const [status, inbox] = await Promise.all([service.getActivityStatus(), service.listMessages()]);
      setActivity(status);
      void localStore.set(STORAGE_KEYS.activityStatus, status);
      setMessages((current) => {
        // Preserve local read state when merging the server inbox.
        const readIds = new Set(current.filter((n) => n.read).map((n) => n.id));
        const merged = inbox.map((n) => ({ ...n, read: n.read || readIds.has(n.id) }));
        void localStore.set(STORAGE_KEYS.messages, merged);
        return merged;
      });
    } catch (error) {
      console.warn('[content] refresh failed', error);
      setMessages((current) => (current.length ? current : MOCK_MESSAGES));
    } finally {
      setActivityLoading(false);
      setMessagesLoading(false);
    }
  }, [service]);

  useEffect(() => {
    if (!hydrated) return;
    if (isOnline === false) {
      setActivityLoading(false);
      setMessagesLoading(false);
      setMessages((current) => (current.length ? current : MOCK_MESSAGES));
      return;
    }
    void refresh();
  }, [hydrated, isOnline, reconnectCount, refresh]);

  const markRead = useCallback((id: string) => {
    setMessages((current) => {
      const next = current.map((n) => (n.id === id ? { ...n, read: true } : n));
      void localStore.set(STORAGE_KEYS.messages, next);
      return next;
    });
  }, []);

  const markAllRead = useCallback(() => {
    setMessages((current) => {
      const next = current.map((n) => ({ ...n, read: true }));
      void localStore.set(STORAGE_KEYS.messages, next);
      return next;
    });
  }, []);

  const unreadCount = useMemo(() => messages.filter((n) => !n.read).length, [messages]);

  const value = useMemo<ContentContextValue>(
    () => ({ activity, activityLoading, messages, messagesLoading, unreadCount, refresh, markRead, markAllRead }),
    [activity, activityLoading, messages, messagesLoading, unreadCount, refresh, markRead, markAllRead],
  );

  return <ContentContext.Provider value={value}>{children}</ContentContext.Provider>;
}

export function useContent(): ContentContextValue {
  const ctx = useContext(ContentContext);
  if (!ctx) throw new Error('useContent must be used inside ContentProvider');
  return ctx;
}
