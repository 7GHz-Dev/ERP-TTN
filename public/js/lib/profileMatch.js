// จับคู่งานกับรูปแบบรายได้: ลูกค้า (หรือทุกลูกค้า) + ต้นทาง + ปลายทาง + Service Type + Description
// + Shipper / PIC (ว่าง = ทุกคน · ไม่สนตัวพิมพ์) + ช่วงวันที่มีผล (ว่าง = ไม่จำกัด · เทียบวัน Effective ของงาน)
// ใช้เฉพาะรูปแบบที่เปิดใช้งาน · ตรงหลายรูปแบบ = อันที่เจาะจงกว่าชนะ: ลูกค้า > Shipper > PIC > มีช่วงวันที่
// ฐานข้อมูลกันไม่ให้ใช้งานพร้อมกันเมื่อเงื่อนไขเดียวกันและช่วงวันที่ทับกัน (supabase/migrations/2026121002_profile_scope.sql)
import { shipperOf } from './jobs.js';

const FIELDS = [
  ['origin', 'ต้นทาง'],
  ['destination', 'ปลายทาง'],
  ['service_type', 'Service Type'],
  ['description', 'Description'],
];
const norm = (s) => String(s ?? '').trim().toLowerCase();
const day = (d) => String(d ?? '').slice(0, 10);
const dated = (p) => Boolean(p.valid_from || p.valid_to);

export function inValidRange(date, profile) {
  if (!dated(profile)) return true;
  const d = day(date);
  if (!d) return false;
  return (!profile.valid_from || d >= day(profile.valid_from)) && (!profile.valid_to || d <= day(profile.valid_to));
}

export function profileWhyNot(job, profile) {
  const out = [];
  if (profile.customer && profile.customer !== job.customer) out.push('ลูกค้า');
  for (const [k, label] of FIELDS) if ((profile[k] || '') !== (job[k] || '')) out.push(label);
  if (norm(profile.shipper) && norm(profile.shipper) !== norm(shipperOf(job))) out.push('Shipper');
  if (norm(profile.pic) && norm(profile.pic) !== norm(job.pic)) out.push('PIC');
  if (!inValidRange(job.effective_date, profile)) out.push('ช่วงวันที่มีผล');
  return out;
}

const score = (p) => (p.customer ? 8 : 0) + (norm(p.shipper) ? 4 : 0) + (norm(p.pic) ? 2 : 0) + (dated(p) ? 1 : 0);

export function matchProfile(job, profiles) {
  const ok = (profiles || []).filter((p) => p.status === 'active' && profileWhyNot(job, p).length === 0);
  return ok.reduce((best, p) => (!best || score(p) > score(best) ? p : best), null);
}
