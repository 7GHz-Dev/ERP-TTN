// กระดิ่ง / pop-up / เสียง การเปลี่ยนแพลนจาก ERP KOLA — ผู้ใช้กำหนด 9 ธ.ค. 69 (เริ่มจากคำขอยกเลิก แล้วขยายเป็นทุกการเปลี่ยนแพลน)
// lib/kola-notices.js (รอบจาก kola_plan_rounds → รายการแจ้งเตือน · ใครเห็น · ไปไหน) + ไฟล์กระดิ่งที่ใช้ร่วมกับ ERP-SHIPME
import { describe, it, expect } from 'vitest';
import { ACK_ROLES, ackText, noticesFromRounds, noticeTarget, NOTICE_ROLES } from '../../public/js/lib/kola-notices.js';
import '../../public/js/kola-notices.js';

const core = globalThis.KolaNotices._core;
// หัวของรอบ (ไม่มี ops — รายการดึงแยกเฉพาะรอบที่เบราว์เซอร์ยังไม่มี)
const head = (over = {}) => ({
  id: 'TRB-NEW', sent_at: '2026-12-09T03:00:00+00:00', sent_by: 'NAMKANG', received_at: '2026-12-09T03:00:05+00:00',
  status: 'pending', acked_at: null, acked_by_name: null, ...over,
});
const rm = (over = {}) => ({
  action: 'remove', bl: 'AMP1', source: 'MAESOT FREEZONE', transportDate: '2026-12-10', fromDate: '', fields: {},
  customer: 'ABC CO.', boxes: 2, test: false, rows: [], ...over,
});
const add = (over = {}) => ({ ...rm(), action: 'add', bl: 'A1', rows: [{}, {}], ...over });

describe('noticesFromRounds', () => {
  it('every change KOLA sent (new · edit · move · cancel), newest first; rounds this browser has come as heads only', () => {
    const list = noticesFromRounds([
      head({ id: 'TRB-KNOWN', sent_at: '2026-12-09T02:00:00+00:00' }),
      head({ id: 'TRB-OLD', sent_at: '2026-12-08T01:00:00+00:00', status: 'acked', acked_at: '2026-12-08T02:00:00+00:00', acked_by_name: 'สมหญิง' }),
      head(),
      head({ id: 'TRB-NOOPS' }),
    ], new Map([
      ['TRB-OLD', [rm({ bl: 'B1' })]],
      ['TRB-NEW', [
        add({ test: true }),
        { action: 'move', bl: 'M1', transportDate: '2026-12-11', fromDate: '2026-12-10', prevBl: 'M0',
          fields: { transportDate: ['2026-12-10', '2026-12-11'], weightKg: ['1000', '1200'] }, rows: [{}] },
        rm({ bl: 'B2', reason: '  ลูกค้า\n  ยกเลิก ', test: true, boxes: 1 }),
        { action: 'drop', bl: 'X1' },
      ]],
      ['TRB-NOOPS', null],
    ]));
    expect(list.map((n) => n.id)).toEqual(['TRB-NEW', 'TRB-KNOWN', 'TRB-OLD']);
    expect(list[0]).toEqual({
      id: 'TRB-NEW', sentAt: '2026-12-09T03:00:00+00:00', receivedAt: '2026-12-09T03:00:05+00:00', by: 'NAMKANG',
      pending: true, ackedBy: '', ackedAt: null, reason: 'ลูกค้า ยกเลิก',
      items: [
        { action: 'add', bl: 'A1', prevBl: '', customer: 'ABC CO.', date: '2026-12-10', fromDate: '', source: 'MAESOT FREEZONE', boxes: 2, test: true, fields: {} },
        { action: 'move', bl: 'M1', prevBl: 'M0', customer: '', date: '2026-12-11', fromDate: '2026-12-10', source: '', boxes: 1, test: false,
          fields: { transportDate: ['2026-12-10', '2026-12-11'], weightKg: ['1000', '1200'] } },   // ไม่มี boxes = นับแถวรายตู้
        { action: 'remove', bl: 'B2', prevBl: '', customer: 'ABC CO.', date: '2026-12-10', fromDate: '', source: 'MAESOT FREEZONE', boxes: 1, test: true, fields: {} },
      ],
    });
    // เบราว์เซอร์นี้มีรายการของรอบนี้แล้ว = แค่สถานะ
    expect(list[1]).toEqual({ id: 'TRB-KNOWN', sentAt: '2026-12-09T02:00:00+00:00', receivedAt: '2026-12-09T03:00:05+00:00', by: 'NAMKANG',
      pending: true, ackedBy: '', ackedAt: null });
    expect(list[2]).toMatchObject({ pending: false, ackedBy: 'สมหญิง', ackedAt: '2026-12-08T02:00:00+00:00', reason: '' });
  });

  it('empty or broken input gives nothing', () => {
    expect(noticesFromRounds(null)).toEqual([]);
    expect(noticesFromRounds([head({ id: '' })])).toEqual([]);
    expect(noticesFromRounds([head()], new Map([['TRB-NEW', [rm({ bl: '  ' })]]]))).toEqual([]);
  });
});

