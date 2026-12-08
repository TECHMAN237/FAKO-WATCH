// GENERATED from supabase/functions/_shared/mobile/contract.ts by supabase/scripts/export-mobile-contract.mjs.
// Do not edit: change the source and run the script again.
// Mobile API contract: request schemas (zod) and response types of the citizen-app Edge Functions.
// The report itself is the admin AppReport schema (../schemas.ts), shared with the web form.
// docs/mobile-api.md documents every shape; scripts/export-mobile-contract.mjs copies this file for the app.
import { z } from 'zod';

export const LANGUAGES = ['en', 'fr'] as const;
export const ZONE_IDS = ['buea', 'molyko', 'muea', 'bokwango', 'limbe', 'tiko', 'mutengene', 'ekona', 'other'] as const;
export const NOTIFICATION_TYPES = ['activity', 'alert', 'weekly', 'all_clear', 'report_update'] as const;
export const REPORT_STATUSES = ['pending', 'linked', 'review', 'duplicate', 'rejected'] as const;

export type Language = typeof LANGUAGES[number];
export type ZoneId = typeof ZONE_IDS[number];
export type NotificationType = typeof NOTIFICATION_TYPES[number];
export type ReportStatus = typeof REPORT_STATUSES[number];

const Zone = z.enum(ZONE_IDS);
const ClientId = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'letters, digits, _ and - only (a UUID is recommended)');

// ── Requests ────────────────────────────────────────────────────────────────
export const EvidenceUploadRequest = z.object({
  reportId: ClientId,                        // the report's client id (same as submit-report reportId)
  index: z.number().int().min(1).max(4),     // 1-based position of the file in the report's media list
  type: z.enum(['image', 'video']),
  contentType: z.string().min(3).max(60),
  sizeBytes: z.number().int().min(1),
  durationMs: z.number().int().min(0).optional(),
  fileName: z.string().max(120).optional(),
  mediaId: z.string().max(64).optional(),
}).strict();

export const UpsertProfileRequest = z.object({
  displayName: z.string().trim().min(1).max(60).nullable().optional(),
  preferredLanguage: z.enum(LANGUAGES).optional(),
  homeNeighbourhood: Zone.nullable().optional(),
  alertZones: z.array(Zone).max(9).optional(),
  /** SMS alerts for the home neighbourhood and alert zones (all zones when none is set). */
  smsAlerts: z.boolean().optional(),
  avatar: z.object({ contentType: z.string().min(3).max(60), sizeBytes: z.number().int().min(1) }).strict().optional(),
  removeAvatar: z.boolean().optional(),
}).strict();

export const RegisterDeviceRequest = z.object({
  pushToken: z.string().min(10).max(4096),
  provider: z.enum(['expo', 'fcm']).default('expo'),
  platform: z.enum(['android', 'ios', 'web']),
  language: z.enum(LANGUAGES).optional(),
  neighbourhood: Zone.nullable().optional(),
  appVersion: z.string().max(32).optional(),
}).strict();

export const UnregisterDeviceRequest = z.object({ pushToken: z.string().min(10).max(4096) }).strict();

export const NotificationsListQuery = z.object({
  type: z.enum(NOTIFICATION_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.string().datetime({ offset: true }).optional(),
});

export const MarkReadRequest = z.object({
  ids: z.array(z.string().uuid()).max(200).optional(),
  all: z.boolean().optional(),
}).strict().refine((v) => v.all === true || (v.ids?.length ?? 0) > 0, { message: 'give ids or all: true' });

export const MyReportsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.string().datetime({ offset: true }).optional(),
  lang: z.enum(LANGUAGES).optional(),
});

export const PublicFeedQuery = z.object({
  zone: Zone.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  lang: z.enum(LANGUAGES).default('en'),
  messages: z.enum(['0', '1']).default('0'),
});

export const DeleteAccountRequest = z.object({ confirm: z.literal('DELETE') }).strict();

// ── Responses ───────────────────────────────────────────────────────────────
export interface ApiError { error: { code: string; message: string }; details?: unknown }

export interface Profile {
  userId: string;
  phoneMasked: string | null;
  displayName: string | null;
  avatarPath: string | null;
  avatarUrl?: string | null;
  preferredLanguage: Language;
  homeNeighbourhood: ZoneId | null;
  alertZones: ZoneId[];
  smsAlerts: boolean;
  role: 'citizen' | 'observer' | string;
  trustedObserver: boolean;
  trustScore: number | null;
  reportsCount: number;
  confirmedReportsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SignedUpload { bucket: string; path: string; signedUrl: string; token: string; expiresInS: number }

export interface PublicEventCard {
  id: string; originTime: string; level: 1 | 2 | 3 | 4 | 5; levelLabel: string; zoneIds: ZoneId[]; zoneLabel: string;
  confidence: number; status: 'confirmed' | 'unverified'; alertSent: boolean;
  /** Drill or simulation: show an "Exercise" badge; never treat it as real activity. */
  simulated: boolean;
  summary: string; safetyAdvice: string;
}

/** Row of the public_events view (PostgREST) — same columns as public_event_cards rows sent by Realtime,
 *  except that Realtime rows use event_id, summary_en/summary_fr and advice_en/advice_fr. */
export interface PublicEventRow {
  id: string; origin_time: string; level: number; level_label: string; level_label_fr: string;
  zone_ids: ZoneId[]; zone_label: string; zone_label_fr: string; confidence: number; status: string; alert_sent: boolean;
  latitude: number | null; longitude: number | null; // rounded to 0.01° (~1.1 km)
  public_summary: string; public_summary_fr: string; safety_advice: string; safety_advice_fr: string;
  simulated: boolean; updated_at: string;
}

export interface PublicFeed {
  level: 1 | 2 | 3 | 4 | 5; levelLabel: string; confidence: number | null; zones: ZoneId[]; safetyAdvice: string;
  lastUpdated: string | null; generatedAt: string; events: PublicEventCard[]; messages: unknown[] | null;
}

export interface MyReport {
  id: string; clientId: string | null; channel: 'app' | 'web' | 'sms' | 'ussd'; feltAt: string; receivedAt: string;
  neighbourhood: ZoneId | null; shakingLevel: 'none' | 'light' | 'moderate' | 'strong' | 'severe';
  sounds: string[]; visibleSigns: string[]; freeText: string | null; evidenceCount: number;
  status: ReportStatus; statusLabel: string;
  event: { id: string; originTime: string; level: number; levelLabel: string; zoneLabel: string; status: string } | null;
}

export interface InboxItem {
  id: string; source: 'broadcast' | 'personal'; type: NotificationType; title: string; headline: string | null; body: string;
  level: number | null; confidence: number | null; zones: ZoneId[]; eventId: string | null; reportId: string | null;
  alertId: string | null; data: Record<string, unknown>; readAt: string | null; createdAt: string;
}

/** Data carried by every push notification (deep links). */
export interface PushData {
  type: NotificationType;
  /** Critical alert: open the full-screen emergency view; sound emergency.wav on channel fako-critical. */
  critical?: boolean;
  /** DEMO test alert: always show the DEMO banner; never a real emergency. */
  demo?: boolean;
  event_id?: string | null;
  report_id?: string | null;
  message_id?: string;
  notification_id?: string;
  alert_id?: string | null;
  level?: number | null;
}

export { z };
