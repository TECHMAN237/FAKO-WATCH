// Applies every migration in PGlite and prints the result. Usage: node smoke.mjs
import { createDb } from './harness.mjs';

const t0 = Date.now();
const { db, files } = await createDb();
console.log(`applied ${files.length} migrations in ${Date.now() - t0} ms`);
for (const f of files) console.log('  ' + f.split(/[\\/]/).pop());
const jobs = await db.query('select jobname, schedule from cron.job order by jobname');
console.log('cron jobs:', jobs.rows.map((r) => `${r.jobname} (${r.schedule})`).join(', '));
await db.close();
