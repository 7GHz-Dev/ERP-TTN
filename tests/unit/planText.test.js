// ข้อความคัดลอกจากหน้า Transport plan: ส่ง SHIPME (ทั้ง BL) และส่งให้ พขร. รายคน · ทะเบียนหัวลาก - หาง
import { describe, it, expect } from 'vitest';
import { platesOf, shipmeText, driverText } from '../../public/js/lib/planText.js';

const company = (over = {}) => ({
  kind: 'company', name: 'TEST พขร หนึ่ง', phone: '081-000-0001',
  heads: { plate: '70-0001', province: 'ตาก', trailers: { plate: '70-0002', province: 'ตาก' } }, ...over,
});
const partner = (over = {}) => ({ kind: 'partner', name: 'TEST รถร่วม สอง', phone: '082-000-0002', plate_text: '71-0003 นนทบุรี - 71-0004 นนทบุรี', heads: null, ...over });
const group = (rows) => ({ bl: 'TESTBL0001', port: 'SIAM COMMERCIAL', destination: 'MSFZ', rows });

describe('platesOf', () => {
  it('company truck: head plate + province - trailer plate + province', () => {
    expect(platesOf(company())).toBe('70-0001 ตาก - 70-0002 ตาก');
    expect(platesOf(company({ heads: { plate: '73-0545', province: 'สระบุรี', trailers: { plate: '71-7558', province: 'ชลบุรี' } } }))).toBe('73-0545 สระบุรี - 71-7558 ชลบุรี');
  });

  it('leaves out what is not recorded', () => {
    expect(platesOf(company({ heads: { plate: '73-3947', province: 'สมุทรปราการ', trailers: { plate: '73-3948', province: null } } }))).toBe('73-3947 สมุทรปราการ - 73-3948');
    expect(platesOf(company({ heads: { plate: '70-0001', province: 'ตาก', trailers: null } }))).toBe('70-0001 ตาก');
    expect(platesOf(company({ heads: null }))).toBe('');
  });

  it('accepts the trailer as a one-item list', () => {
    expect(platesOf(company({ heads: { plate: '70-0001', province: 'ตาก', trailers: [{ plate: '70-0002', province: 'ตาก' }] } }))).toBe('70-0001 ตาก - 70-0002 ตาก');
    expect(platesOf(company({ heads: { plate: '70-0001', province: 'ตาก', trailers: [] } }))).toBe('70-0001 ตาก');
  });

  it('partner truck uses the plate text as typed', () => {
    expect(platesOf(partner())).toBe('71-0003 นนทบุรี - 71-0004 นนทบุรี');
    expect(platesOf(partner({ plate_text: null }))).toBe('');
  });

  it('no driver', () => {
    expect(platesOf(null)).toBe('');
  });
});

describe('shipmeText', () => {
  it('lists every container of the BL, numbered', () => {
    const text = shipmeText(group([
      { container_no: 'TSTU0000001', driver: company() },
      { container_no: 'TSTU0000002', driver: partner() },
    ]));
    expect(text).toBe([
      'ชุด 2 ตู้',
      'BL : TESTBL0001',
      'PORT : SIAM COMMERCIAL',
      'ปลายทาง : MSFZ',
      '',
      '1.',
      'เลขตู้ : TSTU0000001',
      'ชื่อ พขร : TEST พขร หนึ่ง',
      'ทะเบียน : 70-0001 ตาก - 70-0002 ตาก',
      'โทรศัพท์ : 081-000-0001',
      '',
      '2.',
      'เลขตู้ : TSTU0000002',
      'ชื่อ พขร : TEST รถร่วม สอง',
      'ทะเบียน : 71-0003 นนทบุรี - 71-0004 นนทบุรี',
      'โทรศัพท์ : 082-000-0002',
    ].join('\n'));
  });

  it('a container without a driver, and missing BL / port / destination, show "-"', () => {
    const text = shipmeText({ bl: null, port: '', destination: undefined, rows: [{ container_no: 'TSTU0000001', driver: null }] });
    expect(text).toBe([
      'ชุด 1 ตู้', 'BL : -', 'PORT : -', 'ปลายทาง : -', '',
      '1.', 'เลขตู้ : TSTU0000001', 'ชื่อ พขร : -', 'ทะเบียน : -', 'โทรศัพท์ : -',
    ].join('\n'));
  });

  it('trims stray spaces in names, plates and phones', () => {
    const text = shipmeText(group([{ container_no: ' TSTU0000001 ', driver: company({ name: ' TEST พขร หนึ่ง ', phone: ' 081-000-0001 ' }) }]));
    expect(text).toContain('เลขตู้ : TSTU0000001\nชื่อ พขร : TEST พขร หนึ่ง\n');
    expect(text.endsWith('โทรศัพท์ : 081-000-0001')).toBe(true);
  });
});

describe('driverText', () => {
  it('the same BL heading, then only that driver\'s container without a number', () => {
    const rows = [
      { container_no: 'TSTU0000001', driver: company() },
      { container_no: 'TSTU0000002', driver: partner() },
    ];
    expect(driverText(group(rows), rows[1])).toBe([
      'ชุด 2 ตู้',
      'BL : TESTBL0001',
      'PORT : SIAM COMMERCIAL',
      'ปลายทาง : MSFZ',
      '',
      'เลขตู้ : TSTU0000002',
      'ชื่อ พขร : TEST รถร่วม สอง',
      'ทะเบียน : 71-0003 นนทบุรี - 71-0004 นนทบุรี',
      'โทรศัพท์ : 082-000-0002',
    ].join('\n'));
  });
});