describe('who gets the bell and where it leads', () => {
  it('Sale KOLA, Fleet, manager and admin — not general Sale or account', () => {
    expect(NOTICE_ROLES).toEqual(['admin', 'manager', 'sale_kola', 'planner', 'readiness']);
  });

  it('Sale KOLA / admin go acknowledge · manager can look · Fleet goes to Transport plan', () => {
    expect(noticeTarget('sale_kola')).toMatchObject({ href: '/sale?desk=kola', label: 'ไปหน้า Sale KOLA (กดรับทราบ)' });
    expect(noticeTarget('admin').label).toBe('ไปหน้า Sale KOLA (กดรับทราบ)');
    expect(noticeTarget('manager')).toMatchObject({ href: '/sale?desk=kola', label: 'ไปดูที่หน้า Sale KOLA' });
    expect(noticeTarget('planner')).toMatchObject({ href: '/plan', label: 'ไปหน้า Transport plan' });
    expect(noticeTarget('readiness').href).toBe('/plan');
    // Fleet: งานเปลี่ยนเมื่อ Sale KOLA รับทราบ · วันที่ยืนยันแพลนแล้วไม่ย้ายวันเอง · ขอยกเลิกงานที่ขึ้นแพลนแล้วต้องกดยกเลิกแพลน
    expect(noticeTarget('planner').hint).toContain('Sale KOLA');
    expect(noticeTarget('planner').hint).toContain('ไม่ย้ายวันเอง');
    expect(noticeTarget('planner').hint).toContain('ยกเลิกแพลน');
    expect(noticeTarget('sale_kola').hint).toContain('Fleet');
  });
});

describe('shared bell file (same file as ERP-SHIPME public/kola-notices.js)', () => {
  it('pops up every change this person has not seen — still waiting, or new since the bell started', () => {
    const st = { seen: ['S'], since: '2026-12-09T03:00:00.000Z' };
    const list = core.clean(noticesFromRounds([
      head({ id: 'W' }), head({ id: 'S' }), head({ id: 'D', status: 'acked' }),
      head({ id: 'OLD', status: 'acked', received_at: '2026-12-08T00:00:00+00:00' }),
    ], new Map([['W', [add()]], ['S', [rm()]], ['D', [{ ...add(), action: 'move', fromDate: '2026-12-09' }]], ['OLD', [rm()]]])));
    expect(core.popupOf(list, st).map((n) => n.id)).toEqual(['W', 'D']);   // D: Sale รับทราบแล้ว แต่คนนี้ยังไม่เห็น
    expect(core.badgeText(core.unreadOf(list, st).length)).toBe('2');
    expect(core.headline(list[0])).toBe('ERP KOLA ส่งแพลนใหม่ 1 BL (2 ตู้)');
    expect(core.headline(list[2])).toBe('ERP KOLA เลื่อนวันลาก 1 BL (2 ตู้)');
    expect(core.changeText(core.clean(noticesFromRounds([head()], new Map([['TRB-NEW', [add({ fields: { weightKg: ['1000', '1200'], sheetCustomer: ['', 'PIC B'] } })]]])))[0].items[0]))
      .toBe('น้ำหนัก 1,000 → 1,200 · PIC – → PIC B');
    expect(core.relTime('2026-12-09T06:55:00.000Z', Date.parse('2026-12-09T07:00:00.000Z'))).toBe('5 นาทีที่แล้ว');
  });
});

