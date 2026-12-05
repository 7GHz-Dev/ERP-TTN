// เงิน: ก่อน VAT · VAT · รวม VAT · หัก ณ ที่จ่าย (คิดจากฐานก่อน VAT) · สุทธิ
// ปัดทีละบรรทัดเป็น 2 ตำแหน่ง แล้วค่อยรวม

export const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

export const round2 = (x) => Math.sign(x) * Math.round((Math.abs(x) + Number.EPSILON) * 100) / 100;

export function lineAmounts({ unit, unit_price, vat_rate, wht_rate }) {
  const excl = round2(num(unit) * num(unit_price));
  const vat = round2(excl * num(vat_rate) / 100);
  const wht = round2(excl * num(wht_rate) / 100);
  const incl = round2(excl + vat);
  return { excl, vat, incl, wht, net: round2(incl - wht) };
}

export function sumAmounts(lines) {
  const t = { excl: 0, vat: 0, incl: 0, wht: 0, net: 0 };
  for (const l of lines) {
    const a = lineAmounts(l);
    for (const k of Object.keys(t)) t[k] = round2(t[k] + a[k]);
  }
  return t;
}

// ราคาที่กรอกตามฐาน → ราคาต่อหน่วยก่อน VAT
export function unitPriceFromBasis(basis, amount, vat_rate, wht_rate) {
  const a = num(amount), v = num(vat_rate) / 100, w = num(wht_rate) / 100;
  if (basis === 'incl') return round2(a / (1 + v));
  if (basis === 'net') return round2(a / (1 + v - w));
  return round2(a);
}

export function fmtMoney(n) {
  return num(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
