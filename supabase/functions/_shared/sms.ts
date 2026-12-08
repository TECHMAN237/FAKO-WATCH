// Coded SMS reports (PRD RES-03): FAKO <shaking 0–4 | word> [ZONE] [RUMBLE|BOOM] [GAS|ASH|ROCK|LAVA] [T1814]
// Words in any order after the keyword, any case, English or French. Unknown words are ignored.

import { Shaking, SHAKING_BY_INDEX } from './intensity.ts';

export interface SmsZone { id: string; name: string; aliases: string[] }
export type SmsLang = 'en' | 'fr';
export type ParsedSms =
  | { ok: true; shaking: Shaking; zoneId: string | null; sounds: string[]; signs: string[]; time: { h: number; m: number } | null; lang: SmsLang; unknown: string[] }
  | { ok: false; reason: 'no_keyword' | 'no_level' | 'empty'; lang: SmsLang };

const LEVEL_WORDS: Record<string, number> = {
  NONE: 0, NOTHING: 0, NO: 0, RIEN: 0, AUCUN: 0, AUCUNE: 0, ZERO: 0,
  LIGHT: 1, WEAK: 1, LEGER: 1, LEGERE: 1, FAIBLE: 1,
  MODERATE: 2, MEDIUM: 2, MODERE: 2, MODEREE: 2, MOYEN: 2, MOYENNE: 2,
  STRONG: 3, FORT: 3, FORTE: 3,
  SEVERE: 4, VIOLENT: 4, VIOLENTE: 4, EXTREME: 4,
};
const FR_WORDS = new Set(['RIEN', 'AUCUN', 'AUCUNE', 'LEGER', 'LEGERE', 'FAIBLE', 'MODERE', 'MODEREE', 'MOYEN', 'MOYENNE', 'FORT', 'FORTE', 'VIOLENT', 'VIOLENTE', 'GRONDEMENT', 'GRONDE', 'EXPLOSION', 'DETONATION', 'GAZ', 'FUMEE', 'CENDRE', 'CENDRES', 'POUSSIERE', 'ROCHE', 'ROCHES', 'EBOULEMENT', 'PIERRES', 'LAVE', 'TRES']);
const SOUND_WORDS: Record<string, string> = { RUMBLE: 'rumble', RUMBLING: 'rumble', GRONDEMENT: 'rumble', GRONDE: 'rumble', BOOM: 'boom', BANG: 'boom', EXPLOSION: 'boom', DETONATION: 'boom' };
const SIGN_WORDS: Record<string, string> = {
  GAS: 'gas_smoke', GAZ: 'gas_smoke', SMOKE: 'gas_smoke', FUMEE: 'gas_smoke',
  ASH: 'ash_dust', DUST: 'ash_dust', CENDRE: 'ash_dust', CENDRES: 'ash_dust', POUSSIERE: 'ash_dust',
  ROCK: 'rockfall', ROCKS: 'rockfall', ROCKFALL: 'rockfall', ROCHE: 'rockfall', ROCHES: 'rockfall', EBOULEMENT: 'rockfall', PIERRES: 'rockfall',
  LAVA: 'lava', LAVE: 'lava',
};

export function normalizeText(t: string): string {
  return t.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
}

export function parseSms(text: string, zones: SmsZone[], keyword = 'FAKO'): ParsedSms {
  const tokens = normalizeText(text).split(/[^A-Z0-9]+/).filter(Boolean);
  const lang: SmsLang = tokens.some((t) => FR_WORDS.has(t)) ? 'fr' : 'en';
  if (tokens.length === 0) return { ok: false, reason: 'empty', lang };
  if (tokens[0] !== keyword.toUpperCase()) return { ok: false, reason: 'no_keyword', lang };

  const zoneIndex = new Map<string, string>();
  for (const z of zones) for (const n of [z.name, z.id, ...z.aliases]) zoneIndex.set(normalizeText(n).replace(/[^A-Z0-9]/g, ''), z.id);

  let level: number | null = null;
  let zoneId: string | null = null;
  let time: { h: number; m: number } | null = null;
  const sounds = new Set<string>(), signs = new Set<string>(), unknown: string[] = [];
  const rest = tokens.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t === 'TRES' && rest[i + 1] === 'FORT') { level = 4; i++; continue; }
    if (/^[0-4]$/.test(t) && level === null) { level = Number(t); continue; }
    if (/^T\d{4}$/.test(t)) {
      const h = Number(t.slice(1, 3)), m = Number(t.slice(3, 5));
      if (h < 24 && m < 60) { time = { h, m }; continue; }
    }
    if (t in LEVEL_WORDS && level === null) { level = LEVEL_WORDS[t]; continue; }
    if (t in SOUND_WORDS) { sounds.add(SOUND_WORDS[t]); continue; }
    if (t in SIGN_WORDS) { signs.add(SIGN_WORDS[t]); continue; }
    if (zoneIndex.has(t) && zoneId === null) { zoneId = zoneIndex.get(t)!; continue; }
    unknown.push(t);
  }
  if (level === null) return { ok: false, reason: 'no_level', lang };
  return { ok: true, shaking: SHAKING_BY_INDEX[level], zoneId, sounds: [...sounds], signs: [...signs], time, lang, unknown };
}

const SHAKING_FR: Record<Shaking, string> = { none: 'rien senti', light: 'leger', moderate: 'modere', strong: 'fort', severe: 'tres fort' };

/** Short replies, GSM-7 safe (no characters outside the GSM alphabet). */
export function smsReply(kind: 'ok' | 'format' | 'rate_limited' | 'no_zone', lang: SmsLang, p?: { shaking?: Shaking; zone?: string }): string {
  if (lang === 'fr') {
    if (kind === 'ok') return `Fako Watch: signalement recu (${SHAKING_FR[p!.shaking!]}${p?.zone ? ', ' + p.zone : ''}). Merci.`;
    if (kind === 'rate_limited') return 'Fako Watch: limite atteinte (3 SMS par heure). Votre message est enregistre mais ne compte pas.';
    if (kind === 'no_zone') return 'Fako Watch: indiquez votre quartier. Ex: FAKO 3 BUEA';
    return 'Fako Watch: format FAKO <0-4> <QUARTIER> [GRONDEMENT|BOOM] [GAZ|CENDRE|ROCHE]. Ex: FAKO 3 BUEA BOOM';
  }
  if (kind === 'ok') return `Fako Watch: report received (${p!.shaking}${p?.zone ? ', ' + p.zone : ''}). Thank you.`;
  if (kind === 'rate_limited') return 'Fako Watch: limit reached (3 SMS per hour). Your message is logged but does not count.';
  if (kind === 'no_zone') return 'Fako Watch: please add your area. Ex: FAKO 3 BUEA';
  return 'Fako Watch: format FAKO <0-4> <AREA> [RUMBLE|BOOM] [GAS|ASH|ROCK]. Ex: FAKO 3 BUEA BOOM';
}
