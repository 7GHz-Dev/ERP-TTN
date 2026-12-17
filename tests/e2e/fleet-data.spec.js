import { test, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginAs, logout, cleanup, sql } from './fixtures.js';

// ข้อมูลรถเป็นข้อมูลจริง: จำสถานะเดิมแล้วคืนค่าหลังทดสอบ · รถร่วมที่ทดสอบใช้ชื่อ TEST และลบทิ้ง
let before;
let C01 = ''; // ชื่อจริงของ C01 — เปลี่ยนได้ (แก้ในระบบ / ดึงจากชีต) จึงอ่านจากฐานข้อมูล
test.beforeAll(async () => {
  C01 = (await sql(`select name from public.drivers where code = 'C01'`))[0].name.trim();
  before = {
    drivers: await sql(`select id, employment, head_id from public.drivers where kind = 'company'`),
    trailers: await sql(`select id, head_id from public.trailers`),
  };
});
test.afterAll(async () => {
  await sql(`update public.drivers set head_id = null where kind = 'company'`);
  await sql(`update public.trailers set head_id = null`);
  for (const t of before.trailers) await sql(`update public.trailers set head_id = $2 where id = $1`, [t.id, t.head_id]);
  for (const d of before.drivers) await sql(`update public.drivers set employment = $2, head_id = $3 where id = $1`, [d.id, d.employment, d.head_id]);
  await sql(`delete from public.drivers where (kind = 'partner' and name like 'TEST%') or (kind = 'company' and name = 'TEST Senior พขร. บริษัท')`);
  await cleanup();
});

const row = (page, text) => page.locator('#rows tr', { hasText: text });

test('จัดการ พขร. has 3 tabs (company driver schedule · company drivers · partner trucks) with counts', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data');
  await expect(page.getByRole('heading', { name: 'จัดการ พขร.', level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/^จัดการ พขร\./);
  const topics = page.getByRole('tablist', { name: 'หัวข้อจัดการ พขร.' }).getByRole('tab');
  await expect(topics).toHaveText([/^ตารางงาน พขร\. บริษัท/, /^ข้อมูล พขร\. บริษัท/, /^ข้อมูลรถร่วม/]);
  await expect(topics.first()).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: /^ข้อมูล พขร\. บริษัท/ }).click();
  await expect(page).toHaveURL(/topic=drivers/);
  await expect(page.locator('#panel h2')).toHaveText('ข้อมูล พขร. บริษัท');
  // ตารางอ่านอย่างเดียว แก้ผ่านปุ่ม "แก้ไข"
  await expect(page.locator('#rows input, #rows select')).toHaveCount(0);
  // ทะเบียนรถแสดงแบบชีต: หัว - หาง
  await expect(row(page, C01)).toContainText('70-6588');
  await page.getByRole('tab', { name: /^ข้อมูลรถร่วม/ }).click();
  await expect(page.locator('#panel h2')).toHaveText('ข้อมูลรถร่วม');
  await expect(page).toHaveURL(/topic=partners/);
  await page.getByLabel('ค้นหาในหัวข้อนี้').fill('กำพล');
  await expect(page.locator('#rows tr')).toHaveCount(1);
});

test('Fleet Officer marks C10 as resigned through the edit form and it persists', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto('/fleet-data?topic=drivers');
  await row(page, 'ถนอง ไชยยัน').getByRole('button', { name: 'แก้ไข' }).click();
  const form = page.locator('#editor');
  await form.getByLabel('สถานะ').selectOption('resigned');
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(form).toBeHidden();
  await expect(row(page, 'ถนอง ไชยยัน')).toContainText('ลาออกแล้ว');
  await page.reload();
  await expect(row(page, 'ถนอง ไชยยัน')).toContainText('ลาออกแล้ว');
  const [d] = await sql(`select employment, head_id from public.drivers where code = 'C10'`);
  expect(d).toEqual({ employment: 'resigned', head_id: null });
});

test('Fleet Officer swaps the trailers of two heads', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto('/fleet-data?topic=drivers');
  const [t2] = await sql(`select t.id from public.trailers t where t.plate = '70-6591'`);
  const [c02] = await sql(`select name from public.drivers where code = 'C02'`);   // ชื่อจริงเปลี่ยนได้ (แก้ในระบบ / ดึงจากชีต)
  await row(page, C01).getByRole('button', { name: 'แก้ไข' }).click();
  const form = page.locator('#editor');
  await form.getByLabel('ทะเบียนหาง',{ exact: true }).selectOption(t2.id);
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row(page, C01)).toContainText('70-6591');
  await expect(row(page, c02.name.trim())).toContainText('70-6590');
  await expect(row(page, c02.name.trim())).toContainText('70-6589');
  const rows = await sql(`select t.plate, h.plate head from public.trailers t join public.heads h on h.id = t.head_id
                           where t.plate in ('70-6589', '70-6591') order by t.plate`);
  expect(rows).toEqual([{ plate: '70-6589', head: '70-6590' }, { plate: '70-6591', head: '70-6588' }]);
});