// ปุ่ม "รับทราบและปรับแพลน" ใน pop-up / กระดิ่ง (ผู้ใช้กำหนด 13 ธ.ค. 69)
describe('รับทราบจาก pop-up', () => {
  it('กดได้เฉพาะบทบาทที่ kola_round_ack ยอม และทุกบทบาทนั้นเห็นกระดิ่ง', () => {
    expect(ACK_ROLES).toEqual(['sale_kola', 'admin']);
    for (const r of ACK_ROLES) expect(NOTICE_ROLES).toContain(r);
    expect(noticeTarget('sale_kola').ackHint).toMatch(/ไม่ต้องไปกดที่หน้า Sale/);
    expect(noticeTarget('planner').ackHint).toBeUndefined();
  });
  it('ข้อความผล', () => {
    expect(ackText([])).toBe('ไม่มีรอบที่รอรับทราบแล้ว (อาจมีคนรับทราบไปก่อน)');
    expect(ackText(undefined)).toBe('ไม่มีรอบที่รอรับทราบแล้ว (อาจมีคนรับทราบไปก่อน)');
    expect(ackText([{ id: 'a', summary: 'งานใหม่ 2' }, { id: 'b', summary: 'งานใหม่ 2' }, { id: 'c', summary: 'ยกเลิก 1' }]))
      .toBe('รับทราบแล้ว 3 รอบ — ปรับงานใน TTN ตาม ERP KOLA แล้ว\nงานใหม่ 2 · ยกเลิก 1');
  });
});

// สรุปจำนวนตู้ใน pop-up / กระดิ่ง (ผู้ใช้ขอ 13 ธ.ค. 69)
describe('จำนวนตู้ในแจ้งเตือน', () => {
  const items = () => core.clean(noticesFromRounds([head()], new Map([['TRB-NEW', [
    add({ bl: 'A1', boxes: 3 }), add({ bl: 'A2', boxes: 5 }), add({ bl: 'A2', boxes: 1, transportDate: '2026-12-11' }), rm({ bl: 'R1', boxes: 2 }),
  ]]])))[0].items;
  it('each kind says how many BL and how many containers (most important first)', () => {
    expect(core.kindsText(items())).toBe('ขอยกเลิก 1 BL (2 ตู้) · ส่งแพลนใหม่ 2 BL (9 ตู้)');
  });
  it('the pop-up summary adds the total containers', () => {
    expect(core.sumText(items())).toBe('ขอยกเลิก 1 BL (2 ตู้) · ส่งแพลนใหม่ 2 BL (9 ตู้) · รวม 11 ตู้');
  });
  it('a BL without a container count shows only the BL count', () => {
    const none = core.clean(noticesFromRounds([head()], new Map([['TRB-NEW', [rm({ boxes: 0 })]]])))[0].items;
    expect(core.kindsText(none)).toBe('ขอยกเลิก 1 BL');
    expect(core.sumText(none)).toBe('ขอยกเลิก 1 BL');
  });
});

it('a carry-over says so first in the change text; its undo too', () => {
  const move = (carry) => ({ action: 'move', bl: 'A1', fields: { port: ['C3', 'B1'], carry } });
  expect(core.changeText(move(['', 'ตกค้างครั้งที่ 1 · รถไม่พอ']))).toBe('ตกค้างครั้งที่ 1 · รถไม่พอ · ท่า C3 → B1');
  expect(core.changeText(move(['ตกค้างครั้งที่ 1 · รถไม่พอ', '']))).toBe('ยกเลิกตกค้าง · ท่า C3 → B1');
});
