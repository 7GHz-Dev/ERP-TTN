// ตัวอ่านใบเสนอราคา TTN (แบบฟอร์มจากระบบออกใบเสนอราคา) · ข้อมูลจำลองโครงเดียวกับไฟล์จริง (ที่อยู่/เลขภาษี/ผู้ขายเป็นค่าปลอม)
import { describe, it, expect } from 'vitest';
import { groupLines, parseQuote, mapQuote } from '../../public/js/lib/quoteParser.js';

// "x:ข้อความ | x:ข้อความ" ต่อบรรทัด → รายการแบบ pdf.js (str + transform[4]=x, transform[5]=y) · \u0003 แทน "า" แบบที่ฟอนต์ในไฟล์จริงให้มา
const items = (rows) => rows.flatMap(([y, s]) => s.split(' | ').map((t) => {
  const i = t.indexOf(':');
  return { str: t.slice(i + 1), transform: [1, 0, 0, 1, Number(t.slice(0, i)), y], width: 5 };
}));

const SAMPLE = [
  [782, '385:ใบ | 402:เสนอ | 435:ร\u0003ค\u0003'],
  [756, '318:เลข | 330:ที่ | 403:QT202612040001'],
  [745, '36:บริษัท | 59:ที | 64:ที | 69:เอ็น | 84:โกลบอล | 150:จำ\u0003กัด | 318:วัน | 327:ที่ | 403:14 | 412:/ | 415:11 | 425:/ | 428:2026'],
  [732, '36:1 | 41:/ | 44:99 | 56:หมู่ | 81:ตำ\u0003บล | 113:ทดสอบ | 318:เครดิต | 403:7 | 410:วัน'],
  [719, '36:เลข | 48:ประจำ\u0003 | 96:ภ\u0003ษี | 112:0000000000001 | 318:ผู้ | 323:ข\u0003ย | 403:Test | 440:Seller'],
  [689, '318:ชื่อ | 327:ง\u0003น | 403:LCH_MSFZ_Import | 472:- | 476:Cons_Used | 519:car'],
  [683, '36:ลูกค้\u0003'],
  [669, '36:บริษัท | 59:โก่ | 67:หล้\u0003 | 81:ชิป | 91:ปิ้ง | 102:จำ\u0003กัด | 123:(สำ\u0003นักง\u0003นใหญ่)'],
  [656, '36:99 | 52:หมู่9 | 70:ตำ\u0003บล | 89:ทดสอบ'],
  [643, '36:เลข | 48:ประจำ\u0003 | 96:ภ\u0003ษี | 112:0000000000002'],
  [616, '50:# | 127:ร\u0003ย | 140:ละเอียด | 248:จำ\u0003นวน | 335:ร\u0003ค\u0003 | 352:ต่อ | 362:หน่วย | 415:ส่วนลด | 473:ภ\u0003ษี | 536:มูลค่\u0003'],
  [598, '50:1 | 73:ค่\u0003 | 82: บริก\u0003ร | 104:ขนส่ง | 264:1 | 278:ตู้ | 345:23,000.00 | 463:ยกเว้น | 516:23,000.00'],
  [570, '421:รวม | 434:เป็น | 447:เงิน | 504:23,000.00 | 543:บ\u0003ท'],
  [545, '381:มูลค่\u0003 | 400:ที่ | 406:ไม่มี | 419:/ | 423:ยกเว้น | 444:ภ\u0003ษี | 504:23,000.00 | 543:บ\u0003ท'],
  [511, '399:ภ\u0003ษี | 413:มูลค่\u0003 | 432:เพิ่ม | 448:7 | 452:% | 524:0.00 | 543:บ\u0003ท'],
  [494, '392:จำ\u0003นวน | 415:เงิน | 426:รวม | 439:ทั้ง | 448:สิ้น | 504:23,000.00 | 543:บ\u0003ท'],
  [458, '390:หัก | 400:ภ\u0003ษี | 417:ณ | 427:ที่ | 432:จ่\u0003ย | 448:1 | 452:% | 515:230.00 | 543:บ\u0003ท'],
  [441, '428:ยอด | 442:ชำ\u0003ระ | 504:22,770.00 | 543:บ\u0003ท'],
  [413, '36:หม\u0003ยเหตุ'],
  [400, '36:ค่\u0003 | 45:บริก\u0003ร | 67:ขนส่ง | 85:เพิ่ม | 98:เติม_ค้\u0003ง | 127:คืน_คืน | 152:ที่2_500บ\u0003ท | 194:ต่อ | 204:คืน'],
  [387, '36:ค่\u0003 | 45:บริก\u0003ร | 67:ขนส่ง | 85:เพิ่ม | 98:เติม_น้ำ\u0003 | 124:หนัก | 139:เกิน_13 | 165:- | 168:16ตัน_500บ\u0003ท'],
  [136, '36:ใน | 45:น\u0003ม | 61:บริษัท | 84:โก่ | 92:หล้\u0003 | 398:ใน | 407:น\u0003ม'],
  [80, '487:14 | 497:/ | 500:11 | 509:/ | 513:2026'],
];

const LOOKUPS = {
  customer: [{ label: 'KOLA SHIPPING', detail: 'บริษัท โก่หล้าชิปปิ้ง จำกัด' }, { label: 'ลูกค้าอื่น', detail: null }],
  place: [{ code: 'LCH', label: 'ท่าเรือแหลมฉบัง' }, { code: 'BKK', label: 'ท่าเรือกรุงเทพ' }, { code: 'MSFZ', label: 'แม่สอดฟรีโซน' }],
  service_type: [{ label: 'Import Cons' }, { label: 'Export Cons' }],
  description: [{ label: 'Used car' }, { label: 'Household goods' }],
  revenue_type: [{ label: 'ค่าขนส่ง' }, { label: 'ค่าขนส่งเพิ่มเติม' }, { label: 'ค่าบริการ' }, { label: 'สำรองจ่ายแทน - Gate fee' }],
};

