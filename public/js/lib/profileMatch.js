// จับคู่งานกับรูปแบบรายได้: ลูกค้า (หรือทุกลูกค้า) + ต้นทาง + ปลายทาง + Service Type + Description
// รูปแบบเฉพาะลูกค้าชนะ "ทุกลูกค้า" · ใช้เฉพาะรูปแบบที่เปิดใช้งาน

const FIELDS = [
  ['origin', 'ต้นทาง'],
  ['destination', 'ปลายทาง'],
  ['service_type', 'Service Type'],
  ['description', 'Description'],
];

export function profileWhyNot(job, profile) {
  const out = [];
  if (profile.customer && profile.customer !== job.customer) out.push('ลูกค้า');
  for (const [k, label] of FIELDS) if ((profile[k] || '') !== (job[k] || '')) out.push(label);
  return out;
}

export function matchProfile(job, profiles) {
  const ok = (profiles || []).filter((p) => p.status === 'active' && profileWhyNot(job, p).length === 0);
  return ok.find((p) => p.customer) || ok[0] || null;
}
