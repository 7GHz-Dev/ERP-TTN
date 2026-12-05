import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, login, logout, cleanup, sql } from './fixtures.js';

test.afterAll(cleanup);

test('admin creates a sale user who lands on /sale and cannot open settings', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'ตั้งค่า' })).toBeVisible();

  const password = randomUUID();
  const form = page.locator('#user-form');
  await form.getByLabel('ชื่อผู้ใช้').fill('t_e2e_sale');
  await form.getByLabel('ชื่อที่แสดง').fill('ทดสอบ e2e');
  await form.getByLabel('บทบาท').selectOption('sale');
  await form.getByLabel('รหัสผ่าน').fill(password);
  await form.getByRole('button', { name: 'เพิ่มผู้ใช้' }).click();
  await expect(page.locator('#users')).toContainText('t_e2e_sale');

  await logout(page);
  await login(page, { username: 't_e2e_sale', password });
  await expect(page).toHaveURL(/\/sale$/);
  await expect(page.locator('header')).toContainText('ทดสอบ e2e');
  await expect(page.getByRole('link', { name: 'ตั้งค่า' })).toHaveCount(0);
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/sale$/);
});

test('admin adds a Service Type and deletes it', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Service Type' }).click();
  const add = page.locator('#lookup-form');
  await add.getByLabel('ชื่อ').fill('TEST Type');
  await add.getByRole('button', { name: 'เพิ่ม' }).click();
  const row = page.locator('#lookups tr', { hasText: 'TEST Type' });
  await expect(row).toHaveCount(1);
  expect((await sql(`select count(*)::int n from public.lookups where kind = 'service_type' and label = 'TEST Type'`))[0].n).toBe(1);
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'ลบ' }).click();
  await expect(row).toHaveCount(0);
});

test('admin cannot disable their own account', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.goto('/settings');
  const me = page.locator('#users tr', { hasText: 't_admin' });
  page.once('dialog', (d) => d.accept());
  await me.getByRole('button', { name: 'ปิดใช้งาน' }).click();
  await expect(page.locator('.toast')).toContainText('ต้องมี admin อย่างน้อย 1 คน');
  const [p] = await sql(`select active from public.profiles where username = 't_admin'`);
  expect(p.active).toBe(true);
});
