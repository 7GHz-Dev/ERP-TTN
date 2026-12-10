// ใบแจ้งหนี้ฉบับร่าง: อัตรา VAT / WHT · รวมรายการของหลาย Job เป็นบรรทัดเดียว · ยอดรวม · จำนวนเงินตัวอักษร · กรองวันที่ Effective
import { describe, it, expect } from 'vitest';
import { rateText, bahtText, buildInvoiceDraft, inEffectiveRange } from '../../public/js/lib/invoiceDraft.js';

const line = (over = {}) => ({ sort: 1, revenue_type: 'ค่าบริการขนส่ง', unit: 1, unit_price: 23000, vat_rate: 0, wht_rate: 1, ...over });
const job = (n, lines, over = {}) => ({ id: `j${n}`, job_no: `TR2611${String(n).padStart(4, '0')}`, effective_date: `2026-11-${String(n).padStart(2, '0')}`, job_lines: lines, ...over });

describe('rateText', () => {
  it('shows one rate as 7% / 0% / 1%', () => {
    expect(rateText([line({ vat_rate: 7 })], 'vat_rate')).toBe('7%');
    expect(rateText([line()], 'vat_rate')).toBe('0%');
    expect(rateText([line({ wht_rate: '1.00' })], 'wht_rate')).toBe('1%');
  });

  it('lists every different rate once, lowest first', () => {
    expect(rateText([line({ wht_rate: 3 }), line({ wht_rate: 1 }), line({ wht_rate: 3 }), line({ wht_rate: 5 })], 'wht_rate')).toBe('1% 3% 5%');
    expect(rateText([line({ vat_rate: 7 }), line({ vat_rate: 0 })], 'vat_rate')).toBe('0% 7%');
  });

  it('"ไม่มี" (null) is listed apart from 0%', () => {
    expect(rateText([line({ wht_rate: null })], 'wht_rate')).toBe('ไม่มี');
    expect(rateText([line({ vat_rate: 7 }), line({ vat_rate: null }), line({ vat_rate: 0 })], 'vat_rate')).toBe('ไม่มี 0% 7%');
  });

  it('no price lines yet', () => {
    expect(rateText([], 'vat_rate')).toBe('–');
    expect(rateText(undefined, 'wht_rate')).toBe('–');
  });
});

describe('bahtText', () => {
  it('reads whole baht', () => {
    expect(bahtText(1495000)).toBe('หนึ่งล้านสี่แสนเก้าหมื่นห้าพันบาทถ้วน');
    expect(bahtText(21)).toBe('ยี่สิบเอ็ดบาทถ้วน');
    expect(bahtText(11)).toBe('สิบเอ็ดบาทถ้วน');
    expect(bahtText(101)).toBe('หนึ่งร้อยเอ็ดบาทถ้วน');
    expect(bahtText(1000000)).toBe('หนึ่งล้านบาทถ้วน');
    expect(bahtText(12345678)).toBe('สิบสองล้านสามแสนสี่หมื่นห้าพันหกร้อยเจ็ดสิบแปดบาทถ้วน');
    expect(bahtText(0)).toBe('ศูนย์บาทถ้วน');
  });

  it('reads satang', () => {
    expect(bahtText(1480050.5)).toBe('หนึ่งล้านสี่แสนแปดหมื่นห้าสิบบาทห้าสิบสตางค์');
    expect(bahtText(0.25)).toBe('ยี่สิบห้าสตางค์');
    expect(bahtText('802.50')).toBe('แปดร้อยสองบาทห้าสิบสตางค์');
  });
});

