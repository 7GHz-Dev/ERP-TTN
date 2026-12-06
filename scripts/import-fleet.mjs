// นำเข้าข้อมูลรถจาก Google Sheet (ชีตเป็นหลัก) ด้วย fleet_sync เดียวกับปุ่ม "ดึงข้อมูลจากชีต" ในหน้าข้อมูลรถ
// ใช้: node scripts/import-fleet.mjs <ลิงก์ Google Sheet หรือไฟล์ .xlsx> [--yes]
//   ไม่ใส่ --yes = ดูผลอย่างเดียว (rollback) · ใส่ --yes = บันทึกจริง และสำรอง drivers/heads/trailers/partner_payees ไว้ใน file/ ก่อน
// รันในนามผู้ใช้ admin จริงคนแรก (fleet_sync ตรวจสิทธิ์จากผู้ใช้)
import { need, ROOT } from './env.mjs';
import pg from 'pg';
import * as XLSX from 'xlsx';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readFleetBook, exportUrl } from '../public/js/lib/fleetSheet.js';

const src = process.argv[2];
const apply = process.argv.includes('--yes');
if (!src || src === '--yes') {
  console.error('ใช้: node scripts/import-fleet.mjs <ลิงก์ Google Sheet หรือไฟล์ .xlsx> [--yes]');
  process.exit(1);
}

let buf;
if (/^https?:/.test(src)) {
  const res = await fetch(exportUrl(src));
  if (!res.ok) throw new Error(`ดาวน์โหลดชีตไม่ได้ (${res.status})`);
  buf = Buffer.from(await res.arrayBuffer());
} else buf = readFileSync(src);

const sheet = readFleetBook(XLSX, XLSX.read(buf, { type: 'buffer' }));
console.log(`พบในชีต: รถบริษัท ${sheet.company.length} คน · รถร่วม ${sheet.partners.length} คัน`);
for (const p of sheet.problems) console.log(`  ! ${p}`);

const c = new pg.Client({ connectionString: need('SUPABASE_DB_URL'), ssl: { rejectUnauthorized: false } });
await c.connect();
try {
  const [adminUser] = (await c.query(`select id, username from public.profiles where role = 'admin' and active and username not like 't\\_%' order by username limit 1`)).rows;
  if (!adminUser) throw new Error('ไม่พบผู้ใช้ admin จริง');
  if (apply) {
    const dir = join(ROOT, 'file');
    mkdirSync(dir, { recursive: true });
    const backup = {};
    for (const t of ['drivers', 'heads', 'trailers', 'partner_payees']) backup[t] = (await c.query(`select * from public.${t}`)).rows;
    const out = join(dir, `backup-fleet-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(out, JSON.stringify(backup, null, 1));
    console.log(`สำรองข้อมูลเดิมไว้ที่ ${out}`);
  }
  await c.query('begin');
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: adminUser.id, role: 'authenticated' })]);
  await c.query('set local role authenticated');
  const [{ fleet_sync: r }] = (await c.query('select public.fleet_sync($1::jsonb)', [JSON.stringify({ company: sheet.company, partners: sheet.partners })])).rows;
  await c.query(apply ? 'commit' : 'rollback');
  console.log(`พขร.: เพิ่ม ${r.company_added} · ตรงกัน ${r.company_updated} · ลาออก ${r.company_resigned}`);
  console.log(`หัวลาก: เพิ่ม ${r.heads_added} · ปิดใช้งาน ${r.heads_off} · หาง: เพิ่ม ${r.trailers_added} · ปิดใช้งาน ${r.trailers_off}`);
  console.log(`รถร่วม: เพิ่ม ${r.partners_added} · ตรงกัน ${r.partners_updated} · ปิดใช้งาน ${r.partners_off}`);
  console.log(apply ? 'บันทึกแล้ว' : 'ยังไม่บันทึก (ดูผลอย่างเดียว) · รันซ้ำพร้อม --yes เพื่อบันทึก');
} catch (e) {
  await c.query('rollback').catch(() => {});
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await c.end();
}
