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
  const rows = await sql(`select status, cargo_weight_kg::float w, to_draft_at from public.jobs where bl_no = $1`, [BL]);
  expect(rows).toEqual([{ status: 'draft', w: 27040, to_draft_at: null }, { status: 'draft', w: 27040, to_draft_at: null }]);

  // จัดแบบหน้า Transport plan: หัวชุดงานบรรทัดเดียว BL · ลูกค้า · PIC · จำนวนตู้ (สถานะอยู่ขวาสุด) · Service Type เป็นคอลัมน์
  await expect(page.locator('#filters')).toHaveCount(0);
  await expect(page.locator('table.jobs-tbl thead th', { hasText: /^PIC$/ })).toHaveCount(0);
  const head = group.locator('tr.grp');
  await expect(head.locator('.l1')).toHaveText(`${BL} · ${CUSTOMER} · PIC – · 2 ตู้`);
  await expect(head.locator('.l2')).toContainText('Draft 2');
  await expect(page.locator('table.jobs-tbl thead th').nth(1)).toHaveText('Service Type');
  await expect(group.locator('tr[data-job]').first().locator('td').nth(1)).toHaveText('Import Cons');
  // เลขตู้เด่นกว่า Job No.
  const sizes = await group.locator('tr[data-job]').first().evaluate((tr) => ['.jobno', '.cno'].map((c) => {
    const cs = getComputedStyle(tr.querySelector(c));
    return [parseFloat(cs.fontSize), Number(cs.fontWeight)];
  }));
  expect(sizes[1][0]).toBeGreaterThan(sizes[0][0]);
  expect(sizes[1][1]).toBeGreaterThan(sizes[0][1]);
  // ชิดซ้ายแบบ Transport plan (น้ำหนักชิดขวา) · ตอนเลื่อนลง แถบปุ่ม (เลือกทั้งหมด · ส่ง) และหัวคอลัมน์ตรึงตามมา
  expect(await page.locator('.jobs-card > .hd').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  const align = (loc) => loc.evaluate((c) => getComputedStyle(c).textAlign.replace('start', 'left'));
  const cells = group.locator('tr[data-job]').first().locator('td');
  expect([await align(cells.nth(4)), await align(cells.nth(5))]).toEqual(['left', 'right']);
  expect(await page.locator('table.jobs-tbl thead th').nth(4).evaluate((th) => [getComputedStyle(th).textAlign.replace('start', 'left'), getComputedStyle(th).position])).toEqual(['left', 'sticky']);

  // หุบ / ขยายชุดงาน
  await head.getByRole('button', { name: `หุบ BL ${BL}` }).click();
  await expect(group.locator('tr[data-job]').first()).toBeHidden();
  await page.getByRole('button', { name: 'ขยายทั้งหมด' }).click();
  await expect(group.locator('tr[data-job]').first()).toBeVisible();
  await page.getByRole('button', { name: 'หุบทั้งหมด' }).click();
  await expect(group.locator('tr[data-job]').first()).toBeHidden();
  await head.locator('.l1').click();
  await expect(group.locator('tr[data-job]')).toHaveCount(2);
  await expect(group.locator('tr[data-job]').first()).toBeVisible();

  // ติ๊กชุดงานแล้วส่งไปหน้า Draft ใบแจ้งหนี้ → งานขึ้นแท็บ 2
  await page.getByRole('tab', { name: /สร้าง Draft ใบแจ้งหนี้/ }).click();
  await expect(page.locator('#shown')).toHaveText(/\(\d+\)/);   // รอแท็บ 2 โหลดเสร็จ
  await page.getByLabel('ค้นหา Draft').fill(BL);
  await expect(page.locator('#shown')).toHaveText('(0)');
  await page.getByRole('tab', { name: /ใส่ข้อมูลงาน/ }).click();
  const send = page.getByRole('button', { name: /^ส่งไปหน้า Draft ใบแจ้งหนี้/ });
  await expect(send).toBeDisabled();
  const pick = group.getByLabel(`เลือกชุดงาน BL ${BL} เพื่อส่งไปหน้า Draft ใบแจ้งหนี้`);
  // "เลือกทั้งหมด" ติ๊กทุกชุดงานที่พร้อมส่ง · เอาออกแล้วติ๊กเฉพาะชุดทดสอบ (ไม่กดส่งงานจริงของผู้ใช้)
  const all = page.getByLabel('เลือกทั้งหมด');
  await all.check();
  await expect(pick).toBeChecked();
  await expect(send).toBeEnabled();
  await all.uncheck();
  await expect(pick).not.toBeChecked();
  await expect(send).toBeDisabled();
  await pick.check();
  await expect(group.locator('tr[data-job]').first()).toBeVisible();   // ติ๊กแล้วชุดงานไม่หุบ
  await expect(send).toHaveText('ส่งไปหน้า Draft ใบแจ้งหนี้ (1 ชุด · 2 งาน)');
  await send.click();
  await expect(page.getByText('ส่ง 2 งานไปหน้า Draft ใบแจ้งหนี้แล้ว')).toBeVisible();
  // ส่งไปแท็บ 2 แล้ว = ไม่แสดงในแท็บ 1 · เปิด "ดูงานที่ส่งไปแล้ว / ยกเลิก" จึงเห็น
  await expect(group).toHaveCount(0);
  await page.getByLabel(/ดูงานที่ส่งไปแล้ว/).check();
  await expect(head.locator('.l2')).toContainText('ส่งไปแท็บ 2 แล้ว 2');
  await expect(pick).toBeDisabled();
  await page.getByLabel(/ดูงานที่ส่งไปแล้ว/).uncheck();
  await expect(group).toHaveCount(0);
  await page.getByRole('tab', { name: /สร้าง Draft ใบแจ้งหนี้/ }).click();
  await page.getByLabel('ค้นหา Draft').fill(BL);
  await expect(page.locator('#list [data-open]')).toHaveCount(2);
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

test('a KOLA container shows shipper and PIC in the group header; sent-on and cancelled jobs leave tab 1', async ({ page }) => {
  const key = randomUUID();
  await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [createHash('sha256').update(key).digest('hex')]);
  const anonUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const r = await fetch(`${anonUrl}/rest/v1/rpc/kola_receive_plan`, {
    method: 'POST',
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ p_key: key, p_rows: [
      { source_ref: `TEST-${tag}`, source_job_no: 'KJ-1', container_no: `KOLU${N}9`, plan_date: '2026-12-21', bl_no: `${BL}K`, customer: 'Unknown', shipper: `TEST SHIPPER ${tag}`, pic: `TEST PIC ${tag}` },
      // แถวจากเมนู "ทดสอบส่งแพลน → ERP TTN" ของ KOLA (test: true)
      { source_ref: `TEST-${tag}-T`, source_job_no: 'KJ-2', container_no: `KOLU${N}8`, plan_date: '2026-12-21', bl_no: `${BL}K`, customer: 'Unknown', shipper: `TEST SHIPPER ${tag}`, pic: `TEST PIC ${tag}`, test: true },
    ] }),
  });
  expect(r.status).toBe(200);
  void admin;

  // งาน KOLA อยู่ที่ Sale KOLA เท่านั้น
  await loginAs(page, 'sale_kola');
  await page.goto('/sale');
  await expect(page.locator('tr[data-job]', { hasText: `KOLU${N}9` })).toHaveCount(1);
  await expect(page.locator('tr[data-job] .badge', { hasText: 'จาก KOLA' })).toHaveCount(0);   // ฝั่ง Sale KOLA ทุกงานมาจาก KOLA อยู่แล้ว ไม่ติดป้ายซ้ำ
  // หัวชุดงาน: ลูกค้า · Shipper · PIC ที่ KOLA ส่งมา (ไม่มีคอลัมน์ PIC ในตารางแล้ว)
  const kHead = page.locator('tbody[data-bl]', { hasText: `${BL}K` }).locator('tr.grp .l1');
  await expect(kHead).toHaveText(`${BL}K · KOLA SHIPPING · Shipper TEST SHIPPER ${tag} · PIC TEST PIC ${tag} · 2 ตู้`);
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
  // งานรอข้อมูลของฝั่งนี้ยังอยู่ในแท็บ 1 · งานที่ส่งไปแท็บ 2 แล้ว (ชุด BL ของการทดสอบแรก) ไม่แสดง จนกว่าจะเปิด "ดูงานที่ส่งไปแล้ว / ยกเลิก"
  await expect(page.locator('tr[data-job]', { hasText: `TSTU${N}3` })).toHaveCount(1);
  const row = page.locator('tr[data-job]', { hasText: `TSTU${N}1` });
  await expect(row).toHaveCount(0);
  await expect(page.locator('tr[data-job]', { hasText: `KOLU${N}9` })).toHaveCount(0);
  const showAll = page.getByLabel(/ดูงานที่ส่งไปแล้ว/);
  await showAll.check();
  await expect(row).toHaveCount(1);
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'ยกเลิกงาน' }).click();
  // งานที่ยกเลิก: ติดป้าย "ยกเลิก" ไม่มีปุ่มให้กดต่อ และไม่แสดงในมุมมองปกติของแท็บ 1
  await expect(row.locator('.badge', { hasText: 'ยกเลิก' })).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(0);
  await expect(row.locator('xpath=ancestor::tbody').locator('tr.grp .l2')).toContainText('ยกเลิก 1');
  await showAll.uncheck();
  await expect(row).toHaveCount(0);
  await expect(page.locator('tr[data-job] .badge', { hasText: 'ยกเลิก' })).toHaveCount(0);
});
