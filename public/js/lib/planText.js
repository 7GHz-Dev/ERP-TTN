// ข้อความคัดลอกจากหน้า Transport plan
//   shipmeText  ทั้ง BL ทุกตู้ เรียงเลข 1. 2. 3. — ส่งให้ SHIPME
//   driverText  หัวข้อของ BL เดียวกัน + ตู้ของ พขร. คนนั้น — ส่งให้ พขร. รายคน
// group = { bl, port, destination, rows: [{ container_no, driver }] } · driver = แถว drivers พร้อม heads(plate, province, trailers(plate, province))
const clean = (s) => String(s ?? '').trim();
const orDash = (s) => clean(s) || '-';
const plate = (x) => [clean(x?.plate), clean(x?.province)].filter(Boolean).join(' ');

// ทะเบียน: รถบริษัท = หัวลาก + จังหวัด - หาง + จังหวัด · รถร่วม = ข้อความทะเบียนที่กรอกไว้
export function platesOf(driver) {
  if (!driver) return '';
  if (!driver.heads) return clean(driver.plate_text);
  const t = driver.heads.trailers;
  return [plate(driver.heads), plate(Array.isArray(t) ? t[0] : t)].filter(Boolean).join(' - ');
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
