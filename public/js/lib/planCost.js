// ค่าขนส่งในหน้า Transport plan (ผู้ใช้กำหนด 15 ธ.ค. 69) — ตาราง job_costs ผ่าน plan_set_cost
//   รถร่วม: ค่าขนส่ง + ค่าขนส่งเพิ่มเติม = ยอดก่อนหัก ณ ที่จ่าย 1% (ไม่มี VAT) → ยอดโอน = หลังหัก (ใช้ในข้อความตั้งเบิก)
//   รถบริษัท: เงินทดรองจ่าย ไม่มี WHT · ยังไม่กรอก = 5,000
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

export function netTransfer(freight, extra) {
  if (n(freight) == null) return null;
  return lineAmounts({ unit: 1, unit_price: n(freight) + (n(extra) ?? 0), vat_rate: 0, wht_rate: 1 }).net;
}

export const advanceOf = (cost) => n(cost?.advance) ?? ADVANCE_DEFAULT;

export const bahtText = (v) => {
  const x = Number(v);
  const frac = Math.round(x * 100) % 100 !== 0;
  return x.toLocaleString('en-US', { minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: 2 });
};

export const thaiDate = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${Number(y) + 543}`; };
