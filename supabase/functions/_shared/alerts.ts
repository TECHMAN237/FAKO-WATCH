// evaluate-alerts decision table (PRD INN-03, FLT-01, FLT-02) and EN/FR message templates.
// Pure functions. Alerts are never sent for reports alone or for instruments alone.

export interface AlertRule {
  minConfidence: number;    // Level 4–5 at or above this → analyst approval with responder "pending" SMS
  minLevel: number;         // below this level nothing is sent
  minSources: number;       // distinct source types (stations / seismoscopes / reports) needed for an automatic alert
  duplicateWindowS: number; // the same alert for the same event is not repeated inside this window
  swarmFactor: number;      // used by swarm-watch (standard deviations)
  autoMaxLevel: number;     // levels up to this go out automatically (with instrumental + ground support)
  pageMmi: number;          // instrument-only events with a predicted MMI at or above this page the analyst
}

export const DEFAULT_RULE: AlertRule = { minConfidence: 70, minLevel: 3, minSources: 2, duplicateWindowS: 600, swarmFactor: 3, autoMaxLevel: 3, pageMmi: 5 };

export interface EventForAlerts {
  id: string; level: number; confidence: number; status: string; classification: string;
  instrumental: boolean; ground: boolean; sourceTypes: number; predictedMaxMmi: number | null;
  affectedZones: string[];
  /** Alerts already created for this event: kind, level and creation time (ms). */
  previous: { kind: string; level: number; createdAt: number; status: string }[];
  now: number;
}

export type AlertAction =
  | { type: 'notify'; kind: 'crowd_only_review' | 'instrument_only_page' | 'approval_needed' | 'analyst_page'; text: string }
  | { type: 'alert'; kind: 'alert'; level: number; zones: string[]; auto: true }
  | { type: 'pending_approval'; kind: 'alert'; level: number; zones: string[] }
  | { type: 'responder_pending'; kind: 'responder_pending'; level: number; zones: string[] };

export function decideAlerts(ev: EventForAlerts, rule: AlertRule): AlertAction[] {
  if (ev.status === 'rejected' || ev.status === 'noise') return [];
  const recent = (kind: string, level: number) => ev.previous.some((p) => p.kind === kind && p.level >= level && p.status !== 'cancelled' && ev.now - p.createdAt <= rule.duplicateWindowS * 1000);
  const already = (kind: string, level: number) => ev.previous.some((p) => p.kind === kind && p.level >= level && p.status !== 'cancelled');
  const out: AlertAction[] = [];

  if (!ev.instrumental) {
    if (!recent('notify:crowd', 0)) out.push({ type: 'notify', kind: 'crowd_only_review', text: 'Crowd-only cluster without instrument support: review the reports.' });
    return out; // FLT-01: never an alert
  }
  if (!ev.ground) {
    if ((ev.predictedMaxMmi ?? 0) >= rule.pageMmi && !recent('notify:page', 0)) {
      out.push({ type: 'notify', kind: 'instrument_only_page', text: `Instrument-only event with a predicted MMI of ${Math.round(ev.predictedMaxMmi!)}: decide whether to alert.` });
    }
    return out; // FLT-02: never automatic
  }
  if (ev.level < rule.minLevel || ev.affectedZones.length === 0) return out;
  if (ev.level <= rule.autoMaxLevel || ev.confidence < rule.minConfidence) {
    const level = Math.min(ev.level, rule.autoMaxLevel);
    if (ev.sourceTypes >= rule.minSources && !already('alert', level)) out.push({ type: 'alert', kind: 'alert', level, zones: ev.affectedZones, auto: true });
    if (ev.level > rule.autoMaxLevel && !recent('notify:page', 0)) {
      out.push({ type: 'notify', kind: 'analyst_page', text: `Level ${ev.level} at ${ev.confidence}% confidence: below the ${rule.minConfidence}% approval threshold. Level ${level} actions sent.` });
    }
    return out;
  }
  // Level 4–5 with confidence ≥ minConfidence: analyst approval, responders told "pending verification".
  if (!already('alert', ev.level)) out.push({ type: 'pending_approval', kind: 'alert', level: ev.level, zones: ev.affectedZones });
  if (!already('responder_pending', ev.level)) out.push({ type: 'responder_pending', kind: 'responder_pending', level: ev.level, zones: ev.affectedZones });
  if (!recent('notify:approval', 0)) out.push({ type: 'notify', kind: 'approval_needed', text: `Level ${ev.level} at ${ev.confidence}% confidence: approve or reject the public alert.` });
  return out;
}

