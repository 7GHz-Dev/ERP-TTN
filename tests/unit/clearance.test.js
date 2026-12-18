import { describe, it, expect } from 'vitest';
import { clearanceTotals, rowPayload, defaultReceipt, sortExpenses, newRow, droppedFiles, autoNote, replaceNamed, settlement, idCardName, splitVat, applyPreset, defaultRows, isBlankRow } from '../../public/js/lib/clearance.js';

// ตัวเลขจากชุดเอกสารตัวอย่าง: เบิก 5,000 · ค่าเที่ยว 2,000 · ค่าเข้าท่า 100 · ค่าทางด่วน 420 (เกิน 20) · ค่าคืนตู้เปล่า 959.50
const rows = [
  { gross: '2000', disallowed: '' },
  { gross: '100', disallowed: '0' },
  { gross: '420', disallowed: '20' },
  { gross: '959.50', disallowed: '' },
];

describe('clearanceTotals', () => {
  it('matches the sample clearance: spent 3,479.50, driver returns 1,540.50', () => {
    expect(clearanceTotals(5000, rows)).toEqual({ spent: 3479.5, disallowed: 20, cleared: 3459.5, balance: 1540.5 });
  });

  it('negative balance means the company must top up', () => {
    expect(clearanceTotals(1000, [{ gross: '1200.10' }]).balance).toBe(-200.1);
  });

  it('adds cents exactly', () => {
    expect(clearanceTotals(0.3, [{ gross: '0.1' }, { gross: '0.2' }]).balance).toBe(0);
  });

  it('ignores blank amounts', () => {
    expect(clearanceTotals(500, [{ gross: '' }, {}])).toEqual({ spent: 0, disallowed: 0, cleared: 0, balance: 500 });
  });
});

describe('defaultReceipt', () => {
  it('trip fee uses the substitute-receipt certificate', () => {
    expect(defaultReceipt('ค่าเที่ยว', 0)).toBe('ใบรับรองแทนใบเสร็จ');
  });
  it('VAT means tax invoice', () => {
    expect(defaultReceipt('ค่าคืนตู้เปล่า', 62.77)).toBe('ใบเสร็จ/ใบกำกับภาษี');
  });
  it('otherwise a plain receipt', () => {
    expect(defaultReceipt('ค่าทางด่วน', '')).toBe('ใบเสร็จรับเงิน');
  });
});

describe('rowPayload', () => {
  const base = { item: 'ค่าเข้าท่า', note: ' ท่าเรือแหลมฉบัง ', doc_date: '2026-12-15', gross: '100', vat: '6.54', disallowed: '', receipt_type: 'ใบเสร็จ/ใบกำกับภาษี' };

  it('builds an expense line: before_tax = amount − VAT', () => {
    expect(rowPayload(base, 2)).toEqual({ kind: 'expense', id: undefined, updated_at: undefined, ref: '', item: 'ค่าเข้าท่า',
      note: 'ท่าเรือแหลมฉบัง', doc_date: '2026-12-15', before_tax: 93.46, vat: 6.54, disallowed: 0,
      receipt_type: 'ใบเสร็จ/ใบกำกับภาษี', original: 'waiting' });
  });

  it('keeps id, updated_at and original status of a saved line', () => {
    const p = rowPayload({ ...base, id: 'x', updated_at: 't', original: 'received' }, 1);
    expect([p.id, p.updated_at, p.original]).toEqual(['x', 't', 'received']);
  });

  it('keeps the document Ref. (receipt / tax invoice number), trimmed', () => {
    expect(rowPayload({ ...base, ref: ' 099 / 043 ' }, 1).ref).toBe('099 / 043');
  });

  it('rejects a Ref. longer than 120 characters', () => {
    expect(() => rowPayload({ ...base, ref: 'x'.repeat(121) }, 4)).toThrow('แถว 4: Ref. ยาวเกิน 120 ตัวอักษร');
  });

  it('accepts thousands separators', () => {
    expect(rowPayload({ ...base, gross: '1,540.50', vat: '' }, 1).before_tax).toBe(1540.5);
  });

  it.each([
    [{ item: '' }, 'แถว 3: กรุณาเลือกรายการ'],
    [{ doc_date: '' }, 'แถว 3: กรุณาระบุวันที่เอกสาร'],
    [{ gross: '0' }, 'แถว 3: กรุณากรอกจำนวนเงินมากกว่า 0 บาท'],
    [{ gross: 'abc' }, 'แถว 3: จำนวนเงินไม่ถูกต้อง'],
    [{ vat: '101' }, 'แถว 3: VAT ต้องไม่เกินจำนวนเงิน'],
    [{ disallowed: '100.01' }, 'แถว 3: ส่วนเกินต้องไม่เกินจำนวนเงิน'],
    [{ receipt_type: '' }, 'แถว 3: กรุณาเลือกประเภทเอกสาร'],
  ])('rejects %o', (change, message) => {
    expect(() => rowPayload({ ...base, ...change }, 3)).toThrow(message);
  });
});