test('Fleet Officer adds a partner truck, edits it, and turns it off', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto('/fleet-data?topic=partners');
  await page.getByRole('button', { name: '+ เพิ่มรถร่วม' }).click();
  const form = page.locator('#editor');
  await form.getByLabel('ชื่อคนขับรถ').fill('TEST รถร่วม');
  await form.getByLabel('ทะเบียนหัวลาก').fill('99-9999');
  await form.getByLabel('จังหวัดหัวลาก').fill('กรุงเทพฯ');
  await form.getByLabel('ทะเบียนหาง', { exact: true }).fill('99-9998');
  await form.getByLabel('จังหวัดหาง').fill('ตาก');
  await form.getByLabel('โทรศัพท์').fill('090-000-0000');
  await form.getByLabel('ประเภทผู้รับเงิน').selectOption('นิติบุคคล');
  await form.getByLabel('ชื่อผู้เสียภาษี').fill('TEST หจก.ทดสอบ');
  await form.getByLabel('ชื่อบัญชี').fill('TEST หจก.ทดสอบ');
  await form.getByLabel('บัญชีธนาคาร').fill('TEST ธนาคาร');
  await form.getByLabel('เลขที่บัญชี').fill('000-0-00000-0');
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row(page, 'TEST รถร่วม')).toContainText('99-9999');
  await expect(row(page, 'TEST รถร่วม')).toContainText('จังหวัด กรุงเทพฯ');
  await expect(row(page, 'TEST รถร่วม')).toContainText('99-9998');
  await expect(row(page, 'TEST รถร่วม')).toContainText('จังหวัด ตาก');
  await expect(row(page, 'TEST รถร่วม')).toContainText('นิติบุคคล');
  await expect(row(page, 'TEST รถร่วม')).toContainText('000-0-00000-0');
  const [y] = await sql(`select y.payee_type, y.tax_name, y.account_name, y.bank, y.account_no from public.partner_payees y
                           join public.drivers d on d.id = y.driver_id where d.name = 'TEST รถร่วม'`);
  expect(y).toEqual({ payee_type: 'นิติบุคคล', tax_name: 'TEST หจก.ทดสอบ', account_name: 'TEST หจก.ทดสอบ', bank: 'TEST ธนาคาร', account_no: '000-0-00000-0' });
  await row(page, 'TEST รถร่วม').getByRole('button', { name: 'แก้ไข' }).click();
  await expect(form.getByLabel('เลขที่บัญชี')).toHaveValue('000-0-00000-0');
  await form.getByLabel('หมายเหตุ').fill('รับอิสระ');
  await form.getByLabel('ใช้งาน').uncheck();
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row(page, 'TEST รถร่วม')).toContainText('ปิดใช้งาน');
  const [p] = await sql(`select code, note, active from public.drivers where name = 'TEST รถร่วม'`);
  expect(p).toMatchObject({ note: 'รับอิสระ', active: false });
  expect(p.code).toMatch(/^P\d+$/);
});

// ไฟล์ .xlsx จำลองโครงชีตจริง (ไม่มีข้อมูลบัญชีจริง) · ทดสอบแค่ดูตัวอย่างแล้วยกเลิก การนำเข้าจริงทดสอบใน tests/db/fleetSync.test.js
async function sheetFile() {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['No.', 'สังกัดรถ', 'ชื่อคนขับรถ', 'ทะเบียนรถ', 'โทรศัพท์', 'ประเภทผู้รับเงิน', 'ชื่อบัญชี', 'บัญชีธนาคาร', 'เลขที่บัญชี'],
    [1, 'รถบริษัทฯ', C01, '70-6588 ตาก - 70-6589 ตาก', '097-974-5790'],
    [2, 'รถบริษัทฯ', 'TEST คนใหม่', 'TEST-H1 ตาก - TEST-T1 ตาก', ''],
  ]), 'Data - รถบริษัท');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['No.', 'สังกัดรถ', 'ชื่อคนขับรถ', 'ทะเบียนรถ', 'โทรศัพท์', 'ประเภทผู้รับเงิน', 'ชื่อผู้เสียภาษี', 'ชื่อบัญชี', 'บัญชีธนาคาร', 'เลขที่บัญชี', ''],
    [1, 'รถร่วม', 'กำพล แสงทิม', '73-3947 สมุทรปราการ - 73-3948', '063-606-7797'],
    [2, 'รถร่วม', 'TEST ร่วมใหม่', '99-9999', ''],
  ]), 'Data - รถร่วม');
  const path = join(mkdtempSync(join(tmpdir(), 'ttn-')), 'fleet-sheet.xlsx');
  writeFileSync(path, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  return path;
}

