// กระดิ่ง / pop-up / เสียง "ERP KOLA ขอยกเลิกแพลน" — ผู้ใช้กำหนด 9 ธ.ค. 69
// lib/kola-notices.js (รอบจาก kola_plan_rounds → รายการแจ้งเตือน · ใครเห็น · ไปไหน) + ไฟล์กระดิ่งที่ใช้ร่วมกับ ERP-SHIPME
import { describe, it, expect } from 'vitest';
import { noticesFromRounds, noticeTarget, NOTICE_ROLES } from '../../public/js/lib/kola-notices.js';
import '../../public/js/kola-notices.js';

const core = globalThis.KolaNotices._core;
const round = (over = {}) => ({
  id: 'TRB-1', sent_at: '2026-12-09T03:00:00+00:00', sent_by: 'NAMKANG', received_at: '2026-12-09T03:00:05+00:00',
  status: 'pending', acked_at: null, acked_by_name: null, ops: [], ...over,
});
const rm = (over = {}) => ({
  action: 'remove', bl: 'AMP1', source: 'MAESOT FREEZONE', transportDate: '2026-12-10', fromDate: '', fields: {},
  customer: 'ABC CO.', boxes: 2, test: false, rows: [], ...over,
});

describe('noticesFromRounds', () => {
  it('only rounds that cancel something, newest first, with the reason and the cancelled BLs', () => {
    const list = noticesFromRounds([
      round({ id: 'TRB-ADD', ops: [{ action: 'add', bl: 'X', rows: [{}] }] }),
      round({ id: 'TRB-OLD', sent_at: '2026-12-08T01:00:00+00:00', status: 'acked', acked_at: '2026-12-08T02:00:00+00:00', acked_by_name: 'สมหญิง', ops: [rm({ bl: 'B1' })] }),
      round({ id: 'TRB-NEW', ops: [{ action: 'edit', bl: 'E1', rows: [{}] }, rm({ bl: 'B2', reason: '  ลูกค้า\n  ยกเลิก ', test: true, boxes: 1 })] }),
      round({ id: 'TRB-NOOPS', ops: null }),
    ]);
    expect(list.map((n) => n.id)).toEqual(['TRB-NEW', 'TRB-OLD']);
    expect(list[0]).toEqual({
      id: 'TRB-NEW', sentAt: '2026-12-09T03:00:00+00:00', receivedAt: '2026-12-09T03:00:05+00:00', by: 'NAMKANG', reason: 'ลูกค้า ยกเลิก',
      pending: true, ackedBy: '', ackedAt: null,
      items: [{ bl: 'B2', customer: 'ABC CO.', date: '2026-12-10', source: 'MAESOT FREEZONE', boxes: 1, test: true }],   // เฉพาะรายการยกเลิก
    });
    expect(list[1]).toMatchObject({ pending: false, ackedBy: 'สมหญิง', ackedAt: '2026-12-08T02:00:00+00:00', reason: '' });
  });

  it('empty or broken input gives nothing', () => {
    expect(noticesFromRounds(null)).toEqual([]);
    expect(noticesFromRounds([round({ ops: [rm({ bl: '  ' })] })])).toEqual([]);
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
    expect(noticeTarget('planner').hint).toContain('Sale KOLA ต้องกด');
    expect(noticeTarget('sale_kola').hint).toContain('Fleet');
  });
});

describe('shared bell file (same file as ERP-SHIPME public/kola-notices.js)', () => {
  it('pops up only cancellations still waiting that this person has not seen', () => {
    const st = { seen: ['S'], since: '2026-12-09T05:00:00.000Z' };
    const list = core.clean(noticesFromRounds([
      round({ id: 'W', ops: [rm()] }), round({ id: 'S', ops: [rm()] }), round({ id: 'D', status: 'acked', ops: [rm()] }),
    ]));
    expect(core.popupOf(list, st).map((n) => n.id)).toEqual(['W']);
    expect(core.badgeText(core.unreadOf(list, st).length)).toBe('1');
    expect(core.relTime('2026-12-09T06:55:00.000Z', Date.parse('2026-12-09T07:00:00.000Z'))).toBe('5 นาทีที่แล้ว');
  });
});
