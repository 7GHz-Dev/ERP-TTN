import { describe, it, expect } from 'vitest';
import { payLines, payDetail, jobDetail } from '../../public/js/lib/allJobs.js';

// ตามรูปที่ผู้ใช้ส่ง 26 ธ.ค. 69: ครั้งที่ 1 = ค่าขนส่ง 23,000 (22,500 + ค่าค้างคืน 500) · ยอดชำระ 22,770
const round = (over) => ({ id: 'r', no: 2, item: 'น้ำหนักเกิน', amount: 500, rate: 1, net: 495, driver_name: 'ก', requested_on: '2026-12-26', by_name: 'ข', cancelled_at: null, ...over });
const x = {
  state: 'confirmed', driver: { kind: 'partner', name: 'ก' }, eta: '2026-12-20', source: 'KOLA', cargo_weight_kg: 14595, bl_weights: [14595, 14595], actual_kg: 11090,
  shipping_line: 'MAERSK', origin: 'LCH', pod: 'A0',
  first: { amount: 23000, rate: 1, net: 22770, freight: 22500, overweight: null, overnight: 500 },
  rounds: [round(), round({ no: 3, item: 'Cleaning repair', amount: 1070, rate: 0, net: 1070 })],
};

describe('all jobs table', () => {
  it('one line per claim: before WHT and paid', () => {
    expect(payLines(x).map((l) => [l.no, l.label, l.amount, l.net])).toEqual([
      [1, 'ค่าขนส่ง', 23000, 22770], [2, 'น้ำหนักเกิน', 500, 495], [3, 'Cleaning repair', 1070, 1070]]);
  });

  it('claim 1 with additions splits on hover; without additions there is no box', () => {
    expect(payDetail(x, payLines(x)[0])).toEqual([['ค่าขนส่ง', '22,500'], ['ค่าค้างคืน', '500']]);
    const plain = { ...x, first: { ...x.first, amount: 22500, overnight: null } };
    expect(payDetail(plain, payLines(plain)[0])).toEqual([]);
  });

  it('later claims say when and who, the old driver if changed, and who cancelled', () => {
    const y = { ...x, rounds: [round({ driver_name: 'คนเดิม', cancelled_at: '2026-12-26T18:00:00Z', cancelled_by: 'ค' })] };
    const line = payLines(y)[1];
    expect(line.void).toBe(true);
    expect(payDetail(y, line)).toEqual([['น้ำหนักเกิน', '500'], ['หัก ณ ที่จ่าย', '1%'], ['ตั้งเบิก', '26/12/2026 · ข'], ['คนขับตอนตั้งเบิก', 'คนเดิม'], ['ยกเลิก', '27/12/2026 · ค']]);
  });

  it('a company truck shows เงินทดรองจ่าย even if an old partner fare is still stored', () => {
    expect(payLines({ ...x, driver: { kind: 'company' }, first: { ...x.first, amount: 5000, net: 5000 }, rounds: [] }))
      .toEqual([{ no: 1, label: 'เงินทดรองจ่าย', amount: 5000, net: 5000, parts: [] }]);
  });

  it('a partner container without a fare keeps an empty claim 1; a reopened plan has none', () => {
    expect(payLines({ ...x, first: null, rounds: [] })).toEqual([{ no: 1, label: '', amount: null, net: null, parts: [] }]);
    expect(payLines({ ...x, first: null, state: 'reopened' }).map((l) => l.no)).toEqual([2, 3]);
  });

  it('the container box shows the document weight per container, like the Transport plan', () => {
    expect(jobDetail(x)).toEqual([['ETA', '20/12/2026'], ['น้ำหนักตามเอกสาร', '7,297.50 KG (เฉลี่ยจาก 2 ตู้)'], ['น้ำหนักจริง', '11,090 KG'],
      ['สายเรือ', 'MAERSK'], ['ต้นทาง', 'LCH'], ['เลขท่าเรือ', 'A0']]);
    expect(jobDetail({ cargo_weight_kg: null, bl_weights: null }).map((r) => r[1])).toEqual(['–', '–', '–', '–', '–', '–']);
  });
});
