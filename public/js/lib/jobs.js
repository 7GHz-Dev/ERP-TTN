// ข้อมูลงาน: ช่องที่ต้องครบ, ชื่อสถานะ, อ่านเลขตู้ที่วางจาก Excel

export const FIELD_LABEL = {
  customer: 'ลูกค้า', service_type: 'Service Type', description: 'Description', bl_no: 'Bill of Lading',
  effective_date: 'วันรับตู้ (Effective Date)', origin: 'ต้นทาง', destination: 'ปลายทาง', container_no: 'เลขตู้',
};

// ต้องตรงกับรายการใน supabase/migrations (job_required_missing)
export const REQUIRED = {
  TR: ['customer', 'service_type', 'description', 'bl_no', 'effective_date', 'origin', 'destination', 'container_no'],
  SV: ['customer', 'service_type', 'description', 'bl_no', 'effective_date', 'origin', 'destination'],
};

export function missingFields(job) {
  return (REQUIRED[job.kind] || REQUIRED.TR)
    .filter((k) => String(job[k] ?? '').trim() === '')
    .map((k) => FIELD_LABEL[k]);
}

export const STATUS_LABEL = {
  wait_info: 'รอข้อมูล', draft: 'Draft', checked: 'ตรวจแล้ว', sent: 'ส่งแล้ว', cancelled: 'ยกเลิก',
};

// งานที่อยู่หน้า Draft ใบแจ้งหนี้ (แท็บ 2) แล้ว: Sale ติ๊กชุดงานในแท็บ 1 แล้วกดส่ง (to_draft_at)
// ข้อยกเว้นตอนนี้: งานจาก ERP KOLA ที่ Description = Used car (มีรูปแบบรายได้แล้ว) ลัดไปแท็บ 2 เอง
export const DRAFT_SHORTCUT = { source: 'KOLA', description: 'Used car' };
export function inDraftStage(job) {
  return Boolean(job.to_draft_at) || job.plan_cancel === 'fleet_done'
    || (job.source === DRAFT_SHORTCUT.source && job.description === DRAFT_SHORTCUT.description);
}

// งานที่ยังต้องทำในแท็บ 1 (ใส่ข้อมูลงาน): รอข้อมูล หรือ Draft ที่ยังไม่ได้ส่งไปหน้า Draft ใบแจ้งหนี้
// งานที่ส่งไปแท็บ 2 แล้ว / ตรวจแล้ว / ส่งบัญชีแล้ว / ยกเลิก ไม่แสดงในแท็บ 1 (ดูได้เมื่อเปิด "ดูงานที่ส่งไปแล้ว / ยกเลิก")
export function inJobsTab(job) {
  return job.status === 'wait_info' || (job.status === 'draft' && !inDraftStage(job));
}

// Shipper ของงาน: ที่ KOLA ส่งมา (shipper · ถ้าไม่มีใช้ชื่อลูกค้าในข้อมูล KOLA)
export const shipperOf = (job) => String(job.source_data?.shipper || job.source_data?.customer_raw || '').trim();

// คำขอยกเลิกแพลนจาก ERP KOLA: requested = รอ Fleet กดยกเลิกที่ Transport plan (Sale ยกเลิก / ดึงกลับเองไม่ได้) · fleet_done = รอ Sale กดรับทราบ (ป๊อปอัป / แท็บ 2)
export const PLAN_CANCEL_LABEL = { requested: 'KOLA ขอยกเลิกแพลน · รอ Fleet', fleet_done: 'Fleet ยกเลิกแพลนแล้ว · รอ Sale รับทราบ' };
export const WAIT_FLEET_NOTE = 'ERP KOLA ขอยกเลิกแพลนของงานนี้ · ต้องให้ Fleet กดยกเลิกที่ Transport plan ก่อน แล้ว Sale จึงกดรับทราบได้';

