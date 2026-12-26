// ข้อความในตาราง งานทั้งหมด (/all-jobs) · x = แถวจาก all_jobs (2026122603)
import { bahtText, freightExtras } from './planCost.js';
import { fmtDate } from './dates.js';
import { docWeight } from './weight.js';

const kg = (v) => (v == null || v === '' ? '–' : `${Number(v).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(Number(v)) ? 0 : 2, maximumFractionDigits: 2 })} KG`);

// บรรทัดของช่อง ยอดรวมหลังภาษี (amount = ก่อนหัก ณ ที่จ่าย) และ ยอดชำระ (net = หลังหัก) เรียงตามครั้งที่เบิก
// ครั้งที่ 1 = ยอดในแพลน · parts = แยกค่าขนส่ง / เพิ่มเติม (เฉพาะเมื่อมีเพิ่มเติม) · ครั้งที่ 2 ขึ้นไป = job_extra_rounds (round)
export function payLines(x) {
  const lines = [];
  if (x.first) {
    const partner = x.driver?.kind === 'partner';
    const extras = partner ? freightExtras(x.first) : [];
    lines.push({ no: 1, label: partner ? 'ค่าขนส่ง' : 'เงินทดรองจ่าย', amount: x.first.amount, net: x.first.net,
      parts: extras.length ? [{ label: 'ค่าขนส่ง', amount: Number(x.first.freight ?? 0) }, ...extras.map(({ label, amount }) => ({ label, amount }))] : [] });
  } else if (x.state === 'confirmed') lines.push({ no: 1, label: '', amount: null, net: null, parts: [] });
  for (const r of x.rounds) lines.push({ no: r.no, label: r.item, amount: r.amount, net: r.net, parts: [], void: Boolean(r.cancelled_at), round: r });
  return lines;
}

// กรอบตอนชี้ช่อง Job No. / Container No.
export function jobDetail(x) {
  const siblings = x.bl_weights?.length ? x.bl_weights.map((w) => ({ cargo_weight_kg: w })) : [x];
  const doc = docWeight(x, siblings);
  return [
    ['ETA', fmtDate(x.eta) || '–'],
    ['น้ำหนักตามเอกสาร', kg(doc.kg) + (doc.total == null ? '' : ` (เฉลี่ยจาก ${doc.boxes} ตู้)`)],
    ['น้ำหนักจริง', kg(x.actual_kg)],
    ['สายเรือ', x.shipping_line || '–'],
    ['ต้นทาง', x.origin || '–'],
    ['เลขท่าเรือ', x.pod || '–'],
  ];
}

const bkkDay = (ts) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(ts));

// กรอบตอนชี้บรรทัดยอดเงิน · ครั้งที่ 1 ที่ไม่มีเพิ่มเติม = ไม่มีกรอบ
export function payDetail(x, line) {
  if (line.parts.length) return line.parts.map((p) => [p.label, bahtText(p.amount)]);
  const r = line.round;
  if (!r) return [];
  return [
    [r.item, bahtText(r.amount)],
    ['หัก ณ ที่จ่าย', Number(r.rate) ? `${Number(r.rate)}%` : 'ไม่มี'],
    ['ตั้งเบิก', `${fmtDate(r.requested_on)} · ${r.by_name || '-'}`],
    ...(x.driver?.name !== r.driver_name ? [['คนขับตอนตั้งเบิก', r.driver_name]] : []),
    ...(r.cancelled_at ? [['ยกเลิก', `${fmtDate(bkkDay(r.cancelled_at))} · ${r.cancelled_by || '-'}`]] : []),
  ];
}
