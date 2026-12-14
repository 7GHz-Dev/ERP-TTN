// คำขอแก้สถานะ พขร. ในวันที่ยืนยันแล้ว (driver_day_requests) — ส่วนที่ไม่แตะหน้าเว็บ ใช้ใน js/driver-requests.js
import { shownStatus } from './driverDay.js';

// ผู้รับการแจ้งเตือน / ผู้อนุมัติ (ตรงกับ driver_day_request_decide: is_role('planner','admin') และ Fleet Manager)
export const REQUEST_ROLES = ['planner', 'manager', 'admin'];

// คำขอที่คนนี้ยังไม่เคยเห็น → เด้ง pop-up
export function unseen(list, seenIds) {
  const seen = new Set(seenIds || []);
  return list.filter((r) => !seen.has(r.id));
}

// "สถานะเดิม → สถานะใหม่" ตามที่คนเห็น
export const changeText = (r) => `${shownStatus(r.from_status)} → ${shownStatus(r.to_status)}`;
