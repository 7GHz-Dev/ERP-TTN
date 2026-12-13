// หน้าบัญชี: แท็บตามขั้นตอนแบบหน้า Sale (ตรวจคำขอ → Export Excel → ใส่เลข + PDF · ยืนยัน → ส่งลูกค้า · รับเงิน → ทั้งหมด)
// สลับฝั่ง Sale (งาน KOLA / งานทั่วไป) ที่ปุ่มด้านบน · ใช้บอร์ดเดียวกับแท็บ 4 ของ Sale ในโหมดบัญชี กรองตามแท็บ (ACC_STAGES)
import { initPage } from '../shell.js';
import { sb } from '../sb.js';
import { DESKS } from '../lib/desk.js';
import { ACC_STAGES } from './sale-invoices.js';

const WAITING = ['requested', 'approved', 'at_office', 'numbered']; // งานที่รอบัญชีทำ (ตัวนับของปุ่มฝั่ง)
const { user } = await initPage({ page: 'account' });
const board = document.getElementById('board');
const deskBtns = [...document.querySelectorAll('#desk-switch [data-desk]')];
const tabBtns = [...document.querySelectorAll('.acc-tabs [role="tab"]')];
const params = new URL(location.href).searchParams;
let desk = DESKS.includes(params.get('desk')) ? params.get('desk') : 'kola';
let tab = ACC_STAGES[params.get('tab')] ? params.get('tab') : 'check';
let current = null;
let nav = 0;

function setUrl() {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('desk', desk);
  if (tab !== 'check') url.searchParams.set('tab', tab);
  history.replaceState(null, '', url);
}

const setCount = (b, n) => {
  b.querySelector('.count')?.remove();
  if (n) b.insertAdjacentHTML('beforeend', `<span class="count">${n}</span>`);
};

// ตัวนับของปุ่มฝั่ง: คำขอที่รอบัญชีทำของแต่ละฝั่ง
async function refreshCounts() {
  const { data } = await sb.from('invoice_requests').select('desk').in('status', WAITING);
  for (const b of deskBtns) setCount(b, (data || []).filter((r) => r.desk === b.dataset.desk).length);
}
// ตัวนับของแท็บ: บอร์ดส่งมาทุกครั้งที่โหลดรายการใหม่
const onCounts = (n) => { for (const b of tabBtns) setCount(b, n[b.dataset.tab]); };

async function showDesk(d) {
  const me = ++nav;
  desk = d;
  setUrl();
  for (const b of deskBtns) b.setAttribute('aria-pressed', String(b.dataset.desk === desk));
  current?.unmount?.();
  current = null;
  const host = document.createElement('div');
  board.replaceChildren(host);
  const mod = await import('./sale-invoices.js');
  const mounted = (await mod.mount(host, { user, desk, mode: 'acc', canEdit: false, stage: tab, refreshCounts, onCounts })) || null;
  if (me !== nav) return void mounted?.unmount?.();
  current = mounted;
  refreshCounts();
}

function showTab(t) {
  tab = t;
  setUrl();
  for (const b of tabBtns) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  current?.setStage?.(tab);
}

for (const b of deskBtns) b.addEventListener('click', () => { if (b.dataset.desk !== desk) showDesk(b.dataset.desk); });
for (const b of tabBtns) b.addEventListener('click', () => showTab(b.dataset.tab));
for (const b of tabBtns) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
await showDesk(desk);
