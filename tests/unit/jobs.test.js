import { describe, it, expect } from 'vitest';
import { missingFields, parsePastedContainers, boxesFromRows, carryText, carriedOut, STATUS_LABEL, REQUEST_LABEL, requestLabel, inDraftStage, inJobsTab, groupSummary } from '../../public/js/lib/jobs.js';

const full = {
  kind: 'TR', customer: 'KOLA SHIPPING', service_type: 'Import Cons', description: 'Used car', bl_no: 'OOLU2300001100',
  effective_date: '2026-12-01', origin: 'LCH', destination: 'MSFZ', container_no: 'ABCU1000011',
};

describe('missingFields', () => {
  it('complete TR job has nothing missing', () => {
    expect(missingFields(full)).toEqual([]);
  });

  it('SV job does not need a container number', () => {
    expect(missingFields({ ...full, kind: 'SV', container_no: '' })).toEqual([]);
  });

  it('lists Thai labels of empty required fields', () => {
    expect(missingFields({ ...full, description: '', container_no: '  ' })).toEqual(['Description', 'เลขตู้']);
  });
});

describe('parsePastedContainers', () => {
  it('reads one container per line with optional weight', () => {
    expect(parsePastedContainers('ABCU1000048  27,040\n\nABCU1000053\t27040\nWHSU3000018')).toEqual([
      { container_no: 'ABCU1000048', cargo_weight_kg: 27040 },
      { container_no: 'ABCU1000053', cargo_weight_kg: 27040 },
      { container_no: 'WHSU3000018', cargo_weight_kg: null },
    ]);
  });
});

describe('boxesFromRows', () => {
  it('reads Container No. and Cargo Weight (KG) from their own fields and skips empty rows', () => {
    expect(boxesFromRows([
      { container_no: ' abcu1000048 ', cargo_weight_kg: '27,040' },
      { container_no: '', cargo_weight_kg: ' ' },
      { container_no: 'WHSU3000018', cargo_weight_kg: '' },
      { container_no: 'WHSU3000019', cargo_weight_kg: '12500.5' },
    ])).toEqual([
      { container_no: 'ABCU1000048', cargo_weight_kg: 27040 },
      { container_no: 'WHSU3000018', cargo_weight_kg: null },
      { container_no: 'WHSU3000019', cargo_weight_kg: 12500.5 },
    ]);
  });

  it('keeps a weight entered before the container number is known', () => {
    expect(boxesFromRows([{ container_no: '', cargo_weight_kg: '9000' }])).toEqual([{ container_no: '', cargo_weight_kg: 9000 }]);
  });

  it('a weight that is not a number is an error naming the row', () => {
    expect(() => boxesFromRows([{ container_no: 'ABCU1000048', cargo_weight_kg: '1' }, { container_no: 'ABCU1000053', cargo_weight_kg: '27 ตัน' }]))
      .toThrow('Cargo Weight (KG) ของตู้แถวที่ 2 ต้องเป็นตัวเลข');
    expect(() => boxesFromRows([{ container_no: 'ABCU1000048', cargo_weight_kg: '-5' }])).toThrow('Cargo Weight (KG) ของตู้แถวที่ 1 ต้องเป็นตัวเลข');
  });
});

describe('labels', () => {
  it('has Thai status labels', () => {
    expect(STATUS_LABEL.wait_info).toBe('รอข้อมูล');
    expect(REQUEST_LABEL.requested).toBe('รอบัญชีตรวจ');
    expect(requestLabel({ status: 'merged', merged_into_no: 'BL202611300003' })).toBe('ถูกรวมเข้า BL202611300003');
  });
});

describe('inDraftStage', () => {
  it('a job reaches the draft-invoice tab only after Sale sends it from tab 1', () => {
    expect(inDraftStage({ ...full, status: 'draft' })).toBe(false);
    expect(inDraftStage({ ...full, status: 'draft', to_draft_at: '2026-12-08T03:00:00Z' })).toBe(true);
  });
  it('Used car from KOLA skips straight to the draft-invoice tab; other KOLA products do not', () => {
    expect(inDraftStage({ ...full, source: 'KOLA' })).toBe(true);
    expect(inDraftStage({ ...full, source: 'KOLA', description: 'Household goods' })).toBe(false);
  });
});

describe('inJobsTab', () => {
  it('tab 1 keeps only jobs still to be worked on there', () => {
    expect(inJobsTab({ ...full, status: 'wait_info' })).toBe(true);
    expect(inJobsTab({ ...full, status: 'draft' })).toBe(true);                                          // ข้อมูลครบ ยังไม่ได้ส่งไปแท็บ 2
    expect(inJobsTab({ ...full, status: 'draft', to_draft_at: '2026-12-08T03:00:00Z' })).toBe(false);    // ส่งไปแท็บ 2 แล้ว
    expect(inJobsTab({ ...full, status: 'draft', source: 'KOLA' })).toBe(false);                         // Used car จาก KOLA ลัดไปแท็บ 2
    expect(inJobsTab({ ...full, status: 'wait_info', source: 'KOLA', destination: '' })).toBe(true);     // จาก KOLA แต่ข้อมูลยังไม่ครบ
    for (const status of ['checked', 'sent', 'cancelled']) expect(inJobsTab({ ...full, status })).toBe(false);
  });
});

