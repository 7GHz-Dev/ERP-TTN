// สร้างผู้ใช้ + โปรไฟล์ · รหัสผ่านพิมพ์เองตอนรัน (ไม่แสดงบนจอ ไม่เก็บไว้ที่ใด)
// ใช้: npm run create-user -- --username admin --role admin --name "ผู้ดูแลระบบ"
import { need } from './env.mjs';
import { createClient } from '@supabase/supabase-js';

const ROLES = ['admin', 'sale_kola', 'sale', 'account', 'manager', 'planner', 'readiness'];
const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const username = (arg('username') || '').trim().toLowerCase();
const role = arg('role');
const name = arg('name') || username;
if (!/^[a-z0-9._-]{2,32}$/.test(username) || !ROLES.includes(role)) {
  console.error(`ใช้: --username <a-z0-9._-> --role <${ROLES.join('|')}> --name "<ชื่อที่แสดง>"`); process.exit(1);
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(prompt);
    if (!stdin.isTTY) {
      let buf = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (d) => { buf += d; });
      stdin.on('end', () => resolve(buf.split(/\r?\n/)[0]));
      return;
    }
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let pw = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stdout.write('\n'); resolve(pw);
      } else if (ch === '\u0003') { stdout.write('\n'); process.exit(130); }
      else if (ch === '\u007f' || ch === '\b') pw = pw.slice(0, -1);
      else pw += ch;
    };
    stdin.on('data', onData);
  });
}

const password = await askHidden(`รหัสผ่านสำหรับ ${username}: `);
if (password.length < 8) { console.error('รหัสผ่านต้องยาวอย่างน้อย 8 ตัว'); process.exit(1); }
if (process.stdin.isTTY) {
  const again = await askHidden('พิมพ์รหัสผ่านอีกครั้ง: ');
  if (again !== password) { console.error('รหัสผ่านไม่ตรงกัน'); process.exit(1); }
}

const sb = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('SUPABASE_SECRET_KEY'), { auth: { persistSession: false } });
const { data, error } = await sb.auth.admin.createUser({ email: `${username}@users.ttn.internal`, password, email_confirm: true });
if (error) { console.error('สร้างผู้ใช้ไม่สำเร็จ:', error.message); process.exit(1); }
const { error: pErr } = await sb.from('profiles').insert({ id: data.user.id, username, display_name: name, role, active: true });
if (pErr) {
  await sb.auth.admin.deleteUser(data.user.id);
  console.error('สร้างโปรไฟล์ไม่สำเร็จ:', pErr.message); process.exit(1);
}
console.log(`สร้างผู้ใช้ ${username} (${role}) แล้ว`);
