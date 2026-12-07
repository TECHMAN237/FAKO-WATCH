import { ShakingLevel, SoundType, VisibleSign } from '@/types/models';

export interface Option<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export const SHAKING_OPTIONS: Option<ShakingLevel>[] = [
  { value: 'none', label: "Didn't feel it", hint: 'Nothing moved' },
  { value: 'light', label: 'Light', hint: 'Like a truck passing' },
  { value: 'moderate', label: 'Moderate', hint: 'Windows rattled' },
  { value: 'strong', label: 'Strong', hint: 'Hard to stand' },
  { value: 'severe', label: 'Severe', hint: 'Things fell or broke' },
];

export const SOUND_OPTIONS: Option<SoundType>[] = [
  { value: 'rumble', label: 'Rumble' },
  { value: 'boom', label: 'Boom' },
];

export const VISIBLE_SIGN_OPTIONS: Option<VisibleSign>[] = [
  { value: 'gas_smoke', label: 'Gas / smoke' },
  { value: 'ash_dust', label: 'Ash / dust' },
  { value: 'rockfall', label: 'Rockfall' },
];

export const SHAKING_LABEL: Record<ShakingLevel, string> = Object.fromEntries(
  SHAKING_OPTIONS.map((o) => [o.value, o.label]),
) as Record<ShakingLevel, string>;

export const SOUND_LABEL: Record<SoundType, string> = { rumble: 'Rumble', boom: 'Boom' };
export const VISIBLE_SIGN_LABEL: Record<VisibleSign, string> = {
  gas_smoke: 'Gas / smoke',
  ash_dust: 'Ash / dust',
  rockfall: 'Rockfall',
};
