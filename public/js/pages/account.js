// หน้าบัญชี: คิวใบแจ้งหนี้แยกตามฝั่ง Sale (งาน KOLA / งานทั่วไป) · ใช้บอร์ดเดียวกับแท็บ 4 ของ Sale ในโหมดบัญชี
import { initPage } from '../shell.js';
import { sb } from '../sb.js';
import { DESKS } from '../lib/desk.js';

const WAITING = ['requested', 'approved', 'at_office', 'numbered']; // งานที่รอบัญชีทำ
const { user } = await initPage({ page: 'account' });
const board = document.getElementById('board');
const tabs = [...document.querySelectorAll('#queues [data-desk]')];
const wanted = new URL(location.href).searchParams.get('desk');
let desk = DESKS.includes(wanted) ? wanted : 'kola';
let current = null;

async function refreshCounts() {
  const { data } = await sb.from('invoice_requests').select('desk').in('status', WAITING);
  for (const b of tabs) {
    const n = (data || []).filter((r) => r.desk === b.dataset.desk).length;
    b.querySelector('.count')?.remove();
    if (n) b.insertAdjacentHTML('beforeend', `<span class="count">${n}</span>`);
  }
}

async function show(d) {
  desk = d;
  const url = new URL(location.href);
  url.searchParams.set('desk', desk);
  history.replaceState(null, '', url);
  for (const b of tabs) b.setAttribute('aria-selected', String(b.dataset.desk === desk));
  current?.unmount?.();
  board.innerHTML = '';
  const mod = await import('./sale-invoices.js');
  current = (await mod.mount(board, { user, desk, mode: 'acc', canEdit: false, refreshCounts })) || null;
  refreshCounts();
}

for (const b of tabs) b.addEventListener('click', () => show(b.dataset.desk));
await show(desk);