describe('groupSummary', () => {
  const box = (over) => ({ ...full, status: 'draft', pic: 'PIC A', eta: '2026-12-06', ...over });
  it('lists shipper and PIC once, and splits Draft jobs into sent / not yet sent to the draft tab', () => {
    const s = groupSummary([
      box({ source_data: { shipper: 'SHIPPER ONE' } }),
      box({ source_data: { shipper: 'SHIPPER ONE' }, pic: 'PIC B', to_draft_at: '2026-12-08T03:00:00Z' }),
      box({ status: 'wait_info', description: '', pic: ' ' }),
    ]);
    expect(s.shippers).toEqual(['SHIPPER ONE']);
    expect(s.services).toEqual(['Import Cons']);
    expect(s.pics).toEqual(['PIC A', 'PIC B']);
    expect(s.counts).toEqual({ draft: 2, wait_info: 1 });
    expect(s.toSend).toHaveLength(1);
    expect(s.inDraft).toBe(1);
    expect(s.etas).toEqual(['2026-12-06']);
    expect(s.routes).toEqual(['LCH → MSFZ']);
    expect(s.open).toBe(true);
  });
  it('a group whose jobs are all sent or cancelled starts collapsed and has nothing to send', () => {
    const s = groupSummary([box({ status: 'sent' }), box({ status: 'cancelled' })]);
    expect(s.open).toBe(false);
    expect(s.toSend).toEqual([]);
    expect(s.inDraft).toBe(0);
  });
  it('falls back to the customer name KOLA sent when there is no shipper field', () => {
    expect(groupSummary([box({ source_data: { customer_raw: 'RAW CO.' } })]).shippers).toEqual(['RAW CO.']);
  });
});

describe('carriedOut — แถวทึบของวันเดิมใน Transport plan', () => {
  const job = (id, bl, effective_date, log) => ({ id, bl_no: bl, customer: 'ABC', effective_date, kola_carry: { count: log.length, log } });
  const hop = (from, to, reason = 'ตรวจปล่อยไม่สำเร็จ') => ({ from, to, reason });
  it('groups the boxes that left this day by BL, with the next haul date and reason', () => {
    const list = [job(1, 'BL1', '2026-12-24', [hop('2026-12-23', '2026-12-24')]), job(2, 'BL1', '2026-12-24', [hop('2026-12-23', '2026-12-24')])];
    expect(carriedOut(list, '2026-12-23')).toEqual([{ bl: 'BL1', customer: 'ABC', boxes: 2, text: 'ตกค้าง → ลากอีกที 24/12 · ตรวจปล่อยไม่สำเร็จ' }]);
  });
  it('names the hop of the shown day when a BL was left behind twice', () => {
    const twice = [job(1, 'BL1', '2026-12-25', [hop('2026-12-23', '2026-12-24'), hop('2026-12-24', '2026-12-25', 'คิวท่าเรือ')])];
    expect(carriedOut(twice, '2026-12-23')[0].text).toBe('ตกค้าง → ลากอีกที 24/12 · ตรวจปล่อยไม่สำเร็จ');
    expect(carriedOut(twice, '2026-12-24')[0].text).toBe('ตกค้าง → ลากอีกที 25/12 · คิวท่าเรือ');
  });
  it('skips jobs that are on this day, or never left it', () => {
    expect(carriedOut([job(1, 'BL1', '2026-12-23', [hop('2026-12-23', '2026-12-24')])], '2026-12-23')).toEqual([]);
    expect(carriedOut([job(1, 'BL1', '2026-12-24', [hop('2026-12-22', '2026-12-24')])], '2026-12-23')).toEqual([]);
    expect(carriedOut([{ id: 1, bl_no: 'BL1', effective_date: '2026-12-24', kola_carry: { count: 1, from: '2026-12-23' } }, { id: 2 }], '2026-12-23')).toEqual([]);
  });
});

describe('carryText — ตู้ตกค้างจากหน้ากลางของ ERP KOLA', () => {
  const carry = (over) => ({ kola_carry: { count: 1, first: '2026-12-23', from: '2026-12-23', reason: 'รถไม่พอ', ...over } });
  it('names the day it was left from, or how many times and since when', () => {
    expect(carryText(carry())).toBe('ตกค้างจาก 23/12 · รถไม่พอ');
    expect(carryText(carry({ count: 2, first: '2026-12-21' }))).toBe('ตกค้างครั้งที่ 2 · ตั้งแต่ 21/12 · รถไม่พอ');
  });
  it('is empty for a job that is not carried over', () => {
    expect(carryText({ kola_carry: null })).toBe('');
    expect(carryText(carry({ count: 0 }))).toBe('');
    expect(carryText({})).toBe('');
  });
});
