// อ่านใบเสนอราคาของ TTN (PDF จากระบบออกใบเสนอราคา) → ค่าตั้งต้นของรูปแบบรายได้
// ขั้นตอน: pdf.js ดึงข้อความพร้อมตำแหน่ง → groupLines → parseQuote (ตามแบบฟอร์ม) → mapQuote (จับคู่กับรายการในตั้งค่า)
import { sumAmounts, round2 } from './money.js';

// ฟอนต์ในไฟล์ให้ "า" ออกมาเป็นรหัส U+0003 (และ "ำ" ตามด้วย U+0003)
const fixThai = (s) => s.replace(/ำ\u0003/g, 'ำ').replace(/\u0003/g, 'า');
// ต่อคำในบรรทัด: ภาษาไทยติดกัน ส่วนอื่นเว้นวรรค
const joinTokens = (ts) => ts.map((t) => t.s.trim()).filter(Boolean).join(' ')
  .replace(/([฀-๿])\s+(?=[฀-๿])/g, '$1').replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ').trim();
const compact = (s) => s.replace(/\s+/g, '');
const money = (s) => (s == null ? null : Number(String(s).replace(/,/g, '')));
const MONEY = /^-?[\d,]+\.\d{2}$/;

// รายการข้อความแบบ pdf.js ({str, transform}) → บรรทัดเรียงจากบนลงล่าง [{y, tokens:[{x, s}], text}]
export function groupLines(items) {
  const rows = [];
  for (const it of items) {
    const s = fixThai(it.str || '');
    if (!s.trim()) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    let r = rows.find((row) => Math.abs(row.y - y) <= 2.5);
    if (!r) rows.push((r = { y, tokens: [] }));
    r.tokens.push({ x, s });
  }
  for (const r of rows) {
    r.tokens.sort((a, b) => a.x - b.x);
    r.text = joinTokens(r.tokens);
  }
  return rows.sort((a, b) => b.y - a.y);
}

export function parseQuote(lines) {
  const all = lines.map((l) => l.text).join('\n');
  const find = (label) => lines.find((l) => compact(l.text).includes(label));
  const afterLabel = (line, label) => (line ? line.text.slice(line.text.indexOf(label) + label.length).trim() : '');

  const q = {
    quote_ref: all.match(/QT\d{6,}/)?.[0] || null, quote_date: null, credit_days: null,
    customer_text: null, job_name: null, origin: null, destination: null, service_type_text: null, description_text: null,
    lines: [], vat_rate: null, wht_rate: null, total_due: null, notes: '',
  };

  // หัวเอกสาร (บล็อกขวา): วันที่ เครดิต ชื่องาน
  const dateLine = lines.find((l) => /วันที่/.test(l.text) && /\d{1,2}\s*\/\s*\d{1,2}\s*\/\s*\d{4}/.test(l.text));
  const d = dateLine?.text.match(/(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})/);
  if (d) q.quote_date = `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}`;
  const credit = compact(all).match(/เครดิต(\d+)วัน/);
  if (credit) q.credit_days = Number(credit[1]);
  const jobLine = find('ชื่องาน');
  if (jobLine) {
    q.job_name = afterLabel(jobLine, 'ชื่องาน');
    const parts = q.job_name.split('_').map((p) => p.trim());
    if (parts.length >= 4) {
      [q.origin, q.destination, q.service_type_text] = parts;
      q.description_text = parts.slice(3).join('_');
    }
  }

  // ลูกค้า: บรรทัดถัดจากหัวข้อ "ลูกค้า" (คอลัมน์ซ้าย)
  const ci = lines.findIndex((l) => compact(l.text) === 'ลูกค้า');
  if (ci >= 0 && lines[ci + 1]) {
    const left = lines[ci + 1].tokens.filter((t) => t.x < 300);
    q.customer_text = joinTokens(left).replace(/\(.*?\)/g, '').trim() || null;
  }

  // ตารางรายการ: คอลัมน์จากตำแหน่งหัวตาราง แบ่งที่กึ่งกลางระหว่างหัวคอลัมน์
  const hi = lines.findIndex((l) => { const c = compact(l.text); return c.includes('รายละเอียด') && c.includes('จำนวน') && c.includes('มูลค่า'); });
  if (hi >= 0) {
    const h = lines[hi].tokens;
    const xOf = (w) => h.find((t) => t.s.includes(w))?.x;
    const cols = [['desc', xOf('ราย') ?? xOf('ละเอียด')], ['qty', xOf('จำนวน')], ['price', xOf('ราคา')], ['disc', xOf('ส่วนลด')], ['tax', xOf('ภาษี')], ['amt', xOf('มูลค่า')]]
      .filter(([, x]) => x != null);
    const colOf = (x) => {
      for (let i = cols.length - 1; i > 0; i -= 1) if (x >= (cols[i - 1][1] + cols[i][1]) / 2) return cols[i][0];
      return cols[0][0];
    };
    const end = lines.findIndex((l, i) => i > hi && /รวมเป็นเงิน/.test(compact(l.text)));
    let cur = null;
    for (const l of lines.slice(hi + 1, end < 0 ? undefined : end)) {
      const first = l.tokens[0];
      const isItem = /^\d+$/.test(first.s.trim()) && first.x < (cols[0][1] ?? 100) - 20;
      const cell = {};
      for (const t of isItem ? l.tokens.slice(1) : l.tokens) (cell[colOf(t.x)] ||= []).push(t);
      const text = (k) => (cell[k] ? joinTokens(cell[k]) : '');
      if (!isItem) { if (cur && text('desc')) cur.text = `${cur.text} ${text('desc')}`; continue; }
      const qtyParts = text('qty').match(/^([\d.,]+)\s*(.*)$/);
      const tax = text('tax');
      cur = {
        text: text('desc'), qty: qtyParts ? money(qtyParts[1]) : 1, unit_name: qtyParts?.[2] || '',
        unit_price: money(text('price').match(/[\d,]+\.\d{2}/)?.[0]), vat_rate: /7/.test(tax) ? 7 : 0,
        amount: money(text('amt').match(/[\d,]+\.\d{2}/)?.[0]),
      };
      q.lines.push(cur);
    }
  }

  // สรุปท้ายตาราง
  const pct = (label) => { const m = compact(all).match(new RegExp(`${label}([\\d.]+)%`)); return m ? Number(m[1]) : null; };
  q.vat_rate = pct('ภาษีมูลค่าเพิ่ม');
  q.wht_rate = pct('หักภาษีณที่จ่าย');
  const due = find('ยอดชำระ');
  q.total_due = money(due?.tokens.map((t) => t.s.trim()).find((s) => MONEY.test(s)));

  // หมายเหตุ: บรรทัดหลัง "หมายเหตุ" จนถึงช่องลงนาม
  const ni = lines.findIndex((l) => compact(l.text) === 'หมายเหตุ');
  if (ni >= 0) {
    const out = [];
    for (const l of lines.slice(ni + 1)) {
      if (/ในนาม|ผู้สั่งซื้อ|ผู้อนุมัติ/.test(compact(l.text)) || /^\d{1,2}\s*\/\s*\d{1,2}\s*\/\s*\d{4}$/.test(l.text)) break;
      out.push(l.text);
    }
    q.notes = out.join('\n');
  }
  return q;
}

