// ทุกหน้าเรียก initPage ก่อน: ตรวจล็อกอิน · บทบาท · แถบเมนู · ซ่อนปุ่มที่บทบาทนี้ใช้ไม่ได้
import { sb } from './sb.js';
import { esc, el } from './ui.js';
import { NOTICE_DAYS, NOTICE_MAX, NOTICE_ROLES, noticesFromRounds, noticeTarget } from './lib/kola-notices.js';

export const ROLE_LABEL = {
  admin: 'ผู้ดูแลระบบ', sale_kola: 'Sale KOLA', sale: 'Sale งานทั่วไป', account: 'บัญชี', manager: 'Manager',
  planner: 'Senior Fleet', readiness: 'Fleet office',
};
export const ALL_ROLES = Object.keys(ROLE_LABEL);

// เรียงตามลำดับงาน: Sale → บัญชี → Fleet → ข้อมูลตั้งต้น
const NAV = [
  { key: 'sale', href: '/sale', label: 'Sale' },
  { key: 'account', href: '/account', label: 'บัญชี' },
  { key: 'plan', href: '/plan', label: 'Transport plan' },
  { key: 'fleet-data', href: '/fleet-data', label: 'ข้อมูลรถ' },
  { key: 'revenue', href: '/revenue', label: 'รูปแบบรายได้' },
  { key: 'settings', href: '/settings', label: 'ตั้งค่า', roles: ['admin'] },
];

export function homeFor(role) {
  if (role === 'planner' || role === 'readiness') return '/plan';
  return role === 'account' ? '/account' : '/sale';
}

export function applyRoleGates(root, role) {
  for (const n of root.querySelectorAll('[data-roles]')) {
    n.hidden = !n.dataset.roles.split(',').map((s) => s.trim()).includes(role);
  }
}

export async function currentUser() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const { data: p } = await sb.from('profiles').select('id, username, display_name, role, active').eq('id', session.user.id).maybeSingle();
  if (!p || !p.active) {
    await sb.auth.signOut();
    return null;
  }
  return p;
}

export async function initPage({ page, roles = ALL_ROLES }) {
  const user = await currentUser();
  if (!user) {
    location.replace('/login');
    return new Promise(() => {});
  }
  if (!roles.includes(user.role)) {
    location.replace(page === 'index' ? homeFor(user.role) : '/');
    return new Promise(() => {});
  }
  const nav = NAV.filter((n) => !n.roles || n.roles.includes(user.role))
    .map((n) => `<a href="${n.href}"${n.key === page ? ' aria-current="page"' : ''}>${esc(n.label)}</a>`).join('');
  const header = el(`
    <header class="app-header"><div class="in">
      <a class="brand" href="/"><span class="logo">T</span><span>TTN Fleet</span></a>
      <nav class="app-nav" aria-label="เมนูหลัก">${nav}</nav>
      <div class="who">
        <div class="av" aria-hidden="true">${esc((user.display_name || user.username).slice(0, 1))}</div>
        <div class="nm"><b>${esc(user.display_name || user.username)}</b><span>${esc(ROLE_LABEL[user.role])}</span></div>
        <button type="button" id="logout">ออกจากระบบ</button>
      </div>
    </div></header>`);
  document.body.prepend(header);
  header.querySelector('#logout').addEventListener('click', async () => {
    await sb.auth.signOut();
    location.replace('/login');
  });
  applyRoleGates(document, user.role);
  if (NOTICE_ROLES.includes(user.role)) startKolaNotices(header, user);
  // ผู้ใช้ถูกปิดหรือออกจากระบบในแท็บอื่น
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.replace('/login'); });
  return { user };
}

// กระดิ่ง + pop-up + เสียงเตือน การเปลี่ยนแพลนจาก ERP KOLA (ส่งแพลนใหม่ · แก้ไข · เลื่อนวันลาก · ขอยกเลิก) ที่หัวทุกหน้า — ผู้ใช้กำหนด 9 ธ.ค. 69
// ไฟล์กระดิ่ง js/kola-notices.js ใช้ร่วมกับ ERP-SHIPME (แก้ที่หนึ่งให้คัดลอกไปอีกที่) · ข้อมูลของ TTN: lib/kola-notices.js
async function startKolaNotices(header, user) {
  try {
    await import('./kola-notices.js');
    const target = noticeTarget(user.role);
    window.kolaNotices = window.KolaNotices.mount({
      system: 'ttn', user: user.id, anchor: header.querySelector('.who'),
      load: loadKolaNotices,
      goLabel: target.label,
      hint: target.hint,
      go: () => {
        // แถบรอรับทราบเปิดอยู่ในหน้านี้ (Sale KOLA แท็บ 1) = เลื่อนไปที่แถบ · อยู่หน้า Transport plan แล้ว = อยู่ต่อ · นอกนั้นเปิดหน้าที่ต้องไป
        const box = document.getElementById('kola-rounds');
        if (box && !box.hidden) box.scrollIntoView({ block: 'start', behavior: 'smooth' });
        else if (target.href.startsWith('/sale') || location.pathname !== target.href) location.href = target.href;
      },
    });
  } catch {
    // กระดิ่งโหลดไม่ได้ต้องไม่ทำให้หน้านั้นใช้งานไม่ได้
  }
}

// ถามทุก 30 วินาที: หัวของรอบ 14 วันล่าสุด (สถานะ · ไม่มี ops) — ops มีแถวรายตู้ (ใหญ่) ดึงเฉพาะรอบที่เบราว์เซอร์นี้ยังไม่มี (known)
// รายการของรอบไม่เปลี่ยนหลัง KOLA ส่ง (KOLA ส่งซ้ำด้วย ops เดิม) · รอบที่ไม่มีรายการ (ระบบปิดเอง) ไม่แสดง
async function loadKolaNotices(known) {
  const since = new Date(Date.now() - NOTICE_DAYS * 86400000).toISOString();
  const { data: heads, error } = await sb.from('kola_plan_rounds')
    .select('id, sent_at, sent_by, received_at, status, acked_at, acked_by_name')
    .gte('received_at', since).neq('ops', '[]')
    .order('sent_at', { ascending: false }).limit(NOTICE_MAX);
  if (error) throw error;
  const have = new Set(known || []);
  const need = heads.map((h) => h.id).filter((id) => !have.has(id));
  const ops = new Map();
  if (need.length) {
    const { data, error: err } = await sb.from('kola_plan_rounds').select('id, ops').in('id', need);
    if (err) throw err;
    for (const r of data) ops.set(r.id, r.ops);
  }
  return noticesFromRounds(heads, ops);
}
