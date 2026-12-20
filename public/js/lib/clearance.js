// ใบเคลียร์เงินทดรอง: คำนวณยอดและตรวจแถวรายการค่าใช้จ่าย (company_advance_lines kind='expense')
import { addDays } from './dates.js';
import { bahtText } from './bahtText.js';
// ยอดคงเหลือ = เงินทดรอง − ค่าใช้จ่ายตามเอกสาร + ส่วนเกินที่ไม่อนุมัติ · บวก = คนขับคืน · ลบ = บริษัทโอนเพิ่ม

const toCents = (v) => {
  const s = String(v ?? '').trim().replace(/,/g, '');
  if (!s) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
};
const baht = (c) => c / 100;

export function clearanceTotals(advance, rows) {
  let spent = 0, disallowed = 0;
  for (const r of rows) { spent += toCents(r.gross) || 0; disallowed += toCents(r.disallowed) || 0; }
  const adv = Math.round(Number(advance || 0) * 100);
  return { spent: baht(spent), disallowed: baht(disallowed), cleared: baht(spent - disallowed), balance: baht(adv - spent + disallowed) };
}

// กรอกยอดสุทธิ (รวม VAT) → VAT = สุทธิ × rate / (100 + rate) ปัดสตางค์ · ก่อน VAT = สุทธิ − VAT
export function splitVat(net, rate) {
  const c = toCents(net);
  if (!c || Number.isNaN(c)) return { vat: 0, before: 0 };
  const vat = rate ? Math.round((c * rate) / (100 + rate)) : 0;
  return { vat: baht(vat), before: baht(c - vat) };
}

export function defaultReceipt(item, vat) {
  if (item === 'ค่าเที่ยว') return 'ใบรับรองแทนใบเสร็จ';
  return toCents(vat) > 0 ? 'ใบเสร็จ/ใบกำกับภาษี' : 'ใบเสร็จรับเงิน';
}

// แถวบนหน้าจอ → p_line ของ company_advance_save · n = ลำดับแถวไว้บอกในข้อความผิดพลาด
export function rowPayload(row, n) {
  const fail = (msg) => { throw new Error(`แถว ${n}: ${msg}`); };
  const item = String(row.item || '').trim();
  if (!item) fail('กรุณาเลือกรายการ');
  if (!row.doc_date) fail('กรุณาระบุวันที่เอกสาร');
  const gross = toCents(row.gross), vat = toCents(row.vat), dis = toCents(row.disallowed);
  if ([gross, vat, dis].some(Number.isNaN)) fail('จำนวนเงินไม่ถูกต้อง');
  if (gross <= 0) fail('กรุณากรอกจำนวนเงินมากกว่า 0 บาท');
  if (vat > gross) fail('VAT ต้องไม่เกินจำนวนเงิน');
  if (dis > gross) fail('ส่วนเกินต้องไม่เกินจำนวนเงิน');
  if (!row.receipt_type) fail('กรุณาเลือกประเภทเอกสาร');
  const ref = String(row.ref || '').trim();
  if (ref.length > 120) fail('Ref. ยาวเกิน 120 ตัวอักษร');
  return { kind: 'expense', id: row.id, updated_at: row.updated_at, ref, item, note: String(row.note || '').trim(),
    doc_date: row.doc_date, before_tax: baht(gross - vat), vat: baht(vat), disallowed: baht(dis),
    receipt_type: row.receipt_type, original: row.original || 'waiting' };
}

// ลำดับในใบเคลียร์: ตามรายการประจำเริ่มต้น (ค่าเที่ยว ค่าเข้าท่า ค่าทางด่วน ...) แล้วตามวันที่เอกสาร
export const ITEM_ORDER = ['ค่าเที่ยว','ค่าเข้าท่า','ค่าทางด่วน','ค่าคืนตู้เปล่า','ค่าคืนตู้หนัก','ค่ายกตู้','ค่าจอดรถ','ค่าน้ำมัน','อื่น ๆ'];
const rank = (item) => { const i = ITEM_ORDER.indexOf(item); return i < 0 ? ITEM_ORDER.length : i; };
export const sortExpenses = (lines) => [...lines].sort((a, b) => rank(a.item) - rank(b.item)
  || String(a.doc_date).localeCompare(String(b.doc_date)) || String(a.id).localeCompare(String(b.id)));

