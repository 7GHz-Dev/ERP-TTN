import { describe, it, expect } from 'vitest';
import { parseSlipText, checkSlip } from '../../public/js/lib/slipText.js';

describe('slip OCR text', () => {
  it('extracts English transaction labels and Thai dates', () => {
    expect(parseSlipText('Transaction No. TRBS261215364286537\n15 ธ.ค. 2569\n5,000.00 บาท')).toMatchObject({
      txn: 'TRBS261215364286537', dates: ['2026-12-15'], amounts: [5000],
    });
  });
  it('preserves leading zeroes in a Thai transaction number', () => {
    expect(parseSlipText('เลขที่รายการ: 016351092108DTF04250\n1,540.50').txn).toBe('016351092108DTF04250');
  });
  it('does not infer a transaction number from an unlabeled amount', () => {
    expect(parseSlipText('5,000.00 บาท').txn).toBe('');
  });
  // ธนาคารและข้อความตัดช่องว่าง (ไว้หาชื่อผู้รับ) — แบบเดียวกับ SHIPME ส่วนปิดบัญชีชิปปิ้ง
  it('names the bank and keeps a space-free copy of the text', () => {
    const r = parseSlipText('K PLUS โอนเงินสำเร็จ\nนาย บุญส่ง เคนตา\n5,000.00 บาท');
    expect(r.bank).toBe('กสิกรไทย (KBank)');
    expect(r.compact).toContain('นายบุญส่งเคนตา');
    expect(parseSlipText('ไทยพาณิชย์ SCB').bank).toBe('ไทยพาณิชย์ (SCB)');
    expect(parseSlipText('5,000.00').bank).toBe('');
  });
});

// ตรวจสลิปโอนเงินทดรองจ่ายให้ พขร. เทียบใบเบิก (ผู้ใช้ขอ 18 ธ.ค. 69: อ่านค่าในสลิปเหมือน SHIPME ส่วนปิดบัญชีชิปปิ้ง)
describe('checkSlip (advance voucher transfer to the driver)', () => {
  const slip = (text) => parseSlipText(text);
  const want = { amount: 5000, names: ['บุญส่ง', 'เคนตา'] };
  it('passes when the amount and the driver name are on the slip', () => {
    expect(checkSlip(slip('โอนเงินสำเร็จ นาย บุญส่ง เคนตา 5,000.00 บาท 15 ธ.ค. 69'), want))
      .toMatchObject({ status: 'verified', amountOk: true, payeeOk: true, label: 'ตรวจอัตโนมัติผ่าน (ผู้รับและยอดเงินตรง)' });
  });
  it('allows up to 1 baht difference, like SHIPME', () => {
    expect(checkSlip(slip('นาย บุญส่ง 4,999.50 บาท'), want).status).toBe('verified');
  });
  it('blocks a slip whose amount differs from the voucher', () => {
    expect(checkSlip(slip('นาย บุญส่ง เคนตา 4,000.00 บาท'), want))
      .toMatchObject({ status: 'mismatch', amountOk: false, label: 'ยอดเงินในสลิปไม่ตรงกับยอดใบเบิก 5,000.00 บาท' });
  });
  it('warns, but does not block, when the driver name is not found (bank may print it in English)', () => {
    expect(checkSlip(slip('MR BOONSONG K 5,000.00 บาท'), want))
      .toMatchObject({ status: 'warning', amountOk: true, payeeOk: false, label: 'ยอดตรง แต่ไม่พบชื่อ "บุญส่ง เคนตา" ในสลิป กรุณาตรวจผู้รับ' });
  });
  it('ignores titles like นาย / นางสาว, which appear on almost every slip', () => {
    expect(checkSlip(slip('นาย สมชาย ใจดี 5,000.00 บาท'), { amount: 5000, names: ['นาย', 'บุญส่ง', 'เคนตา'] }).status).toBe('warning');
    expect(checkSlip(slip('นาย สมชาย 5,000.00 บาท'), { amount: 5000, names: ['นาย'] }).status).toBe('verified'); // ไม่มีชื่อจริง = ไม่ตรวจชื่อ
  });
  it('a slip with no amount or date is unreadable: enter the values by hand', () => {
    expect(checkSlip(slip('โอนเงินสำเร็จ'), want))
      .toMatchObject({ status: 'unreadable', label: 'อ่านข้อมูลในสลิปอัตโนมัติไม่ได้ กรุณากรอก Transaction No. และวันที่จากสลิปเอง' });
    expect(checkSlip(null, want).status).toBe('unreadable');
  });
});
