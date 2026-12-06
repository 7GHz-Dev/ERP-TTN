// หน้า Sale: เลือกแท็บจาก ?tab= แล้วโหลดโมดูลของแท็บนั้น (sale-<tab>.js ส่งออก mount(root, ctx))
import { initPage } from '../shell.js';
import { sb } from '../sb.js';
import { esc, toastError } from '../ui.js';
import { DESKS, DESK_LABEL, deskOfRole, canEditDesk, pickDesk } from '../lib/desk.js';

const TABS = ['jobs', 'drafts', 'request', 'invoices', 'find'];
const { user } = await initPage({ page: 'sale' });
const root = document.getElementById('tab-root');
const tabBtns = [...document.querySelectorAll('.sale-tabs [role="tab"]')];

async function loadLookups() {
  const { data, error } = await sb.from('lookups').select('kind, code, label, detail, active').order('sort').order('label');
  if (error) throw error;
  const lk = {};
  for (const r of data) (lk[r.kind] ||= []).push(r);
  return lk;
}

// ฝั่งของหน้า Sale: Sale KOLA / Sale งานทั่วไป ใช้ฝั่งตัวเองเสมอ · บทบาทอื่นสลับดูได้ (?desk=)
const desk = pickDesk(user.role, new URL(location.href).searchParams.get('desk'));
const ownDesk = deskOfRole(user.role);
document.getElementById('desk-name').textContent = DESK_LABEL[desk];
const deskSwitch = document.getElementById('desk-switch');
deskSwitch.hidden = Boolean(ownDesk);
deskSwitch.innerHTML = DESKS.map((d) => `<button type="button" data-desk="${d}" aria-pressed="${d === desk}">${DESK_LABEL[d]}</button>`).join('');
deskSwitch.addEventListener('click', (e) => {
  const b = e.target.closest('[data-desk]');
  if (b && b.dataset.desk !== desk) location.href = `/sale?desk=${b.dataset.desk}`;
});
document.getElementById('desk-note').textContent = desk === 'kola'
  ? 'งานที่ ERP KOLA ส่งมา · เติมข้อมูล ทำร่างใบแจ้งหนี้ และขอรวมใบแจ้งหนี้ของฝั่ง KOLA'
  : 'งานที่เปิดเองทั้งหมด · เปิดงาน ทำร่างใบแจ้งหนี้ และขอรวมใบแจ้งหนี้ของฝั่งงานทั่วไป';

const ctx = { user, desk, canEdit: canEditDesk(user.role, desk), lookups: await loadLookups().catch((e) => { toastError(e); return {}; }), go, refreshCounts };

async function refreshCounts() {
  const { data } = await sb.from('jobs').select('status').eq('desk', desk).in('status', ['draft', 'checked']);
  const n = { drafts: 0, request: 0 };
  for (const j of data || []) n[j.status === 'draft' ? 'drafts' : 'request'] += 1;
  for (const b of tabBtns) {
    b.querySelector('.count')?.remove();
    if (n[b.dataset.tab]) b.insertAdjacentHTML('beforeend', `<span class="count">(${n[b.dataset.tab]})</span>`);
  }
}

let current = null;
async function go(tab, params = {}) {
  if (!TABS.includes(tab)) tab = 'jobs';
  const url = new URL(location.pathname, location.origin);
  if (tab !== 'jobs' || Object.keys(params).length) url.searchParams.set('tab', tab);
  for (const [k, v] of Object.entries(params)) if (k !== 'desk') url.searchParams.set(k, v);
  if (!ownDesk && desk !== 'kola') url.searchParams.set('desk', desk); // ค่าเริ่มต้นคง URL /sale ไว้
  history.replaceState(null, '', url);
  for (const b of tabBtns) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  current?.unmount?.();
  root.innerHTML = '';
  try {
    const mod = await import(`./sale-${tab}.js`);
    current = (await mod.mount(root, { ...ctx, params: { ...Object.fromEntries(url.searchParams), tab } })) || null;
  } catch (e) {
    current = null;
    root.innerHTML = /Failed to fetch dynamically imported module|Importing a module script failed/.test(String(e?.message))
      ? '<p class="muted">แท็บนี้กำลังสร้าง</p>' : `<div class="banner err">${esc(e?.message || e)}</div>`;
  }
  refreshCounts();
}

for (const b of tabBtns) b.addEventListener('click', () => go(b.dataset.tab));
const start = Object.fromEntries(new URL(location.href).searchParams);
go(start.tab || 'jobs', Object.fromEntries(Object.entries(start).filter(([k]) => k !== 'tab')));
