#!/usr/bin/env node
// Applies migration files to the hosted project through the Management API (used because `supabase db push`
// cannot reach the database pooler from this network). Dry run by default; --apply sends them in order.
// The server assigns each version; the script prints it so the local file can be renamed to match.
//
//   node supabase/scripts/apply-migrations.mjs --env-file .env.local supabase/migrations/2026…_a.sql …   # dry run
//   node supabase/scripts/apply-migrations.mjs --env-file .env.local --apply <files…>
// Needs SUPABASE_ACCESS_TOKEN (never printed) and SUPABASE_PROJECT_REF (default: the Fako Watch project).
import { readFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const envFile = opt('--env-file');
const files = args.filter((a, i) => a.endsWith('.sql') && args[i - 1] !== '--env-file');
const fileEnv = {};
if (envFile && existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) fileEnv[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = (k, d) => process.env[k] ?? fileEnv[k] ?? d;
const token = env('SUPABASE_ACCESS_TOKEN');
const ref = env('SUPABASE_PROJECT_REF', 'zxcqrrzeygbhdfaqflrj');
if (!token) throw new Error('SUPABASE_ACCESS_TOKEN is missing');
if (!files.length) throw new Error('give the migration files to apply, in order');

const api = `https://api.supabase.com/v1/projects/${ref}/database/migrations`;
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const list = async () => {
  const r = await fetch(api, { headers });
  if (!r.ok) throw new Error(`list migrations: ${r.status} ${await r.text()}`);
  return r.json();
};

const applied = await list();
const appliedNames = new Set(applied.map((m) => m.name));
for (const f of files) {
  const name = basename(f, '.sql').replace(/^\d+_/, '');
  if (appliedNames.has(name)) { console.log(`skip   ${name} (already applied)`); continue; }
  if (!args.includes('--apply')) { console.log(`would apply ${name} (${readFileSync(f, 'utf8').length} bytes)`); continue; }
  const r = await fetch(api, { method: 'POST', headers, body: JSON.stringify({ name, query: readFileSync(f, 'utf8') }) });
  const text = await r.text();
  if (!r.ok) { console.error(`FAILED ${name}: ${r.status} ${text.slice(0, 1500)}`); process.exit(1); }
  const now = await list();
  const v = now.find((m) => m.name === name)?.version ?? '?';
  console.log(`applied ${name} → version ${v}`);
}
