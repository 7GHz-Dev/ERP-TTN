// Export Excel แบบละเอียด: ชีตรายละเอียด (ทุกรายการของทุกงาน เรียงตามใบเคลียร์) + ชีตสรุปต่องาน
import { sortExpenses } from './clearance.js';

export const DETAIL_HEADERS = ['Job No.','Container No.','BL','พขร.','ทะเบียนหัว – หาง','เลขที่ใบเบิก','วันที่เบิก',
  'Date type','Date','Ref.','รายการ','หมายเหตุ','ยอดก่อนภาษี','VAT','ยอดหลังภาษี','ส่วนเกิน','ยอดใช้เคลียร์','Receipt type',
  'เอกสารตัวจริง','สถานะ','ไฟล์แนบ'];
export const SUMMARY_HEADERS = ['Job No.','Container No.','BL','พขร.','ทะเบียนหัว – หาง','เลขที่ใบเบิก','วันที่เบิก','วันที่โอนเงินทดรอง',
  'เงินทดรอง','ค่าใช้จ่าย','ส่วนเกินไม่อนุมัติ','ยอดใช้เคลียร์','คนขับต้องคืน (+) / บริษัทโอนเพิ่ม (−)','รับคืนแล้ว','บริษัทโอนเพิ่มแล้ว','คงค้าง',
  'จำนวนรายการ','ไฟล์หลักฐานรวม'];
// คอลัมน์ตัวเลข (ใส่รูปแบบ #,##0.00)
export const DETAIL_MONEY = ['ยอดก่อนภาษี','VAT','ยอดหลังภาษี','ส่วนเกิน','ยอดใช้เคลียร์'];
export const SUMMARY_MONEY = ['เงินทดรอง','ค่าใช้จ่าย','ส่วนเกินไม่อนุมัติ','ยอดใช้เคลียร์','คนขับต้องคืน (+) / บริษัทโอนเพิ่ม (−)','รับคืนแล้ว','บริษัทโอนเพิ่มแล้ว','คงค้าง'];

const TYPE = { advance: 'Transfer date', expense: 'Offset by Tax receipt', return: 'Received date', top_up: 'Transfer date' };
const ITEM = { advance: 'เงินทดรองจ่าย', return: 'ยอดคืน บริษัทฯ', top_up: 'บริษัทโอนเพิ่ม' };
const ORIGINAL = { waiting: 'รอเอกสารตัวจริง', received: 'รับตัวจริงแล้ว', verified: 'ตรวจตัวจริงแล้ว', not_required: 'ไม่ต้องติดตามตัวจริง' };
const STATUS = { pending: 'รอส่งสำนักงานบัญชี', sent: 'รอ สนง.บัญชีบันทึก EX', posted: 'สนง.บัญชีบันทึกแล้ว' };
const c = (v) => Math.round(Number(v || 0) * 100);
const b = (cents) => cents / 100;
const n = (v) => (c(v) ? b(c(v)) : null);

function ordered(lines) {
  const by = (k) => lines.filter((l) => l.kind === k);
  const byDate = (list) => list.sort((x, y) => String(x.doc_date).localeCompare(String(y.doc_date)));
  return [...by('advance'), ...sortExpenses(by('expense')), ...byDate([...by('return'), ...by('top_up')])];
}

export function exportSheets(jobs, lines, evidence = {}) {
  const detail = [DETAIL_HEADERS], summary = [SUMMARY_HEADERS];
  for (const j of jobs) {
    const mine = ordered(lines.filter((l) => l.job_id === j.job_id));
    const head = [j.job_no, j.container_no || '', j.bl_no || '', j.driver_name || '', j.plates || '', j.number ?? '', j.issue_date || ''];
    for (const l of mine) {
      detail.push([...head, l.planned_only ? 'Plan confirmed' : TYPE[l.kind] || l.kind, l.doc_date || '', l.ref || '',
        l.kind === 'expense' ? l.item || 'ค่าใช้จ่าย' : ITEM[l.kind] || l.kind, l.note || '',
        n(l.before_tax), n(l.vat), n(l.gross), n(l.disallowed), l.kind === 'expense' ? b(c(l.gross) - c(l.disallowed)) : null,
        l.receipt_type || '', ORIGINAL[l.original] || l.original || '', STATUS[l.office_status] || l.office_status || '',
        (l.attachments || []).map((f) => f.name).join(', ')]);
    }
    const sum = (k, f = (l) => c(l.gross)) => mine.filter((l) => l.kind === k).reduce((t, l) => t + f(l), 0);
    const adv = sum('advance'), spent = sum('expense'), over = sum('expense', (l) => c(l.disallowed));
    const balance = adv - spent + over, ret = sum('return'), top = sum('top_up');
    const advLine = mine.find((l) => l.kind === 'advance');
    summary.push([...head, advLine?.planned_only ? '' : advLine?.doc_date || '', b(adv), b(spent), b(over), b(spent - over), b(balance), b(ret), b(top),
      b(balance - ret + top), mine.filter((l) => l.kind === 'expense').length, (evidence[j.job_id] || []).map((f) => f.name).join(', ')]);
  }
  return { detail, summary };
}
