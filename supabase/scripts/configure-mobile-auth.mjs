#!/usr/bin/env node
// Configures phone sign-in for the citizen app on the HOSTED project through the Management API.
// Dry run by default: prints what would change (secrets masked). Add --apply to send it.
//
//   node supabase/scripts/configure-mobile-auth.mjs --env-file .env.local            # dry run
//   node supabase/scripts/configure-mobile-auth.mjs --env-file .env.local --apply    # apply
//   node supabase/scripts/configure-mobile-auth.mjs --env-file .env.local --generate-secret
//        → appends SEND_SMS_HOOK_SECRETS=v1,whsec_… to that file if missing (never printed)
//
// Needs SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF (default: the Fako Watch project) and SEND_SMS_HOOK_SECRETS.
// The same SEND_SMS_HOOK_SECRETS must be set as a function secret: supabase secrets set SEND_SMS_HOOK_SECRETS=...
// Only keys that already exist in the project's Auth config are sent; unknown keys are reported and skipped.
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

const envFile = opt('--env-file');
const fileEnv = {};
if (envFile && existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) fileEnv[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = (k, d) => process.env[k] ?? fileEnv[k] ?? d;

if (flag('--generate-secret')) {
  if (!envFile) throw new Error('--generate-secret needs --env-file');
  if (env('SEND_SMS_HOOK_SECRETS')) { console.log('SEND_SMS_HOOK_SECRETS already set: nothing to do.'); process.exit(0); }
  appendFileSync(envFile, `\n# Supabase Auth Send SMS hook (Standard Webhooks)\nSEND_SMS_HOOK_SECRETS=v1,whsec_${randomBytes(32).toString('base64')}\n`);
  console.log(`SEND_SMS_HOOK_SECRETS written to ${envFile} (not printed).`);
  process.exit(0);
}

const token = env('SUPABASE_ACCESS_TOKEN');
const ref = env('SUPABASE_PROJECT_REF', 'zxcqrrzeygbhdfaqflrj');
const hookSecret = env('SEND_SMS_HOOK_SECRETS');
if (!token) throw new Error('SUPABASE_ACCESS_TOKEN is missing');

const validUntil = new Date(Date.now() + 30 * 86400_000).toISOString().replace(/\.\d+Z$/, 'Z');
const desired = {
  external_phone_enabled: true,          // phone provider on
  sms_autoconfirm: false,                // the code must be verified
  sms_otp_length: 6,
  sms_otp_exp: 300,                      // 5 minutes
  sms_max_frequency: 60,                 // one code per minute per number
  sms_template: 'Fako Watch code: {{ .Code }}',
  sms_test_otp: ['237600000001', '237600000002', '237600000003', '237600000004', '237600000005'].map((n) => `${n}=123456`).join(','),
  sms_test_otp_valid_until: validUntil,  // demo numbers expire after 30 days
  hook_send_sms_enabled: true,
  hook_send_sms_uri: `https://${ref}.supabase.co/functions/v1/auth-send-sms-hook`,
  hook_send_sms_secrets: hookSecret,
  hook_before_user_created_enabled: true,
  hook_before_user_created_uri: 'pg-functions://postgres/public/hook_before_user_created',
  disable_signup: false,                 // phone sign-up; email sign-ups are refused by the before-user-created hook
};
if (!hookSecret) {
  console.error('SEND_SMS_HOOK_SECRETS is missing: run with --generate-secret first. The send_sms hook is left out.');
  for (const k of ['hook_send_sms_enabled', 'hook_send_sms_uri', 'hook_send_sms_secrets']) delete desired[k];
}

const api = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const current = await fetch(api, { headers }).then(async (r) => {
  if (!r.ok) throw new Error(`GET auth config: ${r.status} ${await r.text()}`);
  return r.json();
});

const patch = {};
const mask = (k, v) => (/secret/i.test(k) && v ? 'v1,whsec_••••' : v);
for (const [k, v] of Object.entries(desired)) {
  if (!(k in current)) { console.log(`skip  ${k} (not in this project's Auth config)`); continue; }
  if (JSON.stringify(current[k]) === JSON.stringify(v)) { console.log(`same  ${k}`); continue; }
  patch[k] = v;
  console.log(`set   ${k}: ${JSON.stringify(mask(k, current[k]))} → ${JSON.stringify(mask(k, v))}`);
}

if (!flag('--apply')) { console.log(`\nDry run: ${Object.keys(patch).length} change(s). Add --apply to send them.`); process.exit(0); }
if (Object.keys(patch).length === 0) { console.log('Nothing to change.'); process.exit(0); }
const res = await fetch(api, { method: 'PATCH', headers, body: JSON.stringify(patch) });
if (!res.ok) throw new Error(`PATCH auth config: ${res.status} ${await res.text()}`);
console.log(`Applied ${Object.keys(patch).length} change(s).`);
