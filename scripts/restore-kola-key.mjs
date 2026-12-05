// ใส่คีย์ KOLA เดิม (sha256) กลับจาก file/backup-2026-12-05/integration_keys.json · ไม่ซ้ำถ้ามีอยู่แล้ว
import { need, ROOT } from './env.mjs';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const rows = JSON.parse(readFileSync(join(ROOT, 'file', 'backup-2026-12-05', 'integration_keys.json'), 'utf8'))
  .filter((r) => r.name === 'KOLA' && r.key_hash);
if (!rows.length) { console.error('ไม่พบคีย์ KOLA ในไฟล์สำรอง'); process.exit(1); }

const c = new pg.Client({ connectionString: need('SUPABASE_DB_URL'), ssl: { rejectUnauthorized: false } });
await c.connect();
let n = 0;
for (const r of rows) {
  const res = await c.query(
    `insert into public.integration_keys (name, key_hash, created_at)
     select $1, $2, coalesce($3::timestamptz, now())
     where not exists (select 1 from public.integration_keys where name = $1 and key_hash = $2)`,
    [r.name, r.key_hash, r.created_at ?? null]);
  n += res.rowCount;
}
const [{ total }] = (await c.query(`select count(*)::int total from public.integration_keys where name = 'KOLA' and note is null`)).rows;
await c.end();
console.log(`restored ${n} (KOLA keys now ${total})`);
