// Signed-in citizen (mobile app). The JWT is checked by Supabase Auth (getUser), never decoded by hand.
import { bearer, HttpError } from '../http.ts';
import { db } from '../db.ts';
import { normalizePhone } from '../phone.ts';

export const APP_ROLES = ['citizen', 'observer'];

export interface Citizen {
  userId: string;
  e164: string;
  role: string;
  language: 'en' | 'fr';
  reporterId: string | null;
  homeNeighbourhood: string | null;
}

/**
 * Returns the citizen of a user access token, or null when the bearer is not a user session (e.g. the anon key).
 * strict = false also returns null for signed-in users who are not citizens (staff), so shared endpoints such as
 * submit-report keep their other identity paths.
 */
export async function citizenFromToken(token: string, strict = false): Promise<Citizen | null> {
  if (!token || token.split('.').length !== 3) return null;
  const { data, error } = await db().auth.getUser(token);
  if (error || !data.user) return null;
  const u = data.user;
  const role = (u.app_metadata as Record<string, unknown> | undefined)?.role as string | undefined;
  if (!role || !APP_ROLES.includes(role)) {
    if (!strict) return null;
    throw new HttpError(403, 'forbidden', undefined, 'This account cannot use the citizen app.');
  }
  if (!u.phone || !u.phone_confirmed_at) throw new HttpError(403, 'phone_not_verified', undefined, 'Verify your phone number first.');
  const e164 = normalizePhone(u.phone.startsWith('+') ? u.phone : `+${u.phone}`);
  if (!e164) throw new HttpError(403, 'phone_not_verified', undefined, 'Verify your phone number first.');
  const { data: p, error: pe } = await db().from('profiles')
    .select('reporter_id, preferred_language, home_neighbourhood, deleted_at').eq('user_id', u.id).maybeSingle();
  if (pe) throw new Error(pe.message);
  if (!p || p.deleted_at) throw new HttpError(403, 'no_profile', undefined, 'This account has no citizen profile.');
  return {
    userId: u.id, e164, role, language: p.preferred_language === 'fr' ? 'fr' : 'en',
    reporterId: p.reporter_id, homeNeighbourhood: p.home_neighbourhood,
  };
}

/** The signed-in citizen, or 401/403. */
export async function requireCitizen(req: Request): Promise<Citizen> {
  const token = bearer(req);
  if (!token) throw new HttpError(401, 'sign_in_required');
  const c = await citizenFromToken(token, true);
  if (!c) throw new HttpError(401, 'invalid_session');
  return c;
}

/** Hash of the caller's IP for anonymous rate limits (the IP itself is never stored). */
export async function clientKey(req: Request): Promise<string> {
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'unknown';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`fako:${ip}`));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}
