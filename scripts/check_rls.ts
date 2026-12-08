// Row Level Security and privacy checks against the live project (Phase 2).
// Usage: bun scripts/check_rls.ts   (exit code 1 on failure)
import { adminToken, PUBLISHABLE_KEY, SUPABASE_URL } from './lib.ts';

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };
const PHONE = /(\+?237)?[26]\d{8}\b|\+\d{10,15}/;

async function rest(path: string, token?: string, init: RequestInit = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } });
  const text = await res.text();
  let body: any = null; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, text };
}
const denied = (r: { status: number; body: any }) => r.status === 401 || r.status === 403 || (Array.isArray(r.body) && r.body.length === 0) || r.body?.code === '42501';

// Anonymous client (publishable key only)
for (const t of ['reports', 'reporters', 'alert_subscribers', 'events', 'outbox', 'event_links', 'ussd_sessions', 'app_config']) {
  const r = await rest(`${t}?select=*&limit=5`);
  check(`anon cannot read ${t}`, denied(r), `HTTP ${r.status}${Array.isArray(r.body) ? `, ${r.body.length} rows` : ''}`);
}
for (const fn of ['get_inbox', 'get_report', 'get_events', 'get_subscribers', 'subscribers_for', 'phone_hash', 'reset_simulation']) {
  const r = await rest(`rpc/${fn}`, undefined, { method: 'POST', body: '{}' });
  check(`anon cannot call ${fn}()`, r.status >= 400, `HTTP ${r.status}`);
}
const ins = await rest('reports', undefined, { method: 'POST', body: JSON.stringify({ channel: 'app', felt_at: new Date().toISOString(), shaking_level: 'light', reporter_id: '00000000-0000-0000-0000-000000000000' }) });
check('anon cannot insert a report directly', ins.status >= 400, `HTTP ${ins.status}`);
const feed = await rest('rpc/get_public_feed', undefined, { method: 'POST', body: JSON.stringify({ p_zone: null }) });
check('anon public feed works and contains no phone number', feed.status === 200 && !PHONE.test(feed.text), `HTTP ${feed.status}, ${feed.text.length} bytes`);

// Signed-in admin: phone numbers only masked
const token = await adminToken();
const hash = await rest('reporters?select=phone_hash&limit=1', token);
check('admin cannot read reporters.phone_hash (column privilege)', hash.status >= 400, `HTTP ${hash.status}`);
const masked = await rest('reporters?select=phone_masked&limit=5', token);
check('admin sees masked numbers only', masked.status === 200 && masked.body.every((r: any) => /•/.test(r.phone_masked)), masked.body?.map?.((r: any) => r.phone_masked).join(' ') ?? masked.text.slice(0, 100));
const subs = await rest('alert_subscribers?select=*', token);
check('admin cannot read alert_subscribers table (encrypted, server-only)', denied(subs), `HTTP ${subs.status}`);
const inbox = await rest('rpc/get_inbox', token, { method: 'POST', body: JSON.stringify({ p_source: 'reports', p_mode: 'all', p_from: new Date(Date.now() - 7 * 86400e3).toISOString(), p_to: new Date().toISOString(), p_limit: 200 }) });
const cleaned = inbox.text.replace(/\+999[•\d]+|\+237 6•• •• \d\d \d\d/g, '');
check('dashboard inbox has no clear phone number', inbox.status === 200 && !PHONE.test(cleaned), `${Array.isArray(inbox.body) ? inbox.body.length : 0} items`);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
