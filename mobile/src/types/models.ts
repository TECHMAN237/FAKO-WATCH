/**
 * Domain models for Fako Watch, derived from the PRD (v1.0, 7 Dec 2026).
 * Activity Level (1–5) and Confidence (%) are always separate values.
 */

export type ActivityLevel = 1 | 2 | 3 | 4 | 5;

export type ActivityClassification = 'Calm' | 'Small activity' | 'Noticeable' | 'Strong' | 'Dangerous';

export const ACTIVITY_CLASSIFICATION: Record<ActivityLevel, ActivityClassification> = {
  1: 'Calm',
  2: 'Small activity',
  3: 'Noticeable',
  4: 'Strong',
  5: 'Dangerous',
};

export const ACTIVITY_MEANING: Record<ActivityLevel, string> = {
  1: 'Normal background activity.',
  2: 'Small tremors, seen mostly by instruments.',
  3: 'Felt in some places and confirmed by instruments.',
  4: 'Widely felt, strong shaking, confirmed.',
  5: 'Very strong or damaging shaking, or confirmed volcanic signs such as ash or gas.',
};

export type ZoneId = 'buea' | 'molyko' | 'muea' | 'bokwango' | 'limbe' | 'tiko' | 'mutengene' | 'ekona' | 'other';

export interface Zone {
  id: ZoneId;
  name: string;
}

export type UserRole = 'resident' | 'observer' | 'analyst' | 'admin';
export type Language = 'en' | 'fr';

export interface User {
  id: string;
  phoneNumber: string; // E.164, e.g. +237680123456
  phoneVerified: boolean;
  fullName?: string;
  photoUri?: string;
  zoneId?: ZoneId;
  locationLabel?: string;
  language: Language;
  role: UserRole;
  trustedObserver: boolean;
  alertSubscriptions: ZoneId[];
  createdAt: string; // ISO
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
  accuracy?: number;
}

export interface SeismicStation {
  id: string;
  name: string;
  location: GeoPoint;
  status: 'online' | 'offline';
  lastSeenAt: string;
}

export interface StationReading {
  id: string;
  stationId: string;
  recordedAt: string;
  pWaveArrival: string;
  sWaveArrival: string;
  amplitude: number;
  frequency: number;
}

export interface SeismoscopeRecord {
  id: string;
  stationId: string;
  recordedAt: string;
  peakMovement: number;
  direction: string;
  observerId: string;
  tracePhotoUri?: string;
}

export type ShakingLevel = 'none' | 'light' | 'moderate' | 'strong' | 'severe';
export type SoundType = 'rumble' | 'boom';
export type VisibleSign = 'gas_smoke' | 'ash_dust' | 'rockfall';

export interface ReportMedia {
  id: string;
  uri: string;
  type: 'image' | 'video';
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  durationMs?: number;
  width?: number;
  height?: number;
}

export type ReportOutcome = 'logged_only' | 'needs_review' | 'counts_toward_event';
export type ReportSyncStatus = 'queued' | 'syncing' | 'synced' | 'failed';
/** Status returned by the backend (`submit-report`). `pending` means not matched to an event yet. */
export type ReportServerStatus = 'pending' | 'linked' | 'review' | 'duplicate' | 'rejected';

export interface ReportSyncError {
  code: string;
  message: string;
  /** True when the server refused the report (4xx): it is not retried automatically. */
  permanent: boolean;
}

export interface EyewitnessReport {
  id: string;
  userId: string;
  zoneId: ZoneId;
  gps?: GeoPoint;
  feltAt: string; // ISO — when the person felt it, never when it was sent
  shaking: ShakingLevel;
  sounds: SoundType[];
  visibleSigns: VisibleSign[];
  description: string;
  media: ReportMedia[];
  createdAt: string; // ISO — when the report was created on the device
  submittedAt?: string; // ISO — when the server accepted it
  syncStatus: ReportSyncStatus;
  outcome?: ReportOutcome;
  linkedEventId?: string;
  /** E.164 phone of the person who made the report (demo backend identifies reporters by phone). */
  reporterPhone?: string;
  language?: Language;
  /** True once the report had to wait in the offline queue (sent later than created). */
  clientQueued?: boolean;
  serverId?: string;
  serverStatus?: ReportServerStatus;
  /** Server wording of the status in the user's language (`my-reports`). */
  statusLabel?: string;
  /** How the report reached the server. Reports sent by SMS or USSD from the same phone appear too. */
  channel?: 'app' | 'web' | 'sms' | 'ussd';
  syncError?: ReportSyncError;
}

export interface SeismicEvent {
  id: string;
  startedAt: string;
  zoneIds: ZoneId[];
  epicentre?: GeoPoint;
  uncertaintyKm?: number;
  activityLevel: ActivityLevel;
  confidence: number; // 0–100
  stationIds: string[];
  seismoscopeRecordIds: string[];
  reportIds: string[];
}

export type AlertStatus = 'pending_approval' | 'approved' | 'rejected' | 'all_clear';

export interface Alert {
  id: string;
  eventId?: string;
  activityLevel: ActivityLevel;
  /** Null when the backend gives no confidence. */
  confidence: number | null;
  zoneIds: ZoneId[];
  issuedAt: string;
  status: AlertStatus;
  whatIsHappening: string;
  whatToDo: string[];
  messageEn: string;
  messageFr: string;
  /** Simulation or drill ("[EXERCISE]"): never shown as real. */
  exercise?: boolean;
}

/** `report_update`: personal message about one of the user's reports (signed-in inbox only). */
export type MessageKind = 'activity' | 'alert' | 'weekly' | 'all_clear' | 'report_update';

export interface AppMessage {
  id: string;
  kind: MessageKind;
  title: string; // e.g. "Activity Update"
  headline: string; // e.g. "Level 4 – Strong"
  activityLevel?: ActivityLevel;
  confidence?: number;
  zoneIds: ZoneId[];
  periodLabel?: string; // weekly reports: "1 – 7 Dec"
  sentAt: string;
  read: boolean;
  alertId?: string;
  weeklyReportId?: string;
  /** Message text in the user's language (live feed). */
  body?: string;
  /** Simulation or drill ("[EXERCISE]"): shown with an EXERCISE label, never as real. */
  exercise?: boolean;
  /** Server report id for `report_update` messages. */
  reportId?: string;
  eventId?: string;
}

export interface WeeklyReport {
  id: string;
  weekStart: string;
  weekEnd: string;
  activityLevel: ActivityLevel;
  confidence: number | null;
  /** Null when the source does not give it (live feed). */
  tremorCount: number | null;
  feltInTown: boolean | null;
  whatToDo: string[];
  summaryEn: string;
  summaryFr: string;
  exercise?: boolean;
}

export interface ActivityStatus {
  level: ActivityLevel;
  classification: ActivityClassification;
  /** Null when there is no confirmed event (calm): show the level without a percentage. */
  confidence: number | null;
  summary: string;
  updatedAt: string;
  zoneIds: ZoneId[];
}
