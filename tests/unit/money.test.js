import { describe, it, expect } from 'vitest';
import { lineAmounts, sumAmounts, unitPriceFromBasis, fmtMoney } from '../../public/js/lib/money.js';

describe('lineAmounts', () => {
  it('transport line without VAT and WHT 1%', () => {
    expect(lineAmounts({ unit: 1, unit_price: 23000, vat_rate: 0, wht_rate: 1 }))
      .toEqual({ excl: 23000, vat: 0, incl: 23000, wht: 230, net: 22770 });
  });

  it('fractional price rounds each amount to 2 decimals', () => {
    expect(lineAmounts({ unit: 3, unit_price: 333.33, vat_rate: 7, wht_rate: 3 }))
      .toEqual({ excl: 999.99, vat: 70, incl: 1069.99, wht: 30, net: 1039.99 });
  });

  it('service line VAT 7% WHT 3%', () => {
    expect(lineAmounts({ unit: 1, unit_price: 750, vat_rate: 7, wht_rate: 3 }))
      .toEqual({ excl: 750, vat: 52.5, incl: 802.5, wht: 22.5, net: 780 });
  });

  it('accepts strings with thousands separators', () => {
    expect(lineAmounts({ unit: '1', unit_price: '23,000', vat_rate: '0', wht_rate: '1' }).net).toBe(22770);
  });
});

describe('sumAmounts', () => {
  it('sums rounded line amounts', () => {
    expect(sumAmounts([
      { unit: 1, unit_price: 23000, vat_rate: 0, wht_rate: 1 },
      { unit: 1, unit_price: 750, vat_rate: 7, wht_rate: 3 },
    ])).toEqual({ excl: 23750, vat: 52.5, incl: 23802.5, wht: 252.5, net: 23550 });
  });

  it('empty list is all zero', () => {
    expect(sumAmounts([])).toEqual({ excl: 0, vat: 0, incl: 0, wht: 0, net: 0 });
  });
});

describe('unitPriceFromBasis', () => {
  it('reverses net-after-WHT, VAT-inclusive and plain prices', () => {
    expect(unitPriceFromBasis('net', 22770, 0, 1)).toBe(23000);
    expect(unitPriceFromBasis('incl', 802.5, 7, 3)).toBe(750);
    expect(unitPriceFromBasis('net', 780, 7, 3)).toBe(750);
    expect(unitPriceFromBasis('excl', 750, 7, 3)).toBe(750);
  });
});

describe('fmtMoney', () => {
  it('formats with 2 decimals and separators', () => {
    expect(fmtMoney(1039.99)).toBe('1,039.99');
    expect(fmtMoney(23000)).toBe('23,000.00');
  });
});
