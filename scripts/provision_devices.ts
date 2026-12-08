// Generates one ingest key per FKO device and one shared key for the archived XB network, writes them to
// scripts/.device_keys.json (git-ignored) and stores only their SHA-256 in the database (admin RPC).
// Usage: bun scripts/provision_devices.ts [--rotate]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { FKO_SENSORS } from '../supabase/functions/_shared/network.ts';
import { flag, KEYS_FILE, log, rpc } from './lib.ts';

const XB = ['XB_CM09', 'XB_CM13', 'XB_CM08'];
const old: Record<string, string> = existsSync(KEYS_FILE) && !flag('rotate') ? JSON.parse(readFileSync(KEYS_FILE, 'utf8')) : {};
const fresh = () => randomBytes(32).toString('hex');
const keys: Record<string, string> = {};
for (const s of FKO_SENSORS) keys[s.code] = old[s.code] ?? fresh();
const xbKey = old.XB_CM09 ?? fresh(); // one key for the replayed archive, so the replay script can send event batches
for (const c of XB) keys[c] = xbKey;
writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 });
for (const [code, key] of Object.entries(keys)) {
  await rpc('admin_set_device_key', { p_code: code, p_key_hash: createHash('sha256').update(key).digest('hex') });
}
log(`Provisioned ${Object.keys(keys).length} devices. Keys: scripts/.device_keys.json (git-ignored). Only hashes are in the database.`);
