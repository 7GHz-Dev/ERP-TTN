// ล้างระบบเดิม: schema public ทั้งหมด + ผู้ใช้ทั้งหมดใน auth
// ต้องมี file/backup-2026-12-05/manifest.json และส่ง --yes-i-have-a-backup
// ก่อนล้าง: สำรอง integration_keys (service_role อ่านไม่ได้) ผ่าน SUPABASE_DB_URL — ถ้าไม่สำเร็จจะหยุด
import { need, ROOT } from './env.mjs';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BACKUP = join(ROOT, 'file', 'backup-2026-12-05');
if (!process.argv.includes('--yes-i-have-a-backup')) {
  console.error('ไม่ล้าง: ต้องส่ง --yes-i-have-a-backup'); process.exit(1);
}
if (!existsSync(join(BACKUP, 'manifest.json'))) {
  console.error('ไม่ล้าง: ไม่พบ file/backup-2026-12-05/manifest.json (รัน npm run backup ก่อน)'); process.exit(1);
}

const c = new pg.Client({ connectionString: need('SUPABASE_DB_URL'), ssl: { rejectUnauthorized: false } });
await c.connect();
try {
  const keysFile = join(BACKUP, 'integration_keys.json');
  const [{ exists }] = (await c.query(`select to_regclass('public.integration_keys') is not null as exists`)).rows;
  if (exists) {
    const rows = (await c.query('select * from public.integration_keys')).rows;
    writeFileSync(keysFile, JSON.stringify(rows, null, 1));
    const back = JSON.parse(readFileSync(keysFile, 'utf8'));
    if (back.length !== rows.length || !rows.some((r) => r.name === 'KOLA')) {
      throw new Error('สำรอง integration_keys ไม่ครบหรือไม่มีแถว KOLA — หยุด ไม่ล้าง');
    }
    console.log(`integration_keys: ${rows.length} (สำรองแล้ว)`);
  } else if (!existsSync(keysFile)) {
    throw new Error('ไม่มีตาราง integration_keys และไม่มีไฟล์สำรอง — หยุด ไม่ล้าง');
  }

  await c.query('begin');
  await c.query(readFileSync(join(ROOT, 'supabase', 'wipe.sql'), 'utf8'));
  await c.query("notify pgrst, 'reload schema'");
  await c.query('commit');
  console.log('schema public: ล้างแล้ว');
} catch (e) {
  await c.query('rollback').catch(() => {});
  console.error(e.message); await c.end(); process.exit(1);
}
await c.end();

const sb = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('SUPABASE_SECRET_KEY'), { auth: { persistSession: false } });
let deleted = 0;
for (;;) {
  const { data, error } = await sb.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (error) throw error;
  if (!data.users.length) break;
  for (const u of data.users) {
    const { error: dErr } = await sb.auth.admin.deleteUser(u.id);
    if (dErr) throw dErr;
    deleted++;
  }
}
console.log(`auth.users: ลบ ${deleted}`);
