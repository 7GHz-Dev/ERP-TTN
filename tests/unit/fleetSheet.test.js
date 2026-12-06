// อ่านชีต Data - รถบริษัท / Data - รถร่วม (ข้อมูลจำลองโครงเดียวกับชีตจริง · ไม่มีข้อมูลบัญชีจริง)
import { describe, it, expect } from 'vitest';
import { parseFleetRows, splitPlate, readFleetBook } from '../../public/js/lib/fleetSheet.js';

const COMPANY = [
  ['จะแยกข้อมูลเป็น 3 ส่วน คือ'],
  ['1) พขร. พร้อม Status ลาออกแล้ว / เป็นพนักงาน'],
  [],
  ['No.', 'สังกัดรถ', 'ชื่อคนขับรถ', 'ทะเบียนรถ', 'โทรศัพท์', 'ประเภทผู้รับเงิน', 'ชื่อบัญชี', 'บัญชีธนาคาร', 'เลขที่บัญชี', '', 'น้ำหนักหัว'],
  ['1', 'รถบริษัทฯ', 'ทดสอบ  หนึ่ง​', '70-0001 ตาก - 70-0002 ตาก', '090-000-0001', 'นิติบุคคล', 'บัญชีปลอม', 'ธนาคารปลอม', '000-0-00000-0'],
  ['2', 'รถบริษัทฯ', 'ทดสอบ สอง', '71-0003 นนทบุรี - 71-0004 นนทบุรี', '', 'นิติบุคคล', 'บัญชีปลอม', 'ธนาคารปลอม', '000-0-00000-0'],
  ['', '', '', '', ''],
];
const PARTNERS = [
  ['No.', 'สังกัดรถ', 'ชื่อคนขับรถ', 'ทะเบียนรถ', 'โทรศัพท์', 'ประเภทผู้รับเงิน', 'ชื่อผู้เสียภาษี', 'ชื่อบัญชี', 'บัญชีธนาคาร', 'เลขที่บัญชี', ''],
  ['1', 'รถร่วม', 'ร่วม หนึ่ง', '74- 9879 สมุทรปราการ - 74-9880 สกลนคร', '092-000-0001', 'บุคคล', 'ผู้เสียภาษี หนึ่ง', 'บัญชี  หนึ่ง', 'กสิกรไทย ', '000-0-00001-0', ''],
  ['2', 'รถร่วม', 'ร่วม สอง ', '70-2129  ร้อยเอ็ด', '092-000-0002', 'นิติบุคคล', 'หจก.ทดสอบ', 'หจก.ทดสอบ', 'กรุงไทย', '000-0-00002-0', 'จ่ายผ่านคนกลาง'],
];

describe('splitPlate', () => {
  it('splits a plate and its province', () => {
    expect(splitPlate('70-6588 ตาก')).toEqual({ plate: '70-6588', province: 'ตาก' });
    expect(splitPlate('70-8404ฉะเชิงเทรา')).toEqual({ plate: '70-8404', province: 'ฉะเชิงเทรา' });
    expect(splitPlate('74- 9879')).toEqual({ plate: '74-9879', province: null });
  });
});

describe('parseFleetRows', () => {
  it('reads company drivers with head - trailer plates, without their bank columns', () => {
    const r = parseFleetRows(COMPANY, PARTNERS);
    expect(r.company).toEqual([
      { name: 'ทดสอบ หนึ่ง', phone: '090-000-0001', head: { plate: '70-0001', province: 'ตาก' }, trailer: { plate: '70-0002', province: 'ตาก' } },
      { name: 'ทดสอบ สอง', phone: null, head: { plate: '71-0003', province: 'นนทบุรี' }, trailer: { plate: '71-0004', province: 'นนทบุรี' } },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/ปลอม|000-0-00000-0/);
    expect(r.problems).toEqual([]);
  });

  it('reads partners with a cleaned plate text, the payee columns and the remark column', () => {
    const r = parseFleetRows(COMPANY, PARTNERS);
    expect(r.partners).toEqual([
      { name: 'ร่วม หนึ่ง', plate_text: '74-9879 สมุทรปราการ - 74-9880 สกลนคร', phone: '092-000-0001', note: null,
        payee: { payee_type: 'บุคคล', tax_name: 'ผู้เสียภาษี หนึ่ง', account_name: 'บัญชี หนึ่ง', bank: 'กสิกรไทย', account_no: '000-0-00001-0' } },
      { name: 'ร่วม สอง', plate_text: '70-2129 ร้อยเอ็ด', phone: '092-000-0002', note: 'จ่ายผ่านคนกลาง',
        payee: { payee_type: 'นิติบุคคล', tax_name: 'หจก.ทดสอบ', account_name: 'หจก.ทดสอบ', bank: 'กรุงไทย', account_no: '000-0-00002-0' } },
    ]);
  });

  it('reports the same head on two company rows and a repeated partner name', () => {
    const company = [...COMPANY, ['3', 'รถบริษัทฯ', 'ทดสอบ สาม', '70-0001 ตาก - 70-0009 ตาก']];
    const partners = [...PARTNERS, ['3', 'รถร่วม', 'ร่วม หนึ่ง', '99-0000', '']];
    const r = parseFleetRows(company, partners);
    expect(r.problems).toEqual([
      'หัวลาก 70-0001 อยู่กับ พขร. 2 คน (ทดสอบ หนึ่ง, ทดสอบ สาม)',
      'รถร่วมชื่อ "ร่วม หนึ่ง" ซ้ำ · ใช้แถวแรก',
    ]);
    expect(r.partners).toHaveLength(2);
  });

  it('a sheet without the header row is an error', () => {
    expect(() => parseFleetRows([['abc']], PARTNERS)).toThrow('ไม่พบหัวตาราง (ชื่อคนขับรถ / ทะเบียนรถ) ในชีต Data - รถบริษัท');
  });
});

describe('readFleetBook', () => {
  it('finds the two sheets by name and says which one is missing', () => {
    const fake = { utils: { sheet_to_json: (ws) => ws.rows } };
    const wb = { SheetNames: ['Data - รถบริษัท', ' Data - รถร่วม '], Sheets: { 'Data - รถบริษัท': { rows: COMPANY }, ' Data - รถร่วม ': { rows: PARTNERS } } };
    expect(readFleetBook(fake, wb).partners).toHaveLength(2);
    expect(() => readFleetBook(fake, { SheetNames: ['Data - รถบริษัท'], Sheets: wb.Sheets })).toThrow('ไม่พบชีต "Data - รถร่วม"');
  });
});