// แถวใหม่ (+ เพิ่มรายการ) · saved = ไฟล์ที่อยู่ในฐานข้อมูลแล้ว ต้องมีเสมอ ไม่งั้นบันทึกหลายแถวใหม่พร้อมกันพัง
export const newRow = (date) => ({ item: '', note: '', ref: '', doc_date: date, gross: '', vat: '', vat_rate: '', disallowed: '', receipt_type: '',
  files: [], pending: [], saved: [], dirty: true });

// ไฟล์ที่เคยบันทึกแต่ผู้ใช้กดนำออก → ลบออกจาก storage หลังบันทึกสำเร็จ
export const droppedFiles = (row) => (row.saved || []).filter((old) => !(row.files || []).some((f) => f.path === old.path));

// ไม่มีช่องรายละเอียดแล้ว: ค่าคืนตู้เปล่า = เลขตู้ของงานนี้ · รายการอื่นเก็บหมายเหตุเดิม (ที่กรอกจากหน้าเคลียร์ยอด) ยกเว้นเลขตู้ที่ระบบใส่ให้
export function autoNote(item, container, note) {
  if (item === 'ค่าคืนตู้เปล่า') return container || '';
  return note === container ? '' : (note || '');
}

// ข้อมูลบริษัทบนเอกสาร (ข้อมูลจดทะเบียนนิติบุคคล)
export const COMPANY = {
  name: 'บริษัท ทีทีเอ็น โกลบอล โลจิสติกส์ จำกัด (สำนักงานใหญ่)',
  address: 'เลขที่ 1/88 หมู่ที่ 8 ตำบลบางตลาด อำเภอปากเกร็ด จังหวัดนนทบุรี 11120',
  tax: '0125569021034',
};

// ใบรับรองแทนใบเสร็จรับเงิน: กรอกให้ครบจากใบเบิก · วันที่/ตั้งแต่/ถึง = วันที่เบิกเงินทดรองจ่าย + 2 วัน
export function certDefaults(row, line) {
  const day = addDays(row.issue_date, 2);
  const value = String(line.gross ?? '');
  return { company: COMPANY.name, address: COMPANY.address, tax: COMPANY.tax,
    no: String(row.number ?? ''), date: day, payee: row.driver_name || '', identity: row.national_id || '', item: line.item || 'ค่าเที่ยว', value,
    words: bahtText(value), plates: row.plates || '', position: 'พนักงานขับรถ', start: day, end: day };
}

// เอกสารที่ระบบสร้าง (ใบเบิก / ใบรับรองแทนใบเสร็จ / สำเนาบัตร): สร้างใหม่ = ทับไฟล์เดิมที่ชื่อขึ้นต้นแบบเดียวกัน
export const replaceNamed = (files, prefix, file) => [...(files || []).filter((f) => !String(f.name).startsWith(prefix)), file];

// ขั้น 3: หลังเคลียร์ คนขับต้องคืน (return) หรือบริษัทโอนเพิ่ม (top_up) เท่าไร
// balance = ผลต่างใบเคลียร์ (บวก = คนขับคืน) · recorded = รับคืนแล้ว − โอนเพิ่มแล้ว · amount = ที่ยังต้องโอน
export function settlement(advance, expenses, others) {
  const { balance } = clearanceTotals(advance, expenses);
  let rec = 0;
  for (const l of others || []) rec += (l.kind === 'return' ? 1 : l.kind === 'top_up' ? -1 : 0) * Math.round(Number(l.gross || 0) * 100);
  const left = Math.round(balance * 100) - rec;
  return { kind: left > 0 ? 'return' : left < 0 ? 'top_up' : null, amount: Math.abs(left) / 100, balance, recorded: rec / 100 };
}

// สำเนาบัตรประชาชน พขร.: ตั้งชื่อเดียวกันเสมอ (นามสกุลไฟล์ตามต้นฉบับ) ใช้ replaceNamed ทับไฟล์เดิมในแถวได้
export const ID_CARD = 'สำเนาบัตรประชาชน';
const TYPE_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' };
export function idCardName(name, type) {
  const ext = (String(name || '').match(/\.[a-z0-9]{2,5}$/i) || [])[0] || TYPE_EXT[type] || '';
  return ID_CARD + ext.toLowerCase();
}

