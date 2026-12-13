import { describe, it, expect } from 'vitest';
import { parseKg, WEIGHT_ERROR } from '../../public/js/lib/weight.js';

describe('parseKg (ช่องน้ำหนักจริง)', () => {
  it('reads numbers typed with thousands separators and spaces', () => {
    expect(parseKg('12,345.5')).toEqual({ ok: true, kg: 12345.5 });
    expect(parseKg(' 8 000 ')).toEqual({ ok: true, kg: 8000 });
    expect(parseKg('99999')).toEqual({ ok: true, kg: 99999 });
  });
  it('an empty box means no weight', () => {
    expect(parseKg('')).toEqual({ ok: true, kg: null });
    expect(parseKg('   ')).toEqual({ ok: true, kg: null });
    expect(parseKg(null)).toEqual({ ok: true, kg: null });
  });
  it('refuses text, zero, negatives and more than 99,999 with the same message as the database', () => {
    expect(WEIGHT_ERROR).toBe('น้ำหนักจริงต้องมากกว่า 0 และไม่เกิน 99,999 กก.');
    for (const t of ['abc', '0', '-5', '100000', '12.3.4', '1e3']) {
      expect(parseKg(t), t).toEqual({ ok: false, error: WEIGHT_ERROR });
    }
  });
});
