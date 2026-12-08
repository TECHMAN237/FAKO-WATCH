// Database access and authentication helpers (Deno).
import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';
import { bearer, HttpError } from './http.ts';

export type Db = SupabaseClient;
let client: Db | null = null;

function serviceKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (keys) {
    const parsed = JSON.parse(keys) as Record<string, string>;
    return parsed.default ?? Object.values(parsed)[0];
  }
  throw new Error('No service key in the Edge Function environment');
}

/** Service-role client: bypasses RLS. Only used server-side, never returned to callers. */
export function db(): Db {
  client ??= createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

export async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db().rpc(name, args);
  if (error) throw new Error(`rpc ${name}: ${error.message}`);
  return data as T;
}

/** Calls from pg_net / pg_cron carry the shared secret kept in Vault. */
export async function isInternal(req: Request): Promise<boolean> {
  const s = req.headers.get('x-fako-internal');
  if (!s) return false;
  return (await rpc<boolean>('check_internal_secret', { p_secret: s })) === true;
}

export interface StaffUser { id: string; email: string | null; role: string }

/** Signed-in dashboard user with one of the roles (role = app_metadata.role). */
export async function requireUser(req: Request, roles: string[]): Promise<StaffUser> {
  const token = bearer(req);
  if (!token) throw new HttpError(401, 'sign_in_required');
  const { data, error } = await db().auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, 'invalid_session');
  const role = (data.user.app_metadata as Record<string, unknown> | undefined)?.role as string | undefined;
  if (!role || !roles.includes(role)) throw new HttpError(403, 'forbidden');
  return { id: data.user.id, email: data.user.email ?? null, role };
}

/** Either an internal call or a staff user. Returns the user, or null for internal calls. */
export async function requireInternalOrUser(req: Request, roles: string[]): Promise<StaffUser | null> {
  if (await isInternal(req)) return null;
  return await requireUser(req, roles);
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export interface SensorRow {
  id: string; code: string; type: 'station' | 'seismoscope'; lat: number; lon: number; elevation_m: number | null;
  provenance: string; ingest_key_hash: string | null; region_id: string;
}

/** Per-device key (Authorization: Bearer <key> or x-device-key). Only the SHA-256 of the key is stored. */
export async function authenticateDevice(req: Request, code: string, type?: 'station' | 'seismoscope'): Promise<SensorRow> {
  const key = req.headers.get('x-device-key') ?? bearer(req);
  if (!key) throw new HttpError(401, 'device_key_required');
  const { data, error } = await db().from('sensors').select('id, code, type, lat, lon, elevation_m, provenance, ingest_key_hash, region_id').eq('code', code).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(401, 'unknown_device', { field: 'stationId', code });
  const row = data as SensorRow;
  if (type && row.type !== type) throw new HttpError(400, 'wrong_device_type', { expected: type, got: row.type });
  if (!row.ingest_key_hash || !safeEqual(row.ingest_key_hash, await sha256Hex(key))) throw new HttpError(401, 'invalid_device_key');
  return row;
}
