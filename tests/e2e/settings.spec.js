import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, login, logout, cleanup, sql } from './fixtures.js';

test.afterAll(cleanup);

test('settings is a list of topics; each topic has the same add / edit / list layout', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'ตั้งค่า', level: 1 })).toBeVisible();
  const topics = page.getByRole('tablist', { name: 'หัวข้อการตั้งค่า' }).getByRole('tab');
  // แท็บแนวนอนพร้อมจำนวนรายการ (แบบ B-12)
  await expect(topics).toHaveText([/^ผู้ใช้\d+$/, /^ลูกค้า\d+$/, /^สถานที่\d+$/, /^Service Type\d+$/, /^Description\d+$/, /^สายเรือ\d+$/, /^หัวข้อรายได้\d+$/, /^หน่วย \(Unit\)\d+$/]);
  await expect(page.locator('#panel h2')).toHaveText('ผู้ใช้');
  // หัวข้อผู้ใช้มีกล่องสิทธิ์ของแต่ละบทบาท · หัวข้ออื่นไม่มี
  const perm = page.getByRole('complementary', { name: 'บทบาทแก้อะไรได้บ้าง' });
  await expect(perm.locator('tbody tr')).toHaveCount(7);
  // 3 ตำแหน่งของ Transport plan: Fleet Officer กรอกน้ำหนักจริง · Fleet Manager ทำได้ทั้งของ Senior และ Officer
  // จัดการ พขร. (คอลัมน์ พขร.): Fleet Officer แก้ · Senior Fleet แก้ข้อมูลคนขับและรถ
  await expect(perm.locator('thead th')).toHaveText(['บทบาท', 'Sale', 'บัญชี', 'แพลน', 'พขร.', 'รายได้', 'ตั้งค่า']);
  await expect(perm.locator('tbody tr', { hasText: 'Senior Fleet' }).locator('td')).toHaveText(['—', '—', 'แก้', 'แก้⁵', '—', '—']);
  await expect(perm.locator('tbody tr', { hasText: 'Fleet Officer' }).locator('td')).toHaveText(['—', '—', 'น้ำหนัก³', 'แก้', '—', '—']);
  await expect(perm.locator('tbody tr', { hasText: 'Sale KOLA' }).locator('td')).toHaveText(['แก้¹', '—', 'ดู', '—', 'แก้', '—']);
  await expect(perm).toContainText('— = เปิดหน้านั้นไม่ได้');
  await expect(perm.locator('tbody tr', { hasText: 'Fleet Manager' }).locator('td')).toHaveText(['ดู', 'ดู', 'แก้⁴', 'แก้', 'ดู', '—']);
  await expect(perm).toContainText('³ Fleet Officer กรอกน้ำหนักจริงในหน้าแพลน');
  await expect(perm).toContainText('⁴ Fleet Manager ทำได้ทุกอย่างของ Senior Fleet และ Fleet Officer');
  // ไม่มีช่องกรอกค้างในตาราง แก้ผ่านปุ่ม "แก้ไข"
  await expect(page.locator('#rows input, #rows select')).toHaveCount(0);
  await page.getByRole('tab', { name: 'สถานที่' }).click();
  await expect(page.locator('#panel h2')).toHaveText('สถานที่');
  await expect(perm).toBeHidden();
  await expect(page).toHaveURL(/topic=place/);
  await page.getByLabel('ค้นหาในหัวข้อนี้').fill('MSFZ');
  await expect(page.locator('#rows tr')).toHaveCount(1);
});

test('admin creates a sale user who lands on /sale and cannot open settings', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.goto('/settings');
  const password = randomUUID();
  await page.getByRole('button', { name: '+ เพิ่มผู้ใช้' }).click();
  const form = page.locator('#editor');
  await form.getByLabel('ชื่อผู้ใช้').fill('t_e2e_sale');
  await form.getByLabel('ชื่อที่แสดง').fill('ทดสอบ e2e');
  await form.getByLabel('บทบาท').selectOption('sale');
  await form.getByLabel('รหัสผ่าน').fill(password);
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.locator('#rows')).toContainText('t_e2e_sale');
  await expect(form).toBeHidden();

  // แก้ชื่อที่แสดงผ่านปุ่มแก้ไข
  await page.locator('#rows tr', { hasText: 't_e2e_sale' }).getByRole('button', { name: 'แก้ไข' }).click();
  await expect(form.getByLabel('ชื่อผู้ใช้')).toBeDisabled();
  await form.getByLabel('ชื่อที่แสดง').fill('ทดสอบ e2e แก้แล้ว');
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.locator('#rows tr', { hasText: 't_e2e_sale' })).toContainText('ทดสอบ e2e แก้แล้ว');

  await logout(page);
  await login(page, { username: 't_e2e_sale', password });
  await expect(page).toHaveURL(/\/sale$/);
  await expect(page.locator('header')).toContainText('ทดสอบ e2e แก้แล้ว');
  await expect(page.getByRole('link', { name: 'ตั้งค่า' })).toHaveCount(0);
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/sale$/);
});

