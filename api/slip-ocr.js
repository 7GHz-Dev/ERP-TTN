// Vercel Function: อ่านข้อความในสลิปโอนเงินด้วย Google Drive OCR (แบบ SHIPME ส่วนปิดบัญชีชิปปิ้ง)
// POST /api/slip-ocr  { image: 'data:image/jpeg;base64,...' }  · Authorization: Bearer <access_token ของผู้เรียก>
// ตอบ { ok: true, text } — แยกยอด / วันที่ / เลขรายการ / ธนาคาร และตรวจเทียบใบเบิกที่เบราว์เซอร์ (public/js/lib/slipText.js)
// ใช้ได้เฉพาะ บัญชี และ admin (คนออกใบเบิกเงินทดรองจ่าย)
import { createClient } from '@supabase/supabase-js';
import { ocrConfigured, readImage, driveOcrText } from './_driveOcr.js';

const ROLES = ['account', 'admin'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'ใช้ POST เท่านั้น');
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!url || !key) throw new HttpError(500, 'ระบบยังไม่ได้ตั้งค่าคีย์ฝั่งเซิร์ฟเวอร์');
    const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) throw new HttpError(401, 'กรุณาเข้าสู่ระบบ');
    const { data: who, error: whoErr } = await sb.auth.getUser(token);
    if (whoErr || !who?.user) throw new HttpError(401, 'กรุณาเข้าสู่ระบบใหม่');
    const { data: me } = await sb.from('profiles').select('role, active').eq('id', who.user.id).maybeSingle();
    if (!me || !me.active || !ROLES.includes(me.role)) throw new HttpError(403, 'เฉพาะฝ่ายบัญชีและผู้ดูแลระบบ');

    if (!ocrConfigured(process.env)) throw new HttpError(503, 'ยังไม่ได้ตั้งค่า Google OCR ในระบบ');
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    let file;
    try { file = readImage(body.image); } catch (e) { throw new HttpError(400, e.message); }
    const text = await driveOcrText(process.env, file);
    return res.status(200).json({ ok: true, text });
  } catch (e) {
    return res.status(e.status || 502).json({ ok: false, error: e.message || 'อ่านสลิปไม่สำเร็จ' });
  }
}
