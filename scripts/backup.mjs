// สำรองข้อมูลระบบเดิมทั้งหมดก่อนล้าง → file/backup-2026-12-05/
// อ่านอย่างเดียว ใช้ secret key ผ่าน REST · ไม่เก็บรหัสผ่านหรือ token ใด ๆ
import { need, ROOT } from './env.mjs';
import { createClient } from '@supabase/supabase-js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const url = need('NEXT_PUBLIC_SUPABASE_URL');
const key = need('SUPABASE_SECRET_KEY');
const OUT = join(ROOT, 'file', 'backup-2026-12-05');
mkdirSync(OUT, { recursive: true });
const sb = createClient(url, key, { auth: { persistSession: false } });

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

const root = await fetch(`${url}/rest/v1/`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
if (!root.ok) throw new Error(`อ่านรายชื่อตารางไม่ได้: ${root.status}`);
const spec = await root.json();
// integration_keys เปิดให้เฉพาะ postgres (service_role อ่านไม่ได้) → wipe.mjs สำรองผ่าน SUPABASE_DB_URL ก่อนล้าง
const tables = Object.keys(spec.definitions || {}).filter((t) => t !== 'integration_keys').sort();

const manifest = {};
for (const t of tables) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(t).select('*').range(from, from + 999);
    if (error) throw new Error(`${t}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) break;
  }
  const { count, error: cErr } = await sb.from(t).select('*', { count: 'exact', head: true });
  if (cErr) throw new Error(`${t} count: ${cErr.message}`);
  if (count !== rows.length) throw new Error(`${t}: ได้ ${rows.length} แถว แต่ในฐานข้อมูลมี ${count}`);
  writeFileSync(join(OUT, `${t}.json`), JSON.stringify(rows, null, 1));
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  writeFileSync(join(OUT, `${t}.csv`), '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n'));
  manifest[t] = rows.length;
  console.log(`${t}: ${rows.length}`);
}

const users = [];
for (let page = 1; ; page++) {
  const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 });
  if (error) throw new Error(`users: ${error.message}`);
  users.push(...data.users);
  if (data.users.length < 200) break;
}
const profiles = new Map((manifest.profiles ? (await sb.from('profiles').select('*')).data : []).map((p) => [p.id, p]));
writeFileSync(join(OUT, 'auth-users.json'), JSON.stringify(users.map((u) => ({
  id: u.id, email: u.email, created_at: u.created_at,
  username: profiles.get(u.id)?.username ?? null, role: profiles.get(u.id)?.role ?? null, display_name: profiles.get(u.id)?.display_name ?? null,
})), null, 1));
manifest['auth.users'] = users.length;
console.log(`auth.users: ${users.length}`);

writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({ at: new Date().toISOString(), tables: manifest }, null, 1));
console.log('ok', OUT);
