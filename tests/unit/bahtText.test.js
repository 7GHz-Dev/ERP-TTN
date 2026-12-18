import { describe, it, expect } from 'vitest';
import { bahtText } from '../../public/js/lib/bahtText.js';
import { certDefaults, COMPANY } from '../../public/js/lib/clearance.js';

describe('bahtText (จำนวนเงินตัวอักษร)', () => {
  it.each([
    [2000, 'สองพันบาทถ้วน'],
    [1540.5, 'หนึ่งพันห้าร้อยสี่สิบบาทห้าสิบสตางค์'],
    [3479.5, 'สามพันสี่ร้อยเจ็ดสิบเก้าบาทห้าสิบสตางค์'],
    [1, 'หนึ่งบาทถ้วน'],
    [11, 'สิบเอ็ดบาทถ้วน'],
    [21, 'ยี่สิบเอ็ดบาทถ้วน'],
    [101, 'หนึ่งร้อยเอ็ดบาทถ้วน'],
    [100, 'หนึ่งร้อยบาทถ้วน'],
    [267.5, 'สองร้อยหกสิบเจ็ดบาทห้าสิบสตางค์'],
    [0.25, 'ยี่สิบห้าสตางค์'],
    [0.01, 'หนึ่งสตางค์'],
    [1000000, 'หนึ่งล้านบาทถ้วน'],
    [21000000, 'ยี่สิบเอ็ดล้านบาทถ้วน'],
    [1000001, 'หนึ่งล้านหนึ่งบาทถ้วน'],
    [2500011.11, 'สองล้านห้าแสนสิบเอ็ดบาทสิบเอ็ดสตางค์'],
    ['5,000.00', 'ห้าพันบาทถ้วน'],
    [0, 'ศูนย์บาทถ้วน'],
  ])('%s → %s', (n, words) => {
    expect(bahtText(n)).toBe(words);
  });

  it('rounds to satang', () => {
    expect(bahtText(10.005)).toBe('สิบบาทหนึ่งสตางค์');
  });

  it('blank or invalid gives empty text', () => {
    expect(bahtText('')).toBe('');
    expect(bahtText('abc')).toBe('');
  });
});

describe('certDefaults (ใบรับรองแทนใบเสร็จรับเงิน กรอกให้อัตโนมัติ)', () => {
  const row = { number: 249, issue_date: '2026-12-15', driver_name: 'คนขับ ทดสอบ', plates: '70-0000 ตาก - 70-0001 ตาก' };

  it('company, plates, position, words; dates = voucher date + 2 days', () => {
    expect(certDefaults(row, { item: 'ค่าเที่ยว', gross: '2000' })).toEqual({
      company: COMPANY.name, address: COMPANY.address, tax: COMPANY.tax,
      no: '249', date: '2026-12-17', payee: 'คนขับ ทดสอบ', identity: '', item: 'ค่าเที่ยว', value: '2000',
      words: 'สองพันบาทถ้วน', plates: '70-0000 ตาก - 70-0001 ตาก', position: 'พนักงานขับรถ',
      start: '2026-12-17', end: '2026-12-17',
    });
  });

  it('fills the national ID kept in driver data', () => {
    expect(certDefaults({ ...row, national_id: '1234567890123' }, { item: 'ค่าเที่ยว', gross: 2000 }).identity).toBe('1234567890123');
  });

  it('company details', () => {
    expect(COMPANY).toEqual({
      name: 'บริษัท ทีทีเอ็น โกลบอล โลจิสติกส์ จำกัด (สำนักงานใหญ่)',
      address: 'เลขที่ 1/88 หมู่ที่ 8 ตำบลบางตลาด อำเภอปากเกร็ด จังหวัดนนทบุรี 11120',
      tax: '0125569021034',
    });
  });
});
