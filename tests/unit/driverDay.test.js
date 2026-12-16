import { describe, it, expect } from 'vitest';
import { dayState, DAY_STATUS, JOB_STATUS, nextJobStep, isFinal, shownStatus, JOB_ASK, hasNote, noteMissing } from '../../public/js/lib/driverDay.js';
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

describe('รอยืนยัน set by the officer', () => {
  it('holds the driver even after the day is confirmed', () => {
    const D = '2026-12-20';
    const c = { jobs: [], pickups: [], off: [{ driver_id: 'C06', day: D, status: 'รอยืนยัน', note: null }], rosters: new Set([D]) };
    expect(dayState('C06', D, c)).toEqual({ kind: 'off', status: 'รอยืนยัน', note: null });
  });
});

describe('shownStatus (a confirmed day, as people see it)', () => {
  it('ว่างงาน on a confirmed day reads พร้อมรับงาน; others stay', () => {
    expect(shownStatus('ว่างงาน')).toBe('พร้อมรับงาน');
    expect(shownStatus('ลางาน')).toBe('ลางาน');
    expect(shownStatus('รอยืนยัน')).toBe('รอยืนยัน');
  });
});

describe('notes on a day status', () => {
  it('ลางาน / ซ่อมรถ / อื่นๆ keep a note; อื่นๆ must have one', () => {
    expect(['ลางาน', 'ซ่อมรถ', 'อื่นๆ'].map(hasNote)).toEqual([true, true, true]);
    expect(['รอยืนยัน', 'ว่างงาน'].map(hasNote)).toEqual([false, false]);
    expect(noteMissing('อื่นๆ', '')).toBe(true);
    expect(noteMissing('อื่นๆ', '   ')).toBe(true);
    expect(noteMissing('อื่นๆ', 'ไปงานศพ')).toBe(false);
    expect(noteMissing('ลางาน', '')).toBe(false);
  });
});

describe('status lists', () => {
  it('uses the exact words the user gave', () => {
    expect(DAY_STATUS).toEqual(['รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ', 'อื่นๆ']);
    expect(JOB_ASK).toEqual(['ลางาน', 'ซ่อมรถ', 'อื่นๆ']);   // คนขับมีตู้แล้ว ขอแก้ได้เฉพาะสถานะที่ไม่ว่าง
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

it('requires a saved photo before advancing to the next trip step', () => {
  const pickup = { status: 'รับตู้สินค้าแล้ว', photo_path: 'pickup.jpg' };
  const work = { status: 'ลงสินค้าเรียบร้อย', photo_path: 'work.jpg' };
  const returned = { status: 'คืนตู้เปล่าแล้ว', photo_path: 'returned.jpg' };
  expect(nextJobStep([])).toBe(0);
  expect(nextJobStep([{ ...pickup, photo_path: '' }])).toBe(0);
  expect(nextJobStep([pickup])).toBe(1);
  expect(nextJobStep([work, pickup])).toBe(2);
  expect(nextJobStep([returned, work, pickup])).toBe(3);
  expect(nextJobStep([work])).toBe(2);
  expect(nextJobStep([{ ...returned, reverted_at: '2026-12-16' }, work, pickup])).toBe(2);
  expect(nextJobStep([{ ...pickup, reverted_at: '2026-12-16' }])).toBe(0);
});
