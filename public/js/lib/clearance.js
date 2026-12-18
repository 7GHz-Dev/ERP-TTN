// ใบเคลียร์เงินทดรอง: คำนวณยอดและตรวจแถวรายการค่าใช้จ่าย (company_advance_lines kind='expense')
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
  return { kind: 'expense', id: row.id, updated_at: row.updated_at, ref: '', item, note: String(row.note || '').trim(),
    doc_date: row.doc_date, before_tax: baht(gross - vat), vat: baht(vat), disallowed: baht(dis),
    receipt_type: row.receipt_type, original: row.original || 'waiting' };
}

// ลำดับในใบเคลียร์: ตามรายการประจำเริ่มต้น (ค่าเที่ยว ค่าเข้าท่า ค่าทางด่วน ...) แล้วตามวันที่เอกสาร
export const ITEM_ORDER = ['ค่าเที่ยว','ค่าเข้าท่า','ค่าทางด่วน','ค่าคืนตู้เปล่า','ค่าคืนตู้หนัก','ค่ายกตู้','ค่าจอดรถ','ค่าน้ำมัน','อื่น ๆ'];
const rank = (item) => { const i = ITEM_ORDER.indexOf(item); return i < 0 ? ITEM_ORDER.length : i; };
export const sortExpenses = (lines) => [...lines].sort((a, b) => rank(a.item) - rank(b.item)
  || String(a.doc_date).localeCompare(String(b.doc_date)) || String(a.id).localeCompare(String(b.id)));

// แถวใหม่ (+ เพิ่มรายการ) · saved = ไฟล์ที่อยู่ในฐานข้อมูลแล้ว ต้องมีเสมอ ไม่งั้นบันทึกหลายแถวใหม่พร้อมกันพัง
export const newRow = (date) => ({ item: '', note: '', doc_date: date, gross: '', vat: '', disallowed: '', receipt_type: '',
  files: [], pending: [], saved: [], dirty: true });

// ไฟล์ที่เคยบันทึกแต่ผู้ใช้กดนำออก → ลบออกจาก storage หลังบันทึกสำเร็จ
export const droppedFiles = (row) => (row.saved || []).filter((old) => !(row.files || []).some((f) => f.path === old.path));

// ไม่มีช่องรายละเอียดแล้ว: ค่าคืนตู้เปล่า = เลขตู้ของงานนี้ · รายการอื่นเก็บหมายเหตุเดิม (ที่กรอกจากหน้าเคลียร์ยอด) ยกเว้นเลขตู้ที่ระบบใส่ให้
export function autoNote(item, container, note) {
  if (item === 'ค่าคืนตู้เปล่า') return container || '';
  return note === container ? '' : (note || '');
}