test('admin adds a Service Type, renames it, and deletes it', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.goto('/settings?topic=service_type');
  await page.getByRole('button', { name: '+ เพิ่ม Service Type' }).click();
  const form = page.locator('#editor');
  await form.getByLabel('ชื่อ', { exact: true }).fill('TEST Type');
  await form.getByRole('button', { name: 'บันทึก' }).click();
  const row = (t) => page.locator('#rows tr', { hasText: t });
  await expect(row('TEST Type')).toHaveCount(1);
  await row('TEST Type').getByRole('button', { name: 'แก้ไข' }).click();
  await form.getByLabel('ชื่อ', { exact: true }).fill('TEST Type 2');
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row('TEST Type 2')).toHaveCount(1);
  expect((await sql(`select count(*)::int n from public.lookups where kind = 'service_type' and label = 'TEST Type 2'`))[0].n).toBe(1);
  page.once('dialog', (d) => d.accept());
  await row('TEST Type 2').getByRole('button', { name: 'ลบ' }).click();
  await expect(row('TEST Type')).toHaveCount(0);
});

test('admin cannot disable their own account', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.goto('/settings');
  const me = page.locator('#rows tr', { hasText: 't_admin' });
  page.once('dialog', (d) => d.accept());
  await me.getByRole('button', { name: 'ปิดใช้งาน' }).click();
  await expect(page.locator('.toast')).toContainText('ต้องมี admin อย่างน้อย 1 คน');
  const [p] = await sql(`select active from public.profiles where username = 't_admin'`);
  expect(p.active).toBe(true);
});

// ช่อง — ในตารางบทบาท = ไม่มีในเมนู และเปิดตรง ๆ แล้วกลับหน้าแรกของบทบาท (ผู้ใช้กำหนด 14 ธ.ค. 69)
test('roles only see and open the pages the role table allows', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: 'เมนูหลัก' }).getByRole('link');
  await loginAs(page, 'planner');
  await page.goto('/plan');
  await expect(nav).toHaveText(['Transport plan', 'งานทั้งหมด', 'จัดการ พขร.']);
  for (const p of ['/sale', '/account', '/revenue', '/settings']) {
    await page.goto(p);
    await expect(page, p).toHaveURL(/\/plan$/);
  }
  await logout(page);
  await loginAs(page, 'readiness');
  await page.goto('/revenue');
  await expect(page).toHaveURL(/\/fleet-data$/);
  await expect(nav).toHaveText(['Transport plan', 'งานทั้งหมด', 'จัดการ พขร.']);
  await logout(page);
  await loginAs(page, 'sale');
  await page.goto('/fleet-data');
  await expect(page).toHaveURL(/\/sale$/);
  await expect(nav).toHaveText(['Sale', 'Transport plan', 'รูปแบบรายได้']);
  await page.goto('/account');
  await expect(page).toHaveURL(/\/sale$/);
  await logout(page);
  await loginAs(page, 'account');
  await page.goto('/fleet-data');
  await expect(page).toHaveURL(/\/fleet-data$/);
  await expect(nav).toHaveText(['Sale', 'บัญชี', 'Transport plan', 'งานทั้งหมด', 'จัดการ พขร.', 'รูปแบบรายได้']);
});

// ทุกหน้ากว้างเต็มหน้าจอ (ผู้ใช้กำหนด 14 ธ.ค. 69 · เดิมจำกัด 1600px)
test('every page fills the browser width', async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 900 });
  await loginAs(page, 'admin');
  for (const p of ['/sale', '/account', '/plan', '/all-jobs', '/fleet-data', '/revenue', '/settings']) {
    await page.goto(p);
    await expect(page.locator('main.page'), p).toBeVisible();
    await expect(page.locator('.app-header .in'), p).toBeVisible();
    const [main, head] = await page.evaluate(() => [
      document.querySelector('main.page').getBoundingClientRect().width,
      document.querySelector('.app-header .in').getBoundingClientRect().width,
    ]);
    expect(main, p).toBeGreaterThan(2000);
    expect(head, p).toBeGreaterThan(2000);
  }
});
