// แถวข้อมูล Excel ที่บัญชีส่งให้สำนักงานบัญชี: 1 แถวต่อรายการราคา
import { lineAmounts, num } from './money.js';

export const OFFICE_HEADERS = [
  'เลขชุด', 'เลขคำขอ', 'Job No.', 'เลขตู้', 'Bill of Lading', 'ลูกค้า', 'Service Type', 'Description', 'ต้นทาง', 'ปลายทาง',
  'Credit Term (วัน)', 'หัวข้อรายได้', 'จำนวน', 'ราคาต่อหน่วยก่อน VAT', 'VAT %', 'ก่อน VAT', 'VAT', 'รวม VAT', 'WHT %', 'WHT', 'สุทธิ',
  'หมายเหตุ',
];

// requests: [{req_no, credit_days, jobs: [{job_no, container_no, bl_no, customer, service_type, description,
//             origin, destination, invoice_note, lines: [{revenue_type, unit, unit_price, vat_rate, wht_rate}]}]}]
// คำขอที่รวมใบเดิม ผู้เรียกต้องกระจายเป็น Job ทั้งหมดข้างในก่อน
export function officeRows(batchNo, requests) {
  const rows = [];
  for (const r of requests) {
    for (const j of r.jobs) {
      for (const l of j.lines) {
        const a = lineAmounts(l);
        rows.push([
          batchNo, r.req_no, j.job_no, j.container_no || '', j.bl_no || '', j.customer || '', j.service_type || '',
          j.description || '', j.origin || '', j.destination || '', num(r.credit_days), l.revenue_type, num(l.unit),
          num(l.unit_price), num(l.vat_rate), a.excl, a.vat, a.incl, num(l.wht_rate), a.wht, a.net, j.invoice_note || '',
        ]);
      }
    }
  }
  return rows;
}
