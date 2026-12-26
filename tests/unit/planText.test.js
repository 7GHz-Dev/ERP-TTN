// ข้อความคัดลอกจากหน้า Transport plan: ส่ง SHIPME (ทั้ง BL) และส่งให้ พขร. รายคน · ทะเบียนหัวลาก - หาง
import { describe, it, expect } from 'vitest';
import { platePartsOf, platesOf, placeName, shipmeText, driverText, disburseText, companyDisburseText, extraDisburseText } from '../../public/js/lib/planText.js';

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

it('separates tractor and trailer without splitting plate numbers', () => {
  expect(platePartsOf(partner())).toEqual(['71-0003 นนทบุรี', '71-0004 นนทบุรี']);
  expect(platePartsOf(partner({ plate_text: '71-0003' }))).toEqual(['71-0003']);
  expect(platePartsOf(company())).toEqual(['70-0001 ตาก', '70-0002 ตาก']);
});

// ข้อความคัดลอกใช้ชื่อสถานที่แทนรหัส (ตั้งค่า → สถานที่) · 22 ธ.ค. 69
const places = { MSFZ: 'แม่สอดฟรีโซน', LCH: 'ท่าเรือแหลมฉบัง', SIAMCSP: 'SIAM COMMERCIAL' };
describe('placeName', () => {
  it('uses the place name for a code, case ignored', () => {
    expect(placeName('MSFZ', places)).toBe('แม่สอดฟรีโซน');
    expect(placeName(' lch ', places)).toBe('ท่าเรือแหลมฉบัง');
  });
  it('replaces a code in brackets and keeps the rest', () => {
    expect(placeName('2853 (SiamCSP)', places)).toBe('2853 SIAM COMMERCIAL');
  });
  it('keeps values that are not a known code', () => {
    expect(placeName('A2', places)).toBe('A2');
    expect(placeName('2853 (OTHER)', places)).toBe('2853 (OTHER)');
    expect(placeName('MSFZ', undefined)).toBe('MSFZ');
    expect(placeName(null, places)).toBe('');
  });
});

it('copies place names instead of codes', () => {
  const ship = shipmeText({ ...group([{ container_no: 'TSTU0000001', driver: null }]), port: '2853 (SiamCSP)' }, { places });
  expect(ship).toContain('PORT : 2853 SIAM COMMERCIAL\nปลายทาง : แม่สอดฟรีโซน');
  const text = driverText({ destination: 'MSFZ', description: 'Used car', pod: '2853 (SiamCSP)' }, partner(), { places });
  expect(text).toContain('ประเภทงาน : แม่สอดฟรีโซน - รถยนต์เก่า');
  expect(text).toContain('ต้นทางปล่อยตู้ : 2853 SIAM COMMERCIAL');
  expect(text).toContain('ปลายทาง : แม่สอดฟรีโซน');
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
  it('copies the full instructions, using the real weight and configured contacts', () => {
    const job = {
      effective_date: '2026-12-17', bl_no: 'AMP0572425', container_no: 'FFAU1136416', destination: 'MSFZ', description: 'Used car',
      job_weights: { kg: 9490 }, pod: 'SIAM COMMERCIAL', origin: 'LCH', shipping_agent: 'KOLA SHIPPING',
      plan_shipping_contacts: { name: 'BEST, aun, FOLK, ทีมท่าเรือ', phone: '000-111-2222' },
    };
    const backup = { backup_name: 'ผู้ติดต่อทดสอบ', backup_phone: '000-333-4444' };
    expect(driverText(job, partner(), { freight: 22500, backup, shippingNames: { BEST: 'เบส', AUN: 'อั๋น', FOLK: 'โฟล๊ค' } })).toBe([
      'วันที่รับงาน 17/12/2026',
      'BL : AMP0572425',
      'เลขตู้ : FFAU1136416',
      'ประเภทงาน : MSFZ - รถยนต์เก่า',
      'น้ำหนักรวมตู้คอนเทนเนอร์ : 9,490',
      'ต้นทางปล่อยตู้ : SIAM COMMERCIAL',
      'ชิปปิ้งต้นทาง : เบส, อั๋น, โฟล๊ค, ทีมท่าเรือ',
      'เบอร์ติดต่อชิปปิ้ง : 000-111-2222',
      'ปลายทาง : MSFZ',
      'ค่าบริการ : 22,500',
      'ชื่อพขร. : TEST รถร่วม สอง',
      'ทะเบียน : 71-0003 นนทบุรี - 71-0004 นนทบุรี',
      'โทรศัพท์ : 082-000-0002',
      'เบอร์สำรองชิปปิ้งต้นทาง : (ผู้ติดต่อทดสอบ) 000-333-4444',
      '***มีปัญหาหน้างานเรื่องเอกสารหรือติดต่อชิปปิ้งไม่ได้สามารถติดต่อออฟฟิศ ชิป มี (ผู้ติดต่อทดสอบ) 000-333-4444 เพื่อความสะดวกและรวดเร็วค่ะ***',
    ].join('\n'));
  });

  it('leaves actual weight blank until entered and falls back to the recorded shipping agent', () => {
    const text = driverText({ cargo_weight_kg: 9000, shipping_agent: 'KOLA SHIPPING' }, partner(), { freight: 0 });
    expect(text).toContain('น้ำหนักรวมตู้คอนเทนเนอร์ : -');
    expect(text).toContain('ชิปปิ้งต้นทาง : KOLA SHIPPING');
    expect(text).toContain('ค่าบริการ : 0');
  });
});

