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

export type ZoneId = 'buea' | 'molyko' | 'muea' | 'bokwango' | 'limbe' | 'tiko' | 'mutengene' | 'other';

export interface Zone {
  id: ZoneId;
  name: string;
}

export type UserRole = 'resident' | 'observer' | 'analyst' | 'admin';
export type Language = 'en' | 'pidgin';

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
  fileSize?: number;
  durationMs?: number;
  width?: number;
  height?: number;
}

export type ReportOutcome = 'logged_only' | 'needs_review' | 'counts_toward_event';
export type ReportSyncStatus = 'queued' | 'syncing' | 'synced' | 'failed';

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
  confidence: number;
  zoneIds: ZoneId[];
  issuedAt: string;
  status: AlertStatus;
  whatIsHappening: string;
  whatToDo: string[];
  messageEn: string;
  messagePidgin: string;
}

export type NotificationKind = 'activity' | 'weekly' | 'all_clear';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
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
}

export interface WeeklyReport {
  id: string;
  weekStart: string;
  weekEnd: string;
  activityLevel: ActivityLevel;
  confidence: number;
  tremorCount: number;
  feltInTown: boolean;
  whatToDo: string[];
  summaryEn: string;
  summaryPidgin: string;
}

export interface ActivityStatus {
  level: ActivityLevel;
  classification: ActivityClassification;
  confidence: number;
  summary: string;
  updatedAt: string;
  zoneIds: ZoneId[];
}
