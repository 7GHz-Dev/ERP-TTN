// ลิงก์เช็คน้ำหนักจริงที่เว็บท่าเรือ ตามเลขท่าเรือ (jobs.pod) ของงาน · หน้า Transport plan
// fill: ใส่เลขตู้ / BL ใน URL ให้แล้ว · ไม่มี fill = เปิดหน้าค้นหา (หน้าเว็บคัดลอกเลขตู้ไว้ให้วาง)
const q = encodeURIComponent;
const clean = (s) => String(s ?? '').trim();

// Siam Commercial ค้นด้วย BL: งานที่ BL มีวงเล็บ เช่น KG...(AMP0000000) ใช้ BL ในวงเล็บ
const blOf = (bl) => clean(bl).match(/\(([^()]+)\)\s*$/)?.[1]?.trim() || clean(bl);

export const TERMINALS = [
  { name: 'LCB1', codes: ['A0', 'B1'], fill: (j) => `https://www.lcb1.com/en/main/quicksearch/container?containerNumber=${q(j.container)}` },
  { name: 'LCIT', codes: ['A1', 'A4', 'A5', 'B5', 'C3', 'C4', 'C5'], fill: (j) => `https://www.lcit.com/searchContainer?cntr_no=${q(j.container)}` },
  { name: 'Hutchison', codes: ['A2', 'A3', 'C1', 'C2', 'D1', 'D2'], url: 'https://online.hutchisonports.co.th/hptpcs/f?p=114:15:0' },
  { name: 'Evergreen (B2)', codes: ['B2'], url: 'https://ct.shipmentlink.com/servlet/TDB1_CargoTracking.do' },
  { name: 'ESCO', codes: ['B3'], url: 'https://www.esco.co.th/costestimate/ContainerTracking.php' },
  { name: 'TIPS', codes: ['B4'], fill: (j) => `https://www.tips.co.th/Mvnt/B4/Cont?mvnt_b4cont=${q(j.container)}` },
  { name: 'KERRY', codes: ['KERRY'], url: 'https://terminaltracking.ksp.kln.com/ContainerQuickSearch/Index' },
  { name: 'SIAM COMMERCIAL', codes: ['SIAMCSP', 'SIAMCOMMERCIAL'], by: 'bl',
    fill: (j) => `http://182.52.90.106:7543/track/index.php?container=&booking=&bl=${q(blOf(j.bl))}` },
];

// เลขท่าเรือ → รหัสท่า: "C1C2" → C1, C2 · "A4-A5" → A4, A5 · "2853 (SiamCSP)" → SIAMCSP
function codesOf(pod) {
  const text = clean(pod).toUpperCase();
  const inBrackets = text.match(/\(([^()]+)\)/)?.[1];
  if (inBrackets) return [inBrackets.replace(/\s+/g, '')];
  const whole = text.replace(/\s+/g, '');
  return [whole, ...(whole.match(/[A-D]\d/g) || [])];
}

// { name, url, prefilled, copy: ข้อความที่คัดลอกไว้วางในช่องค้นหา, by: 'container' | 'bl' } | null
export function weightCheckLink({ pod, container_no, bl_no } = {}) {
  const codes = codesOf(pod);
  const t = TERMINALS.find((x) => x.codes.some((c) => codes.includes(c)));
  if (!t) return null;
  const job = { container: clean(container_no), bl: clean(bl_no) };
  const by = t.by || 'container';
  const key = by === 'bl' ? blOf(job.bl) : job.container;
  if (t.fill && key) return { name: t.name, url: t.fill(job), prefilled: true, copy: key, by };
  return { name: t.name, url: t.url || new URL(t.fill({ container: '', bl: '' })).origin, prefilled: false, copy: key, by };
}
