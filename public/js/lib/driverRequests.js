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

// ขอตอนคนขับมีตู้ในแพลนแล้ว → อนุมัติ = เอาคนขับออกจากตู้ + แพลนวันนั้นกลับเป็นร่าง (driver_day_request_decide)
export const offContainer = (r) => r.from_status === 'มีงาน';

// ตู้ของคนขับในวันรับตู้ที่ขอแก้ (ให้ผู้อนุมัติเห็นว่ากระทบงานไหน): ลูกค้า · Service type (ที่ Senior ตั้งในแพลนก่อน) · เลขตู้
export const jobsFor = (r, jobs) => jobs.filter((j) => j.driver_id === r.driver_id && j.effective_date === r.day);
export const jobText = (j) => [j.customer || '–', j.plan_service_type || j.service_type || '–', `ตู้ ${j.container_no || '–'}`].join(' · ');
