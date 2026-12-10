// ใบแจ้งหนี้ฉบับร่าง (Draft) ของชุด Job ที่รวมเป็นใบเดียว — ใช้แสดงตัวอย่างเท่านั้น
// ใบจริงออกจากระบบของสำนักงานบัญชี จึงไม่มีเลขที่ใบแจ้งหนี้ที่นี่
import { lineAmounts, num, round2, rateOf, rateLabel } from './money.js';
import { addDays } from './dates.js';

// อัตราในรายการราคา เช่น "7%" · "0%" · "1% 3% 5%" (ไม่ซ้ำ เรียงจากน้อย) · ยังไม่มีรายการ = "–"
export function rateText(lines, key) {
  const rates = [...new Set((lines || []).map((l) => rateOf(l[key])))].sort((a, b) => (a ?? -1) - (b ?? -1));
  return rates.length ? rates.map(rateLabel).join(' ') : '–';
}

const DIGIT = ['', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
const PLACE = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];

// จำนวนเต็มไม่เกิน 6 หลัก
function readGroup(n) {
  let out = '';
  const s = String(n);
  for (let i = 0; i < s.length; i++) {
    const d = Number(s[i]);
    const place = s.length - i - 1;
    if (!d) continue;
    if (place === 0 && d === 1 && s.length > 1) out += 'เอ็ด';
    else if (place === 1 && d === 2) out += 'ยี่สิบ';
    else if (place === 1 && d === 1) out += 'สิบ';
    else out += DIGIT[d] + PLACE[place];
  }
  return out;
}

function readInt(n) {
  if (n === 0) return '';
  const millions = Math.floor(n / 1e6);
  const rest = n % 1e6;
  return (millions ? `${readInt(millions)}ล้าน` : '') + readGroup(rest);
}

// จำนวนเงินเป็นตัวอักษร เช่น 1495000 → "หนึ่งล้านสี่แสนเก้าหมื่นห้าพันบาทถ้วน"
export function bahtText(amount) {
  const satangAll = Math.round(Math.abs(num(amount)) * 100);
  const baht = Math.floor(satangAll / 100);
  const satang = satangAll % 100;
  if (!baht && !satang) return 'ศูนย์บาทถ้วน';
  return (baht ? `${readInt(baht)}บาท` : '') + (satang ? `${readInt(satang)}สตางค์` : 'ถ้วน');
}

// วันที่ Effective อยู่ในช่วง from–to (รวมปลายทั้งสองด้าน) · ด้านที่ว่าง = ไม่จำกัด
export function inEffectiveRange(job, from, to) {
  if (!from && !to) return true;
  const d = String(job.effective_date || '').slice(0, 10);
  if (!d) return false;
  return (!from || d >= from) && (!to || d <= to);
}

// รวมรายการราคาของทุก Job: ประเภท + ราคาต่อหน่วย + VAT + WHT + หน่วย เดียวกัน = บรรทัดเดียว (จำนวน = ผลรวม Unit)
// ยอดรวมคิดแบบเดียวกับหน้าอื่น (ปัดทีละรายการของ Job แล้วรวม)
export function buildInvoiceDraft({ jobs, creditDays, date }) {
  const groups = new Map();
  const totals = { excl: 0, exempt: 0, taxable: 0, vat: 0, incl: 0, wht: 0, net: 0 };
  const dates = [];
  for (const j of jobs || []) {
    if (j.effective_date) dates.push(String(j.effective_date).slice(0, 10));
    for (const l of [...(j.job_lines || [])].sort((a, b) => num(a.sort) - num(b.sort))) {
      const a = lineAmounts(l);
      const vat_rate = rateOf(l.vat_rate);   // null = ไม่มี (แยกบรรทัดจาก 0%)
      const wht_rate = rateOf(l.wht_rate);
      const unitPrice = num(l.unit_price);
      const key = [l.revenue_type, unitPrice, vat_rate, wht_rate, l.unit_label || ''].join('|');
      const g = groups.get(key) || { description: l.revenue_type, qty: 0, unit: l.unit_label || undefined, unitPrice, vat_rate, wht_rate, amount: 0 };
      g.qty = round2(g.qty + num(l.unit));
      g.amount = round2(g.amount + a.excl);
      groups.set(key, g);
      for (const k of ['excl', 'vat', 'incl', 'wht', 'net']) totals[k] = round2(totals[k] + a[k]);
      totals[vat_rate ? 'taxable' : 'exempt'] = round2(totals[vat_rate ? 'taxable' : 'exempt'] + a.excl);
    }
  }
  dates.sort();
  return {
    lines: [...groups.values()].map((g, i) => ({ no: i + 1, ...g })),
    totals,
    date,
    due: addDays(date, Math.max(0, Math.round(num(creditDays)))),
    jobCount: (jobs || []).length,
    period: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    words: bahtText(totals.incl),
  };
}