test('Fleet Officer previews a fleet sheet: what will be added and what will be turned off', async ({ page }) => {
  const file = await sheetFile();
  const [{ employed }] = await sql(`select count(*)::int employed from public.drivers where kind = 'company' and employment = 'employed'`);
  const [{ partners }] = await sql(`select count(*)::int partners from public.drivers where kind = 'partner' and active`);
  const snapshot = () => sql(`select code, name, phone, employment, active, head_id, plate_text from public.drivers order by code`);
  const before = await snapshot();

  await loginAs(page, 'readiness');
  await page.goto('/fleet-data');
  await page.getByRole('button', { name: 'ดึงข้อมูลจากชีต' }).click();
  const sync = page.locator('#sync');
  await expect(sync).toBeVisible();
  await sync.getByLabel('หรือเลือกไฟล์ .xlsx').setInputFiles(file);
  const preview = sync.locator('#sync-preview');
  await expect(preview).toContainText('รถบริษัท 2 คน');
  await expect(preview).toContainText('รถร่วม 2 คัน');
  await expect(preview).toContainText('เพิ่ม พขร. 1 คน: TEST คนใหม่');
  await expect(preview).toContainText(`ลาออก (ไม่อยู่ในชีต) ${employed - 1} คน`);
  await expect(preview).toContainText('เพิ่มรถร่วม 1 คัน: TEST ร่วมใหม่');
  await expect(preview).toContainText(`ปิดใช้งานรถร่วม (ไม่อยู่ในชีต) ${partners - 1} คัน`);
  await expect(sync.getByRole('button', { name: 'นำเข้าตามชีต' })).toBeEnabled();
  await sync.getByRole('button', { name: 'ยกเลิก' }).click();
  await expect(sync).toBeHidden();
  expect(await snapshot()).toEqual(before);
});

test('payee and bank columns of partner trucks: account and Senior read them, Sale cannot open the page', async ({ page }) => {
  await loginAs(page, 'account');
  await page.goto('/fleet-data?topic=partners');
  await expect(row(page, 'กำพล แสงทิม')).toBeVisible();
  await expect(page.locator('#head')).toContainText('เลขที่บัญชี');
  await expect(page.locator('#rows').getByRole('button', { name: 'แก้ไข' })).toHaveCount(0);
  await logout(page);
  await loginAs(page, 'planner');
  await page.goto('/fleet-data?topic=partners');
  await expect(page.locator('#head')).toContainText('เลขที่บัญชี');
  await expect(page.locator('#rows').getByRole('button', { name: 'แก้ไข' })).toHaveCount(0);
  await logout(page);
  // Sale เปิดจัดการ พขร. ไม่ได้แล้ว (ตารางบทบาท 14 ธ.ค. 69) → กลับหน้า Sale
  await loginAs(page, 'sale');
  await page.goto('/fleet-data?topic=partners');
  await expect(page).toHaveURL(/\/sale$/);
});

test('Senior Fleet can add an unassigned company driver, update employment, and add a partner truck', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data?topic=drivers');
  await row(page, C01).getByRole('button', { name: 'แก้ไข' }).click();
  const form = page.locator('#editor');
  await expect(form.getByLabel('ทะเบียนหัวลาก')).toBeVisible();
  await expect(form.getByLabel('ทะเบียนหาง', { exact: true })).toBeVisible();
  await form.getByRole('button', { name: 'ยกเลิก' }).click();
  await page.getByRole('button', { name: '+ เพิ่ม พขร.' }).click();
  await expect(form.getByLabel('ทะเบียนหัวลาก')).toHaveCount(0);
  await expect(form.getByLabel('ทะเบียนหาง', { exact: true })).toHaveCount(0);
  await form.getByLabel('ชื่อคนขับรถ').fill('TEST Senior พขร. บริษัท');
  await form.getByLabel('สถานะ').selectOption('temporary');
  await form.getByRole('button', { name: 'บันทึก' }).click();
  const companyDriver = row(page, 'TEST Senior พขร. บริษัท');
  await expect(companyDriver).toContainText('พนักงานชั่วคราว');
  await companyDriver.getByRole('button', { name: 'แก้ไข' }).click();
  await expect(form.getByLabel('ทะเบียนหัวลาก')).toBeEnabled();
  await form.getByLabel('สถานะ').selectOption('suspended');
  await expect(form.getByLabel('ทะเบียนหัวลาก')).toBeDisabled();
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(companyDriver).toContainText('พักงาน');
  await page.getByRole('tab', { name: /^ข้อมูลรถร่วม/ }).click();
  await page.locator('#rows').getByRole('button', { name: 'แก้ไข' }).first().click();
  await expect(form.getByLabel('จังหวัดหัวลาก')).toBeEditable();
  await expect(form.getByLabel('จังหวัดหาง')).toBeEditable();
  await expect(form.getByLabel('เลขที่บัญชี')).toBeEditable();
  await form.getByRole('button', { name: 'ยกเลิก' }).click();
  await page.getByRole('button', { name: '+ เพิ่มรถร่วม' }).click();
  await form.getByLabel('ชื่อคนขับรถ').fill('TEST Senior รถร่วม');
  await form.getByLabel('ทะเบียนหัวลาก').fill('99-9901');
  await form.getByLabel('จังหวัดหัวลาก').fill('ตาก');
  await form.getByLabel('เลขที่บัญชี').fill('000-0-00001-0');
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row(page, 'TEST Senior รถร่วม')).toContainText('000-0-00001-0');
  await expect(page.getByRole('button', { name: 'ดึงข้อมูลจากชีต' })).toHaveCount(0);
});
