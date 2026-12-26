import { describe, it, expect } from 'vitest';
import { addDays, fmtDate, isoFromThai, todayBkk, nextWorkDay, isHoliday, holidayRanges } from '../../public/js/lib/dates.js';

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
  it('skips the holidays the company set, and stops at a Sunday opened for work', () => {
    const newYear = new Map(['2026-12-31', '2027-01-01', '2027-01-02'].map((day) => [day, { day, off: true, name: 'ปีใหม่' }]));
    expect(nextWorkDay('2026-12-30', newYear)).toBe('2027-01-04'); // 31 ธ.ค. – 2 ม.ค. หยุด · 3 ม.ค. อาทิตย์
    newYear.set('2027-01-03', { day: '2027-01-03', off: false, name: null });
    expect(nextWorkDay('2026-12-30', newYear)).toBe('2027-01-03');
  });
});

// วันหยุดที่ตั้งเองที่ จัดการ พขร. (ผู้ใช้กำหนด 26 ธ.ค. 69) · กติกาเดียวกับ public.is_holiday
describe('company holidays', () => {
  it('Sunday unless opened for work; other days only when set', () => {
    const set = new Map([['2026-12-20', { off: false }], ['2026-12-25', { off: true }]]);
    expect(isHoliday('2026-12-27')).toBe(true);
    expect(isHoliday('2026-12-25')).toBe(false);
    expect(isHoliday('2026-12-20', set)).toBe(false);
    expect(isHoliday('2026-12-25', set)).toBe(true);
  });
  it('joins days in a row with the same name into one range, oldest first', () => {
    const row = (day, name, off = true) => ({ day, name, off });
    expect(holidayRanges([row('2027-01-02', 'ปีใหม่'), row('2026-12-31', 'ปีใหม่'), row('2027-01-01', 'ปีใหม่'), row('2027-01-03', null, false),
      row('2027-04-13', 'สงกรานต์'), row('2027-04-14', 'วันครอบครัว'), row('2027-04-16', 'วันครอบครัว')])).toEqual([
      { from: '2026-12-31', to: '2027-01-02', name: 'ปีใหม่', off: true },
      { from: '2027-01-03', to: '2027-01-03', name: null, off: false },
      { from: '2027-04-13', to: '2027-04-13', name: 'สงกรานต์', off: true },
      { from: '2027-04-14', to: '2027-04-14', name: 'วันครอบครัว', off: true },
      { from: '2027-04-16', to: '2027-04-16', name: 'วันครอบครัว', off: true },
    ]);
    expect(holidayRanges([])).toEqual([]);
  });
});
