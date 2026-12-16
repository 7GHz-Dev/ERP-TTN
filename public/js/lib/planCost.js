import { lineAmounts } from './money.js';

export const ADVANCE_DEFAULT = 5000;
export const COST_MAX = 9999999;
export const COST_ERROR = 'จำนวนเงินต้องเป็นตัวเลขไม่ติดลบ ทศนิยมไม่เกิน 2 ตำแหน่ง และไม่เกิน 9,999,999 บาท';

export function parseBaht(text) {
  const s = String(text ?? '').trim().replace(/,/g, '');
  if (!s) return { ok: true, amount: null };
  if (!/^\d+(\.\d{1,2})?$/.test(s) || Number(s) > COST_MAX) return { ok: false, error: COST_ERROR };
  return { ok: true, amount: Number(s) };
}

const n = (v) => (v == null || v === '' ? null : Number(v));

export function netTransfer(freight, extra, rate = 1) {
  if (n(freight) == null) return null;
  return lineAmounts({ unit: 1, unit_price: n(freight) + (n(extra) ?? 0), vat_rate: 0, wht_rate: rate }).net;
}

// Some older partner costs have a separate supplement. Show it in the editable total.
export function partnerFreight(cost) {
  if (cost?.freight == null && cost?.extra == null) return null;
  return (Math.round(Number(cost.freight ?? 0) * 100) + Math.round(Number(cost.extra ?? 0) * 100)) / 100;
}

export const advanceOf = (cost, defaultAmount = ADVANCE_DEFAULT) => n(cost?.advance) ?? Number(defaultAmount);

export const bahtText = (v) => {
  const x = Number(v);
  const frac = Math.round(x * 100) % 100 !== 0;
  return x.toLocaleString('en-US', { minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: 2 });
};

export const thaiDate = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${Number(y) + 543}`; };
