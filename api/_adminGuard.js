// กันไม่ให้ระบบเหลือ admin ที่ใช้งานได้ 0 คน และกัน admin ปิด/ลบ/ลดสิทธิ์บัญชีตัวเอง
// (ไฟล์ที่ขึ้นต้นด้วย _ ใน api/ ไม่ถูก Vercel ทำเป็น endpoint)
const MSG = 'ต้องมี admin อย่างน้อย 1 คน';

export function adminGuardError({ callerId, targetId, action, newRole, activeAdminIds }) {
  const removesAdmin = action === 'disable' || action === 'delete' || (action === 'update' && newRole && newRole !== 'admin');
  if (!removesAdmin || !activeAdminIds.includes(targetId)) return null;
  if (targetId === callerId) return `${MSG} (ปิด ลบ หรือลดสิทธิ์บัญชีตัวเองไม่ได้)`;
  if (activeAdminIds.filter((id) => id !== targetId).length === 0) return MSG;
  return null;
}
