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
