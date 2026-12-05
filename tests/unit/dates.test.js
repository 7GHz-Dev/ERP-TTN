import { describe, it, expect } from 'vitest';
import { addDays, fmtDate, isoFromThai, todayBkk } from '../../public/js/lib/dates.js';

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