describe('sortExpenses', () => {
  it('orders like the clearance sheet: trip fee, port, toll, empty return, then unknown items; ties by date then id', () => {
    const lines = [
      { id: 'd', item: 'ค่าคืนตู้เปล่า', doc_date: '2026-12-17' },
      { id: 'z', item: 'ค่าซ่อมยาง', doc_date: '2026-12-15' },
      { id: 'b', item: 'ค่าทางด่วน', doc_date: '2026-12-17' },
      { id: 'a', item: 'ค่าทางด่วน', doc_date: '2026-12-16' },
      { id: 'c', item: 'ค่าเข้าท่า', doc_date: '2026-12-15' },
      { id: 'e', item: 'ค่าเที่ยว', doc_date: '2026-12-17' },
    ];
    expect(sortExpenses(lines).map((l) => l.id)).toEqual(['e', 'c', 'a', 'b', 'd', 'z']);
  });
});

describe('newRow / droppedFiles (บันทึกหลายแถวใหม่พร้อมกัน)', () => {
  it('a new row has empty file lists and nothing to drop after its first save', () => {
    const row = newRow('2026-12-19');
    expect(row).toMatchObject({ item: '', gross: '', doc_date: '2026-12-19', files: [], pending: [], saved: [], dirty: true });
    row.files.push({ path: 'j/1', name: 'a.jpg' });
    expect(droppedFiles(row)).toEqual([]);
  });

  it('a row without saved files (older state) does not crash', () => {
    expect(droppedFiles({ files: [] })).toEqual([]);
  });

  it('returns saved files the user removed', () => {
    const a = { path: 'j/a', name: 'a' }, b = { path: 'j/b', name: 'b' };
    expect(droppedFiles({ saved: [a, b], files: [b] })).toEqual([a]);
  });
});

describe('autoNote (ไม่มีช่องรายละเอียดแล้ว)', () => {
  it('empty-container return uses this job\'s container number', () => {
    expect(autoNote('ค่าคืนตู้เปล่า', 'FTAU2530653', '')).toBe('FTAU2530653');
  });
  it('switching away from empty return clears the auto container number', () => {
    expect(autoNote('ค่าทางด่วน', 'FTAU2530653', 'FTAU2530653')).toBe('');
  });
  it('keeps a note typed on the clearance page for other items', () => {
    expect(autoNote('ค่าทางด่วน', 'FTAU2530653', 'ค่าทางด่วนเกิน 20')).toBe('ค่าทางด่วนเกิน 20');
  });
});

describe('defaultRows (ใบเคลียร์ใหม่เริ่มด้วย 5 แถวตามชีตตัวอย่าง)', () => {
  const rows = defaultRows('2026-12-17', 249, 'TCNU3672072');
  it('lists the five usual items in sheet order', () => {
    expect(rows.map((r) => r.item)).toEqual(['ค่าเที่ยว', 'ค่าเข้าท่า', 'ค่าทางด่วน', 'ค่าทางด่วน', 'ค่าคืนตู้เปล่า']);
  });
  it('presets VAT 7% and tax invoices where the sheet has VAT', () => {
    expect(rows.map((r) => r.vat_rate)).toEqual(['', '7', '', '', '7']);
    expect(rows.map((r) => r.receipt_type)).toEqual(['ใบรับรองแทนใบเสร็จ', 'ใบเสร็จ/ใบกำกับภาษี', 'ใบเสร็จรับเงิน', 'ใบเสร็จรับเงิน', 'ใบเสร็จ/ใบกำกับภาษี']);
  });
  it('fills Ref. of ค่าเที่ยว with the voucher number and the container for ค่าคืนตู้เปล่า', () => {
    expect(rows[0].ref).toBe('249');
    expect(rows[4].note).toBe('TCNU3672072');
  });
  it('starts untouched: blank amount, no files, not dirty', () => {
    expect(rows.every((r) => r.gross === '' && r.doc_date === '2026-12-17' && !r.dirty && isBlankRow(r))).toBe(true);
  });
});

describe('isBlankRow (แถวที่ยังไม่กรอก ไม่บันทึก / ไม่พิมพ์)', () => {
  it('a row with only an item chosen is blank', () => {
    expect(isBlankRow({ item: 'ค่าทางด่วน', gross: '', files: [], pending: [] })).toBe(true);
  });
  it('an amount, a file or a saved id makes it real', () => {
    expect(isBlankRow({ item: 'ค่าทางด่วน', gross: '140', files: [], pending: [] })).toBe(false);
    expect(isBlankRow({ item: '', gross: '', files: [], pending: [{ name: 'a.jpg' }] })).toBe(false);
    expect(isBlankRow({ id: 'x', gross: '', files: [], pending: [] })).toBe(false);
  });
});

