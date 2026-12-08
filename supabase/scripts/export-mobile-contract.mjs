#!/usr/bin/env node
// Copies the mobile API contract (zod schemas + response types) for the Expo app.
// The Edge Functions import zod as 'npm:zod@4.6.7' (Deno); the app imports 'zod'. Nothing else changes.
//   node supabase/scripts/export-mobile-contract.mjs [outFile]   (default: docs/mobile-api/contract.ts)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = resolve(root, 'supabase/functions/_shared/mobile/contract.ts');
const out = resolve(root, process.argv[2] ?? 'docs/mobile-api/contract.ts');
const header = `// GENERATED from supabase/functions/_shared/mobile/contract.ts by supabase/scripts/export-mobile-contract.mjs.\n// Do not edit: change the source and run the script again.\n`;
const body = readFileSync(src, 'utf8').replace(/from 'npm:zod@[^']+'/g, "from 'zod'");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, header + body);
console.log(`wrote ${out}`);
