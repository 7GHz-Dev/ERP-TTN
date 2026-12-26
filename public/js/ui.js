// ตัวช่วยหน้าจอ: escape, สร้าง element, แจ้งเตือน, กล่องยืนยัน
export { fmtMoney } from './lib/money.js';
import { moneyInputText } from './lib/money.js';
// ช่องกรอกเงิน (data-money) ทุกหน้า: ออกจากช่องแล้วแสดงเป็น 1,234.50 · แจ้งหน้าเว็บด้วย input event ให้ค่าที่เก็บตรงกับที่แสดง
document.addEventListener('focusout', (e) => {
  const t = e.target;
  if (!(t instanceof HTMLInputElement) || !t.hasAttribute('data-money') || t.readOnly || t.disabled) return;
  const v = moneyInputText(t.value);
  if (v !== t.value) { t.value = v; t.dispatchEvent(new Event('input', { bubbles: true })); }
});

const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => MAP[c]);

export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function toast(msg, kind = '') {
  let box = document.querySelector('.toasts');
  if (!box) { box = el('<div class="toasts" role="status" aria-live="polite"></div>'); document.body.append(box); }
  const t = el(`<div class="toast ${esc(kind)}">${esc(msg)}</div>`);
  box.append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 8000 : 4000);
}

export const toastError = (e) => toast(e?.message || String(e), 'err');

export function confirmDialog(msg) {
  return Promise.resolve(window.confirm(msg));
}

// คัดลอกข้อความลงคลิปบอร์ด · เบราว์เซอร์ไม่ให้คัดลอก = โยน error
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // เบราว์เซอร์ที่ไม่ให้ใช้ clipboard API: คัดลอกผ่านช่องข้อความชั่วคราว
    const ta = el('<textarea style="position: fixed; opacity: 0"></textarea>');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const done = document.execCommand('copy');
    ta.remove();
    if (!done) throw new Error('เบราว์เซอร์ไม่อนุญาตให้คัดลอก');
  }
}

// ผูกแท็บ: ปุ่ม [role=tab][data-tab] + แผง [data-panel]
export function bindTabs(root, onChange) {
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  const show = (key) => {
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.tab === key));
    for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== key;
    onChange?.(key);
  };
  for (const t of tabs) t.addEventListener('click', () => show(t.dataset.tab));
  return show;
}
