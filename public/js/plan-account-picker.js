import { sb } from './sb.js';
import { esc, toastError } from './ui.js';

const fields = [
  ['tax_name', 'ชื่อผู้เสียภาษี'], ['account_name', 'ชื่อบัญชี'],
  ['bank', 'บัญชีธนาคาร'], ['account_no', 'เลขที่บัญชี'],
];
const compact = (s) => String(s || '').toLowerCase().replace(/[\s-]/g, '');
export const accountLabel = (a) => [a?.account_name, a?.bank, a?.account_no].filter(Boolean).join(' · ');

async function savedAccounts() {
  const accounts = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await sb.from('payment_accounts').select('*').order('id').range(start, start + 499);
    if (error) throw error;
    accounts.push(...data);
    if (data.length < 500) return accounts;
  }
}

export function openAccountPicker(anchor, { partnerAccounts, defaultAccount, select }) {
  const pop = document.createElement('div');
  pop.className = 'acct-pop';
  pop.popover = 'auto';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'เลือกบัญชีรับเงิน');
  pop.innerHTML = `<section data-search>
    <input class="in" type="search" aria-label="ค้นหาบัญชีรับเงิน" placeholder="ค้นหาชื่อ ธนาคาร หรือเลขบัญชี">
    <div class="acct-list" aria-label="บัญชีรับเงิน"></div>
    <button type="button" class="btn" data-new>+ เพิ่มบัญชีรับเงิน</button>
    </section><form hidden><strong>เพิ่มบัญชีรับเงิน</strong>
    ${fields.map(([key, label]) => `<label>${label}<input class="in" name="${key}" required maxlength="200"></label>`).join('')}
    <div class="row"><button type="submit" class="btn primary">บันทึกและเลือก</button>
    <button type="button" class="btn" data-back>กลับ</button></div></form>
    <p class="acct-error" role="alert" hidden></p>`;
  document.body.append(pop);
  const search = pop.querySelector('[type=search]');
  const list = pop.querySelector('.acct-list');
  const form = pop.querySelector('form');
  const result = pop.querySelector('[role=alert]');
  let choices = [];
  let busy = false;
  const place = () => {
    const rect = anchor.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = Math.max(6, Math.min(rect.left, innerWidth - w - 6)) + 'px';
    pop.style.top = Math.max(6, Math.min(rect.bottom + 4, innerHeight - h - 6)) + 'px';
  };
  const paint = () => {
    const q = compact(search.value);
    const matches = choices.map((a, i) => ({ a, i })).filter(({ a }) =>
      fields.some(([key]) => compact(a[key]).includes(q)));
    list.innerHTML = `${!q ? `<button type="button" data-default>ใช้บัญชีตามคนขับ<small>${esc(accountLabel(defaultAccount) || 'ยังไม่มีบัญชี')}</small></button>` : ''}
      ${matches.map(({ a, i }) => `<button type="button" data-index="${i}"><strong>${esc(a.account_name || a.tax_name)}</strong>
      <small>${esc([a.bank, a.account_no].filter(Boolean).join(' · '))}</small><small>${esc(a.tax_name)}</small></button>`).join('')}
      ${matches.length ? '' : '<p class="muted">ไม่พบบัญชีรับเงิน</p>'}`;
    place();
  };
  const choose = async (change) => {
    if (busy) return;
    busy = true;
    pop.setAttribute('aria-busy', 'true');
    try {
      await select(change);
      pop.hidePopover();
    } catch (e) {
      result.hidden = false;
      result.textContent = e.message || String(e);
    } finally {
      busy = false;
      pop.removeAttribute('aria-busy');
    }
  };
  const toggleForm = (add) => {
    form.hidden = !add;
    pop.querySelector('[data-search]').hidden = add;
    result.hidden = true;
    place();
    (add ? form.elements.tax_name : search).focus();
  };
  pop.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button || busy) return;
    if (button.hasAttribute('data-new')) return toggleForm(true);
    if (button.hasAttribute('data-back')) return toggleForm(false);
    if (button.hasAttribute('data-default')) return choose({ field: 'driver_default' });
    if (button.dataset.index != null) {
      const a = choices[Number(button.dataset.index)];
      return choose(a.id ? { field: 'account', id: a.id } : { field: 'partner_account', id: a.driver_id });
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    choose({ field: 'new_account', ...Object.fromEntries(new FormData(form)) });
  });
  search.addEventListener('input', paint);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('button')?.focus(); }
  });
  pop.addEventListener('toggle', () => {
    if (!pop.matches(':popover-open')) {
      anchor.setAttribute('aria-expanded', 'false');
      window.removeEventListener('resize', place);
      pop.remove();
    }
  });
  pop.showPopover();
  anchor.setAttribute('aria-expanded', 'true');
  window.addEventListener('resize', place);
  list.textContent = 'กำลังโหลดบัญชี…';
  place();
  search.focus();
  savedAccounts().then((accounts) => {
    if (!pop.isConnected) return;
    const unique = new Map();
    for (const a of [...partnerAccounts, ...accounts]) {
      if (a.bank && a.account_no) unique.set(JSON.stringify(fields.map(([k]) => a[k]?.trim() || '')), a);
    }
    choices = [...unique.values()].sort((a, b) => (a.account_name || '').localeCompare(b.account_name || '', 'th'));
    paint();
  }).catch((e) => { if (pop.isConnected) { list.textContent = 'โหลดบัญชีไม่สำเร็จ'; toastError(e); } });
}
