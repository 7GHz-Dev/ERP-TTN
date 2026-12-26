// ทุกหน้าเรียก initPage ก่อน: ตรวจล็อกอิน · บทบาท · แถบเมนู · ซ่อนปุ่มที่บทบาทนี้ใช้ไม่ได้
import { sb, rpc } from './sb.js';
import { KOLA_POKE_URL } from './config.js';
import { esc, el } from './ui.js';
import { ACK_ROLES, NOTICE_DAYS, NOTICE_MAX, NOTICE_ROLES, ackText, noticesFromRounds, noticeTarget } from './lib/kola-notices.js';
import { ROLE_LABEL, PAGE_ROLES, canOpen, homeFor } from './lib/roles.js';
import { REQUEST_ROLES } from './lib/driverRequests.js';

// ชื่อบทบาท · หน้าแรก · กฎสิทธิ์ อยู่ที่ lib/roles.js (ส่งต่อให้หน้าที่ import จาก shell.js เดิม)
export { ROLE_LABEL, ALL_ROLES, homeFor, hasRole, canOpen } from './lib/roles.js';

// เรียงตามลำดับงาน: Sale → บัญชี → Fleet → ข้อมูลตั้งต้น · ไอคอนเส้น 24×24 ของแถบเมนูซ้าย (แบบ B)
const NAV = [
  { key: 'sale', href: '/sale', label: 'Sale', icon: 'M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' },
  { key: 'account', href: '/account', label: 'บัญชี', icon: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6' },
  { key: 'plan', href: '/plan', label: 'Transport plan',
    icon: 'M3 6h11v10H3zM14 9h4l3 3v4h-7M5.2 17.5a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0M15.2 17.5a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0' },
  { key: 'all-jobs', href: '/all-jobs', label: 'งานทั้งหมด', rail: ['งาน', 'ทั้งหมด'], icon: 'M4 5h16v14H4zM4 10h16M4 14.5h16M9 10v9' },
  { key: 'fleet-data', href: '/fleet-data', label: 'จัดการ พขร.',
    icon: 'M5.5 8a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3.5 3.5 0 0 1 0 7M21 20c0-2.6-1.6-4.8-4-5.6' },
  { key: 'revenue', href: '/revenue', label: 'รูปแบบรายได้', rail: ['รูปแบบ', 'รายได้'], icon: 'M20 12l-8 8-9-9V3h8zM6 7.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0' },
  { key: 'settings', href: '/settings', label: 'ตั้งค่า',
    icon: 'M4 6h10M4 12h4M12 12h8M4 18h12M14 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M8 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M16 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0' },
];
const icon = (d) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"></path></svg>`;
// ค้นหาทั้งระบบ (แถบบน) → แท็บ 5 ค้นหาของหน้า Sale · Fleet ไม่มีงานค้นใบแจ้งหนี้ จึงไม่แสดง
const SEARCH_ROLES = ['admin', 'sale_kola', 'sale', 'account', 'manager'];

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

// เปิดหน้าได้ตาม PAGE_ROLES (lib/roles.js) · ไม่มีสิทธิ์ → กลับหน้าแรกของบทบาท
export async function initPage({ page, roles = PAGE_ROLES[page] || [] }) {
  const user = await currentUser();
  if (!user) {
    location.replace('/login');
    return new Promise(() => {});
  }
  if (!roles.includes(user.role)) {
    location.replace(page === 'index' ? homeFor(user.role) : '/');
    return new Promise(() => {});
  }
  const items = NAV.filter((n) => canOpen(user.role, n.key));
  // ชื่อเมนูภาษาไทยไม่มีช่องว่าง: กำหนดจุดตัดบรรทัดเอง (rail) ไม่ให้ตัดกลางคำในแถบแคบ
  const label = (n) => (n.rail ? n.rail.map((w) => `<span class="nw">${esc(w)}</span>`).join('<wbr>') : esc(n.label));
  const nav = items.map((n) => `<a href="${n.href}"${n.key === page ? ' aria-current="page"' : ''}>${icon(n.icon)}<span>${label(n)}</span></a>`).join('');
  const here = items.find((n) => n.key === page);
  const rail = el(`
    <aside class="app-rail">
      <a class="logo" href="/" aria-label="TTN Fleet หน้าแรก"><img src="/img/ttn-logo.png" alt=""></a>
      <nav class="app-nav" aria-label="เมนูหลัก">${nav}</nav>
    </aside>`);
  const header = el(`
    <header class="app-header"><div class="in">
      <span class="crumb"><span>TTN Fleet /</span><b>${esc(here?.label || 'TTN Fleet')}</b></span>
      ${SEARCH_ROLES.includes(user.role) ? `<form class="gsearch" role="search" id="gsearch">${icon('M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-3.5-3.5')}
        <input type="search" name="q" aria-label="ค้นทั้งระบบ: BL, เลขตู้, Job No. หรือเลขใบแจ้งหนี้" placeholder="ค้น BL, เลขตู้, Job No., เลขใบแจ้งหนี้" autocomplete="off">
        <kbd aria-hidden="true">/</kbd></form>` : ''}
      <span class="sp"></span>
      <div class="who">
        <div class="av" aria-hidden="true">${esc((user.display_name || user.username).slice(0, 1))}</div>
        <div class="nm"><b>${esc(user.display_name || user.username)}</b><span>${esc(ROLE_LABEL[user.role])}</span></div>
        <button type="button" id="logout">ออกจากระบบ</button>
      </div>
    </div></header>`);
  document.body.classList.add('has-rail');
  document.body.prepend(rail, header);
  bindSearch(header.querySelector('#gsearch'));
  header.querySelector('#logout').addEventListener('click', async () => {
    await sb.auth.signOut();
    location.replace('/login');
  });
  applyRoleGates(document, user.role);
  if (NOTICE_ROLES.includes(user.role)) startKolaNotices(header, user);
  // คำขอแก้สถานะ พขร. (วันที่ยืนยันแล้ว) สีแดง → Senior Fleet / Fleet Manager / admin อนุมัติ — ผู้ใช้กำหนด 14 ธ.ค. 69
  if (REQUEST_ROLES.includes(user.role)) import('./driver-requests.js').then((m) => m.startDriverRequests(header, user)).catch(() => {});
  // ผู้ใช้ถูกปิดหรือออกจากระบบในแท็บอื่น
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.replace('/login'); });
  return { user };
}

