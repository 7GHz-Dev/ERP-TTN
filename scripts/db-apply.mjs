// รันไฟล์ SQL ทีละไฟล์ใน transaction ผ่าน SUPABASE_DB_URL
// ใช้: node scripts/db-apply.mjs <file.sql> [...]
import { need, ROOT } from './env.mjs';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export async function applyFiles(files) {
  const c = new pg.Client({ connectionString: need('SUPABASE_DB_URL'), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    for (const f of files) {
      const text = readFileSync(resolve(ROOT, f), 'utf8');
      await c.query('begin');
      try {
        await c.query(text);
        await c.query("notify pgrst, 'reload schema'");
        await c.query('commit');
        console.log('applied', f);
      } catch (e) {
        await c.query('rollback');
        throw new Error(`${f}: ${e.message}`);
      }
    }
  } finally {
    await c.end();
  }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('db-apply.mjs')) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('ใช้: node scripts/db-apply.mjs <file.sql> ...'); process.exit(1); }
  applyFiles(files).catch((e) => { console.error(e.message); process.exit(1); });
}