describe('buildInvoiceDraft', () => {
  it('65 jobs at the same price become one line, like the accounting office form', () => {
    const jobs = Array.from({ length: 65 }, (_, i) => job((i % 28) + 1, [line()]));
    const d = buildInvoiceDraft({ jobs, creditDays: 7, date: '2026-11-30' });
    expect(d.lines).toEqual([{ no: 1, description: 'ค่าบริการขนส่ง', qty: 65, unitPrice: 23000, vat_rate: 0, wht_rate: 1, amount: 1495000 }]);
    expect(d.totals).toEqual({ excl: 1495000, exempt: 1495000, taxable: 0, vat: 0, incl: 1495000, wht: 14950, net: 1480050 });
    expect(d.date).toBe('2026-11-30');
    expect(d.due).toBe('2026-12-07');
    expect(d.jobCount).toBe(65);
    expect(d.words).toBe('หนึ่งล้านสี่แสนเก้าหมื่นห้าพันบาทถ้วน');
  });

  it('lines keep their unit (ตู้ / BL); the same charge in different units stays on separate lines', () => {
    const d = buildInvoiceDraft({ jobs: [
      job(1, [line({ unit_label: 'ตู้' }), line({ sort: 2, revenue_type: 'ค่า D/O', unit_price: 1500, unit_label: 'BL' })]),
      job(2, [line({ unit_label: 'ตู้' }), line({ sort: 2, revenue_type: 'ค่า D/O', unit_price: 1500, unit_label: 'ตู้' })]),
    ], creditDays: 7, date: '2026-11-30' });
    expect(d.lines.map((l) => [l.description, l.qty, l.unit])).toEqual([['ค่าบริการขนส่ง', 2, 'ตู้'], ['ค่า D/O', 1, 'BL'], ['ค่า D/O', 1, 'ตู้']]);
  });

  it('different price, type or tax rate stay on their own lines, in first-seen order', () => {
    const d = buildInvoiceDraft({
      jobs: [
        job(1, [line(), line({ sort: 2, revenue_type: 'ค่าบริการ', unit_price: 750, vat_rate: 7, wht_rate: 3 })]),
        job(2, [line({ unit: 2 }), line({ sort: 2, revenue_type: 'ค่าบริการ', unit_price: 750, vat_rate: 7, wht_rate: 3 })]),
        job(3, [line({ unit_price: 25000 })]),
      ],
      creditDays: 30, date: '2026-12-01',
    });
    expect(d.lines.map((l) => [l.no, l.description, l.qty, l.unitPrice, l.vat_rate, l.wht_rate, l.amount])).toEqual([
      [1, 'ค่าบริการขนส่ง', 3, 23000, 0, 1, 69000],
      [2, 'ค่าบริการ', 2, 750, 7, 3, 1500],
      [3, 'ค่าบริการขนส่ง', 1, 25000, 0, 1, 25000],
    ]);
    // ยอดรวมต้องเท่ากับที่หน้าอื่นคิด (ปัดทีละบรรทัดของ Job แล้วรวม)
    expect(d.totals).toEqual({ excl: 95500, exempt: 94000, taxable: 1500, vat: 105, incl: 95605, wht: 985, net: 94620 });
    expect(d.due).toBe('2026-12-31');
    expect(d.period).toEqual({ from: '2026-11-01', to: '2026-11-03' });
  });

  it('no jobs or no price lines gives an empty draft', () => {
    const d = buildInvoiceDraft({ jobs: [job(1, [])], creditDays: null, date: '2026-12-01' });
    expect(d.lines).toEqual([]);
    expect(d.totals.net).toBe(0);
    expect(d.due).toBe('2026-12-01');
    expect(d.jobCount).toBe(1);
  });
});

describe('inEffectiveRange', () => {
  const j = { effective_date: '2026-11-15' };
  it('keeps jobs inside the from / to dates (inclusive); an empty side is open', () => {
    expect(inEffectiveRange(j, '2026-11-01', '2026-11-30')).toBe(true);
    expect(inEffectiveRange(j, '2026-11-15', '2026-11-15')).toBe(true);
    expect(inEffectiveRange(j, '2026-11-16', '')).toBe(false);
    expect(inEffectiveRange(j, '', '2026-11-14')).toBe(false);
    expect(inEffectiveRange(j, '', '')).toBe(true);
  });

  it('a job without an Effective date is hidden once a range is set', () => {
    expect(inEffectiveRange({ effective_date: null }, '', '')).toBe(true);
    expect(inEffectiveRange({ effective_date: null }, '2026-11-01', '')).toBe(false);
  });
});

describe('buildInvoiceDraft · VAT / WHT "ไม่มี"', () => {
  it('keeps a "ไม่มี" line apart from a 0% line; both count as no-VAT and no WHT is taken', () => {
    const d = buildInvoiceDraft({ jobs: [job(1, [line({ vat_rate: 0, wht_rate: 0 })]), job(2, [line({ vat_rate: null, wht_rate: null })])], creditDays: 0, date: '2026-12-10' });
    expect(d.lines.map((l) => [l.vat_rate, l.wht_rate, l.qty])).toEqual([[0, 0, 1], [null, null, 1]]);
    expect(d.totals).toMatchObject({ excl: 46000, exempt: 46000, taxable: 0, vat: 0, wht: 0, net: 46000 });
  });
});
