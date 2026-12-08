import { ZONES } from '@/data/zones';
import { ACTIVITY_CLASSIFICATION, ACTIVITY_MEANING } from '@/types/models';
import type { ActivityLevel, ActivityStatus, Alert, AppNotification, Language, NotificationKind, WeeklyReport, ZoneId } from '@/types/models';

/**
 * Pure mapping of the public feed (`rpc/get_public_feed`) into the app's models.
 * No network or React here, so it can be checked outside the app.
 */

export interface PublicFeedMessage {
  id: string;
  kind: string;
  level: number | null;
  confidence: number | null;
  zones: string[] | null;
  title: string | null;
  headline: string | null;
  bodyEn: string | null;
  bodyFr: string | null;
  sentAt: string;
}

export interface PublicFeed {
  level: number | null;
  confidence: number | null;
  zones: string[] | null;
  updatedAt: string;
  messages: PublicFeedMessage[] | null;
}

const KNOWN_ZONES = new Set<string>(ZONES.map((z) => z.id));
const KINDS: readonly NotificationKind[] = ['activity', 'alert', 'weekly', 'all_clear'];

export function isPublicFeed(value: unknown): value is PublicFeed {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.updatedAt === 'string' && (v.messages === null || v.messages === undefined || Array.isArray(v.messages));
}

export function toActivityLevel(value: unknown): ActivityLevel {
  const n = Math.round(Number(value));
  return n >= 1 && n <= 5 ? (n as ActivityLevel) : 1;
}

function toZones(zones: string[] | null | undefined): ZoneId[] {
  return (zones ?? []).filter((z): z is ZoneId => KNOWN_ZONES.has(z));
}

function toKind(kind: string): NotificationKind {
  return (KINDS as readonly string[]).includes(kind) ? (kind as NotificationKind) : 'activity';
}

/** Simulation and drill messages start with "[EXERCISE]" (or "[EXERCICE]" in French). */
export function isExerciseMessage(m: PublicFeedMessage): boolean {
  return [m.bodyEn, m.bodyFr, m.title, m.headline].some((t) => typeof t === 'string' && /^\s*\[(EXERCISE|EXERCICE)\]/i.test(t));
}

export function localizedBody(m: PublicFeedMessage, language: Language): string {
  return (language === 'fr' ? m.bodyFr || m.bodyEn : m.bodyEn || m.bodyFr) ?? '';
}

/** Current level for the home card. A null confidence (calm) stays null: no invented percentage. */
export function feedToActivityStatus(feed: PublicFeed): ActivityStatus {
  const level = toActivityLevel(feed.level);
  return {
    level,
    classification: ACTIVITY_CLASSIFICATION[level],
    confidence: typeof feed.confidence === 'number' ? Math.round(feed.confidence) : null,
    summary: ACTIVITY_MEANING[level],
    updatedAt: feed.updatedAt,
    zoneIds: toZones(feed.zones),
  };
}

export function feedMessageToNotification(m: PublicFeedMessage, language: Language): AppNotification {
  const kind = toKind(m.kind);
  const level = toActivityLevel(m.level);
  return {
    id: m.id,
    kind,
    title: m.title || (kind === 'weekly' ? 'Weekly Report' : kind === 'all_clear' ? 'Back to Normal' : 'Activity Update'),
    headline: m.headline || `Level ${level} – ${ACTIVITY_CLASSIFICATION[level]}`,
    activityLevel: level,
    confidence: typeof m.confidence === 'number' ? Math.round(m.confidence) : undefined,
    zoneIds: toZones(m.zones),
    sentAt: m.sentAt,
    read: false,
    alertId: kind === 'weekly' ? undefined : m.id,
    weeklyReportId: kind === 'weekly' ? m.id : undefined,
    body: localizedBody(m, language),
    exercise: isExerciseMessage(m),
  };
}

export function feedToNotifications(feed: PublicFeed, language: Language): AppNotification[] {
  return (feed.messages ?? [])
    .filter((m) => m && typeof m.id === 'string' && typeof m.sentAt === 'string')
    .map((m) => feedMessageToNotification(m, language))
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}

/** Alert details. `whatToDo` is passed in (the app's generic per-level advice): the feed has none. */
export function feedMessageToAlert(m: PublicFeedMessage, whatToDo: string[]): Alert {
  const level = toActivityLevel(m.level);
  return {
    id: m.id,
    activityLevel: level,
    confidence: typeof m.confidence === 'number' ? Math.round(m.confidence) : null,
    zoneIds: toZones(m.zones),
    issuedAt: m.sentAt,
    status: m.kind === 'all_clear' ? 'all_clear' : 'approved',
    whatIsHappening: ACTIVITY_MEANING[level],
    whatToDo,
    messageEn: m.bodyEn || m.bodyFr || '',
    messageFr: m.bodyFr || m.bodyEn || '',
    exercise: isExerciseMessage(m),
  };
}

/** Weekly details. The feed has no tremor count: it stays null (hidden), the week ends when it was sent. */
export function feedMessageToWeeklyReport(m: PublicFeedMessage, whatToDo: string[]): WeeklyReport {
  const sent = new Date(m.sentAt);
  return {
    id: m.id,
    weekStart: new Date(sent.getTime() - 7 * 24 * 3600 * 1000).toISOString(),
    weekEnd: sent.toISOString(),
    activityLevel: toActivityLevel(m.level),
    confidence: typeof m.confidence === 'number' ? Math.round(m.confidence) : null,
    tremorCount: null,
    feltInTown: null,
    whatToDo,
    summaryEn: m.bodyEn || m.bodyFr || '',
    summaryFr: m.bodyFr || m.bodyEn || '',
    exercise: isExerciseMessage(m),
  };
}

// Same rule as the server's critical flag on pushes and get_alerts (alert_rules.critical_level /
// critical_confidence defaults). Level 4 and weaker level 5 messages still go to the inbox and the home card.
export const CRITICAL_LEVEL = 5;
export const CRITICAL_CONFIDENCE = 90;

/** A message that must open the full-screen alert with the emergency sound. */
export function isCriticalNotification(n: AppNotification): boolean {
  return (n.kind === 'activity' || n.kind === 'alert')
    && (n.activityLevel ?? 0) >= CRITICAL_LEVEL
    && (n.confidence ?? 0) >= CRITICAL_CONFIDENCE;
}

/**
 * The newest critical message not seen before. `seen === null` means first poll after install:
 * nothing triggers (baseline). Messages older than `maxAgeMs` only go to the inbox (e.g. found when
 * the app comes back after hours in the background).
 */
export function pickNewCritical(
  notifications: AppNotification[],
  seen: ReadonlySet<string> | null,
  now: number = Date.now(),
  maxAgeMs: number = 15 * 60_000,
): AppNotification | null {
  if (seen === null) return null;
  const fresh = notifications.filter(
    (n) => !seen.has(n.id) && isCriticalNotification(n) && now - Date.parse(n.sentAt) <= maxAgeMs,
  );
  if (fresh.length === 0) return null;
  return fresh.reduce((a, b) => (b.sentAt > a.sentAt ? b : a));
}
