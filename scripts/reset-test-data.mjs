// ล้างข้อมูลทดสอบออกจากฐานข้อมูลจริง: ข้อมูลที่ผู้ใช้ t_* สร้าง, แถว KOLA ทดสอบ (source_ref TEST-), ไฟล์ที่อัปโหลด,
// คีย์เชื่อมต่อทดสอบ และผู้ใช้ t_* · ไม่แตะ lookups จริง, คนขับ/หัวลาก/หาง, ผู้ใช้จริง, งาน KOLA จริง, คีย์ KOLA
// ตัวนับเลขงาน/เลขเอกสาร รีเซ็ตเฉพาะเมื่อไม่มีข้อมูลจริงเลย (มีข้อมูลจริงแล้วเลขที่ข้ามไปจะไม่ถูกใช้ซ้ำ)
// ใช้: node scripts/reset-test-data.mjs --yes
import { cleanup, sql } from '../tests/db/helpers.js';

if (!process.argv.includes('--yes')) {
  console.log('จะลบข้อมูลทดสอบ (ผู้ใช้ t_* และทุกอย่างที่สร้าง + แถว KOLA TEST-) ออกจากฐานข้อมูลจริง\nรันซ้ำพร้อม --yes เพื่อยืนยัน');
  process.exit(1);
}

const TEST_USERS = `select id from auth.users where left(email, 2) = 't_' and email like '%@users.ttn.internal'`;
const count = async (q) => (await sql(`select count(*)::int n from (${q}) x`))[0].n;
const testJobs = `select id from public.jobs where created_by in (${TEST_USERS}) or source_ref like 'TEST-%'`;

const before = { users: await count(TEST_USERS), jobs: await count(testJobs) };
await cleanup();

const realJobs = await count('select id from public.jobs');
const realDocs = await count('select id from public.invoice_requests union all select id from public.office_batches');
const reset = [];
if (realJobs === 0) { await sql('delete from public.job_counters'); reset.push('job_counters'); }
if (realDocs === 0) { await sql('delete from public.doc_counters'); reset.push('doc_counters'); }

const after = { users: await count(TEST_USERS), jobs: await count(testJobs) };
console.log(`ลบผู้ใช้ทดสอบ ${before.users} คน · งานทดสอบ ${before.jobs} งาน`);
console.log(reset.length ? `รีเซ็ตตัวนับ: ${reset.join(', ')} (ยังไม่มีข้อมูลจริง)` : `คงตัวนับไว้ (มีงานจริง ${realJobs} งาน / เอกสารจริง ${realDocs} รายการ)`);
console.log(`เหลือ: ผู้ใช้ทดสอบ ${after.users} · งานทดสอบ ${after.jobs}`);
process.exit(after.users || after.jobs ? 1 : 0);
