import { describe, it, expect } from 'vitest';
import { orderPages, orderKeys, moveItem, dueText, fileItems } from '../../public/js/lib/clearance.js';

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

describe('dueText', () => {
  it('copies only what the driver returns', () => {
    expect(dueText({ balance: 1540.5 })).toBe('คนขับต้องคืน 1,540.50 บาท');
  });
  it('states a company top-up', () => {
    expect(dueText({ balance: -200 })).toBe('บริษัทต้องโอนเพิ่ม 200.00 บาท');
  });
  it('says when nothing is left to settle', () => {
    expect(dueText({ balance: 0 })).toBe('เคลียร์พอดี ไม่มีเงินคืน');
  });
});

describe('fileItems', () => {
  const scan = { path: 'j/scan', name: 'scan.pdf' };
  it('splits a file into one item per page with a page key', () => {
    expect(fileItems(scan, 3, 'สแกน 1')).toEqual([1, 2, 3].map((n) => ({ key: `f:j/scan#${n}`, kind: 'page', file: scan, page: n, pages: 3, label: 'สแกน 1' })));
  });
  it('keeps a file it could not read as one whole-file item', () => {
    expect(fileItems(scan, 0, 'สแกน 1')).toEqual([{ key: 'f:j/scan#0', kind: 'page', file: scan, page: 0, pages: 0, label: 'สแกน 1' }]);
  });
});