// ตู้ตกค้าง: ย้ายทั้ง BL มาวันนี้เพราะตรวจปล่อย / ลากไม่สำเร็จในวันเดิม — ERP SHIPME เป็นคนกด ส่งมาทาง ERP KOLA
// (jobs.kola_carry = { count, first, from, reason, log: [{ from, to, reason }] } · null / count 0 = ไม่ตกค้าง)
const dayMonth = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}` : '–');
export function carryText(job) {
  const c = job.kola_carry;
  if (!c || !(Number(c.count) > 0)) return '';
  return [Number(c.count) > 1 ? `ตกค้างครั้งที่ ${Number(c.count)} · ตั้งแต่ ${dayMonth(c.first)}` : `ตกค้างจาก ${dayMonth(c.from)}`, c.reason].filter(Boolean).join(' · ');
}

// แถวทึบของวันเดิม: งานที่ตกค้างออกจากวันที่ date ไปแล้ว รวมเป็น BL ละแถว
export function carriedOut(list, date) {
  const byBl = new Map();
  for (const j of list) {
    const hop = (Array.isArray(j.kola_carry?.log) ? j.kola_carry.log : []).filter((h) => h?.from === date).pop();
    if (!hop || j.effective_date === date) continue;
    const row = byBl.get(j.bl_no) || { bl: j.bl_no, customer: j.customer || '', boxes: 0, text: ['ตกค้าง → ลากอีกที ' + dayMonth(hop.to), hop.reason].filter(Boolean).join(' · ') };
    row.boxes += 1;
    byBl.set(j.bl_no, row);
  }
  return [...byBl.values()];
}

// เทียบข้อความค้นหาแบบไม่สนตัวพิมพ์ ช่องว่าง ขีด จุด (แบบเดียวกับช่องค้นหาคนขับใน Transport plan)
export const searchKey = (s) => String(s ?? '').toLowerCase().replace(/[\s.,\-]/g, '');

// สรุปชุดงาน (กลุ่ม BL) สำหรับหัวกลุ่มในแท็บ 1
//   toSend = งานสถานะ Draft ที่ยังไม่ได้ส่งไปหน้า Draft ใบแจ้งหนี้ (ติ๊กส่งได้) · inDraft = งาน Draft ที่อยู่แท็บ 2 แล้ว
//   open   = ค่าเริ่มต้นของการหุบ/ขยาย: ชุดที่ทุกงานส่งบัญชีแล้วหรือยกเลิกแล้ว หุบไว้
export function groupSummary(list) {
  const uniq = (vals) => [...new Set(vals.map((v) => String(v ?? '').trim()).filter(Boolean))];
  const counts = {};
  for (const j of list) counts[j.status] = (counts[j.status] || 0) + 1;
  const drafts = list.filter((j) => j.status === 'draft');
  const toSend = drafts.filter((j) => !inDraftStage(j));
  return {
    counts,
    toSend,
    inDraft: drafts.length - toSend.length,
    open: list.some((j) => !['sent', 'cancelled'].includes(j.status)),
    services: uniq(list.map((j) => j.service_type)),
    shippers: uniq(list.map(shipperOf)),
    pics: uniq(list.map((j) => j.pic)),
    etas: uniq(list.map((j) => j.eta)).sort(),
    effectives: uniq(list.map((j) => j.effective_date)).sort(),
    routes: uniq(list.map((j) => [j.origin, j.destination || j.source_data?.destination_raw].filter(Boolean).join(' → '))),
  };
}

export const REQUEST_LABEL = {
  requested: 'รอบัญชีตรวจ',
  returned: 'ส่งคืน Sale',
  approved: 'บัญชีตรวจผ่าน',
  at_office: 'ส่งสำนักงานบัญชีแล้ว · รอ PDF',
  numbered: 'ได้เลข + PDF · รอบัญชียืนยัน',
  confirmed: 'ยืนยันแล้ว · รอ Sale ส่งลูกค้า',
  sent_customer: 'ส่งลูกค้าแล้ว · รอรับเงิน',
  paid: 'รับเงินแล้ว',
  merged: 'ถูกรวมเข้า {invoice_no}',
};

export function requestLabel(r) {
  return REQUEST_LABEL[r.status].replace('{invoice_no}', r.merged_into_no || '');
}

// แถวตู้จากฟอร์มงาน (Container No. กับ Cargo Weight (KG) คนละช่อง) → [{container_no, cargo_weight_kg}] · ข้ามแถวว่าง
export function boxesFromRows(rows) {
  const out = [];
  for (const [i, r] of rows.entries()) {
    const container_no = String(r.container_no ?? '').trim().toUpperCase();
    const text = String(r.cargo_weight_kg ?? '').replace(/,/g, '').trim();
    if (!container_no && !text) continue;
    const kg = text === '' ? null : Number(text);
    if (kg !== null && !(Number.isFinite(kg) && kg >= 0)) throw new Error(`Cargo Weight (KG) ของตู้แถวที่ ${i + 1} ต้องเป็นตัวเลข`);
    out.push({ container_no, cargo_weight_kg: kg });
  }
  return out;
}

// ข้อความที่วางจาก Excel: บรรทัดละตู้ · เลขตู้ แล้วตามด้วยน้ำหนัก (ถ้ามี)
export function parsePastedContainers(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.trim().split(/[\t ]+/).filter(Boolean);
    if (!parts.length) continue;
    const w = parts[1] ? parseFloat(parts[1].replace(/,/g, '')) : NaN;
    out.push({ container_no: parts[0].toUpperCase(), cargo_weight_kg: Number.isFinite(w) ? w : null });
  }
  return out;
}
