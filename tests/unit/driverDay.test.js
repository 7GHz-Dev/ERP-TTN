import { describe, it, expect } from 'vitest';
import { dayState, DAY_STATUS, JOB_STATUS, isFinal } from '../../public/js/lib/driverDay.js';
import { fitSize } from '../../public/js/lib/photo.js';

// สถานะ พขร. บริษัทของวัน D ตามลำดับ: มีงาน → ไม่ว่าง (ต่อเที่ยว) → ลางาน / ซ่อมรถ → ว่างงาน (พร้อมรับงานเมื่อส่งยืนยันแล้ว)
const D = '2026-12-15';
const base = (over = {}) => ({ jobs: [], pickups: [], off: [], rosters: new Set(), ...over });

describe('dayState', () => {
  it('a job on that day beats leave', () => {
    const c = base({
      jobs: [{ driver_id: 'C01', effective_date: D, bl_no: 'TESTBL1', job_no: 'TR1' }],
      off: [{ driver_id: 'C01', day: D, status: 'ลางาน' }],
    });
    const s = dayState('C01', D, c);
    expect(s.kind).toBe('job');
    expect(s.jobs.map((j) => j.bl_no)).toEqual(['TESTBL1']);
  });

  it('a confirmed pickup yesterday is a trip carried into today, with that date', () => {
    expect(dayState('C02', D, base({ pickups: [{ driver_id: 'C02', date: '2026-12-14' }] }))).toEqual({ kind: 'trip', date: '2026-12-14' });
  });

  it('a confirmed pickup tomorrow also blocks today', () => {
    expect(dayState('C02', D, base({ pickups: [{ driver_id: 'C02', date: '2026-12-16' }] }))).toEqual({ kind: 'trip', date: '2026-12-16' });
  });

  it('leave and repair count only on their own day', () => {
    const c = base({ off: [{ driver_id: 'C03', day: D, status: 'ซ่อมรถ', note: 'เปลี่ยนยาง' }] });
    expect(dayState('C03', D, c)).toEqual({ kind: 'off', status: 'ซ่อมรถ', note: 'เปลี่ยนยาง' });
    expect(dayState('C03', '2026-12-16', c)).toEqual({ kind: 'free', ready: false, set: false });
  });

  it('free is ready only once the roster for that day is sent', () => {
    expect(dayState('C04', D, base())).toEqual({ kind: 'free', ready: false, set: false });
    expect(dayState('C04', D, base({ rosters: new Set([D]) }))).toEqual({ kind: 'free', ready: true, set: false });
  });

  it('ว่างงาน set by the officer is free and marked as set (not "รอยืนยัน")', () => {
    const c = base({ off: [{ driver_id: 'C05', day: D, status: 'ว่างงาน', note: null }] });
    expect(dayState('C05', D, c)).toEqual({ kind: 'free', ready: false, set: true });
    expect(dayState('C05', D, { ...c, rosters: new Set([D]) })).toEqual({ kind: 'free', ready: true, set: true });
  });
});

describe('status lists', () => {
  it('uses the exact words the user gave', () => {
    expect(DAY_STATUS).toEqual(['ว่างงาน', 'ลางาน', 'ซ่อมรถ']);
    expect(JOB_STATUS).toEqual(['รับตู้สินค้าแล้ว', 'รับตู้เปล่า', 'ลงสินค้าเรียบร้อย', 'บรรจุสินค้าแล้ว', 'คืนตู้เปล่าแล้ว', 'คืนตู้หนักแล้ว']);
  });

  it('returning the container ends the trip', () => {
    expect(isFinal('คืนตู้หนักแล้ว')).toBe(true);
    expect(isFinal('คืนตู้เปล่าแล้ว')).toBe(true);
    expect(isFinal('รับตู้เปล่า')).toBe(false);
    expect(isFinal(undefined)).toBe(false);
  });
});

describe('fitSize (site photo shrinks to 1600px on the long side)', () => {
  it('shrinks big photos and keeps the shape', () => {
    expect(fitSize(4000, 3000)).toEqual({ w: 1600, h: 1200 });
    expect(fitSize(1000, 3000)).toEqual({ w: 533, h: 1600 });
  });
  it('never enlarges small photos', () => {
    expect(fitSize(800, 600)).toEqual({ w: 800, h: 600 });
  });
});
