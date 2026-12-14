import { describe, it, expect } from 'vitest';
import { addDays, fmtDate, isoFromThai, todayBkk, nextWorkDay } from '../../public/js/lib/dates.js';

describe('dates', () => {
  it('addDays crosses month boundaries both ways', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2026-12-01', -2)).toBe('2026-11-29');
  });

  it('fmtDate shows dd/mm/yyyy and empty for null', () => {
    expect(fmtDate('2026-12-01')).toBe('01/12/2026');
    expect(fmtDate(null)).toBe('');
  });

  it('isoFromThai accepts Thai Buddhist year, Christian year and ISO', () => {
    expect(isoFromThai('1/12/2569')).toBe('2026-12-01');
    expect(isoFromThai('01/12/2026')).toBe('2026-12-01');
    expect(isoFromThai('2026-12-01')).toBe('2026-12-01');
    expect(isoFromThai('abc')).toBe(null);
    expect(isoFromThai('31/02/2026')).toBe(null);
  });

  it('todayBkk returns an ISO date', () => {
    expect(todayBkk()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

// หน้า Transport plan เปิดมาที่วันทำงานถัดไป · วันอาทิตย์เป็นวันหยุด (ผู้ใช้กำหนด 14 ธ.ค. 69)
describe('nextWorkDay', () => {
  it('is the next day', () => {
    expect(nextWorkDay('2026-12-14')).toBe('2026-12-15'); // จันทร์ → อังคาร
    expect(nextWorkDay('2026-12-18')).toBe('2026-12-19'); // ศุกร์ → เสาร์
    expect(nextWorkDay('2026-12-31')).toBe('2027-01-01');
  });
  it('skips Sunday', () => {
    expect(nextWorkDay('2026-12-19')).toBe('2026-12-21'); // เสาร์ 19 → จันทร์ 21
  });
});
