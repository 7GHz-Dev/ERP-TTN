// รถบริษัทว่างวัน D
// งานหนึ่งเที่ยวใช้รถ 2 วัน (วันรับตู้และวันถัดไป) จึงไม่ว่างถ้ามีรับตู้ที่ยืนยันแล้วในวัน D−1, D หรือ D+1
// และไม่ว่างถ้ามีวันไม่ว่างครอบ D หรือถูกตอบ "ไม่พร้อม" ในรอบเช็คความพร้อมล่าสุดของวัน D
import { addDays } from './dates.js';

export function busyReason(driverId, day, { pickups = [], unavailability = [], notReady = [] }) {
  const near = new Set([addDays(day, -1), day, addDays(day, 1)]);
  if (pickups.some((p) => p.driver_id === driverId && near.has(p.date))) return 'pickup';
  if (unavailability.some((u) => u.driver_id === driverId && u.date_from <= day && day <= u.date_to)) return 'unavailable';
  if (notReady.includes(driverId)) return 'not_ready';
  return null;
}

export function freeCompanyDrivers(day, ctx) {
  return (ctx.drivers || []).filter((d) =>
    d.kind === 'company' && d.employment === 'employed' && d.active !== false && busyReason(d.id, day, ctx) === null);
}
