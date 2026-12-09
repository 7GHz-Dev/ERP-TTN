// กระดิ่ง / pop-up / เสียง "ERP KOLA ขอยกเลิกแพลน" (Request Cancellation จากหน้ากลางแพลนลากตู้ของ KOLA) — ผู้ใช้กำหนด 9 ธ.ค. 69
// ส่วนข้อมูลของ TTN: รอบจาก kola_plan_rounds → รายการแจ้งเตือนของไฟล์กระดิ่ง (js/kola-notices.js ใช้ร่วมกับ ERP-SHIPME) · ใครเห็น · ปุ่มพาไปไหน
// 1 รอบที่มีรายการลด = 1 การแจ้งเตือน (KOLA กด Request Cancellation 1 ครั้ง = 1 รอบ) · เฉพาะ BL ที่ขอยกเลิก · ใหม่ก่อน

// คนที่ต้องรู้: Sale KOLA (กดรับทราบ) · Fleet (งานที่ขึ้นแพลนแล้วต้องกดยกเลิกแพลน — เห็นก่อนจะได้ไม่ปล่อยรถ) · Manager · admin
export const NOTICE_ROLES = ['admin', 'manager', 'sale_kola', 'planner', 'readiness'];

export function noticesFromRounds(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const removes = (Array.isArray(r?.ops) ? r.ops : []).filter((o) => o?.action === 'remove' && String(o.bl ?? '').trim());
    if (!removes.length) continue;
    const reason = removes.map((o) => String(o.reason ?? '').replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
    out.push({
      id: r.id, sentAt: r.sent_at, receivedAt: r.received_at || r.sent_at, by: r.sent_by || '', reason: reason.slice(0, 200),
      pending: r.status === 'pending', ackedBy: r.acked_by_name || '', ackedAt: r.acked_at || null,
      items: removes.map((o) => ({
        bl: String(o.bl).trim(), customer: o.customer || '', date: o.transportDate || '', source: o.source || '',
        boxes: Number(o.boxes) || 0, test: Boolean(o.test),
      })),
    });
  }
  return out.sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
}

// ปุ่มใน pop-up / กระดิ่ง + บอกว่าต้องทำอะไรต่อ (ขั้นตอนยกเลิก: supabase/migrations/2026120818_draft_tools.sql)
export function noticeTarget(role) {
  if (role === 'planner' || role === 'readiness') {
    return {
      href: '/plan', label: 'ไปหน้า Transport plan',
      hint: 'Sale KOLA ต้องกด "รับทราบและปรับแพลน" ที่หน้า Sale ก่อน — งานที่ขึ้น Transport plan แล้วจะขึ้นป้าย "KOLA ขอยกเลิกแพลน · รอ Fleet" ให้กดยกเลิกแพลน',
    };
  }
  return {
    href: '/sale?desk=kola',
    label: role === 'manager' ? 'ไปดูที่หน้า Sale KOLA' : 'ไปหน้า Sale KOLA (กดรับทราบ)',
    hint: 'งานใน TTN ยังไม่เปลี่ยนจนกว่า Sale KOLA จะกด "รับทราบและปรับแพลน" ที่หน้า Sale · งานที่ขึ้น Transport plan แล้ว Fleet ต้องกดยกเลิกแพลน แล้ว Sale ยืนยันอีกครั้ง',
  };
}