describe('parseQuote', () => {
  it('reads the header, the item table, WHT, the total and the notes', () => {
    const q = parseQuote(groupLines(items(SAMPLE)));
    expect(q).toMatchObject({
      quote_ref: 'QT202612040001', quote_date: '2026-11-14', credit_days: 7,
      customer_text: 'บริษัทโก่หล้าชิปปิ้งจำกัด', job_name: 'LCH_MSFZ_Import-Cons_Used car',
      origin: 'LCH', destination: 'MSFZ', service_type_text: 'Import-Cons', description_text: 'Used car',
      wht_rate: 1, vat_rate: 7, total_due: 22770,
    });
    expect(q.lines).toEqual([{ text: 'ค่าบริการขนส่ง', qty: 1, unit_name: 'ตู้', unit_price: 23000, vat_rate: 0, amount: 23000 }]);
    expect(q.notes).toBe('ค่าบริการขนส่งเพิ่มเติม_ค้างคืน_คืนที่2_500บาทต่อคืน\nค่าบริการขนส่งเพิ่มเติม_น้ำหนักเกิน_13-16ตัน_500บาท');
  });

  it('reads several items, a VAT 7% item, a wrapped description and a discount', () => {
    const rows = SAMPLE.filter(([y]) => y !== 598).concat([
      [598, '50:1 | 73:ค่\u0003ขนส่ง | 264:1 | 278:ตู้ | 345:23,000.00 | 463:ยกเว้น | 516:23,000.00'],
      [585, '50:2 | 73:ค่\u0003บริก\u0003ร | 104:ยกตู้ | 264:2 | 278:ครั้ง | 345:1,500.00 | 420:100.00 | 470:7% | 516:2,800.00'],
      [578, '73:(ล\u0003นท่\u0003เรือ)'],
    ]);
    const q = parseQuote(groupLines(items(rows)));
    expect(q.lines).toEqual([
      { text: 'ค่าขนส่ง', qty: 1, unit_name: 'ตู้', unit_price: 23000, vat_rate: 0, amount: 23000 },
      { text: 'ค่าบริการยกตู้ (ลานท่าเรือ)', qty: 2, unit_name: 'ครั้ง', unit_price: 1500, vat_rate: 7, amount: 2800 },
    ]);
  });

  it('a file that is not a TTN quotation gives no lines', () => {
    const q = parseQuote(groupLines(items([[700, '36:Hello | 80:world']])));
    expect(q.quote_ref).toBeNull();
    expect(q.lines).toEqual([]);
  });
});

describe('mapQuote', () => {
  it('maps the quotation onto the profile form using the lookups; the computed net matches the file', () => {
    const m = mapQuote(parseQuote(groupLines(items(SAMPLE))), LOOKUPS);
    expect(m.profile).toEqual({
      quote_ref: 'QT202612040001', customer: 'KOLA SHIPPING', origin: 'LCH', destination: 'MSFZ',
      service_type: 'Import Cons', description: 'Used car', credit_days: 7,
      notes: 'ค่าบริการขนส่งเพิ่มเติม_ค้างคืน_คืนที่2_500บาทต่อคืน\nค่าบริการขนส่งเพิ่มเติม_น้ำหนักเกิน_13-16ตัน_500บาท',
    });
    expect(m.lines).toEqual([{ revenue_type: 'ค่าขนส่ง', source_text: 'ค่าบริการขนส่ง', unit: 1, basis: 'excl', amount: 23000, vat_rate: 0, wht_rate: 1 }]);
    expect(m.net).toBe(22770);
    expect(m.netMatches).toBe(true);
    expect(m.warnings).toEqual([]);
  });

  it('warns about values it cannot match instead of guessing', () => {
    const rows = SAMPLE.map(([y, s]) => [y, y === 669 ? '36:บริษัท | 59:ไม่รู้จัก | 102:จำ\u0003กัด' : y === 689 ? '318:ชื่อ | 327:ง\u0003น | 403:LCH_XYZ_Import-Reefer_Fruit' : s]);
    const m = mapQuote(parseQuote(groupLines(items(rows))), LOOKUPS);
    expect(m.profile).toMatchObject({ customer: null, origin: 'LCH', destination: null, service_type: null, description: null });
    expect(m.warnings).toEqual([
      'ไม่พบลูกค้า "บริษัทไม่รู้จักจำกัด" ในรายการ · เพิ่มที่ ตั้งค่า → ลูกค้า หรือเลือกเอง',
      'ไม่พบปลายทาง "XYZ" ในรายการ · เลือกเอง',
      'ไม่พบ Service Type "Import-Reefer" ในรายการ · เลือกเอง',
      'ไม่พบ Description "Fruit" ในรายการ · เลือกเอง',
    ]);
  });

  it('flags a total that does not match the computed net', () => {
    const rows = SAMPLE.map(([y, s]) => [y, y === 441 ? '428:ยอด | 442:ชำ\u0003ระ | 504:22,000.00' : s]);
    const m = mapQuote(parseQuote(groupLines(items(rows))), LOOKUPS);
    expect(m.netMatches).toBe(false);
  });
});
