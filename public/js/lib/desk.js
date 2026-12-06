// Sale แยก 2 ฝั่งตามที่มาของงาน: งานจาก ERP KOLA → Sale KOLA · งานอื่น → Sale งานทั่วไป (ตรงกับ jobs.desk ในฐานข้อมูล)
export const DESKS = ['kola', 'general'];
export const DESK_LABEL = { kola: 'Sale KOLA', general: 'Sale งานทั่วไป' };
export const DESK_SHORT = { kola: 'งาน KOLA', general: 'งานทั่วไป' };

// ฝั่งประจำของบทบาท (null = ดูได้ทุกฝั่ง เช่น admin, บัญชี, Fleet)
export const deskOfRole = (role) => (role === 'sale_kola' ? 'kola' : role === 'sale' ? 'general' : null);

// แก้งาน/ขอรวมใบแจ้งหนี้/ส่งลูกค้าของฝั่งนี้ได้ไหม
export const canEditDesk = (role, desk) => role === 'admin' || deskOfRole(role) === desk;

export const pickDesk = (role, wanted) => deskOfRole(role) || (DESKS.includes(wanted) ? wanted : 'kola');
