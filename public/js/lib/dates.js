// วันที่ทั้งระบบเป็นสตริง YYYY-MM-DD ตามเวลา Asia/Bangkok

const pad = (n) => String(n).padStart(2, '0');

function toUtc(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUtc(dt) {
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function todayBkk() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
}

export function addDays(iso, n) {
  const dt = toUtc(iso);
  dt.setUTCDate(dt.getUTCDate() + n);
  return fromUtc(dt);
}

export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function valid(y, m, d) {
  if (!y || !m || !d || m < 1 || m > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return fromUtc(dt);
}

// รับ dd/mm/yyyy, d/m/yyyy (ค.ศ. หรือ พ.ศ.) และ yyyy-mm-dd
export function isoFromThai(text) {
  const s = String(text ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!m) return null;
  let y = +m[3];
  if (y > 2400) y -= 543;
  return valid(y, +m[2], +m[1]);
}

// วันหยุด: วันอาทิตย์ + วันที่ตั้งเองที่ จัดการ พขร. (ตรงกับ public.is_holiday) · holidays = Map(วันที่ → { off, name }) เฉพาะวันที่ต่างจากปกติ
// off = false คือวันอาทิตย์ที่เปิดทำงาน
export function isHoliday(iso, holidays) {
  return holidays?.get(iso)?.off ?? toUtc(iso).getUTCDay() === 0;
}

// วันทำงานถัดไป: วันพรุ่งนี้ ข้ามวันหยุดทุกวัน — หน้า Transport plan เปิดมาที่วันนี้ (ผู้ใช้กำหนด 14 ธ.ค. 69)
export function nextWorkDay(iso, holidays) {
  let d = addDays(iso, 1);
  while (isHoliday(d, holidays)) d = addDays(d, 1);
  return d;
}

// วันติดกันที่ชื่อเดียวกัน = ช่วงเดียว (เก่า → ใหม่)
export function holidayRanges(rows) {
  const out = [];
  for (const r of [...rows].sort((a, b) => a.day.localeCompare(b.day))) {
    const last = out.at(-1);
    if (last && last.off === r.off && last.name === r.name && addDays(last.to, 1) === r.day) last.to = r.day;
    else out.push({ from: r.day, to: r.day, name: r.name, off: r.off });
  }
  return out;
}
