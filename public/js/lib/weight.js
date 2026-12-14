// ช่องน้ำหนักจริง (กก.) ของหน้า Transport plan — ขอบเขตต้องตรงกับ public.plan_set_weight
export const WEIGHT_ERROR = 'น้ำหนักจริงต้องมากกว่า 0 และไม่เกิน 99,999 กก.';

// ข้อความที่พิมพ์ → { ok, kg } · ว่าง = ไม่มีน้ำหนัก (kg null) · รับจุลภาคและช่องว่างคั่นหลัก เช่น 12,345.5
export function parseKg(text) {
  const s = String(text ?? '').replace(/[,\s]/g, '');
  if (!s) return { ok: true, kg: null };
  if (!/^\d+(\.\d+)?$/.test(s)) return { ok: false, error: WEIGHT_ERROR };
  const kg = Number(s);
  return kg > 0 && kg <= 99999 ? { ok: true, kg } : { ok: false, error: WEIGHT_ERROR };
}

// น้ำหนักตามเอกสารต่อตู้ (หน้า Transport plan · ผู้ใช้กำหนด 14 ธ.ค. 69): ERP KOLA ส่งน้ำหนักรวมทั้ง BL มาซ้ำในทุกตู้
// → หารด้วยจำนวนตู้ของ BL (blJobs = งาน TR ของ BL นี้ที่ไม่ถูกยกเลิก ทุกวัน) · เฉพาะงาน KOLA ที่ทุกตู้น้ำหนักเท่ากัน
// งานที่ Sale เปิดเองกรอกน้ำหนักรายตู้อยู่แล้ว ไม่หาร · คืน { kg, total (น้ำหนักรวม BL เมื่อหาร ไม่หาร = null), boxes }
export function docWeight(job, blJobs) {
  const boxes = blJobs.length;
  const kg = job.cargo_weight_kg == null || job.cargo_weight_kg === '' ? null : Number(job.cargo_weight_kg);
  const same = blJobs.every((x) => x.cargo_weight_kg != null && Number(x.cargo_weight_kg) === kg);
  if (kg == null || job.source !== 'KOLA' || boxes < 2 || !same) return { kg, total: null, boxes };
  return { kg: Math.round((kg / boxes) * 100) / 100, total: kg, boxes };
}
