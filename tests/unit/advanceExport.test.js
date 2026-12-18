import { describe, it, expect } from 'vitest';
import { exportSheets, DETAIL_HEADERS, SUMMARY_HEADERS } from '../../public/js/lib/advanceExport.js';

// ข้อมูลทดสอบ (ไม่ใช่ข้อมูลจริง)
const job = { job_id: 'j1', job_no: 'JOB-TEST-1', container_no: 'TEST1234567', bl_no: 'BLTEST', driver_name: 'คนขับ ทดสอบ', plates: '70-0000 / 70-0001',
  number: 249, issue_date: '2026-12-01', gross: 5000 };
const line = (o) => ({ job_id: 'j1', doc_date: '2026-12-02', ref: '', item: '', note: '', before_tax: 0, vat: 0, gross: 0, disallowed: 0,
  receipt_type: '', original: 'waiting', office_status: 'pending', planned_only: false, attachments: [], ...o });
const lines = [
  line({ kind: 'return', doc_date: '2026-12-05', ref: 'TXN2', gross: 1540.5, before_tax: 1540.5, receipt_type: 'สลิปโอนเงิน', attachments: [{ name: 'คืน.jpg' }] }),
  line({ kind: 'expense', item: 'ค่าเข้าท่า', ref: 'R1', before_tax: 93.46, vat: 6.54, gross: 100, receipt_type: 'ใบเสร็จ/ใบกำกับภาษี' }),
  line({ kind: 'advance', doc_date: '2026-12-01', ref: 'TXN1', gross: 5000, before_tax: 5000, receipt_type: 'ใบเบิกเงินทดรอง' }),
  line({ kind: 'expense', item: 'ค่าเที่ยว', ref: '249', before_tax: 3000, gross: 3000, receipt_type: 'ใบรับรองแทนใบเสร็จ' }),
  line({ kind: 'expense', item: 'ค่าทางด่วน', before_tax: 379.5, gross: 379.5, disallowed: 20, receipt_type: 'ใบเสร็จรับเงิน' }),
];

describe('exportSheets', () => {
  const { detail, summary } = exportSheets([job], lines, { j1: [{ name: 'scan1.pdf' }, { name: 'scan2.pdf' }] });
  it('lists every line of the job in clearance order with the job columns repeated', () => {
    expect(detail[0]).toEqual(DETAIL_HEADERS);
    const col = (name) => DETAIL_HEADERS.indexOf(name);
    expect(detail.slice(1).map((r) => r[col('รายการ')])).toEqual(['เงินทดรองจ่าย', 'ค่าเที่ยว', 'ค่าเข้าท่า', 'ค่าทางด่วน', 'ยอดคืน บริษัทฯ']);
    expect(detail.slice(1).map((r) => r[col('Date type')])).toEqual(['Transfer date', 'Offset by Tax receipt', 'Offset by Tax receipt', 'Offset by Tax receipt', 'Received date']);
    const toll = detail[4];
    expect([toll[col('Job No.')], toll[col('ยอดหลังภาษี')], toll[col('ส่วนเกิน')], toll[col('ยอดใช้เคลียร์')]]).toEqual(['JOB-TEST-1', 379.5, 20, 359.5]);
    expect(detail[3][col('VAT')]).toBe(6.54);
    expect(detail[5][col('ไฟล์แนบ')]).toBe('คืน.jpg');
  });
  it('summarises each job: advance, spend, excess, balance, settled and still open', () => {
    expect(summary[0]).toEqual(SUMMARY_HEADERS);
    const s = Object.fromEntries(SUMMARY_HEADERS.map((h, i) => [h, summary[1][i]]));
    expect(s).toMatchObject({ 'Job No.': 'JOB-TEST-1', 'เลขที่ใบเบิก': 249, 'เงินทดรอง': 5000, 'ค่าใช้จ่าย': 3479.5, 'ส่วนเกินไม่อนุมัติ': 20,
      'ยอดใช้เคลียร์': 3459.5, 'คนขับต้องคืน (+) / บริษัทโอนเพิ่ม (−)': 1540.5, 'รับคืนแล้ว': 1540.5, 'บริษัทโอนเพิ่มแล้ว': 0, 'คงค้าง': 0,
      'จำนวนรายการ': 3, 'ไฟล์หลักฐานรวม': 'scan1.pdf, scan2.pdf' });
  });
});
