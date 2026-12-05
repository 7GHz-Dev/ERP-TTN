// ทุกหน้าเรียก initPage ก่อน: ตรวจล็อกอิน · บทบาท · แถบเมนู · ซ่อนปุ่มที่บทบาทนี้ใช้ไม่ได้
import { sb } from './sb.js';
import { esc, el } from './ui.js';

export const ROLE_LABEL = {
  admin: 'ผู้ดูแลระบบ', sale: 'Sale Officer', account: 'บัญชี', manager: 'Manager', planner: 'Senior Fleet', readiness: 'Fleet office',
};
export const ALL_ROLES = Object.keys(ROLE_LABEL);

const NAV = [
  { key: 'revenue', href: '/revenue', label: 'สร้างรูปแบบรายได้' },
  { key: 'sale', href: '/sale', label: '0 · Sale' },
  { key: 'plan', href: '/plan', label: '1 · Transport plan' },
  { key: 'fleet-data', href: '/fleet-data', label: 'ข้อมูลรถบริษัท' },
  { key: 'settings', href: '/settings', label: 'ตั้งค่า', roles: ['admin'] },
];

export function homeFor(role) {
  return role === 'planner' || role === 'readiness' ? '/plan' : '/sale';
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
  // ผู้ใช้ถูกปิดหรือออกจากระบบในแท็บอื่น
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.replace('/login'); });
  return { user };
}
