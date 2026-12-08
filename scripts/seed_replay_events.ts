// Loads the real archived XB data into Supabase for the "Replay real XB event" scenario:
//   data/processed/seismic_readings.json + seismic_stations.json → seismic_replay_events / seismic_replay_stations
// Both files are sent unchanged to public.seed_seismic_replay() (migration 20261208140000), which upserts them, so
// re-running after scripts/detect_events.py refreshes the rows. simulation-start then needs no local file.
// Sent over HTTPS with the Management API (`supabase db push` cannot reach the pooler from this network).
//
//   bun scripts/seed_replay_events.ts [--env-file .env.local] [--dry-run]
// Needs SUPABASE_ACCESS_TOKEN (environment or env file; never printed) and SUPABASE_PROJECT_REF (default: Fako Watch).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const envFile = opt('--env-file') ?? join(ROOT, '.env.local');
const fileEnv: Record<string, string> = {};
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) fileEnv[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = (k: string, d = '') => process.env[k] ?? fileEnv[k] ?? d;

const readingsText = readFileSync(join(ROOT, 'data', 'processed', 'seismic_readings.json'), 'utf8');
const stationsText = readFileSync(join(ROOT, 'data', 'processed', 'seismic_stations.json'), 'utf8');
const readings = JSON.parse(readingsText), stations = JSON.parse(stationsText);
if (readings.provenance !== 'real_xb_2005_2007' || stations.provenance !== 'real_xb_2005_2007') throw new Error('both files must have provenance real_xb_2005_2007');
console.log(`files: ${readings.events.length} events, ${readings.readings.length} readings, ${stations.stations.length} stations (${readings.network}, ${readings.generatedAt})`);

// Dollar-quoted JSON: the tags never occur in the data (checked), so nothing needs escaping.
const TAG_R = '$fako_readings$', TAG_S = '$fako_stations$';
if (readingsText.includes(TAG_R) || stationsText.includes(TAG_S)) throw new Error('dollar-quote tag found in the data');
const query = `select public.seed_seismic_replay(${TAG_R}${JSON.stringify(readings)}${TAG_R}::jsonb, ${TAG_S}${JSON.stringify(stations)}${TAG_S}::jsonb) as result;`;
if (argv.includes('--dry-run')) { console.log(`dry run: would send ${query.length} bytes to seed_seismic_replay()`); process.exit(0); }

const token = env('SUPABASE_ACCESS_TOKEN');
const ref = env('SUPABASE_PROJECT_REF', 'zxcqrrzeygbhdfaqflrj');
if (!token) throw new Error(`SUPABASE_ACCESS_TOKEN is missing (environment or ${envFile})`);
const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
});
const text = await res.text();
if (!res.ok) { console.error(`seed failed: HTTP ${res.status} ${text.slice(0, 600)}`); process.exit(1); }
console.log('seeded:', JSON.stringify(JSON.parse(text)[0]?.result ?? text));
