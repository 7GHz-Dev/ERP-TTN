import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql } from './fixtures.js';

// ลูกค้าทดสอบเฉพาะรอบนี้ ไม่ชนรูปแบบรายได้จริง
const CUSTOMER = `TEST ลูกค้า ${randomUUID().slice(0, 6)}`;
test.beforeAll(async () => {
  await sql(`insert into public.lookups (kind, label, sort) values ('customer', $1, 99)`, [CUSTOMER]);
});
test.afterAll(cleanup);

async function fillProfile(page) {
  await page.getByLabel('ลูกค้า', { exact: true }).selectOption({ label: CUSTOMER });
  await page.getByLabel('ต้นทาง').selectOption('LCH');
  await page.getByLabel('ปลายทาง').selectOption('MSFZ');
  await page.getByLabel('Service Type').selectOption('Import Cons');
  await page.getByLabel('Description').selectOption('Used car');
  const line = page.locator('[data-line]').first();
  await line.getByLabel('หัวข้อรายได้').selectOption('ค่าขนส่ง');
  await line.getByLabel('จำนวน').fill('1');
  await line.getByLabel('ราคาที่กรอกเป็นแบบ').selectOption('excl');
  await line.getByLabel('ราคา', { exact: true }).fill('23000');
  await line.getByLabel('VAT').selectOption('0');
  await line.getByLabel('หัก ณ ที่จ่าย').selectOption('1');
  await page.getByLabel('เครดิต (วัน)').fill('7');
  await page.getByLabel(/หมายเหตุ/).fill('ค้างคืน 500/คืน');
}

test('sale builds a profile by hand, sees the 5 amounts, activates; a duplicate is refused', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/revenue');
  await page.getByLabel('เลขที่ใบเสนอราคา').fill('QT202612040001');
  await page.locator('#pdf-input').setInputFiles({ name: 'QT202612040001.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  await fillProfile(page);
  const parts = page.locator('[data-line]').first().locator('[data-part]');
  await expect(parts).toHaveText(['23,000.00', '0.00', '23,000.00', '230.00', '22,770.00']);

  await page.getByRole('button', { name: 'บันทึกร่าง' }).click();
  await expect(page.locator('#status')).toHaveText('ร่าง');
  await page.getByRole('button', { name: 'เปิดใช้งาน' }).click();
  await expect(page.locator('#status')).toHaveText('ใช้งาน');
  const [p] = await sql(`select status, credit_days, notes, quote_ref, quote_pdf_path from public.revenue_profiles where customer = $1`, [CUSTOMER]);
  expect(p).toMatchObject({ status: 'active', credit_days: 7, notes: 'ค้างคืน 500/คืน', quote_ref: 'QT202612040001' });
  expect(p.quote_pdf_path).toMatch(/\/QT202612040001\.pdf$/);
  await expect(page.locator('#profiles tr', { hasText: CUSTOMER })).toContainText('ใช้งาน');

  await page.getByRole('button', { name: '+ สร้างรูปแบบใหม่' }).click();
  await fillProfile(page);
  await page.getByRole('button', { name: 'บันทึกร่าง' }).click();
  await expect(page.locator('#status')).toHaveText('ร่าง');
  await page.getByRole('button', { name: 'เปิดใช้งาน' }).click();
  await expect(page.locator('.toast.err')).toContainText('มีรูปแบบรายได้ที่ใช้งานอยู่แล้วสำหรับเงื่อนไขนี้');
});

test('planner can view profiles but not edit', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/revenue');
  await expect(page.getByRole('heading', { name: /สร้างรูปแบบรายได้/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'บันทึกร่าง' })).toBeHidden();
});

// ใช้ใบเสนอราคาจริงใน file/ (ไม่อยู่ใน git) · เครื่องที่ไม่มีไฟล์จะข้ามเทสต์นี้
const SAMPLE_QT = 'file/บริษัท ทีทีเอ็น โกลบอล โลจิสติกส์ จำกัด_QT2026120(2).pdf';
test('uploading a TTN quotation fills the profile from the PDF', async ({ page }) => {
  test.skip(!existsSync(SAMPLE_QT), 'ไม่มีไฟล์ใบเสนอราคาตัวอย่าง');
  await loginAs(page, 'sale');
  await page.goto('/revenue');
  await expect(page.locator('#pdf-input')).toBeEnabled();
  await page.locator('#pdf-input').setInputFiles(SAMPLE_QT);
  await expect(page.locator('#quote-read')).toContainText('อ่านจากใบเสนอราคา QT202612040001');
  await expect(page.locator('#quote-read')).toContainText('ตรงกับยอดชำระในไฟล์');
  await expect(page.getByLabel('เลขที่ใบเสนอราคา')).toHaveValue('QT202612040001');
  await expect(page.getByLabel('ลูกค้า', { exact: true })).toHaveValue('KOLA SHIPPING');
  await expect(page.getByLabel('ต้นทาง')).toHaveValue('LCH');
  await expect(page.getByLabel('ปลายทาง')).toHaveValue('MSFZ');
  await expect(page.getByLabel('Service Type')).toHaveValue('Import Cons');
  await expect(page.getByLabel('Description')).toHaveValue('Used car');
  await expect(page.getByLabel('เครดิต (วัน)')).toHaveValue('7');
  await expect(page.getByLabel(/หมายเหตุ/)).toHaveValue(/ค้างคืน/);
  const line = page.locator('[data-line]').first();
  await expect(line.getByLabel('หัวข้อรายได้')).toHaveValue('ค่าขนส่ง');
  await expect(line.locator('[data-part]')).toHaveText(['23,000.00', '0.00', '23,000.00', '230.00', '22,770.00']);
});
