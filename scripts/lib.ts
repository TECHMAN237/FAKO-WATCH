// Shared helpers for the demo scripts (run with Bun). Reads .env.local; never prints secret values.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = join(import.meta.dir, '..');
export const SUPABASE_URL = 'https://zxcqrrzeygbhdfaqflrj.supabase.co';
export const PUBLISHABLE_KEY = 'sb_publishable_I8ATTe7QCoQm-c7t4Uv3MA_s82pKDUI'; // public by design
export const FN = `${SUPABASE_URL}/functions/v1`;
export const KEYS_FILE = process.env.FAKO_DEVICE_KEYS_FILE || join(ROOT, 'scripts', '.device_keys.json');

export function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  const file = join(ROOT, '.env.local');
  // Environment variables still apply when the file is missing (CI, a git worktree without .env.local).
  for (const line of existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : []) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && m[2].trim() !== '') out[m[1]] = m[2].trim();
  }
  return { ...out, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('FAKO_') || k === 'SMS_WEBHOOK_SECRET')) as Record<string, string> };
}
export const ENV = loadEnv();

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

export function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? 'true' : v;
}
export const flag = (name: string) => process.argv.includes(`--${name}`);

let token: string | null = null;
/** Admin session (email + password from .env.local), used for RPCs such as reset_simulation. */
export async function adminToken(): Promise<string> {
  if (token) return token;
  if (!ENV.FAKO_ADMIN_EMAIL || !ENV.FAKO_ADMIN_PASSWORD) throw new Error('Set FAKO_ADMIN_EMAIL and FAKO_ADMIN_PASSWORD in .env.local');
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ENV.FAKO_ADMIN_EMAIL, password: ENV.FAKO_ADMIN_PASSWORD }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Admin sign-in failed: ${body.error_description ?? body.msg ?? res.status}`);
  token = body.access_token as string;
  return token;
}

export async function rpc<T>(name: string, args: Record<string, unknown> = {}, auth?: string): Promise<T> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${auth ?? await adminToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`rpc ${name} → ${res.status}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

export async function call(fn: string, body: unknown, headers: Record<string, string> = {}, query = ''): Promise<{ status: number; body: any; text: string }> {
  const res = await fetch(`${FN}/${fn}${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await res.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* plain text (USSD) */ }
  return { status: res.status, body: parsed, text };
}

export function deviceKeys(): Record<string, string> {
  if (!existsSync(KEYS_FILE)) throw new Error('No device keys yet. Run: bun scripts/provision_devices.ts');
  return JSON.parse(readFileSync(KEYS_FILE, 'utf8'));
}

export const iso = (ms: number) => new Date(ms).toISOString();
