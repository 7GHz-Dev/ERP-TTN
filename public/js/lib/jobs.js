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
