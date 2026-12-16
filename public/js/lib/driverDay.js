// สถานะ พขร. บริษัทรายวัน (หน้า จัดการ พขร.) — คำนวณสดจากแพลน ไม่เก็บซ้ำ: ยกเลิกแพลนแล้วกลับเป็นว่างงานเอง
// ลำดับ: มีงานในแพลนวันนั้น → ไม่ว่าง (ต่อเที่ยว / มีงานรับตู้ ตามกติกา 2 วันของ freeTrucks.js) → ลางาน / ซ่อมรถ ที่ Officer ตั้ง → ว่างงาน
// ctx: jobs = ตู้ในแพลน {driver_id, effective_date, bl_no, job_no} (ทุกสถานะแพลน) · pickups = รับตู้ที่ Senior บันทึกในแพลนแล้ว {driver_id, date}
//      off = driver_day_status {driver_id, day, status, note} · rosters = Set ของวันที่ส่งยืนยันแล้ว
// free.set = Officer ตั้ง ว่างงาน เองแล้ว (ไม่ใช่ค่าอัตโนมัติ) · free.ready = ส่งยืนยันวันนั้นแล้ว → พร้อมรับงาน
import { addDays } from './dates.js';

export const DAY_STATUS = ['รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ', 'อื่นๆ'];   // รอยืนยัน (เก็บเป็นแถว) = ยังไม่พร้อม แม้ยืนยันวันนั้นแล้ว · อื่นๆ = ไม่ว่างด้วยเหตุอื่น
// คนขับมีตู้ในแพลนแล้ว: ขอแก้ได้เฉพาะสถานะที่ไม่ว่าง → Senior อนุมัติ = เอาคนขับออกจากตู้ แพลนวันนั้นกลับเป็นร่าง
export const JOB_ASK = ['ลางาน', 'ซ่อมรถ', 'อื่นๆ'];
// หมายเหตุ: เก็บเฉพาะสถานะที่ไม่ว่าง · อื่นๆ ต้องมีเสมอ (ตรงกับ driver_day_apply / driver_day_request)
export const hasNote = (status) => JOB_ASK.includes(status);
export const noteMissing = (status, note) => status === 'อื่นๆ' && !String(note || '').trim();
// สถานะที่คนเห็นในวันที่ยืนยันแล้ว (คำขอแก้ไข): ว่างงาน = พร้อมรับงาน
export const shownStatus = (status) => (status === 'ว่างงาน' ? 'พร้อมรับงาน' : status);
export const JOB_STEPS = [
  { label: 'รับตู้', statuses: ['รับตู้สินค้าแล้ว', 'รับตู้เปล่า'] },
  { label: 'ลงหรือบรรจุสินค้า', statuses: ['ลงสินค้าเรียบร้อย', 'บรรจุสินค้าแล้ว'] },
  { label: 'คืนตู้', statuses: ['คืนตู้เปล่าแล้ว', 'คืนตู้หนักแล้ว'] },
];
export const JOB_STATUS = JOB_STEPS.flatMap((step) => step.statuses);
export const nextJobStep = (logs) => logs.reduce((next, log) => !log.reverted_at && log.photo_path
  ? Math.max(next, JOB_STEPS.findIndex((step) => step.statuses.includes(log.status)) + 1)
  : next, 0);
export const isFinal = (status) => String(status || '').startsWith('คืนตู้');

export function dayState(driverId, day, { jobs = [], pickups = [], off = [], rosters = new Set() }) {
  const mine = jobs.filter((j) => j.driver_id === driverId && j.effective_date === day);
  if (mine.length) return { kind: 'job', jobs: mine };
  const near = [addDays(day, -1), addDays(day, 1)];
  const p = pickups.find((x) => x.driver_id === driverId && near.includes(x.date));
  if (p) return { kind: 'trip', date: p.date };
  const o = off.find((x) => x.driver_id === driverId && x.day === day);
  if (o && o.status !== 'ว่างงาน') return { kind: 'off', status: o.status, note: o.note ?? null };
  return { kind: 'free', ready: rosters.has(day), set: !!o };
}
