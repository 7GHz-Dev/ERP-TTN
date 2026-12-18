// จำนวนเงินเป็นตัวอักษรภาษาไทย (แบบ BAHTTEXT): 1540.5 → หนึ่งพันห้าร้อยสี่สิบบาทห้าสิบสตางค์
const DIGITS = ['ศูนย์','หนึ่ง','สอง','สาม','สี่','ห้า','หก','เจ็ด','แปด','เก้า'];
const PLACES = ['','สิบ','ร้อย','พัน','หมื่น','แสน'];

// เลข 0–999999 · หลักหน่วยเป็น 1 และมีหลักอื่นในกลุ่ม → "เอ็ด"
function group(n) {
  const s = String(n);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const d = Number(s[i]), place = s.length - 1 - i;
    if (!d) continue;
    if (place === 1 && d === 1) out += 'สิบ';
    else if (place === 1 && d === 2) out += 'ยี่สิบ';
    else if (place === 0 && d === 1 && s.length > 1) out += 'เอ็ด';
    else out += DIGITS[d] + PLACES[place];
  }
  return out;
}

function words(n) {
  if (n >= 1000000) return words(Math.floor(n / 1000000)) + 'ล้าน' + (n % 1000000 ? group(n % 1000000) : '');
  return group(n);
}

export function bahtText(value) {
  const s = String(value ?? '').trim().replace(/,/g, '');
  if (!s || !Number.isFinite(Number(s))) return '';
  const cents = Math.round(Number(s) * 100);
  const baht = Math.floor(cents / 100), satang = cents % 100;
  if (!baht && !satang) return 'ศูนย์บาทถ้วน';
  return (baht ? words(baht) + 'บาท' : '') + (satang ? words(satang) + 'สตางค์' : 'ถ้วน');
}