// ---------- จับคู่กับรายการในตั้งค่า ----------
const normName = (s) => String(s || '').replace(/\(.*?\)/g, '').replace(/บริษัท|จำกัด|มหาชน|ห้างหุ้นส่วน|สามัญ|นิติบุคคล|[\s.,]/g, '').toLowerCase();
const normKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9฀-๿]/g, '');

function pick(list, text, key) {
  if (!text) return null;
  const t = key(text);
  return (list || []).find((x) => key(x.label) === t || (x.code && key(x.code) === t)) || null;
}

// หัวข้อรายได้จากชื่อรายการในใบเสนอราคา
function revenueTypeOf(text, types) {
  const exact = pick(types, text, normKey);
  if (exact) return exact.label;
  const has = (w) => text.includes(w);
  const label = has('สำรองจ่าย') ? (types || []).find((x) => x.label.startsWith('สำรองจ่าย') && [...normKey(x.label)].length && normKey(text).includes(normKey(x.label.split('-').pop())))?.label
    : has('ขนส่ง') && has('เพิ่มเติม') ? 'ค่าขนส่งเพิ่มเติม'
      : has('ขนส่ง') ? 'ค่าขนส่ง'
        : has('บริการ') ? 'ค่าบริการ' : null;
  return label && (types || []).some((x) => x.label === label) ? label : null;
}

export function mapQuote(q, lookups) {
  const warnings = [];
  const customer = q.customer_text
    ? (lookups.customer || []).find((c) => [c.label, c.detail].some((v) => v && normName(v) && normName(v) === normName(q.customer_text))) : null;
  if (q.customer_text && !customer) warnings.push(`ไม่พบลูกค้า "${q.customer_text}" ในรายการ · เพิ่มที่ ตั้งค่า → ลูกค้า หรือเลือกเอง`);
  const place = (v, label) => {
    const p = pick(lookups.place, v, normKey);
    if (v && !p) warnings.push(`ไม่พบ${label} "${v}" ในรายการ · เลือกเอง`);
    return p ? (p.code || p.label) : null;
  };
  const origin = place(q.origin, 'ต้นทาง');
  const destination = place(q.destination, 'ปลายทาง');
  const opt = (list, v, label) => {
    const p = pick(list, v, normKey);
    if (v && !p) warnings.push(`ไม่พบ ${label} "${v}" ในรายการ · เลือกเอง`);
    return p?.label || null;
  };
  const service_type = opt(lookups.service_type, q.service_type_text, 'Service Type');
  const description = opt(lookups.description, q.description_text, 'Description');

  const wht = q.wht_rate ?? 0;
  const lines = q.lines.map((l) => {
    const rt = revenueTypeOf(l.text, lookups.revenue_type);
    if (!rt) warnings.push(`รายการ "${l.text}" ไม่ตรงหัวข้อรายได้ใดในตั้งค่า · เลือกหัวข้อเอง`);
    return {
      revenue_type: rt, source_text: l.text, unit: l.qty || 1, basis: 'excl',
      amount: round2((l.amount ?? (l.unit_price || 0) * (l.qty || 1)) / (l.qty || 1)), vat_rate: l.vat_rate, wht_rate: wht,
    };
  });
  const net = round2(sumAmounts(lines.map((l) => ({ ...l, unit_price: l.amount }))).net);
  return {
    profile: {
      quote_ref: q.quote_ref, customer: customer?.label || null, origin, destination, service_type, description,
      credit_days: q.credit_days, notes: q.notes,
    },
    lines, net, netMatches: q.total_due != null && Math.abs(net - q.total_due) < 0.01, warnings,
  };
}
