// Phone helpers. Same rules as the SQL functions normalize_phone / phone_mask (migration phone_identity).
// The hash is always computed in the database (phone_hash, pepper in Vault) so every channel agrees.

export function normalizePhone(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  let d = s.replace(/[^0-9]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9 && /^[26]/.test(d)) return '+237' + d;
  if (d.length === 12 && d.startsWith('237')) return '+' + d;
  if (d.length >= 8 && d.length <= 15 && /^(\+|00)/.test(s)) return '+' + d;
  return null;
}

export function maskPhone(e164: string): string {
  if (/^\+237\d{9}$/.test(e164)) return `+237 ${e164[4]}•• •• ${e164.slice(9, 11)} ${e164.slice(11, 13)}`;
  return e164.slice(0, 4) + '•'.repeat(Math.max(e164.length - 8, 1)) + e164.slice(-4);
}
