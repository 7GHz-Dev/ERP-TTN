// บทบาทผู้ใช้: ชื่อที่แสดง · หน้าแรก · กฎสิทธิ์ (ต้องตรงกับ public.is_role ในฐานข้อมูล — 2026121302_fleet_roles_weight.sql)
export const ROLE_LABEL = {
  admin: 'ผู้ดูแลระบบ', sale_kola: 'Sale KOLA', sale: 'Sale งานทั่วไป', account: 'บัญชี', manager: 'Fleet Manager',
  planner: 'Senior Fleet', readiness: 'Fleet Officer',
};
export const ALL_ROLES = Object.keys(ROLE_LABEL);

// role ผ่านการตรวจที่ระบุ roles ไหม · Sale KOLA ผ่านการตรวจ sale · Fleet Manager ผ่านการตรวจ Senior Fleet (planner) และ Fleet Officer (readiness)
export function hasRole(role, ...roles) {
  if (!role) return false;
  return roles.includes(role)
    || (role === 'sale_kola' && roles.includes('sale'))
    || (role === 'manager' && (roles.includes('planner') || roles.includes('readiness')));
}

// Fleet Officer เริ่มที่ จัดการ พขร. (ตั้งสถานะ พขร. / อัปเดตสถานะตู้) · Senior Fleet และ Fleet Manager เริ่มที่ Transport plan
export function homeFor(role) {
  if (role === 'readiness') return '/fleet-data';
  if (hasRole(role, 'planner', 'readiness')) return '/plan';
  return role === 'account' ? '/account' : '/sale';
}

// ใครเปิดหน้าไหนได้ (ผู้ใช้กำหนด 14 ธ.ค. 69 · ช่อง — ในตาราง "บทบาทแก้อะไรได้บ้าง" ของหน้าตั้งค่า = เปิดไม่ได้ ไม่มีในเมนู)
// ใช้ที่ shell.js: แถบเมนู + initPage (เปิดหน้าที่ไม่มีสิทธิ์ → กลับหน้าแรกของบทบาท)
export const PAGE_ROLES = {
  sale: ['admin', 'sale_kola', 'sale', 'account', 'manager'],
  account: ['admin', 'account', 'manager'],
  plan: ALL_ROLES,
  'all-jobs': ['admin', 'account', 'manager', 'planner', 'readiness'], // มีค่าขนส่ง Sale ไม่เห็น
  'fleet-data': ['admin', 'account', 'manager', 'planner', 'readiness'],
  revenue: ['admin', 'sale_kola', 'sale', 'account', 'manager'],
  settings: ['admin'],
};
export const canOpen = (role, page) => !!role && (PAGE_ROLES[page] || []).includes(role);
