import { sb } from './sb.js';
import { esc, toastError } from './ui.js';

const fields = [
  ['tax_name', 'ชื่อผู้เสียภาษี'], ['account_name', 'ชื่อบัญชี'],
  ['bank', 'บัญชีธนาคาร'], ['account_no', 'เลขที่บัญชี'],
];
const compact = (s) => String(s || '').toLowerCase().replace(/[\s-]/g, '');
export function accountSummary(account) {
  if (!account) return '';
  const taxName = account.tax_name?.trim();
  const separator = account.bank && account.account_no ? ' · ' : '';
  return `<span class="acct-summary">
    ${account.account_name ? `<strong>${esc(account.account_name)}</strong>` : ''}
    ${taxName ? `<small class="acct-tax-name">ผู้เสียภาษี ${esc(taxName)}</small>` : ''}
    <small>${esc(account.bank)}${separator}<span class="acct-number">${esc(account.account_no)}</span></small>
  </span>`;
}

async function savedAccounts() {
  const accounts = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await sb.from('payment_accounts').select('*').order('id').range(start, start + 499);
    if (error) throw error;
    accounts.push(...data);
    if (data.length < 500) return accounts;
  }
}

// select(change, account): change = รูปที่ plan_set_payment รับ · account = บัญชีที่เลือก (null = ไม่เลือก)
// host: ใส่หน้าต่าง <dialog> ที่เปิดอยู่ ถ้าเรียกจากในนั้น (นอก dialog แบบ modal กดไม่ได้)
export function openAccountPicker(anchor, { partnerAccounts, currentAccount, defaultAccount, select, host = document.body, defaultLabel = 'ใช้บัญชีตามคนขับ' }) {
  const pop = document.createElement('div');
  pop.className = 'acct-pop';
  pop.popover = 'auto';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'เลือกบัญชีรับเงิน');
  pop.innerHTML = `<section data-search>
    ${currentAccount ? `<div class="acct-current"><div><small>บัญชีของตู้นี้</small>${accountSummary(currentAccount)}</div>
      <button type="button" class="btn sm" data-edit>แก้ไข</button></div>` : ''}
    <input class="in" type="search" aria-label="ค้นหาบัญชีรับเงิน" placeholder="ค้นหาชื่อ ธนาคาร หรือเลขบัญชี">
    <div class="acct-list" aria-label="บัญชีรับเงิน"></div>
    <button type="button" class="btn" data-new>+ เพิ่มบัญชีรับเงิน</button>
    </section><form hidden><strong data-form-title></strong>
    ${fields.map(([key, label]) => `<label>${label}<input class="in" name="${key}" required maxlength="200"></label>`).join('')}
    <div class="row"><button type="submit" class="btn primary">บันทึกและเลือก</button>
    <button type="button" class="btn" data-back>กลับ</button></div></form>
    <p class="acct-error" role="alert" hidden></p>`;
  host.append(pop);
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
    list.innerHTML = `${!q && (defaultAccount || currentAccount) ? `<button type="button" data-default>${defaultAccount ? esc(defaultLabel) : 'ยกเลิกการเลือกบัญชี'}${defaultAccount ? accountSummary(defaultAccount) : ''}</button>` : ''}
      ${matches.map(({ a, i }) => `<button type="button" data-index="${i}">${accountSummary(a)}</button>`).join('')}
      ${matches.length ? '' : '<p class="muted">ไม่พบบัญชีรับเงิน</p>'}`;
    place();
  };
  const choose = async (change, account) => {
    if (busy) return;
    busy = true;
    pop.setAttribute('aria-busy', 'true');
    try {
      await select(change, account);
      pop.hidePopover();
    } catch (e) {
      result.hidden = false;
      result.textContent = e.message || String(e);
    } finally {
      busy = false;
      pop.removeAttribute('aria-busy');
    }
  };
  const toggleForm = (mode) => {
    form.hidden = !mode;
    pop.querySelector('[data-search]').hidden = Boolean(mode);
    if (mode) {
      const editing = mode === 'edit';
      form.querySelector('[data-form-title]').textContent = editing ? 'แก้ไขบัญชีของตู้นี้' : 'เพิ่มบัญชีรับเงิน';
      form.querySelector('[type=submit]').textContent = editing ? 'บันทึกบัญชีของตู้นี้' : 'บันทึกและเลือก';
      for (const [key] of fields) form.elements[key].value = editing ? currentAccount[key] || '' : '';
    }
    result.hidden = true;
    place();
    (mode ? form.elements.tax_name : search).focus();
  };
  pop.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button || busy) return;
    if (button.hasAttribute('data-new')) return toggleForm('new');
    if (button.hasAttribute('data-edit')) return toggleForm('edit');
    if (button.hasAttribute('data-back')) return toggleForm(false);
    if (button.hasAttribute('data-default')) return choose({ field: 'driver_default' }, defaultAccount || null);
    if (button.dataset.index != null) {
      const a = choices[Number(button.dataset.index)];
      return choose(a.id ? { field: 'account', id: a.id } : { field: 'partner_account', id: a.driver_id }, a);
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const account = Object.fromEntries(new FormData(form));
    choose({ field: 'new_account', ...account }, account);
  });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      pop.hidePopover();
      anchor.focus();
    }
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
