// Wording shown to residents (English / French). Same level names as the SQL level_label().
import type { Language, ReportStatus } from './contract.ts';

const LEVELS: Record<Language, string[]> = {
  en: ['Calm', 'Small activity', 'Noticeable', 'Strong', 'Dangerous'],
  fr: ['Calme', 'Faible activité', 'Perceptible', 'Forte', 'Dangereuse'],
};

export function levelLabel(level: number, lang: Language = 'en'): string {
  return LEVELS[lang][Math.min(5, Math.max(1, Math.round(level))) - 1];
}

const STATUS: Record<Language, Record<ReportStatus, string>> = {
  en: { pending: 'Pending', linked: 'Helped confirm an event', review: 'Under review', duplicate: 'Already reported', rejected: 'Not counted' },
  fr: { pending: 'En attente', linked: 'A aidé à confirmer un événement', review: 'En cours de vérification', duplicate: 'Déjà signalé', rejected: 'Non retenu' },
};

export function statusLabel(status: string, lang: Language = 'en'): string {
  return STATUS[lang][status as ReportStatus] ?? status;
}
