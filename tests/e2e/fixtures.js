// ผู้ใช้ทดสอบ t_<role> สำหรับ e2e (ใช้ตัวช่วยเดียวกับ tests/db) + ล็อกอินผ่านหน้า login
import { expect } from '@playwright/test';
import { asRole, passwordOf, cleanup, sql, idOf, admin } from '../db/helpers.js';

export { cleanup, sql, idOf, admin };

export async function ensureUser(role, username = `t_${role}`) {
  await asRole(role, username);
  return { username, password: passwordOf(username) };
}

// pop-up กระดิ่ง ERP KOLA (js/kola-notices.js) เด้งเมื่อมีรอบจริงรอรับทราบอยู่ในระบบ — บังปุ่มของการทดสอบอื่น
// e2e ซ่อนไว้ (ไม่กดรับทราบ / ปิดรอบจริงแทนผู้ใช้) · ตัวกระดิ่งทดสอบที่ tests/unit/kolaNotices.test.js
const quiet = new WeakSet();
async function hideKolaNoticePopup(page) {
  if (quiet.has(page)) return;
  quiet.add(page);
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style');
      s.textContent = '.kn-overlay { display: none !important; }';
      document.head.append(s);
    });
  });
}

// pop-up คำขอแก้สถานะ พขร. (js/driver-requests.js) เป็นหน้าต่าง modal: คำขอจริงที่รออนุมัติอยู่ในระบบจะบังการทดสอบอื่น
// e2e ถือว่าผู้ใช้ทดสอบเห็นคำขอจริงแล้ว (ไม่อนุมัติ / ไม่ปิดแทนผู้ใช้จริง) · คำขอที่การทดสอบสร้างเองยังเด้งตามปกติ
async function seenRealDriverRequests(page, username) {
  const uid = idOf(username);
  if (!uid) return;
  const rows = await sql(`select r.id from public.driver_day_requests r where r.state = 'pending'
    and not exists (select 1 from auth.users u where u.id = r.created_by and u.email like 't\\_%')`);
  await page.addInitScript(([key, ids]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(ids));
  }, [`ttn-driver-requests-seen:${uid}`, rows.map((r) => r.id)]);
}

export async function login(page, { username, password }) {
  await hideKolaNoticePopup(page);
  await seenRealDriverRequests(page, username);
  await page.goto('/login');
  await page.getByLabel('ชื่อผู้ใช้').fill(username);
  await page.getByLabel('รหัสผ่าน').fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

export async function loginAs(page, role) {
  const u = await ensureUser(role);
  await login(page, u);
  return u;
}

// Fleet Officer ส่งยืนยันรายชื่อพร้อมรับงานของวัน day (หน้า จัดการ พขร.) — ก่อนส่ง แพลนวันนั้นไม่มีรถบริษัทให้เลือก
export async function sendRoster(day) {
  const r = await (await asRole('readiness')).rpc('driver_roster_send', { p_day: day });
  if (r.error) throw r.error;
  return r.data;
}

export async function logout(page) {
  await page.getByRole('button', { name: 'ออกจากระบบ' }).click();
  await expect(page).toHaveURL(/\/login/);
}
