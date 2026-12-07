// USSD menu as a state machine over the cumulative answer path ("1*3*2*1*2*1"), the format used by
// USSD aggregators such as Africa's Talking. Responses start with CON (continue) or END (close).
// A session abandoned before "Send" stores nothing (PRD ING-EYE criterion 2).

import { Shaking, SHAKING_BY_INDEX } from './intensity.ts';

export interface UssdZone { id: string; name: string; ussdIndex: number }
export type UssdLang = 'en' | 'fr';
export interface UssdComplete { zoneId: string; shaking: Shaking; sounds: string[]; signs: string[] }
export interface UssdStep { response: string; complete: UssdComplete | null; state: string }

const T = {
  en: {
    welcome: 'Fako Watch\n1. Report shaking\n2. Current activity',
    where: 'Where are you?', strength: 'How strong was the shaking?\n0. I felt nothing\n1. Light\n2. Moderate\n3. Strong\n4. Severe',
    sound: 'Did you hear a sound?\n1. No\n2. Rumble\n3. Boom', signs: 'Did you see?\n1. Nothing\n2. Gas or smoke\n3. Ash or dust\n4. Rockfall',
    confirm: 'Send this report?', send: '1. Send\n2. Cancel', done: 'Thank you. Your report was received.',
    cancelled: 'Cancelled. Nothing was sent.', invalid: 'Invalid choice. Please dial again.',
    shaking: { none: 'felt nothing', light: 'light', moderate: 'moderate', strong: 'strong', severe: 'severe' } as Record<Shaking, string>,
  },
  fr: {
    welcome: 'Fako Watch\n1. Signaler une secousse\n2. Activite actuelle',
    where: 'Ou etes-vous ?', strength: 'Force de la secousse ?\n0. Rien senti\n1. Legere\n2. Moderee\n3. Forte\n4. Tres forte',
    sound: 'Un bruit ?\n1. Non\n2. Grondement\n3. Boom', signs: 'Avez-vous vu ?\n1. Rien\n2. Gaz ou fumee\n3. Cendre ou poussiere\n4. Eboulement',
    confirm: 'Envoyer ce signalement ?', send: '1. Envoyer\n2. Annuler', done: 'Merci. Signalement recu.',
    cancelled: 'Annule. Rien n\'a ete envoye.', invalid: 'Choix invalide. Recomposez le code.',
    shaking: { none: 'rien senti', light: 'legere', moderate: 'moderee', strong: 'forte', severe: 'tres forte' } as Record<Shaking, string>,
  },
};
const SOUNDS = [[], ['rumble'], ['boom']];
const SIGNS = [[], ['gas_smoke'], ['ash_dust'], ['rockfall']];

export function ussdStep(text: string, zones: UssdZone[], lang: UssdLang = 'en', activityLine = ''): UssdStep {
  const t = T[lang];
  const parts = text.trim() === '' ? [] : text.trim().split('*');
  const ordered = [...zones].sort((a, b) => a.ussdIndex - b.ussdIndex);
  const invalid = (): UssdStep => ({ response: 'END ' + t.invalid, complete: null, state: 'invalid' });
  if (parts.length === 0) return { response: 'CON ' + t.welcome, complete: null, state: 'welcome' };
  if (parts[0] === '2' && parts.length === 1) return { response: 'END ' + (activityLine || 'Fako Watch'), complete: null, state: 'status' };
  if (parts[0] !== '1') return invalid();

  const [, zi, si, snd, sg, conf] = parts;
  if (zi === undefined) return { response: 'CON ' + t.where + '\n' + ordered.map((z) => `${z.ussdIndex}. ${z.name}`).join('\n'), complete: null, state: 'zone' };
  const zone = ordered.find((z) => String(z.ussdIndex) === zi);
  if (!zone) return invalid();
  if (si === undefined) return { response: 'CON ' + t.strength, complete: null, state: 'level' };
  if (!/^[0-4]$/.test(si)) return invalid();
  const shaking = SHAKING_BY_INDEX[Number(si)];
  if (snd === undefined) return { response: 'CON ' + t.sound, complete: null, state: 'sound' };
  if (!/^[1-3]$/.test(snd)) return invalid();
  if (sg === undefined) return { response: 'CON ' + t.signs, complete: null, state: 'signs' };
  if (!/^[1-4]$/.test(sg)) return invalid();
  const sounds = SOUNDS[Number(snd) - 1], signs = SIGNS[Number(sg) - 1];
  if (conf === undefined) {
    const summary = [zone.name, t.shaking[shaking], ...sounds, ...signs.map((x) => x.replace('_', ' '))].join(', ');
    return { response: `CON ${t.confirm}\n${summary}\n${t.send}`, complete: null, state: 'confirm' };
  }
  if (conf === '2') return { response: 'END ' + t.cancelled, complete: null, state: 'cancelled' };
  if (conf !== '1' || parts.length > 6) return invalid();
  return { response: 'END ' + t.done, complete: { zoneId: zone.id, shaking, sounds, signs }, state: 'done' };
}
