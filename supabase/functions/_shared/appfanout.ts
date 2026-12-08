// App fan-out: an alert becomes a message in the app inbox (public feed). Push notifications are queued by
// the mobile backend from app_messages inserts (trigger app_messages_push → push_queue → push-dispatch),
// so this is the single place alerts reach the app.
import { db } from './db.ts';
import { levelName } from './alerts.ts';
import { levelLabel } from './mobile/i18n.ts';

export interface FanOutAlert {
  id: string; kind: string; level: number | null; confidence: number | null; zones: string[]; provenance: string;
  /** Event of the alert: deep link of the push notification. */
  eventId?: string | null;
}

export async function appFanOut(alert: FanOutAlert, messages: { en: string; fr: string }, zoneNames: string[]): Promise<void> {
  if (!['alert', 'all_clear'].includes(alert.kind)) return; // responder messages are SMS only
  const level = alert.level ?? 1;
  const allClear = alert.kind === 'all_clear';
  const { error } = await db().from('app_messages').insert({
    alert_id: alert.id,
    event_id: alert.eventId ?? null,
    kind: allClear ? 'all_clear' : 'activity',
    level, confidence: alert.confidence, zones: alert.zones,
    title: allClear ? 'All clear' : 'Activity Update',
    headline: allClear ? `All clear: ${zoneNames.join(', ')}` : `Level ${level} – ${levelName(level)}`,
    title_fr: allClear ? 'Fin d’alerte' : 'Mise à jour de l’activité',
    headline_fr: allClear ? `Fin d’alerte : ${zoneNames.join(', ')}` : `Niveau ${level} – ${levelLabel(level, 'fr')}`,
    body_en: messages.en, body_fr: messages.fr, provenance: alert.provenance,
  });
  // Never abort send-alert after SMS went out: log and let it record the delivery.
  if (error) console.error(`[appFanOut] app_messages insert failed for alert ${alert.id}: ${error.message}`);
}