describe('applyPreset (เลือกรายการประจำ = กรอกหัวข้อให้)', () => {
  const row = { item: '', gross: '', vat: '', vat_rate: '', receipt_type: '', ref: 'R1', doc_date: '2026-12-17' };
  it('fills item, net amount, VAT 7% split and receipt type', () => {
    expect(applyPreset(row, { item: 'ค่าเข้าท่า', gross: 100, vat_rate: 7, receipt_type: 'ใบเสร็จ/ใบกำกับภาษี' })).toEqual({
      item: 'ค่าเข้าท่า', gross: '100', vat_rate: '7', vat: '6.54', receipt_type: 'ใบเสร็จ/ใบกำกับภาษี', receiptManual: true });
  });
  it('keeps the typed amount when the preset has none, and uses the default receipt type when blank', () => {
    expect(applyPreset({ ...row, gross: '280' }, { item: 'ค่าทางด่วน', gross: null, vat_rate: 0, receipt_type: '' })).toEqual({
      item: 'ค่าทางด่วน', gross: '280', vat_rate: '', vat: '', receipt_type: 'ใบเสร็จรับเงิน', receiptManual: false });
  });
});

describe('splitVat (กรอกยอดสุทธิ คำนวณ VAT ย้อนกลับ)', () => {
  it('7%: matches the sample sheet', () => {
    expect(splitVat('100', 7)).toEqual({ vat: 6.54, before: 93.46 });
    expect(splitVat('959.50', 7)).toEqual({ vat: 62.77, before: 896.73 });
    expect(splitVat('1,070', 7)).toEqual({ vat: 70, before: 1000 });
  });
  it('no VAT: before = net', () => {
    expect(splitVat('140', 0)).toEqual({ vat: 0, before: 140 });
  });
  it('blank or invalid net gives zeros', () => {
    expect(splitVat('', 7)).toEqual({ vat: 0, before: 0 });
    expect(splitVat('abc', 7)).toEqual({ vat: 0, before: 0 });
  });
});

describe('idCardName (สำเนาบัตรประชาชนใช้ชื่อเดียวกัน ทับไฟล์เดิมในแถวได้)', () => {
  it('keeps the file extension', () => {
    expect(idCardName('IMG_0042.JPG', 'image/jpeg')).toBe('สำเนาบัตรประชาชน.jpg');
    expect(idCardName('scan.pdf', 'application/pdf')).toBe('สำเนาบัตรประชาชน.pdf');
  });
  it('falls back to the file type when the name has no extension', () => {
    expect(idCardName('blob', 'image/png')).toBe('สำเนาบัตรประชาชน.png');
    expect(idCardName('', 'application/pdf')).toBe('สำเนาบัตรประชาชน.pdf');
  });
});

describe('replaceNamed (สร้างใหม่ = ทับใบเดิม)', () => {
  const slip = { path: 'j/1', name: 'slip.jpg' };
  const oldCert = { path: 'j/2', name: 'ใบรับรองแทนใบเสร็จรับเงิน-249.pdf' };
  it('drops earlier files with the same document prefix and appends the new one', () => {
    const next = { path: 'j/3', name: 'ใบรับรองแทนใบเสร็จรับเงิน-249.pdf' };
    expect(replaceNamed([slip, oldCert], 'ใบรับรองแทนใบเสร็จรับเงิน-', next)).toEqual([slip, next]);
  });
  it('keeps everything else when there is nothing to replace', () => {
    const next = { path: 'j/4', name: 'ใบเบิกเงินทดรอง-1.pdf' };
    expect(replaceNamed([slip], 'ใบเบิกเงินทดรอง-', next)).toEqual([slip, next]);
  });
});

describe('settlement (ขั้น 3: คืนเงิน / โอนเพิ่ม ต้องตรงผลต่างใบเคลียร์)', () => {
  const expenses = [{ gross: 2000 }, { gross: 100 }, { gross: 420, disallowed: 20 }, { gross: 959.5 }];
  it('driver returns the clearance difference', () => {
    expect(settlement(5000, expenses, [])).toEqual({ kind: 'return', amount: 1540.5, balance: 1540.5, recorded: 0 });
  });
  it('company tops up when the driver overspent', () => {
    expect(settlement(3000, expenses, [])).toEqual({ kind: 'top_up', amount: 459.5, balance: -459.5, recorded: 0 });
  });
  it('nothing left once a matching return is recorded', () => {
    expect(settlement(5000, expenses, [{ kind: 'return', gross: 1540.5 }])).toEqual({ kind: null, amount: 0, balance: 1540.5, recorded: 1540.5 });
  });
  it('top-ups count against a negative balance', () => {
    expect(settlement(3000, expenses, [{ kind: 'top_up', gross: '400' }])).toEqual({ kind: 'top_up', amount: 59.5, balance: -459.5, recorded: -400 });
  });
  it('exact clearance needs no transfer', () => {
    expect(settlement(3479.5, expenses.map((e) => ({ ...e, disallowed: 0 })), []).kind).toBeNull();
  });
});
