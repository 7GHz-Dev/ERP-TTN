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
  // Container No. และ Cargo Weight (KG) เป็นคนละช่อง · ตู้ถัดไปกด "+ เพิ่มตู้"
  for (const [i, [no, weight]] of containers.entries()) {
    if (i) await form.getByRole('button', { name: '+ เพิ่มตู้' }).click();
    await boxNo(form, i).fill(no);
    if (weight) await boxKg(form, i).fill(weight);
  }
}
const boxNo = (form, i) => form.getByRole('textbox', { name: i ? `Container No. ตู้ที่ ${i + 1}` : 'Container No.' }).first();
const boxKg = (form, i) => form.getByRole('textbox', { name: i ? `Cargo Weight (KG) ตู้ที่ ${i + 1}` : 'Cargo Weight (KG)' }).first();

test('sale opens a TR with two containers → two Draft jobs under one BL', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/sale');
  const form = await openForm(page);
  await fill(form, { bl: BL, containers: [[`TSTU${N}1`, '27,040'], [`TSTU${N}2`, '27040']] });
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
  await fill(form, { bl: `${BL}W`, description: '', containers: [[`TSTU${N}3`]] });
  await form.getByRole('button', { name: 'บันทึกงาน', exact: true }).click();
  await expect(page.locator('tbody[data-bl]', { hasText: `${BL}W` }).locator('tr[data-job]')).toContainText('รอข้อมูล');
});

test('rows pasted from Excel land in separate Container No. and Cargo Weight fields', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/sale');
  const form = await openForm(page);
  await boxNo(form, 0).evaluate((input, text) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, `tstu${N}5\t27,040\r\nTSTU${N}6\r\nTSTU${N}7\t9500.5\r\n`);
  await expect(boxNo(form, 0)).toHaveValue(`TSTU${N}5`);
  await expect(boxKg(form, 0)).toHaveValue('27040');
  await expect(boxNo(form, 1)).toHaveValue(`TSTU${N}6`);
  await expect(boxKg(form, 1)).toHaveValue('');
  await expect(boxNo(form, 2)).toHaveValue(`TSTU${N}7`);
  await expect(boxKg(form, 2)).toHaveValue('9500.5');
  // ลบแถวกลาง · น้ำหนักที่ไม่ใช่ตัวเลขบันทึกไม่ได้
  await form.getByRole('button', { name: 'ลบตู้แถวที่ 2' }).click();
  await expect(boxNo(form, 1)).toHaveValue(`TSTU${N}7`);
  await boxKg(form, 1).fill('เก้าพัน');
  await form.getByRole('button', { name: 'บันทึกงาน', exact: true }).click();
  await expect(page.getByText('Cargo Weight (KG) ของตู้แถวที่ 2 ต้องเป็นตัวเลข')).toBeVisible();
  await expect(form).toBeVisible();
  expect(await sql(`select 1 from public.jobs where container_no = $1`, [`TSTU${N}5`])).toEqual([]);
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
  // งานจาก KOLA มาพร้อม Import Cons / Used car / KOLA SHIPPING / LCH · เลขตู้กับน้ำหนักแก้คนละช่อง
  await expect(page.locator('tr[data-job]', { hasText: `KOLU${N}9` })).toContainText('Used car');
  await page.locator('tr[data-job]', { hasText: `KOLU${N}9` }).getByRole('button', { name: 'แก้ไข' }).click();
  const edit = page.getByRole('dialog', { name: /แก้ไขงาน/ });
  await expect(edit.getByLabel('Service Type')).toHaveValue('Import Cons');
  await expect(edit.getByLabel('Description')).toHaveValue('Used car');
  await expect(edit.getByLabel('Customer Name')).toHaveValue('KOLA SHIPPING');
  await expect(edit.getByLabel('Origin')).toHaveValue('LCH');
  await expect(boxNo(edit, 0)).toHaveValue(`KOLU${N}9`);
  await expect(boxKg(edit, 0)).toHaveValue('');
  await expect(edit.getByRole('button', { name: '+ เพิ่มตู้' })).toBeHidden();
  await boxKg(edit, 0).fill('12,345');
  await edit.getByRole('button', { name: 'บันทึกงาน', exact: true }).click();
  await expect(edit).toBeHidden();
  expect(await sql(`select container_no, cargo_weight_kg::float w, service_type, origin from public.jobs where source_ref = $1`, [`TEST-${tag}`]))
    .toEqual([{ container_no: `KOLU${N}9`, w: 12345, service_type: 'Import Cons', origin: 'LCH' }]);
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
