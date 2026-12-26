// ตัวช่วยทดสอบฐานข้อมูลจริง: ผู้ใช้ทดสอบชื่อ t_<role> และล้างเฉพาะข้อมูลที่การทดสอบสร้าง
import '../../scripts/env.mjs';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { randomUUID } from 'node:crypto';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const PUB = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const SECRET = process.env.SUPABASE_SECRET_KEY;
export const DOMAIN = 'users.ttn.internal';

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
let _admin;
export const admin = () => (_admin ||= createClient(URL_, SECRET, opts));
export const anon = () => createClient(URL_, PUB, opts);

let pool;
export async function sql(text, params = []) {
  pool ||= new pg.Pool({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false }, max: 4 });
  const r = await pool.query(text, params);
  return r.rows;
}

const users = new Map(); // role/username -> { id, client }

export async function userId(username) {
  const rows = await sql('select id from auth.users where email = $1', [`${username}@${DOMAIN}`]);
  return rows[0]?.id ?? null;
}

// ผู้ใช้ทดสอบตามบทบาท (ชื่อผู้ใช้ t_<role> หรือกำหนดเอง) · คืน client ที่ล็อกอินแล้ว
export async function asRole(role, username = `t_${role}`) {
  if (users.has(username)) return users.get(username).client;
  const email = `${username}@${DOMAIN}`;
  const password = randomUUID();
  let id = await userId(username);
  if (id) {
    const { error } = await admin().auth.admin.updateUserById(id, { password, ban_duration: 'none' });
    if (error) throw error;
  } else {
    const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    id = data.user.id;
  }
  await sql(`insert into public.profiles (id, username, display_name, role, active)
             values ($1, $2, $3, $4, true)
             on conflict (id) do update set role = excluded.role, active = true, username = excluded.username`,
    [id, username, `ทดสอบ ${role}`, role]);
  const client = createClient(URL_, PUB, opts);
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  users.set(username, { id, client, password });
  return client;
}

// รหัสผ่านของผู้ใช้ทดสอบ (ใช้ล็อกอินผ่านหน้าเว็บใน e2e)
export const passwordOf = (username) => users.get(username)?.password;

export const idOf = (username) => users.get(username)?.id;

// ลบข้อมูลที่ผู้ใช้ t_* สร้าง + แถว KOLA ทดสอบ (source_ref TEST-) + รอบการส่งทดสอบ (id TEST-) + ผู้ใช้ t_*
// $1 = uuid[] ของผู้ใช้ทดสอบ · ตารางที่ยังไม่มีถูกข้าม · ลำดับสำคัญเพราะมี foreign key
const CLEANUP = [
  `delete from public.readiness_items where round_id in (select id from public.readiness_rounds where sent_by = any($1))`,
  `delete from public.readiness_rounds where sent_by = any($1)`,
  `delete from public.invoice_request_items where request_id in (select id from public.invoice_requests where created_by = any($1))`,
  `update public.invoice_requests set merged_into = null where merged_into in (select id from public.invoice_requests where created_by = any($1))`,
  `delete from public.invoice_requests where created_by = any($1)`,
  `delete from public.office_batches where created_by = any($1)`,
  `delete from public.plan_days d where not exists (select 1 from public.jobs j where j.effective_date = d.plan_date
     and not (coalesce(j.created_by = any($1), false) or coalesce(j.source_ref, '') like 'TEST-%'))`,
  `delete from public.job_status_logs where created_by = any($1)`,
  `delete from public.driver_day_requests where created_by = any($1) or decided_by = any($1)`,
  `delete from public.driver_day_status where created_by = any($1)`,
  `delete from public.driver_rosters where sent_by = any($1)`,
  `delete from public.company_holidays where created_by = any($1)`,
  // ยืนยันแพลนที่มีรถบริษัท = ระบบตั้งรายการเงินทดรองให้อัตโนมัติ (ผูกกับงานแบบไม่ลบตาม)
  `delete from public.company_advance_lines where job_id in (select id from public.jobs where created_by = any($1) or source_ref like 'TEST-%')`,
  `delete from public.jobs where created_by = any($1) or source_ref like 'TEST-%'`,
  `delete from public.kola_plan_rounds where id like 'TEST-%'`,
  `delete from public.revenue_profiles where created_by = any($1)`,
  `delete from public.driver_unavailability where created_by = any($1)`,
  `delete from public.lookups where label like 'TEST %'`,
  `delete from public.integration_keys where note = 'test'`,
];

export async function cleanup() {
  const ids = (await sql(`select id from auth.users where left(email, 2) = 't_' and email like '%@${DOMAIN}'`)).map((r) => r.id);
  for (const stmt of CLEANUP) {
    const table = stmt.match(/public\.(\w+)/)[1];
    const [{ ok }] = await sql('select to_regclass($1) is not null as ok', [`public.${table}`]);
    if (ok) await sql(stmt, stmt.includes('$1') ? [ids] : []);
  }
  // ไฟล์ที่ผู้ใช้ทดสอบอัปโหลด (ลบผ่าน Storage API เพราะลบตรงใน storage.objects ไม่ได้)
  const files = await sql(`select bucket_id, name from storage.objects where owner_id = any($1::text[])`, [ids.map(String)]);
  const byBucket = {};
  for (const f of files) (byBucket[f.bucket_id] ||= []).push(f.name);
  for (const [bucket, names] of Object.entries(byBucket)) await admin().storage.from(bucket).remove(names);
  for (const id of ids) await admin().auth.admin.deleteUser(id);
  users.clear();
  if (pool) { await pool.end(); pool = undefined; }
}