// ข้อความตั้งเบิกค่าลากตู้ของรถร่วม (ตามรูปที่ผู้ใช้ส่งมา 15 ธ.ค. 69) · ยอดโอน = หลังหัก ณ ที่จ่าย 1%
describe('disburseText', () => {
  it('lists each partner container with plates, bank account and the net transfer', () => {
    const payee = { bank: 'TEST ธนาคาร', account_no: '000-0-00000-0', account_name: 'TEST รถร่วม สอง' };
    const rows = [
      { bl: 'TESTBL-1(AMP0000001)', container_no: 'TSTU0000001', driver: partner(), payee, net: 22275 },
      { bl: 'TESTBL-2', container_no: 'TSTU0000002', driver: partner({ plate_text: null }), payee: null, net: 22109.67 },
    ];
    expect(disburseText('2026-12-09', rows)).toBe([
      'เบิกชำระค่าบริการลากตู้ วันที่ 09/12/2569', 'ดังนี้',
      '1.', 'BL : TESTBL-1(AMP0000001)', 'เลขตู้ : TSTU0000001', 'ชื่อพขร : TEST รถร่วม สอง', 'ทะเบียน : 71-0003 นนทบุรี - 71-0004 นนทบุรี',
      'บัญชีธนาคาร : TEST ธนาคาร', 'เลขบัญชี : 000-0-00000-0', 'ชื่อบัญชี : TEST รถร่วม สอง', 'ยอดโอน : 22,275 บาท',
      '',
      '2.', 'BL : TESTBL-2', 'เลขตู้ : TSTU0000002', 'ชื่อพขร : TEST รถร่วม สอง', 'ทะเบียน : -',
      'บัญชีธนาคาร : -', 'เลขบัญชี : -', 'ชื่อบัญชี : -', 'ยอดโอน : 22,109.67 บาท',
    ].join('\n'));
  });
});

it('copies the full company fare per container with the assigned driver', () => {
  const message = companyDisburseText('2026-12-16', [
    { bl: 'BL001', container_no: 'TEST001', driver: company(), amount: 5000 },
    { bl: 'BL002', container_no: 'TEST002', driver: company(), amount: 6200.5 },
  ]);
  expect(message).toContain('เบิกเงินทดรองจ่ายรถบริษัท วันที่ 16/12/2569');
  expect(message).toContain('เงินทดรองจ่าย : 5,000 บาท\n\n2.\nBL : BL002');
  expect(message).toContain('เลขตู้ : TEST002');
  expect(message).toContain('เงินทดรองจ่าย : 6,200.50 บาท');
  expect(message).not.toContain('เลขบัญชี');
});

it('includes the company net disbursement without legacy account details', () => {
  const payee = { bank: 'Bank', account_no: '00123', account_name: 'Beneficiary', tax_name: 'Taxpayer' };
  const text = companyDisburseText('2026-12-16', [{ amount: 5000, rate: 3, net: 4850, payee }]);
  expect(text).not.toMatch(/บัญชีธนาคาร|เลขบัญชี|ชื่อบัญชี/);
  expect(text).toContain('ยอดโอน : 4,850 บาท');
  expect(text).not.toContain('Taxpayer');
});

describe('extraDisburseText (ตั้งเบิกรอบ 2 ขึ้นไป · รถร่วม · ผู้ใช้กำหนด 26 ธ.ค. 69)', () => {
  const row = {
    no: 2, requested_on: '2026-12-26', date: '2026-12-25', bl: 'TESTBL-1', container_no: 'TSTU0000001', driver: partner(), item: 'ค่าคืนตู้',
    payee: { bank: 'TEST ธนาคาร', account_no: '000-0-00000-0', account_name: 'TEST รถร่วม สอง' }, net: 1485,
  };
  it('names the round, the pick-up date and what the money is for', () => {
    expect(extraDisburseText(row)).toBe([
      'เบิกชำระค่าบริการลากตู้เพิ่มเติม รอบที่ 2 วันที่ 26/12/2569', 'ดังนี้',
      'BL : TESTBL-1', 'เลขตู้ : TSTU0000001', 'วันที่รับตู้ : 25/12/2569', 'ชื่อพขร : TEST รถร่วม สอง', 'ทะเบียน : 71-0003 นนทบุรี - 71-0004 นนทบุรี',
      'รายการ : ค่าคืนตู้', 'บัญชีธนาคาร : TEST ธนาคาร', 'เลขบัญชี : 000-0-00000-0', 'ชื่อบัญชี : TEST รถร่วม สอง', 'ยอดโอน : 1,485 บาท',
    ].join('\n'));
  });
  it('shows - for what is not recorded', () => {
    const text = extraDisburseText({ ...row, bl: null, driver: { name: 'TEST', plate_text: null } });
    expect(text).toContain('BL : -');
    expect(text).toContain('ทะเบียน : -');
  });
});
