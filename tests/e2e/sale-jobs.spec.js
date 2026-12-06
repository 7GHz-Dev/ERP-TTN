import { test, expect } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql, admin, logout } from './fixtures.js';

const tag = randomUUID().slice(0, 6).toUpperCase();
const CUSTOMER = `TEST ลูกค้า ${tag}`;
const BL = `TESTBL${tag}`;
const N = String(Date.now()).slice(-6); // เลขตู้ต้องเป็น 4 ตัวอักษร + 7 ตัวเลข
test.beforeAll(async () => {
  await sql(`insert into public.lookups (kind, label, sort) values ('customer', $1, 99)`, [CUSTOMER]);
});
test.afterAll(cleanup);

const yymm = () => {
  const d = new Date(Date.now() + 7 * 3600e3);
  return String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, '0');
};

async function openForm(page) {
  await page.getByRole('button', { name: '+ เปิดงานใหม่' }).click();
  return page.getByRole('dialog', { name: /เปิดงานใหม่/ });
}

async function fill(form, { bl, description = 'Used car', containers }) {
  await form.getByLabel('Service Type').selectOption('Import Cons');
  await form.getByLabel('Description').selectOption(description);
  await form.getByLabel('Customer Name').selectOption({ label: CUSTOMER });
  await form.getByLabel('BL / Booking No.').fill(bl);
  await form.getByLabel('Effective Date').fill('2026-12-20');
  await form.getByLabel('Origin').selectOption('LCH');
  await form.getByLabel('Destination').selectOption('MSFZ');
  await form.getByLabel(/Container No\./).fill(containers);
}

test('sale opens a TR with two containers → two Draft jobs under one BL', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/sale');
  const form = await openForm(page);
  await fill(form, { bl: BL, containers: `TSTU${N}1  27,040\nTSTU${N}2\t27040` });
  await form.getByRole('button', { name: 'บันทึกงาน', exact: true }).click();
  await expect(form).toBeHidden();
  const group = page.locator('tbody[data-bl]', { hasText: BL });
  await expect(group.locator('tr[data-job]')).toHaveCount(2);
  await expect(group.locator('tr[data-job]').first()).toContainText(new RegExp(`TR${yymm()}\\d{4}`));
  await expect(group.locator('tr[data-job]', { hasText: 'Draft' })).toHaveCount(2);
  const rows = await sql(`select status, cargo_weight_kg::float w from public.jobs where bl_no = $1`, [BL]);
  expect(rows).toEqual([{ status: 'draft', w: 27040 }, { status: 'draft', w: 27040 }]);
});

test('a job without Description waits for info', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/sale');
  const form = await openForm(page);
  await fill(form, { bl: `${BL}W`, description: '', containers: `TSTU${N}3` });
  await form.getByRole('button', { name: 'บันทึกงาน', exact: true }).click();
  await expect(page.locator('tbody[data-bl]', { hasText: `${BL}W` }).locator('tr[data-job]')).toContainText('รอข้อมูล');
});

test('a KOLA container shows the badge; a cancelled job leaves the Draft filter', async ({ page }) => {
  const key = randomUUID();
  await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [createHash('sha256').update(key).digest('hex')]);
  const anonUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const r = await fetch(`${anonUrl}/rest/v1/rpc/kola_receive_plan`, {
    method: 'POST',
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ p_key: key, p_rows: [
      { source_ref: `TEST-${tag}`, source_job_no: 'KJ-1', container_no: `KOLU${N}9`, plan_date: '2026-12-21', bl_no: `${BL}K`, customer: 'Unknown' },
      // แถวจากเมนู "ทดสอบส่งแพลน → ERP TTN" ของ KOLA (test: true)
      { source_ref: `TEST-${tag}-T`, source_job_no: 'KJ-2', container_no: `KOLU${N}8`, plan_date: '2026-12-21', bl_no: `${BL}K`, customer: 'Unknown', test: true },
    ] }),
  });
  expect(r.status).toBe(200);
  void admin;

  // งาน KOLA อยู่ที่ Sale KOLA เท่านั้น
  await loginAs(page, 'sale_kola');
  await page.goto('/sale');
  await page.getByRole('button', { name: /^จาก KOLA/ }).click();
  await expect(page.locator('tr[data-job]', { hasText: `KOLU${N}9` })).toContainText('จาก KOLA');
  // งานที่ KOLA ส่งมาทดสอบติดป้าย "ทดสอบ" · งานจริงไม่ติด
  await expect(page.locator('tr[data-job]', { hasText: `KOLU${N}8` }).locator('.badge', { hasText: 'ทดสอบ' })).toBeVisible();
  await expect(page.locator('tr[data-job]', { hasText: `KOLU${N}9` }).locator('.badge', { hasText: 'ทดสอบ' })).toHaveCount(0);
  await logout(page);

  await loginAs(page, 'sale');
  await page.goto('/sale');
  await expect(page.locator('tr[data-job]', { hasText: `TSTU${N}1` })).toHaveCount(1);
  await expect(page.locator('tr[data-job]', { hasText: `KOLU${N}9` })).toHaveCount(0);

  await page.getByRole('button', { name: /^Draft/ }).click();
  const row = page.locator('tr[data-job]', { hasText: `TSTU${N}1` });
  await expect(row).toHaveCount(1);
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'ยกเลิกงาน' }).click();
  await expect(page.locator('tr[data-job]', { hasText: `TSTU${N}1` })).toHaveCount(0);
  await page.getByRole('button', { name: /^ยกเลิก ·/ }).click();
  await expect(page.locator('tr[data-job]', { hasText: `TSTU${N}1` })).toContainText('ยกเลิก');
});
