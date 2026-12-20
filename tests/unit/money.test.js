import { describe, it, expect } from 'vitest';
import { lineAmounts, sumAmounts, unitPriceFromBasis, fmtMoney, rateOf, rateLabel, rateOptions, VAT_RATES, WHT_RATES } from '../../public/js/lib/money.js';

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

describe('VAT / WHT rates with "ไม่มี"', () => {
  it('"" / null / undefined = ไม่มี (null) · numbers stay numbers', () => {
    expect([rateOf(''), rateOf(null), rateOf(undefined), rateOf('0'), rateOf(7), rateOf('1.00')]).toEqual([null, null, null, 0, 7, 1]);
    expect([rateLabel(null), rateLabel(0), rateLabel('7')]).toEqual(['ไม่มี', '0%', '7%']);
  });
  it('dropdowns offer ไม่มี first and select the saved value', () => {
    expect(VAT_RATES).toEqual([null, 0, 7]);
    expect(WHT_RATES).toEqual([null, 0, 1, 3, 5]);
    expect(rateOptions(VAT_RATES, null)).toBe('<option value="" selected>ไม่มี</option><option value="0">0%</option><option value="7">7%</option>');
    expect(rateOptions(VAT_RATES, '0')).toContain('<option value="0" selected>0%</option>');
  });
  it('ไม่มี is taxed like 0%', () => {
    expect(lineAmounts({ unit: 1, unit_price: 1000, vat_rate: null, wht_rate: '' })).toEqual(lineAmounts({ unit: 1, unit_price: 1000, vat_rate: 0, wht_rate: 0 }));
  });
});

import { moneyInputText } from '../../public/js/lib/money.js';
describe('moneyInputText', () => {
  it('shows thousands separators and 2 decimals', () => {
    expect(moneyInputText('2000')).toBe('2,000.00');
    expect(moneyInputText(1234.5)).toBe('1,234.50');
    expect(moneyInputText('1,234.5')).toBe('1,234.50');
    expect(moneyInputText('0')).toBe('0.00');
    expect(moneyInputText('12.')).toBe('12.00');
  });
  it('keeps blanks blank and leaves invalid text for validation to flag', () => {
    expect(moneyInputText('')).toBe('');
    expect(moneyInputText(null)).toBe('');
    expect(moneyInputText('1.005')).toBe('1.005');
    expect(moneyInputText('abc')).toBe('abc');
  });
});
