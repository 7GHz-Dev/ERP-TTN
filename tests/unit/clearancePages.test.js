import { describe, it, expect } from 'vitest';
import { orderPages, orderKeys, moveItem, sumText } from '../../public/js/lib/clearance.js';

const items = [{ key: 'voucher' }, { key: 'clearance' }, { key: 'cert' }, { key: 'ev:j/1' }, { key: 'ev:j/2' }];
const keys = (list) => list.map((v) => (v.on ? '' : '!') + v.key);

describe('orderPages', () => {
  it('uses the default order with every page included when nothing is saved', () => {
    expect(keys(orderPages(items, []))).toEqual(['voucher', 'clearance', 'cert', 'ev:j/1', 'ev:j/2']);
  });
  it('follows the saved order, keeps excluded pages off, and appends new files at the end', () => {
    const list = orderPages([...items, { key: 'ev:j/3' }], ['ev:j/2', '!cert', 'voucher', 'clearance', 'ev:j/1']);
    expect(keys(list)).toEqual(['ev:j/2', '!cert', 'voucher', 'clearance', 'ev:j/1', 'ev:j/3']);
  });
  it('drops saved keys whose file no longer exists', () => {
    expect(keys(orderPages(items.slice(0, 3), ['ev:j/9', 'clearance', 'voucher']))).toEqual(['clearance', 'voucher', 'cert']);
  });
  it('round-trips through orderKeys', () => {
    const saved = ['cert', '!voucher', 'clearance', 'ev:j/2', 'ev:j/1'];
    expect(orderKeys(orderPages(items, saved))).toEqual(saved);
  });
});

describe('moveItem', () => {
  it('moves an entry to a new index without mutating the input', () => {
    const list = ['a', 'b', 'c', 'd'];
    expect(moveItem(list, 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(list, 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(list).toEqual(['a', 'b', 'c', 'd']);
  });
  it('ignores moves past either end', () => {
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 1, 2)).toEqual(['a', 'b']);
  });
});

describe('sumText', () => {
  it('states what the driver returns', () => {
    expect(sumText({ number: 249, container: 'TEST1234567', gross: 5000, totals: { spent: 3479.5, disallowed: 20, balance: 1540.5 } }))
      .toBe('ใบเคลียร์เลขที่ 249 · ตู้ TEST1234567 · เงินทดรอง 5,000.00 − ค่าใช้จ่าย 3,479.50 + ส่วนเกินไม่อนุมัติ 20.00 = คนขับต้องคืน 1,540.50 บาท');
  });
  it('states a company top-up without an excess part', () => {
    expect(sumText({ number: 7, container: '', gross: 1000, totals: { spent: 1200, disallowed: 0, balance: -200 } }))
      .toBe('ใบเคลียร์เลขที่ 7 · เงินทดรอง 1,000.00 − ค่าใช้จ่าย 1,200.00 = บริษัทต้องโอนเพิ่ม 200.00 บาท');
  });
});