// ค้นหาทั้งระบบ: กด / ที่ไหนก็ได้ (นอกช่องพิมพ์) เพื่อเริ่มค้น · Enter → หน้า Sale แท็บค้นหา ของฝั่งที่ดูอยู่ (?desk=)
function bindSearch(form) {
  if (!form) return;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = form.q.value.trim();
    if (!q) return;
    const url = new URL('/sale', location.origin);
    url.searchParams.set('tab', 'find');
    url.searchParams.set('q', q);
    const desk = new URL(location.href).searchParams.get('desk');
    if (desk) url.searchParams.set('desk', desk);
    location.href = url.pathname + url.search;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
    form.q.focus();
  });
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
      ackHint: target.ackHint,
      // Sale KOLA / admin กด "รับทราบและปรับแพลน" ใน pop-up ได้เลย (ผู้ใช้กำหนด 13 ธ.ค. 69) — ตัวเดียวกับปุ่มที่หน้า Sale
      ack: ACK_ROLES.includes(user.role) ? ackFromNotice : undefined,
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

// รับทราบทุกรอบที่รอจาก pop-up — ปรับงานด้วย kola_round_ack (กติกาเดียวกับหน้า Sale) · สะกิด KOLA · หน้า Sale ที่เปิดอยู่โหลดใหม่ (sale-jobs.js)
async function ackFromNotice(ids) {
  const res = await rpc('kola_round_ack', { p_ids: ids });
  if (KOLA_POKE_URL) fetch(KOLA_POKE_URL, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {});
  window.dispatchEvent(new CustomEvent('kola-rounds-acked', { detail: res }));
  return ackText(res?.done);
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
