import { describe, it, expect } from 'vitest';
import { parseKg, docWeight, WEIGHT_ERROR } from '../../public/js/lib/weight.js';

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

// น้ำหนักตามเอกสารในหน้าแพลน: ERP KOLA ส่งน้ำหนักรวมทั้ง BL มาในทุกตู้ → เฉลี่ยด้วยจำนวนตู้ของ BL (ผู้ใช้กำหนด 14 ธ.ค. 69)
describe('docWeight (น้ำหนักตามเอกสาร เฉลี่ยต่อตู้)', () => {
  const kola = (kg) => ({ source: 'KOLA', cargo_weight_kg: kg });
  it('divides the BL weight KOLA repeats on every container by the number of containers', () => {
    const bl = [kola(29820), kola(29820), kola(29820), kola(29820), kola(29820)];
    expect(docWeight(bl[0], bl)).toEqual({ kg: 5964, total: 29820, boxes: 5 });
  });
  it('rounds to 2 decimals', () => {
    const bl = [kola('17570'), kola('17570'), kola('17570')];
    expect(docWeight(bl[0], bl)).toEqual({ kg: 5856.67, total: 17570, boxes: 3 });
  });
  it('one container keeps its weight', () => {
    expect(docWeight(kola(8000), [kola(8000)])).toEqual({ kg: 8000, total: null, boxes: 1 });
  });
  it('leaves weights alone when the containers differ (already per container)', () => {
    const bl = [kola(8000), kola(9000)];
    expect(docWeight(bl[0], bl)).toEqual({ kg: 8000, total: null, boxes: 2 });
  });
  it('never divides jobs Sale opened (weight is typed per container)', () => {
    const own = { source: 'TTN', cargo_weight_kg: 10000 };
    expect(docWeight(own, [own, { ...own }])).toEqual({ kg: 10000, total: null, boxes: 2 });
  });
  it('no weight stays empty', () => {
    expect(docWeight(kola(null), [kola(null), kola(null)])).toEqual({ kg: null, total: null, boxes: 2 });
  });
});
