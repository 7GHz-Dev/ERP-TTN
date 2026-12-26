// ข้อความคัดลอกจากหน้า Transport plan
//   shipmeText  ทั้ง BL ทุกตู้ เรียงเลข 1. 2. 3. — ส่งให้ SHIPME
//   driverText  รายละเอียดรับงานและผู้ติดต่อสำหรับ พขร. รายตู้
//   disburseText  ตั้งเบิกค่าลากตู้รถร่วมของวันนั้น พร้อมบัญชีผู้รับเงินและยอดโอน (หลังหัก ณ ที่จ่าย)
//   extraDisburseText  ตั้งเบิกเพิ่มเติม รอบ 2 ขึ้นไป รายตู้ (หน้า งานทั้งหมด)
// group = { bl, port, destination, rows: [{ container_no, driver }] } · driver = แถว drivers พร้อม heads(plate, province, trailers(plate, province))
import { bahtText, thaiDate } from './planCost.js';
import { fmtDate } from './dates.js';

const clean = (s) => String(s ?? '').trim();
const orDash = (s) => clean(s) || '-';
const plate = (x) => [clean(x?.plate), clean(x?.province)].filter(Boolean).join(' ');

// ทะเบียน: รถบริษัท = หัวลาก + จังหวัด - หาง + จังหวัด · รถร่วม = ข้อความทะเบียนที่กรอกไว้
export function platesOf(driver) {
  if (!driver) return '';
  if (!driver.heads) return clean(driver.plate_text);
  return platePartsOf(driver).join(' - ');
}

// Keep the hyphen within a plate number. Fleet data separates tractor and trailer with a spaced dash.
export function platePartsOf(driver) {
  if (!driver) return [];
  if (!driver.heads) return clean(driver.plate_text).split(/\s+[-–—]\s+/u).filter(Boolean);
  const t = driver.heads.trailers;
  return [plate(driver.heads), plate(Array.isArray(t) ? t[0] : t)].filter(Boolean);
}

// ชื่อสถานที่แทนรหัส (ตั้งค่า → สถานที่) · places = { รหัสตัวใหญ่: ชื่อ }
// ทั้งค่าเป็นรหัส → ชื่อ · รหัสในวงเล็บ เช่น "2853 (SiamCSP)" → "2853 SIAM COMMERCIAL" · ไม่รู้จัก = คงเดิม
export function placeName(value, places) {
  const text = clean(value);
  const name = (code) => clean(places?.[code.trim().toUpperCase()]);
  return name(text) || text.replace(/\(([^()]+)\)/gu, (whole, code) => name(code) || whole);
}

const heading = (g, places) => [`ชุด ${g.rows.length} ตู้`, `BL : ${orDash(g.bl)}`, `PORT : ${orDash(placeName(g.port, places))}`, `ปลายทาง : ${orDash(placeName(g.destination, places))}`];
const block = (r) => [
  `เลขตู้ : ${orDash(r.container_no)}`,
  `ชื่อ พขร : ${orDash(r.driver?.name)}`,
  `ทะเบียน : ${platesOf(r.driver) || '-'}`,
  `โทรศัพท์ : ${orDash(r.driver?.phone)}`,
];

export function shipmeText(group, { places } = {}) {
  return [...heading(group, places), ...group.rows.flatMap((r, i) => ['', `${i + 1}.`, ...block(r)])].join('\n');
}

const THAI_DESCRIPTION = new Map([
  ['used car', 'รถยนต์เก่า'],
  ['household goods', 'ของใช้ในบ้าน'],
  ['live plants', 'ต้นไม้มีชีวิต'],
  ['empty container', 'ตู้เปล่า'],
]);

const formatNumber = (value) => value == null || value === '' ? '-' : bahtText(value);

function shippingDisplayName(value, names) {
  return clean(value).split(',').map((part) => {
    const name = part.trim();
    const alias = names?.[name.toUpperCase()];
    return typeof alias === 'string' && alias.trim() ? alias.trim() : name;
  }).filter(Boolean).join(', ');
}