// รายการประจำ (advance_presets): เลือกแล้วกรอก รายการ ยอดสุทธิ VAT และประเภทเอกสารให้ · ไม่มียอด = ใช้ยอดที่กรอกไว้
export function applyPreset(row, preset) {
  const gross = preset.gross != null && Number(preset.gross) > 0 ? String(Number(preset.gross)) : String(row.gross ?? '');
  const rate = Number(preset.vat_rate) || 0;
  const vat = rate ? String(splitVat(gross, rate).vat || '') : '';
  return { item: preset.item, gross, vat_rate: rate ? String(rate) : '', vat,
    receipt_type: preset.receipt_type || defaultReceipt(preset.item, vat), receiptManual: !!preset.receipt_type };
}

// ใบเคลียร์ใหม่: 5 แถวตามชีตตัวอย่าง (ค่าเที่ยว · ค่าเข้าท่า VAT · ค่าทางด่วน ×2 · ค่าคืนตู้เปล่า VAT) · ยังไม่กรอกยอด = ไม่บันทึก
export const DEFAULT_ITEMS = [['ค่าเที่ยว', ''], ['ค่าเข้าท่า', '7'], ['ค่าทางด่วน', ''], ['ค่าทางด่วน', ''], ['ค่าคืนตู้เปล่า', '7']];
export function defaultRows(date, voucherNo, container) {
  return DEFAULT_ITEMS.map(([item, rate]) => ({ ...newRow(date), item, vat_rate: rate,
    receipt_type: item === 'ค่าเที่ยว' ? defaultReceipt(item) : rate ? 'ใบเสร็จ/ใบกำกับภาษี' : 'ใบเสร็จรับเงิน',
    ref: item === 'ค่าเที่ยว' && voucherNo != null ? String(voucherNo) : '', note: autoNote(item, container, ''), dirty: false }));
}
export const isBlankRow = (row) => !row.id && !String(row.gross ?? '').trim() && !(row.files || []).length && !(row.pending || []).length;

// ลำดับหน้าในไฟล์รวม (ใบปะหน้า 3 ใบ + สลิป + ไฟล์สแกนหลักฐาน) · saved = คีย์ตามลำดับ, '!' นำหน้า = ไม่รวมในไฟล์
// คีย์ที่ไม่มีไฟล์แล้วตัดทิ้ง · ไฟล์ใหม่ที่ยังไม่อยู่ในลำดับ ต่อท้าย
export function orderPages(items, saved) {
  const byKey = new Map(items.map((v) => [v.key, v]));
  const out = [], seen = new Set();
  for (const raw of saved || []) {
    const on = !String(raw).startsWith('!'), key = on ? raw : raw.slice(1);
    if (!byKey.has(key) || seen.has(key)) continue;
    seen.add(key); out.push({ ...byKey.get(key), on });
  }
  for (const v of items) if (!seen.has(v.key)) out.push({ ...v, on: true });
  return out;
}
export const orderKeys = (list) => list.map((v) => (v.on ? '' : '!') + v.key);
export function moveItem(list, from, to) {
  if (to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  out.splice(to, 0, out.splice(from, 1)[0]);
  return out;
}

// ยอดที่คนขับต้องคืน / บริษัทต้องโอนเพิ่ม (แสดงชิดซ้าย และเป็นข้อความที่ปุ่มคัดลอกใช้)
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function dueText({ balance }) {
  const c = Math.round(Number(balance || 0) * 100);
  if (!c) return 'เคลียร์พอดี ไม่มีเงินคืน';
  return `${c < 0 ? 'บริษัทต้องโอนเพิ่ม' : 'คนขับต้องคืน'} ${fmt(Math.abs(c) / 100)} บาท`;
}

// แยกไฟล์ (สแกนใบเสร็จ / สลิป) เป็นหน้า ๆ สำหรับจัดเรียง · count 0 = อ่านไฟล์ไม่ได้ ใช้ทั้งไฟล์เป็นหนึ่งรายการ
export function fileItems(file, count, label) {
  const one = (page) => ({ key: `f:${file.path}#${page}`, kind: 'page', file, page, pages: count, label });
  return count > 0 ? Array.from({ length: count }, (_, i) => one(i + 1)) : [one(0)];
}
