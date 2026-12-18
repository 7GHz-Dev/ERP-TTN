// อ่านข้อความในสลิปด้วย Google Drive OCR — วิธีเดียวกับ SHIPME (v2/src/lib/drive-ocr.ts) · ฟรี ไม่ต้องเปิด billing
// อัปไฟล์ขึ้น Drive โดยสั่งแปลงเป็น Google Doc + ocrLanguage=th → export เป็นข้อความ → ลบไฟล์ชั่วคราวทิ้ง
// ใช้ OAuth ของบัญชี Google (GOOGLE_OAUTH_CLIENT_ID / _SECRET / _REFRESH_TOKEN ใน Vercel)
// (ไฟล์ที่ขึ้นต้นด้วย _ ใน api/ ไม่ถูก Vercel ทำเป็น endpoint)

export const MAX_BYTES = 4 * 1024 * 1024; // Vercel รับ body ได้ราว 4.5 MB — เบราว์เซอร์ย่อรูปก่อนส่งอยู่แล้ว
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const DOC_MIME = 'application/vnd.google-apps.document';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export const ocrConfigured = (env) =>
  Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET && env.GOOGLE_OAUTH_REFRESH_TOKEN);

// data URL → { bytes, contentType } · ตรวจชนิดและขนาด
export function readImage(dataUrl) {
  const m = /^data:([^;,]+)?(?:;base64)?,(.*)$/s.exec(String(dataUrl || ''));
  if (!m || !m[2]) throw new Error('ไม่มีไฟล์สลิป');
  const contentType = (m[1] || '').toLowerCase();
  if (!TYPES.includes(contentType)) throw new Error('ไฟล์สลิปต้องเป็น JPG, PNG, WEBP หรือ PDF');
  const bytes = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!bytes.length) throw new Error('ไม่มีไฟล์สลิป');
  if (bytes.length > MAX_BYTES) throw new Error('ไฟล์สลิปใหญ่เกิน 4 MB');
  return { bytes, contentType };
}

// Drive ต้องการ metadata กับตัวไฟล์ในคำขอเดียว (multipart/related)
export function multipart(metadata, bytes, contentType) {
  const boundary = `slip${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`
    + `${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`);
  return { boundary, body: Buffer.concat([head, bytes, Buffer.from(`\r\n--${boundary}--`)]) };
}

let cached = null; // access token อายุราว 1 ชั่วโมง — ใช้ซ้ำระหว่างคำขอใน instance เดียวกัน

async function accessToken(env) {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_OAUTH_CLIENT_ID, client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      refresh_token: env.GOOGLE_OAUTH_REFRESH_TOKEN, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await r.json().catch(() => null);
  if (!r.ok || !body?.access_token) {
    const reason = body?.error_description || body?.error || `HTTP ${r.status}`;
    const hint = /expired or revoked|invalid_grant/i.test(String(reason)) ? ' — refresh token หมดอายุ ต้องขอใหม่แล้วใส่ใน Vercel' : '';
    throw new Error(`ขอสิทธิ์ Google ไม่สำเร็จ: ${reason}${hint}`);
  }
  cached = { token: body.access_token, expiresAt: Date.now() + 3600 * 1000 };
  return cached.token;
}

export async function driveOcrText(env, { bytes, contentType }) {
  const token = await accessToken(env);
  const { boundary, body } = multipart({ name: `ttn_slip_ocr_${Date.now()}`, mimeType: DOC_MIME }, bytes, contentType);
  const up = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=th&fields=id', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/related; boundary=${boundary}` },
    body,
    signal: AbortSignal.timeout(45000),
  });
  const created = await up.json().catch(() => null);
  if (!up.ok || !created?.id) {
    const reason = created?.error?.message || `HTTP ${up.status}`;
    if (/rate limit|quota|limit exceeded/i.test(reason)) throw new Error(`Google OCR ใช้โควตาเกินชั่วคราว รอสักครู่แล้วลองใหม่ (${reason})`);
    throw new Error(`Google OCR อัปโหลดไม่สำเร็จ: ${reason}`);
  }
  try {
    const out = await fetch(`https://www.googleapis.com/drive/v3/files/${created.id}/export?mimeType=text/plain`,
      { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
    if (!out.ok) {
      const reason = await out.json().catch(() => null);
      throw new Error(`Google OCR อ่านเอกสารไม่สำเร็จ: ${reason?.error?.message || `HTTP ${out.status}`}`);
    }
    return await out.text();
  } finally {
    // ลบไม่สำเร็จไม่ต้องทำให้คำขอพัง แค่เหลือไฟล์ชั่วคราวใน Drive
    await fetch(`https://www.googleapis.com/drive/v3/files/${created.id}`, {
      method: 'DELETE', headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
    }).catch(() => {});
  }
}
