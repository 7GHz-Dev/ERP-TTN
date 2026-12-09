// หน้า Sale: เลือกแท็บจาก ?tab= แล้วโหลดโมดูลของแท็บนั้น (sale-<tab>.js ส่งออก mount(root, ctx))
import { initPage } from '../shell.js';
import { sb } from '../sb.js';
import { esc, toastError } from '../ui.js';
import { DESKS, DESK_LABEL, deskOfRole, canEditDesk, pickDesk } from '../lib/desk.js';
import { inDraftStage } from '../lib/jobs.js';
import { watchPlanCancel } from './sale-cancel-popup.js';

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
  const { data } = await sb.from('jobs').select('status, source, description, to_draft_at').eq('desk', desk).in('status', ['draft', 'checked']);
  const n = { drafts: 0, request: 0 };
  for (const j of data || []) {
    if (j.status === 'checked') n.request += 1;
    else if (inDraftStage(j)) n.drafts += 1;   // แท็บ 2 นับเฉพาะงานที่ส่งมาจากแท็บ 1 แล้ว
  }
  for (const b of tabBtns) {
    b.querySelector('.count')?.remove();
    if (n[b.dataset.tab]) b.insertAdjacentHTML('beforeend', `<span class="count">(${n[b.dataset.tab]})</span>`);
  }
}

let current = null;
let nav = 0;   // ลำดับการเปลี่ยนแท็บ — แท็บที่ยังโหลดไม่เสร็จตอนผู้ใช้กดแท็บอื่น ต้องไม่เขียนทับแท็บใหม่
async function go(tab, params = {}) {
  const me = ++nav;
  if (!TABS.includes(tab)) tab = 'jobs';
  const url = new URL(location.pathname, location.origin);
  if (tab !== 'jobs' || Object.keys(params).length) url.searchParams.set('tab', tab);
  for (const [k, v] of Object.entries(params)) if (k !== 'desk') url.searchParams.set(k, v);
  if (!ownDesk && desk !== 'kola') url.searchParams.set('desk', desk); // ค่าเริ่มต้นคง URL /sale ไว้
  history.replaceState(null, '', url);
  for (const b of tabBtns) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  current?.unmount?.();
  current = null;
  // แต่ละแท็บวาดในกล่องของตัวเอง: แท็บเก่าที่โหลดช้าจะวาดลงกล่องที่ถูกถอดออกแล้ว ไม่กระทบแท็บใหม่
  const host = document.createElement('div');
  root.replaceChildren(host);
  try {
    const mod = await import(`./sale-${tab}.js`);
    const mounted = (await mod.mount(host, { ...ctx, params: { ...Object.fromEntries(url.searchParams), tab } })) || null;
    if (me !== nav) return void mounted?.unmount?.();
    current = mounted;
  } catch (e) {
    if (me !== nav) return;
    host.innerHTML = /Failed to fetch dynamically imported module|Importing a module script failed/.test(String(e?.message))
      ? '<p class="muted">แท็บนี้กำลังสร้าง</p>' : `<div class="banner err">${esc(e?.message || e)}</div>`;
  }
  refreshCounts();
}

for (const b of tabBtns) b.addEventListener('click', () => go(b.dataset.tab));
// Fleet ยกเลิกแพลนตามคำขอของ ERP KOLA แล้ว → ป๊อปอัปให้ Sale กดรับทราบ (ทุกแท็บ) · งานเปลี่ยน = นับแท็บใหม่ และให้แท็บที่เปิดอยู่โหลดรายการใหม่
if (ctx.canEdit) watchPlanCancel({ desk, onChange: () => { refreshCounts(); current?.refresh?.(); } });
const start = Object.fromEntries(new URL(location.href).searchParams);
go(start.tab || 'jobs', Object.fromEntries(Object.entries(start).filter(([k]) => k !== 'tab')));
