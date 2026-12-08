// Runs the Supabase migrations in PGlite (Postgres compiled to WebAssembly) with small stubs for the parts of
// Supabase that are not plain Postgres: roles, auth.users/auth.uid(), Vault, Storage tables, pg_cron, pg_net and
// the Realtime publication. Good enough to test schema, triggers, RLS and SQL functions without Docker.
// It does not test Supabase Auth, Storage or Edge Functions themselves: tests/e2e does that against a project.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = resolve(here, '..', '..', 'migrations');

const BOOTSTRAP = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role supabase_auth_admin nologin;

create schema extensions;
create extension pgcrypto schema extensions;
create schema auth;
create schema vault;
create schema storage;
create schema cron;
create schema net;

-- Like the Fako Watch project: new tables, views and functions are NOT exposed automatically
-- (auto_expose_new_tables = false). Every grant must be explicit in the migrations.
grant usage on schema public, auth, extensions, storage to anon, authenticated, service_role;
alter default privileges in schema public revoke execute on functions from public;

-- auth
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text, phone text, phone_confirmed_at timestamptz,
  raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb,
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated, service_role;
grant select on auth.users to service_role;

-- vault
create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text, description text);
create view vault.decrypted_secrets as select id, name, secret as decrypted_secret, description from vault.secrets;
create function vault.create_secret(new_secret text, new_name text default null, new_description text default '') returns uuid
language sql as $$ insert into vault.secrets (name, secret, description) values (new_name, new_secret, new_description) returning id $$;

-- storage
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint,
  allowed_mime_types text[], created_at timestamptz default now());
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
  name text, owner uuid, metadata jsonb, created_at timestamptz default now());
alter table storage.objects enable row level security;

-- pg_cron
create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as $$
  insert into cron.job (jobname, schedule, command) values (job_name, schedule, command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid $$;

-- pg_net: requests are recorded, never sent
create table net.http_request_queue (id bigserial primary key, url text, body jsonb, headers jsonb, created_at timestamptz default now());
create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
  headers jsonb default '{}'::jsonb, timeout_milliseconds int default 5000) returns bigint language sql as $$
  insert into net.http_request_queue (url, body, headers) values (url, body, headers) returning id $$;

create publication supabase_realtime;
`;

/** Migration files in version order: admin migrations (optional extra folder) + this branch's. */
export function migrationFiles() {
  const dirs = [MIGRATIONS];
  if (process.env.FAKO_EXTRA_MIGRATIONS) dirs.unshift(resolve(process.env.FAKO_EXTRA_MIGRATIONS));
  const byName = new Map();
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) if (f.endsWith('.sql')) byName.set(f, join(d, f));
  }
  return [...byName.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, p]) => p);
}

function prepare(sql) {
  // pg_net and pg_cron are stubbed above; pgcrypto already exists in schema extensions.
  return sql.replace(/^[ \t]*create extension if not exists (pg_net|pg_cron)[^;\n]*;/gim, (m) => `-- (stubbed) ${m.trim()}`);
}

export async function createDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(BOOTSTRAP);
  const files = migrationFiles();
  for (const f of files) {
    try {
      await db.exec(prepare(readFileSync(f, 'utf8')));
    } catch (e) {
      throw new Error(`migration ${f} failed: ${e.message}`);
    }
  }
  return { db, files };
}

/** Runs fn with the privileges and JWT claims of a role. */
export async function as(db, who, fn) {
  const claims = who.role === 'anon' ? { role: 'anon' }
    : who.role === 'service_role' ? { role: 'service_role' }
    : { sub: who.id, role: 'authenticated', app_metadata: { role: who.appRole ?? 'citizen' } };
  await db.exec(`set role ${who.role === 'anon' ? 'anon' : who.role === 'service_role' ? 'service_role' : 'authenticated'}`);
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(claims)]);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
  }
}

export const anon = { role: 'anon' };
export const service = { role: 'service_role' };
export const user = (id, appRole = 'citizen') => ({ role: 'authenticated', id, appRole });

export async function one(db, sql, params = []) {
  return (await db.query(sql, params)).rows[0];
}
export async function all(db, sql, params = []) {
  return (await db.query(sql, params)).rows;
}
