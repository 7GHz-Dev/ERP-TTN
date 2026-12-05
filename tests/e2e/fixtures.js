// ผู้ใช้ทดสอบ t_<role> สำหรับ e2e (ใช้ตัวช่วยเดียวกับ tests/db) + ล็อกอินผ่านหน้า login
import { expect } from '@playwright/test';
import { asRole, passwordOf, cleanup, sql, idOf, admin } from '../db/helpers.js';

export { cleanup, sql, idOf, admin };

export async function ensureUser(role, username = `t_${role}`) {
  await asRole(role, username);
  return { username, password: passwordOf(username) };
}

export async function login(page, { username, password }) {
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

export async function logout(page) {
  await page.getByRole('button', { name: 'ออกจากระบบ' }).click();
  await expect(page).toHaveURL(/\/login/);
}
