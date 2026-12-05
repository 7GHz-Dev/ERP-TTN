// หน้า Sale: เลือกแท็บจาก ?tab= แล้วโหลดโมดูลของแท็บนั้น (sale-<tab>.js ส่งออก mount(root, ctx))
import { initPage } from '../shell.js';
import { sb } from '../sb.js';
import { esc, toastError } from '../ui.js';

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

const ctx = { user, lookups: await loadLookups().catch((e) => { toastError(e); return {}; }), go, refreshCounts };

async function refreshCounts() {
  const { data } = await sb.from('jobs').select('status').in('status', ['draft', 'checked']);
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
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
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
