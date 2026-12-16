// ข้อความคัดลอกจากหน้า Transport plan
//   shipmeText  ทั้ง BL ทุกตู้ เรียงเลข 1. 2. 3. — ส่งให้ SHIPME
//   driverText  หัวข้อของ BL เดียวกัน + ตู้ของ พขร. คนนั้น — ส่งให้ พขร. รายคน
//   disburseText  ตั้งเบิกค่าลากตู้รถร่วมของวันนั้น พร้อมบัญชีผู้รับเงินและยอดโอน (หลังหัก ณ ที่จ่าย)
// group = { bl, port, destination, rows: [{ container_no, driver }] } · driver = แถว drivers พร้อม heads(plate, province, trailers(plate, province))
import { bahtText, thaiDate } from './planCost.js';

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

const heading = (g) => [`ชุด ${g.rows.length} ตู้`, `BL : ${orDash(g.bl)}`, `PORT : ${orDash(g.port)}`, `ปลายทาง : ${orDash(g.destination)}`];
const block = (r) => [
  `เลขตู้ : ${orDash(r.container_no)}`,
  `ชื่อ พขร : ${orDash(r.driver?.name)}`,
  `ทะเบียน : ${platesOf(r.driver) || '-'}`,
  `โทรศัพท์ : ${orDash(r.driver?.phone)}`,
];

export function shipmeText(group) {
  return [...heading(group), ...group.rows.flatMap((r, i) => ['', `${i + 1}.`, ...block(r)])].join('\n');
}

export function driverText(group, row) {
  return [...heading(group), '', ...block(row)].join('\n');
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
