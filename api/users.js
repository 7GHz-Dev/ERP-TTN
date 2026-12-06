// Vercel Function: จัดการผู้ใช้ (เฉพาะ admin ที่เปิดใช้งาน) ด้วย SUPABASE_SECRET_KEY
// POST /api/users  { action: 'create'|'update'|'reset'|'disable'|'enable'|'delete', ... }
// Authorization: Bearer <access_token ของผู้เรียก>
import { createClient } from '@supabase/supabase-js';
import { adminGuardError } from './_adminGuard.js';

const ROLES = ['admin', 'sale_kola', 'sale', 'account', 'manager', 'planner', 'readiness'];
const DOMAIN = 'users.ttn.internal';
const BAN = '876000h';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => { throw new HttpError(400, m); };

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) bad('รหัสผ่านต้องยาวอย่างน้อย 8 ตัว');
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
    const callerId = who.user.id;
    const { data: me } = await sb.from('profiles').select('role, active').eq('id', callerId).maybeSingle();
    if (!me || !me.active || me.role !== 'admin') throw new HttpError(403, 'เฉพาะผู้ดูแลระบบ');

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { action } = body;

    if (action === 'create') {
      const username = String(body.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{2,32}$/.test(username)) bad('ชื่อผู้ใช้ใช้ได้เฉพาะ a-z 0-9 . _ - ยาว 2–32 ตัว');
      if (!ROLES.includes(body.role)) bad('บทบาทไม่ถูกต้อง');
      checkPassword(body.password);
      const { data, error } = await sb.auth.admin.createUser({ email: `${username}@${DOMAIN}`, password: body.password, email_confirm: true });
      if (error) bad(/already/i.test(error.message) ? 'ชื่อผู้ใช้นี้มีอยู่แล้ว' : error.message);
      const { error: pErr } = await sb.from('profiles').insert({
        id: data.user.id, username, display_name: String(body.display_name || username).trim(), role: body.role, active: true,
      });
      if (pErr) { await sb.auth.admin.deleteUser(data.user.id); bad(pErr.message); }
      return res.status(200).json({ ok: true, id: data.user.id });
    }

    const id = body.id;
    if (!id) bad('ไม่ได้ระบุผู้ใช้');
    const { data: target } = await sb.from('profiles').select('id, role, active').eq('id', id).maybeSingle();
    if (!target) throw new HttpError(404, 'ไม่พบผู้ใช้');
    if (action === 'update' && !ROLES.includes(body.role)) bad('บทบาทไม่ถูกต้อง');

    const { data: admins } = await sb.from('profiles').select('id').eq('role', 'admin').eq('active', true);
    const guard = adminGuardError({ callerId, targetId: id, action, newRole: body.role, activeAdminIds: (admins || []).map((a) => a.id) });
    if (guard) bad(guard);

    if (action === 'update') {
      const { error } = await sb.from('profiles').update({ display_name: String(body.display_name || '').trim(), role: body.role }).eq('id', id);
      if (error) bad(error.message);
    } else if (action === 'reset') {
      checkPassword(body.password);
      const { error } = await sb.auth.admin.updateUserById(id, { password: body.password });
      if (error) bad(error.message);
    } else if (action === 'disable' || action === 'enable') {
      const on = action === 'enable';
      const { error } = await sb.from('profiles').update({ active: on }).eq('id', id);
      if (error) bad(error.message);
      const { error: bErr } = await sb.auth.admin.updateUserById(id, { ban_duration: on ? 'none' : BAN });
      if (bErr) bad(bErr.message);
    } else if (action === 'delete') {
      const { error } = await sb.auth.admin.deleteUser(id);
      if (error) bad(error.message);
    } else {
      bad('ไม่รู้จักคำสั่งนี้');
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message || String(e) });
  }
}