// ── Message templates (EN / FR, GSM-7 safe, at most 2 SMS segments) ────────────────────────────
export type Lang = 'en' | 'fr';
const LEVEL_NAME: Record<Lang, string[]> = {
  en: ['', 'Calm', 'Small activity', 'Noticeable', 'Strong', 'Dangerous'],
  fr: ['', 'Calme', 'Faible activite', 'Perceptible', 'Forte', 'Dangereuse'],
};
const ACTION: Record<Lang, string[]> = {
  en: ['', 'No action needed.', 'No action needed.', 'Stay calm. If shaking starts, take cover under a table.', 'Go outside to an open place, away from walls and trees. Wait for the next message.', 'Go outside to an open place now, away from walls and trees. Follow civil protection.'],
  fr: ['', 'Aucune action.', 'Aucune action.', 'Restez calme. Si ca tremble, abritez-vous sous une table.', 'Sortez vers un espace degage, loin des murs et des arbres. Attendez le prochain message.', 'Sortez maintenant vers un espace degage, loin des murs et des arbres. Suivez la protection civile.'],
};

export function levelName(level: number, lang: Lang = 'en'): string { return LEVEL_NAME[lang][level] ?? ''; }

/** Local time in Africa/Douala (UTC+1, no daylight saving). */
export function doualaTime(ms: number): string {
  const d = new Date(ms + 3600_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

export function alertMessage(kind: 'alert' | 'responder_pending' | 'responder' | 'all_clear' | 'stand_down', lang: Lang, p: { level: number; confidence: number; zones: string[]; originTime: number }): string {
  const zones = p.zones.join(', ');
  const time = doualaTime(p.originTime);
  if (lang === 'fr') {
    switch (kind) {
      case 'alert': return `ALERTE FAKO Niveau ${p.level} sur 5 (${levelName(p.level, 'fr')}). Secousses pres de ${zones} a ${time}. Fiable a ${p.confidence}%. ${ACTION.fr[p.level]}`;
      case 'responder_pending': return `FAKO SECOURS: Niveau ${p.level} possible, ${zones}, ${time}, ${p.confidence}%. En attente de verification. Preparez-vous.`;
      case 'responder': return `FAKO SECOURS: Niveau ${p.level} CONFIRME, ${zones}, ${time}, ${p.confidence}%. Deployez selon le plan.`;
      case 'stand_down': return `FAKO SECOURS: fin de l'alerte pour ${zones}. Evenement non confirme.`;
      case 'all_clear': return `FAKO: fin d'alerte pour ${zones}. L'activite est revenue au calme. Restez attentifs.`;
    }
  }
  switch (kind) {
    case 'alert': return `FAKO ALERT Level ${p.level} of 5 (${levelName(p.level)}). Shaking near ${zones} at ${time}. ${p.confidence}% sure. ${ACTION.en[p.level]}`;
    case 'responder_pending': return `FAKO RESPONDERS: possible Level ${p.level}, ${zones}, ${time}, ${p.confidence}%. Pending verification. Stand by.`;
    case 'responder': return `FAKO RESPONDERS: Level ${p.level} CONFIRMED, ${zones}, ${time}, ${p.confidence}%. Deploy as planned.`;
    case 'stand_down': return `FAKO RESPONDERS: stand down for ${zones}. Event not confirmed.`;
    case 'all_clear': return `FAKO: all clear for ${zones}. Activity is back to calm. Stay alert.`;
  }
}

/** GSM-7 check and segment count (160 chars, 153 per part when split). */
export function smsSegments(text: string): { gsm7: boolean; segments: number } {
  const gsm = /^[A-Za-z0-9 @£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\[~\]|€]*$/.test(text);
  const per = gsm ? (text.length <= 160 ? 160 : 153) : (text.length <= 70 ? 70 : 67);
  return { gsm7: gsm, segments: Math.ceil(text.length / per) };
}
