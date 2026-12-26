import { describe, it, expect } from 'vitest';
import { parseBaht, partnerFreight, freightExtras, netTransfer, advanceOf, bahtText, thaiDate, ADVANCE_DEFAULT, COST_ERROR } from '../../public/js/lib/planCost.js';

// ค่าขนส่งในหน้า Transport plan (ผู้ใช้กำหนด 15 ธ.ค. 69): รถร่วม = ยอดก่อนหัก ณ ที่จ่าย 1% (ไม่มี VAT) · รถบริษัท = เงินทดรองจ่าย 5,000 ไม่มี WHT
describe('parseBaht', () => {
  it('reads amounts with thousands separators and satang; empty clears', () => {
    expect(parseBaht('22,500')).toEqual({ ok: true, amount: 22500 });
    expect(parseBaht(' 500.5 ')).toEqual({ ok: true, amount: 500.5 });
    expect(parseBaht('0')).toEqual({ ok: true, amount: 0 });
    expect(parseBaht('')).toEqual({ ok: true, amount: null });
  });

  it('refuses text, negative and too-large amounts, and more than 2 decimals', () => {
    for (const bad of ['abc', '-1', '10000000', '1.234', '1,2,3x']) expect(parseBaht(bad)).toEqual({ ok: false, error: COST_ERROR });
  });
});

describe('netTransfer (partner truck: before WHT → after WHT 1%, no VAT)', () => {
  it('matches the user example: 22,000 + 500 → 22,275', () => {
    expect(netTransfer(22000, 500)).toBe(22275);
    expect(netTransfer(22500, null)).toBe(22275);
  });

  it('uses the selected rate, including zero, and rounds withholding to satang', () => {
    expect(netTransfer(1234.56, 0, 0)).toBe(1234.56);
    expect(netTransfer(1234.56, 0, 1)).toBe(1222.21);
    expect(netTransfer(1234.56, 0, 3)).toBe(1197.52);
  });

  it('rounds WHT to satang', () => {
    expect(netTransfer(22333, 0)).toBe(22109.67);
  });

  it('is empty until ค่าขนส่ง is typed', () => {
    expect(netTransfer(null, 500)).toBeNull();
    expect(netTransfer(null, null)).toBeNull();
  });
});

describe('partner fare in the single cost column', () => {
  it('preserves old supplements and distinguishes zero from an empty fare', () => {
    expect(partnerFreight({ freight: '22000.10', extra: '500.05' })).toBe(22500.15);
    expect(partnerFreight({ extra: 500 })).toBe(500);
    expect(partnerFreight({ freight: 0 })).toBe(0);
    expect(partnerFreight(null)).toBeNull();
    expect(partnerFreight({ advance: 5000 })).toBeNull();
  });
});

describe('itemised additions of a partner fare', () => {
  it('lists only the items that have an amount, with their Thai names', () => {
    expect(freightExtras({ freight: 22500, extra: 500, overweight: null, overnight: '500.00' })).toEqual([{ key: 'overnight', label: 'ค่าค้างคืน', amount: 500 }]);
    expect(freightExtras({ overweight: 1000, overnight: 500 }).map((e) => e.label)).toEqual(['น้ำหนักเกิน', 'ค่าค้างคืน']);
    expect(freightExtras(null)).toEqual([]);
  });
});

describe('advance for a company truck', () => {
  it('defaults to 5,000 until someone changes it', () => {
    expect(advanceOf(null, '6200.50')).toBe(6200.5);
    expect(advanceOf({ advance: 0 }, 6200)).toBe(0);
    expect(advanceOf(null, 0)).toBe(0);
    expect(ADVANCE_DEFAULT).toBe(5000);
    expect(advanceOf(null)).toBe(5000);
    expect(advanceOf({ advance: null })).toBe(5000);
    expect(advanceOf({ advance: '3000.00' })).toBe(3000);
    expect(advanceOf({ advance: 0 })).toBe(0);
  });
});

describe('text helpers', () => {
  it('baht without .00, with satang when there are some', () => {
    expect(bahtText(22275)).toBe('22,275');
    expect(bahtText(22109.67)).toBe('22,109.67');
    expect(bahtText(500.5)).toBe('500.50');
  });

  it('Thai date dd/mm/yyyy (Buddhist year)', () => {
    expect(thaiDate('2026-12-09')).toBe('09/12/2569');
  });
});
