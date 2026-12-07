// App fan-out: an alert becomes a message in the app inbox (public feed). Push notifications are queued by
// the mobile backend from app_messages inserts, so this is the single place alerts reach the app.
import { db } from './db.ts';
import { levelName } from './alerts.ts';

export interface FanOutAlert { id: string; kind: string; level: number | null; confidence: number | null; zones: string[]; provenance: string }

export async function appFanOut(alert: FanOutAlert, messages: { en: string; fr: string }, zoneNames: string[]): Promise<void> {
  if (!['alert', 'all_clear'].includes(alert.kind)) return; // responder messages are SMS only
  const level = alert.level ?? 1;
  await db().from('app_messages').insert({
    alert_id: alert.id,
    kind: alert.kind === 'all_clear' ? 'all_clear' : 'activity',
    level, confidence: alert.confidence, zones: alert.zones,
    title: alert.kind === 'all_clear' ? 'All clear' : 'Activity Update',
    headline: alert.kind === 'all_clear' ? `All clear: ${zoneNames.join(', ')}` : `Level ${level} – ${levelName(level)}`,
    body_en: messages.en, body_fr: messages.fr, provenance: alert.provenance,
  });
}
