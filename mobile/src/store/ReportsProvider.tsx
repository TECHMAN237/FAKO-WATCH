import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { MOCK_REPORTS } from '@/data/mock';
import { REPORT_BACKEND, ReportSubmitError, getReportService } from '@/services/reports';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import { EyewitnessReport, GeoPoint, ReportMedia, ShakingLevel, SoundType, VisibleSign, ZoneId } from '@/types/models';
import { createId } from '@/utils/id';
import { useAuth } from './AuthProvider';
import { useNetwork } from './NetworkProvider';

/** Serializable draft that survives navigation and app restarts. */
export interface ReportDraft {
  zoneId: ZoneId | null;
  gps?: GeoPoint;
  shaking: ShakingLevel | null;
  sounds: SoundType[];
  visibleSigns: VisibleSign[];
  description: string;
  media: ReportMedia[];
  /** ISO string of when the person felt the event. */
  feltAt: string;
  updatedAt: string;
}

export function emptyDraft(): ReportDraft {
  const now = new Date();
  now.setSeconds(0, 0);
  return {
    zoneId: null,
    gps: undefined,
    shaking: null,
    sounds: [],
    visibleSigns: [],
    description: '',
    media: [],
    feltAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

/** sent: accepted by the server · queued: saved, sent later · failed: refused by the server (not retried). */
export type SubmitMode = 'sent' | 'queued' | 'failed';

/** Reports the queue sends automatically: waiting or failed, but not refused by the server. */
function isPending(r: EyewitnessReport): boolean {
  return (r.syncStatus === 'queued' || r.syncStatus === 'failed') && !r.syncError?.permanent;
}

const RETRY_MIN_MS = 30_000;
const RETRY_MAX_MS = 5 * 60_000;

interface ReportsContextValue {
  hydrated: boolean;
  draft: ReportDraft;
  updateDraft: (patch: Partial<ReportDraft>) => void;
  resetDraft: () => void;
  reports: EyewitnessReport[];
  queuedCount: number;
  isSyncing: boolean;
  lastSubmitted: EyewitnessReport | null;
  submitDraft: () => Promise<{ report: EyewitnessReport; mode: SubmitMode }>;
  syncQueue: () => Promise<void>;
  retryReport: (id: string) => Promise<void>;
  getReport: (id: string) => EyewitnessReport | undefined;
}

const ReportsContext = createContext<ReportsContextValue | null>(null);

export function ReportsProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { isOnline, reconnectCount } = useNetwork();
  const service = useMemo(() => getReportService(), []);

  const [hydrated, setHydrated] = useState(false);
  const [draft, setDraft] = useState<ReportDraft>(emptyDraft);
  const [reports, setReports] = useState<EyewitnessReport[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSubmitted, setLastSubmitted] = useState<EyewitnessReport | null>(null);
  const syncingRef = useRef(false);
  const retryDelayRef = useRef(RETRY_MIN_MS);

  // Hydrate draft + history from disk.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [savedDraft, savedHistory] = await Promise.all([
        localStore.get<ReportDraft>(STORAGE_KEYS.reportDraft),
        localStore.get<EyewitnessReport[]>(STORAGE_KEYS.reportHistory),
      ]);
      if (cancelled) return;
      if (savedDraft) setDraft({ ...emptyDraft(), ...savedDraft });
      if (savedHistory && savedHistory.length > 0) {
        // A report left "syncing" when the app was closed goes back to the queue (resend is idempotent).
        setReports(savedHistory.map((r) => (r.syncStatus === 'syncing' ? { ...r, syncStatus: 'queued', clientQueued: true } : r)));
      } else {
        setReports(REPORT_BACKEND === 'mock' ? MOCK_REPORTS : []);
      }
      setHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist history whenever it changes (after hydration).
  useEffect(() => {
    if (!hydrated) return;
    void localStore.set(STORAGE_KEYS.reportHistory, reports);
  }, [reports, hydrated]);

  const updateDraft = useCallback((patch: Partial<ReportDraft>) => {
    setDraft((current) => {
      const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
      void localStore.set(STORAGE_KEYS.reportDraft, next);
      return next;
    });
  }, []);

  const resetDraft = useCallback(() => {
    const fresh = emptyDraft();
    setDraft(fresh);
    void localStore.remove(STORAGE_KEYS.reportDraft);
  }, []);

  const upsertReport = useCallback((report: EyewitnessReport) => {
    setReports((current) => {
      const index = current.findIndex((r) => r.id === report.id);
      if (index === -1) return [report, ...current];
      const next = current.slice();
      next[index] = report;
      return next;
    });
  }, []);

  const pushToServer = useCallback(
    async (report: EyewitnessReport): Promise<EyewitnessReport> => {
      // Reports saved before the phone was stored on them fall back to the signed-in user.
      const attempt: EyewitnessReport = { ...report, reporterPhone: report.reporterPhone ?? user?.phoneNumber, syncError: undefined };
      upsertReport({ ...attempt, syncStatus: 'syncing' });
      try {
        const result = await service.submit(attempt);
        const synced: EyewitnessReport = {
          ...attempt,
          syncStatus: 'synced',
          submittedAt: result.acceptedAt,
          serverId: result.serverId,
          serverStatus: result.status,
          outcome: result.outcome,
        };
        upsertReport(synced);
        return synced;
      } catch (error) {
        const permanent = error instanceof ReportSubmitError && !error.retryable;
        console.warn(permanent ? '[reports] submit refused by the server' : '[reports] submit failed, keeping in queue', error);
        const failed: EyewitnessReport = {
          ...attempt,
          syncStatus: 'failed',
          // From now on the report waits in the queue: the next attempt is a queued resend.
          clientQueued: true,
          syncError: {
            code: error instanceof ReportSubmitError ? error.code : 'unknown',
            message: error instanceof Error ? error.message : 'Unknown error',
            permanent,
          },
        };
        upsertReport(failed);
        return failed;
      }
    },
    [service, upsertReport, user?.phoneNumber],
  );

  const syncQueue = useCallback(async () => {
    if (syncingRef.current || isOnline !== true) return;
    const pending = reports.filter(isPending);
    if (pending.length === 0) return;
    syncingRef.current = true;
    setIsSyncing(true);
    try {
      for (const report of pending) {
        await pushToServer(report);
      }
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, [isOnline, reports, pushToServer]);

  // Automatic synchronization when connectivity returns.
  useEffect(() => {
    if (isOnline === true && hydrated) void syncQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline, reconnectCount, hydrated]);

  // While online, retry temporary failures (server error, 429, timeout) with a growing delay.
  useEffect(() => {
    if (!hydrated || isOnline !== true || isSyncing) return;
    if (!reports.some((r) => r.syncStatus === 'failed' && isPending(r))) {
      retryDelayRef.current = RETRY_MIN_MS;
      return;
    }
    const delay = retryDelayRef.current;
    const timer = setTimeout(() => {
      retryDelayRef.current = Math.min(delay * 2, RETRY_MAX_MS);
      void syncQueue();
    }, delay);
    return () => clearTimeout(timer);
  }, [hydrated, isOnline, isSyncing, reports, syncQueue]);

  const submitDraft = useCallback(async () => {
    if (!draft.zoneId || !draft.shaking) {
      throw new Error('The report is incomplete.');
    }
    const report: EyewitnessReport = {
      id: createId('rpt'),
      userId: user?.id ?? 'anonymous',
      zoneId: draft.zoneId,
      gps: draft.gps,
      feltAt: draft.feltAt,
      shaking: draft.shaking,
      sounds: draft.sounds,
      visibleSigns: draft.visibleSigns,
      description: draft.description.trim(),
      media: draft.media,
      createdAt: new Date().toISOString(),
      syncStatus: 'queued',
      reporterPhone: user?.phoneNumber,
      language: user?.language,
      clientQueued: isOnline !== true,
    };

    upsertReport(report);
    resetDraft();

    if (isOnline === true) {
      const result = await pushToServer(report);
      setLastSubmitted(result);
      const mode: SubmitMode = result.syncStatus === 'synced' ? 'sent' : result.syncError?.permanent ? 'failed' : 'queued';
      return { report: result, mode };
    }
    setLastSubmitted(report);
    return { report, mode: 'queued' as const };
  }, [draft, user?.id, user?.phoneNumber, user?.language, isOnline, upsertReport, resetDraft, pushToServer]);

  const retryReport = useCallback(
    async (id: string) => {
      const report = reports.find((r) => r.id === id);
      if (!report || isOnline !== true) return;
      await pushToServer(report);
    },
    [reports, isOnline, pushToServer],
  );

  const getReport = useCallback((id: string) => reports.find((r) => r.id === id), [reports]);

  const queuedCount = useMemo(() => reports.filter((r) => isPending(r) || r.syncStatus === 'syncing').length, [reports]);

  const value = useMemo<ReportsContextValue>(
    () => ({
      hydrated,
      draft,
      updateDraft,
      resetDraft,
      reports,
      queuedCount,
      isSyncing,
      lastSubmitted,
      submitDraft,
      syncQueue,
      retryReport,
      getReport,
    }),
    [hydrated, draft, updateDraft, resetDraft, reports, queuedCount, isSyncing, lastSubmitted, submitDraft, syncQueue, retryReport, getReport],
  );

  return <ReportsContext.Provider value={value}>{children}</ReportsContext.Provider>;
}

export function useReports(): ReportsContextValue {
  const ctx = useContext(ReportsContext);
  if (!ctx) throw new Error('useReports must be used inside ReportsProvider');
  return ctx;
}
