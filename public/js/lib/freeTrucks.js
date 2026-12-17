// รถบริษัทว่างวัน D
// งานหนึ่งเที่ยวใช้รถ 2 วัน (วันรับตู้และวันถัดไป) จึงไม่ว่างถ้ามีรับตู้ในวัน D−1, D หรือ D+1 (pickups: ผู้เรียกเลือกว่านับตู้ไหน)
// และไม่ว่างถ้า Fleet Officer ตั้งลางาน / ซ่อมรถของวัน D ไว้ (off = แถวของ driver_day_status: ตั้งเป็นรายวัน · แถว ว่างงาน ไม่นับ)
// แพลนวัน D เลือกรถบริษัทได้เมื่อ Fleet Officer ส่งยืนยันรายชื่อพร้อมรับงานของวันนั้นแล้ว (rosters = วันที่ส่งแล้ว)
import { addDays } from './dates.js';

export const WORKING_EMPLOYMENT = ['employed', 'temporary'];

export function busyReason(driverId, day, { pickups = [], off = [] }) {
  const near = new Set([addDays(day, -1), day, addDays(day, 1)]);
  if (pickups.some((p) => p.driver_id === driverId && near.has(p.date))) return 'pickup';
  if (off.some((o) => o.driver_id === driverId && o.day === day && o.status !== 'ว่างงาน')) return 'off';
  return null;
}

export function freeCompanyDrivers(day, ctx) {
  return (ctx.drivers || []).filter((d) =>
    d.kind === 'company' && WORKING_EMPLOYMENT.includes(d.employment) && d.active !== false && busyReason(d.id, day, ctx) === null);
}

export function readyCompanyDrivers(day, ctx) {
  return ctx.rosters?.has(day) ? freeCompanyDrivers(day, ctx) : [];
}
