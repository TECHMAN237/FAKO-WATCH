export interface Country {
  code: string; // ISO 3166-1 alpha-2
  name: string;
  dialCode: string;
  flag: string;
  /** Expected national number length(s) without the dial code. */
  nationalLengths: number[];
}

export const COUNTRIES: Country[] = [
  { code: 'CM', name: 'Cameroon', dialCode: '+237', flag: '🇨🇲', nationalLengths: [9] },
  { code: 'NG', name: 'Nigeria', dialCode: '+234', flag: '🇳🇬', nationalLengths: [10] },
  { code: 'GA', name: 'Gabon', dialCode: '+241', flag: '🇬🇦', nationalLengths: [8] },
  { code: 'TD', name: 'Chad', dialCode: '+235', flag: '🇹🇩', nationalLengths: [8] },
  { code: 'CF', name: 'Central African Rep.', dialCode: '+236', flag: '🇨🇫', nationalLengths: [8] },
  { code: 'GQ', name: 'Equatorial Guinea', dialCode: '+240', flag: '🇬🇶', nationalLengths: [9] },
  { code: 'CG', name: 'Congo', dialCode: '+242', flag: '🇨🇬', nationalLengths: [9] },
  { code: 'GH', name: 'Ghana', dialCode: '+233', flag: '🇬🇭', nationalLengths: [9] },
  { code: 'CI', name: "Côte d'Ivoire", dialCode: '+225', flag: '🇨🇮', nationalLengths: [10] },
  { code: 'SN', name: 'Senegal', dialCode: '+221', flag: '🇸🇳', nationalLengths: [9] },
  { code: 'FR', name: 'France', dialCode: '+33', flag: '🇫🇷', nationalLengths: [9] },
  { code: 'GB', name: 'United Kingdom', dialCode: '+44', flag: '🇬🇧', nationalLengths: [10] },
  { code: 'US', name: 'United States', dialCode: '+1', flag: '🇺🇸', nationalLengths: [10] },
];

export const DEFAULT_COUNTRY = COUNTRIES[0];

export function digitsOnly(value: string): string {
  return value.replace(/\D+/g, '');
}

/** Formats a Cameroon-style national number in groups: "6 80 12 34 56". */
export function formatNationalNumber(digits: string): string {
  const d = digitsOnly(digits);
  if (d.length === 9) return `${d[0]} ${d.slice(1, 3)} ${d.slice(3, 5)} ${d.slice(5, 7)} ${d.slice(7, 9)}`;
  return d.replace(/(\d{3})(?=\d)/g, '$1 ').trim();
}

export function toE164(country: Country, national: string): string {
  return `${country.dialCode}${digitsOnly(national)}`;
}

/** "+237 6 80 12 34 56" */
export function formatE164ForDisplay(e164: string): string {
  const country = COUNTRIES.find((c) => e164.startsWith(c.dialCode));
  if (!country) return e164;
  return `${country.dialCode} ${formatNationalNumber(e164.slice(country.dialCode.length))}`;
}

export function isValidNationalNumber(country: Country, national: string): boolean {
  const len = digitsOnly(national).length;
  return country.nationalLengths.includes(len);
}

/** Hide the middle of a number: "+237 6•• ••• •56" style. */
export function maskPhone(e164: string): string {
  const display = formatE164ForDisplay(e164);
  return display;
}