export function driverText(job, driver, { freight, backup, shippingNames, places } = {}) {
  const description = clean(job.description);
  const destination = placeName(job.destination, places);
  const category = [destination, THAI_DESCRIPTION.get(description.toLowerCase()) || description].filter(Boolean).join(' - ');
  const shipping = job.plan_shipping_contacts;
  const backupName = clean(backup?.backup_name);
  const backupContact = [backupName && `(${backupName})`, clean(backup?.backup_phone)].filter(Boolean).join(' ');
  const lines = [
    `วันที่รับงาน ${orDash(fmtDate(job.effective_date))}`,
    `BL : ${orDash(job.bl_no)}`,
    `เลขตู้ : ${orDash(job.container_no)}`,
    `ประเภทงาน : ${orDash(category)}`,
    `น้ำหนักรวมตู้คอนเทนเนอร์ : ${formatNumber(job.job_weights?.kg)}`,
    `ต้นทางปล่อยตู้ : ${orDash(placeName(job.pod || job.origin, places))}`,
    `ชิปปิ้งต้นทาง : ${orDash(shippingDisplayName(shipping?.name || job.shipping_agent, shippingNames))}`,
    `เบอร์ติดต่อชิปปิ้ง : ${orDash(shipping?.phone)}`,
    `ปลายทาง : ${orDash(destination)}`,
    `ค่าบริการ : ${formatNumber(freight)}`,
    `ชื่อพขร. : ${orDash(driver?.name)}`,
    `ทะเบียน : ${platesOf(driver) || '-'}`,
    `โทรศัพท์ : ${orDash(driver?.phone)}`,
    `เบอร์สำรองชิปปิ้งต้นทาง : ${orDash(backupContact)}`,
  ];
  if (clean(backup?.backup_phone)) {
    lines.push(`***มีปัญหาหน้างานเรื่องเอกสารหรือติดต่อชิปปิ้งไม่ได้สามารถติดต่อออฟฟิศ ชิป มี ${backupContact} เพื่อความสะดวกและรวดเร็วค่ะ***`);
  }
  return lines.join('\n');
}

const bankLines = (payee) => [
  `บัญชีธนาคาร : ${orDash(payee?.bank)}`,
  `เลขบัญชี : ${orDash(payee?.account_no)}`,
  `ชื่อบัญชี : ${orDash(payee?.account_name)}`,
];

// rows = [{ bl, container_no, driver, payee: partner_payees {bank, account_no, account_name} | null, net }]
export function disburseText(day, rows) {
  return [`เบิกชำระค่าบริการลากตู้ วันที่ ${thaiDate(day)}`, 'ดังนี้', ...rows.flatMap((r, i) => [
    ...(i ? [''] : []), `${i + 1}.`,
    `BL : ${orDash(r.bl)}`,
    `เลขตู้ : ${orDash(r.container_no)}`,
    `ชื่อพขร : ${orDash(r.driver?.name)}`,
    `ทะเบียน : ${platesOf(r.driver) || '-'}`,
    ...bankLines(r.payee),
    `ยอดโอน : ${bahtText(r.net)} บาท`,
  ])].join('\n');
}

// วันที่ในหัวข้อ = วันที่ตั้งเบิกรอบนั้น · date = วันรับตู้
export function extraDisburseText({ no, requested_on, bl, container_no, date, driver, item, payee, net }) {
  return [`เบิกชำระค่าบริการลากตู้เพิ่มเติม รอบที่ ${no} วันที่ ${thaiDate(requested_on)}`, 'ดังนี้',
    `BL : ${orDash(bl)}`,
    `เลขตู้ : ${orDash(container_no)}`,
    `วันที่รับตู้ : ${thaiDate(date)}`,
    `ชื่อพขร : ${orDash(driver?.name)}`,
    `ทะเบียน : ${platesOf(driver) || '-'}`,
    `รายการ : ${orDash(item)}`,
    ...bankLines(payee),
    `ยอดโอน : ${bahtText(net)} บาท`,
  ].join('\n');
}

export function companyDisburseText(day, rows) {
  return [`เบิกเงินทดรองจ่ายรถบริษัท วันที่ ${thaiDate(day)}`, 'ดังนี้', ...rows.flatMap((r, i) => [
    ...(i ? [''] : []), `${i + 1}.`,
    `BL : ${orDash(r.bl)}`,
    `เลขตู้ : ${orDash(r.container_no)}`,
    `ชื่อพขร : ${orDash(r.driver?.name)}`,
    `ทะเบียน : ${platesOf(r.driver) || '-'}`,
    `เงินทดรองจ่าย : ${bahtText(r.amount)} บาท`,
    ...(r.rate ? [`ยอดโอน : ${bahtText(r.net)} บาท`] : []),
  ])].join('\n');
}
