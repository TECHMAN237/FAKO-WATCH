import { router } from 'expo-router';
import { ACTIVITY_CLASSIFICATION, ActivityLevel, Language } from '@/types/models';

/**
 * Critical (emergency) alert: what a push carries, and the texts of the full-screen alert.
 * Push data contract: `{ type: 'alert', critical: true, demo: boolean, level, event_id, message_id }`;
 * the visible text comes from the notification title/body (already in the device language).
 */
export interface CriticalAlertPayload {
  level: ActivityLevel;
  demo: boolean;
  eventId?: string;
  messageId?: string;
  title?: string;
  message?: string;
  sentAt?: string;
}

/** Route params of `/alert/critical` (strings only). */
export type CriticalAlertParams = {
  level: string;
  demo: '1' | '0';
  eventId?: string;
  messageId?: string;
  title?: string;
  message?: string;
  sentAt?: string;
};

function asBoolean(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function asLevel(value: unknown): ActivityLevel | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return n === 1 || n === 2 || n === 3 || n === 4 || n === 5 ? n : null;
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Returns the payload when the notification data is a critical alert, otherwise null. */
export function parseCriticalAlert(
  data: unknown,
  content?: { title?: string | null; body?: string | null; date?: number },
): CriticalAlertPayload | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.type !== 'alert' || !asBoolean(d.critical)) return null;
  return {
    level: asLevel(d.level) ?? 4,
    demo: asBoolean(d.demo),
    eventId: asText(d.event_id),
    messageId: asText(d.message_id),
    title: asText(content?.title),
    message: asText(content?.body),
    sentAt: content?.date ? new Date(content.date).toISOString() : undefined,
  };
}

export function toCriticalAlertParams(payload: CriticalAlertPayload): CriticalAlertParams {
  const params: CriticalAlertParams = { level: String(payload.level), demo: payload.demo ? '1' : '0' };
  if (payload.eventId) params.eventId = payload.eventId;
  if (payload.messageId) params.messageId = payload.messageId;
  if (payload.title) params.title = payload.title;
  if (payload.message) params.message = payload.message;
  if (payload.sentAt) params.sentAt = payload.sentAt;
  return params;
}

export function openCriticalAlert(payload: CriticalAlertPayload): void {
  router.push({ pathname: '/alert/critical', params: toCriticalAlertParams(payload) });
}

const CLASSIFICATION_FR: Record<ActivityLevel, string> = {
  1: 'Calme',
  2: 'Faible activité',
  3: 'Perceptible',
  4: 'Forte',
  5: 'Dangereuse',
};

/** Same advice as the backend SMS/alert templates (supabase/functions/_shared/alerts.ts). */
const ADVICE: Record<Language, Record<ActivityLevel, string>> = {
  en: {
    1: 'No action needed.',
    2: 'No action needed.',
    3: 'Stay calm. If shaking starts, take cover under a table.',
    4: 'Go outside to an open place, away from walls and trees. Wait for the next message.',
    5: 'Go outside to an open place now, away from walls and trees. Follow civil protection.',
  },
  fr: {
    1: 'Aucune action nécessaire.',
    2: 'Aucune action nécessaire.',
    3: 'Restez calme. Si ça tremble, abritez-vous sous une table.',
    4: 'Sortez vers un espace dégagé, loin des murs et des arbres. Attendez le prochain message.',
    5: 'Sortez maintenant vers un espace dégagé, loin des murs et des arbres. Suivez la protection civile.',
  },
};

export interface CriticalAlertTexts {
  headline: string;
  classification: string;
  message: string;
  timeLabel: string;
  whatToDoTitle: string;
  advice: string;
  demoBanner: string;
  demoBannerA11y: string;
  stop: string;
  stopA11y: string;
  disclaimer: string;
}

export function criticalAlertTexts(level: ActivityLevel, language: Language, demo: boolean, message?: string): CriticalAlertTexts {
  if (language === 'fr') {
    const classification = CLASSIFICATION_FR[level];
    return {
      headline: `ALERTE FAKO – Niveau ${level}`,
      classification: `${classification} · niveau ${level} sur 5`,
      message:
        message ??
        (demo
          ? 'Ceci est un test de l’alarme d’urgence Fako Watch. Il n’y a aucun danger réel.'
          : `Secousses de niveau ${level} sur 5 (${classification}) confirmées dans votre zone.`),
      timeLabel: 'Heure',
      whatToDoTitle: 'Que faire',
      advice: ADVICE.fr[level],
      demoBanner: 'DÉMO – TEST UNIQUEMENT',
      demoBannerA11y: 'Démo, test uniquement. Ce n’est pas une vraie alerte.',
      stop: 'ARRÊTER',
      stopA11y: 'Arrêter l’alarme et fermer',
      disclaimer: 'Fako Watch évalue l’activité sismique. Ce n’est pas un service officiel de protection civile.',
    };
  }
  const classification = ACTIVITY_CLASSIFICATION[level];
  return {
    headline: `FAKO ALERT – Level ${level}`,
    classification: `${classification} · level ${level} of 5`,
    message:
      message ??
      (demo
        ? 'This is a test of the Fako Watch emergency alarm. There is no real danger.'
        : `Level ${level} of 5 shaking (${classification}) has been confirmed in your area.`),
    timeLabel: 'Time',
    whatToDoTitle: 'What to do',
    advice: ADVICE.en[level],
    demoBanner: 'DEMO – TEST ONLY',
    demoBannerA11y: 'Demo, test only. This is not a real alert.',
    stop: 'STOP',
    stopA11y: 'Stop the alarm and close',
    disclaimer: 'Fako Watch rates seismic activity. It is not an official civil protection service.',
  };
}
