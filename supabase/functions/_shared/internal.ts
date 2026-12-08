// Calls another Edge Function as the database does (internal secret from Vault, header x-fako-internal).
import { env } from './http.ts';
import { rpc } from './db.ts';

// deno-lint-ignore no-explicit-any
export async function callFunction(name: string, body: unknown): Promise<any> {
  const secret = await rpc<string>('internal_secret');
  const res = await fetch(`${env('SUPABASE_URL')}/functions/v1/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fako-internal': secret }, body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`${name} → ${res.status}: ${text.slice(0, 200)}`);
  return parsed;
}
