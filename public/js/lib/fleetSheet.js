// อ่าน Google Sheet ข้อมูลรถ (ชีต "Data - รถบริษัท" และ "Data - รถร่วม") → ข้อมูลสำหรับ fleet_sync
// รถบริษัท: ชื่อคนขับ ทะเบียน โทรศัพท์ · รถร่วม: เพิ่มหมายเหตุและข้อมูลผู้รับเงิน (ประเภท ชื่อผู้เสียภาษี ชื่อบัญชี ธนาคาร เลขที่บัญชี)
export const COMPANY_SHEET = 'Data - รถบริษัท';
export const PARTNER_SHEET = 'Data - รถร่วม';

const clean = (v) => String(v ?? '').replace(/[​-‍﻿ ]/g, ' ').replace(/\s+/g, ' ').trim();
const orNull = (v) => clean(v) || null;
// "74- 9879" → "74-9879" · "70-2129  ร้อยเอ็ด" → "70-2129 ร้อยเอ็ด"
const cleanPlates = (v) => clean(v).replace(/(\d)\s*-\s+(\d)|(\d)\s+-\s*(\d)/g, (m, a, b, c, d) => `${a ?? c}-${b ?? d}`);

export function splitPlate(text) {
  const s = cleanPlates(text);
  const m = s.match(/^(\S*?\d+-\d+)\s*(.*)$/);
  return m ? { plate: m[1], province: m[2] || null } : { plate: s, province: null };
}

function table(rows, sheet) {
  const hi = rows.findIndex((r) => r.some((c) => clean(c) === 'ชื่อคนขับรถ') && r.some((c) => clean(c) === 'ทะเบียนรถ'));
  if (hi < 0) throw new Error(`ไม่พบหัวตาราง (ชื่อคนขับรถ / ทะเบียนรถ) ในชีต ${sheet}`);
  const head = rows[hi].map(clean);
  const col = (name) => head.indexOf(name);
  return { body: rows.slice(hi + 1).filter((r) => clean(r[col('ชื่อคนขับรถ')])), col };
}

export function parseFleetRows(companyRows, partnerRows) {
  const problems = [];
  const c = table(companyRows, COMPANY_SHEET);
  const company = c.body.map((r) => {
    const [h, t] = cleanPlates(r[c.col('ทะเบียนรถ')]).split(/\s+-\s+/);
    return {
      name: clean(r[c.col('ชื่อคนขับรถ')]), phone: orNull(r[c.col('โทรศัพท์')]),
      head: h ? splitPlate(h) : null, trailer: t ? splitPlate(t) : null,
    };
  });
  for (const kind of ['head', 'trailer']) {
    const by = {};
    for (const d of company) if (d[kind]) (by[d[kind].plate] ||= []).push(d.name);
    for (const [plate, names] of Object.entries(by)) {
      if (names.length > 1) problems.push(`${kind === 'head' ? 'หัวลาก' : 'หาง'} ${plate} อยู่กับ พขร. ${names.length} คน (${names.join(', ')})`);
    }
  }

  const p = table(partnerRows, PARTNER_SHEET);
  const noteCol = p.col('เลขที่บัญชี') + 1; // คอลัมน์หมายเหตุไม่มีหัว อยู่ถัดจากเลขที่บัญชี
  const partners = [];
  for (const r of p.body) {
    const name = clean(r[p.col('ชื่อคนขับรถ')]);
    if (partners.some((x) => x.name === name)) { problems.push(`รถร่วมชื่อ "${name}" ซ้ำ · ใช้แถวแรก`); continue; }
    const cell = (h) => (p.col(h) < 0 ? null : orNull(r[p.col(h)]));
    partners.push({
      name, plate_text: orNull(cleanPlates(r[p.col('ทะเบียนรถ')])), phone: cell('โทรศัพท์'), note: noteCol > 0 ? orNull(r[noteCol]) : null,
      payee: { payee_type: cell('ประเภทผู้รับเงิน'), tax_name: cell('ชื่อผู้เสียภาษี'), account_name: cell('ชื่อบัญชี'), bank: cell('บัญชีธนาคาร'), account_no: cell('เลขที่บัญชี') },
    });
  }
  return { company, partners, problems };
}

// XLSX = SheetJS · wb = workbook ที่อ่านแล้ว
export function readFleetBook(XLSX, wb) {
  const rows = (name) => {
    const key = wb.SheetNames.find((n) => clean(n) === name);
    if (!key) throw new Error(`ไม่พบชีต "${name}" ในไฟล์`);
    return XLSX.utils.sheet_to_json(wb.Sheets[key], { header: 1, raw: false, defval: '' });
  };
  return parseFleetRows(rows(COMPANY_SHEET), rows(PARTNER_SHEET));
}

// ลิงก์ Google Sheet → ลิงก์ดาวน์โหลด .xlsx
export function exportUrl(link) {
  const id = String(link || '').match(/\/spreadsheets\/d\/([\w-]{20,})/)?.[1];
  if (!id) throw new Error('ลิงก์ไม่ใช่ Google Sheet (ต้องเป็น docs.google.com/spreadsheets/d/…)');
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`;
}
