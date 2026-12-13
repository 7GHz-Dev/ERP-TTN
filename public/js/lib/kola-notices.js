// กระดิ่ง / pop-up / เสียง การเปลี่ยนแพลนจาก ERP KOLA (หน้ากลางแพลนลากตู้ของ KOLA) — ผู้ใช้กำหนด 9 ธ.ค. 69
// เริ่มจากคำขอยกเลิก แล้วขยายเป็นทุกการเปลี่ยนแพลน: Confirm = ส่งแพลนใหม่ / แก้ไข / เลื่อนวันลาก · Request Cancellation = ขอยกเลิก
// ส่วนข้อมูลของ TTN: รอบจาก kola_plan_rounds → รายการแจ้งเตือนของไฟล์กระดิ่ง (js/kola-notices.js ใช้ร่วมกับ ERP-SHIPME) · ใครเห็น · ปุ่มพาไปไหน
// 1 รอบ = 1 การแจ้งเตือน · ใหม่ก่อน · หัวของรอบถามทุก 30 วินาที — ops (มีแถวรายตู้ ใหญ่) ดึงเฉพาะรอบที่เบราว์เซอร์ยังไม่มี (shell.js)

// คนที่ต้องรู้: Sale KOLA (กดรับทราบ) · Fleet (งานเพิ่ม / ย้ายวัน / ยกเลิก กระทบการจัดรถ — เห็นก่อนจะได้ไม่ปล่อยรถผิด) · Manager · admin
export const NOTICE_ROLES = ['admin', 'manager', 'sale_kola', 'planner', 'readiness'];
// กด "รับทราบและปรับแพลน" ใน pop-up / กระดิ่งได้เลย (ผู้ใช้กำหนด 13 ธ.ค. 69) — บทบาทเดียวกับที่ kola_round_ack ยอม
export const ACK_ROLES = ['sale_kola', 'admin'];
export const NOTICE_DAYS = 14;
export const NOTICE_MAX = 30;

const ACTIONS = ['add', 'edit', 'move', 'remove'];
const s = (v) => String(v ?? '');

// heads = หัวของรอบ (id, sent_at, sent_by, received_at, status, acked_at, acked_by_name)
// opsById = ops ของรอบที่ต้องส่งรายการ — รอบที่ไม่มีใน Map = เบราว์เซอร์นี้จำรายการไว้แล้ว ส่งแค่สถานะ
export function noticesFromRounds(heads, opsById = new Map()) {
  const out = [];
  for (const r of Array.isArray(heads) ? heads : []) {
    if (!r?.id) continue;
    const head = {
      id: r.id, sentAt: r.sent_at, receivedAt: r.received_at || r.sent_at, by: r.sent_by || '',
      pending: r.status === 'pending', ackedBy: r.acked_by_name || '', ackedAt: r.acked_at || null,
    };
    if (!opsById.has(r.id)) { out.push(head); continue; }
    const raw = opsById.get(r.id);
    const ops = (Array.isArray(raw) ? raw : []).filter((o) => ACTIONS.includes(o?.action) && s(o.bl).trim());
    if (!ops.length) continue;
    const reason = ops.filter((o) => o.action === 'remove').map((o) => s(o.reason).replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
    out.push({
      ...head, reason: reason.slice(0, 200),
      items: ops.map((o) => ({
        action: o.action, bl: s(o.bl).trim(), prevBl: s(o.prevBl).trim(), customer: s(o.customer), date: s(o.transportDate),
        fromDate: s(o.fromDate), source: s(o.source), boxes: Number(o.boxes) || (Array.isArray(o.rows) ? o.rows.length : 0),
        test: Boolean(o.test), fields: o.fields && typeof o.fields === 'object' && !Array.isArray(o.fields) ? o.fields : {},
      })),
    });
  }
  return out.sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
}

// ปุ่มใน pop-up / กระดิ่ง + บอกว่าต้องทำอะไรต่อ (ขั้นตอนยกเลิก: supabase/migrations/2026120818_draft_tools.sql
// · วันที่ยืนยันแพลนแล้วไม่ย้ายวันเอง: kola_apply_rows ใน 2026120715_kola_rounds.sql)
export function noticeTarget(role) {
  if (role === 'planner' || role === 'readiness') {
    return {
      href: '/plan', label: 'ไปหน้า Transport plan',
      hint: 'งานใน TTN เปลี่ยนตามเมื่อ Sale KOLA กด "รับทราบและปรับแพลน" ที่หน้า Sale · งานในวันที่ยืนยันแพลนแล้วไม่ย้ายวันเอง'
        + ' · งานที่ขึ้น Transport plan แล้วและ KOLA ขอยกเลิก จะขึ้นป้าย "KOLA ขอยกเลิกแพลน · รอ Fleet" ให้กดยกเลิกแพลน',
    };
  }
  return {
    href: '/sale?desk=kola',
    ackHint: 'กด "รับทราบและปรับแพลน" ที่นี่ได้เลย — งานใน TTN เพิ่ม / แก้ / ย้ายวัน / ยกเลิกตาม ERP KOLA ทันที ไม่ต้องไปกดที่หน้า Sale อีก'
      + ' · งานในวันที่ยืนยันแพลนแล้วไม่ย้ายวันเอง · งานที่ขึ้น Transport plan แล้วและ KOLA ขอยกเลิก Fleet ต้องกดยกเลิกแพลน แล้ว Sale ยืนยันอีกครั้ง',
    label: role === 'manager' ? 'ไปดูที่หน้า Sale KOLA' : 'ไปหน้า Sale KOLA (กดรับทราบ)',
    hint: 'งานใน TTN ยังไม่เปลี่ยนจนกว่า Sale KOLA จะกด "รับทราบและปรับแพลน" ที่หน้า Sale · งานที่ขึ้น Transport plan แล้วและ KOLA ขอยกเลิก Fleet ต้องกดยกเลิกแพลน แล้ว Sale ยืนยันอีกครั้ง',
  };
}

// ผลของ kola_round_ack (done = [{ id, summary }]) → ข้อความใน pop-up หลังกด "รับทราบและปรับแพลน"
export function ackText(done) {
  const list = Array.isArray(done) ? done : [];
  if (!list.length) return 'ไม่มีรอบที่รอรับทราบแล้ว (อาจมีคนรับทราบไปก่อน)';
  const sums = [...new Set(list.map((d) => String(d?.summary ?? '').trim()).filter(Boolean))];
  return `รับทราบแล้ว ${list.length} รอบ — ปรับงานใน TTN ตาม ERP KOLA แล้ว${sums.length ? `\n${sums.join(' · ')}` : ''}`;
}
