import { test, expect } from '@playwright/test';
import { loginAs, cleanup, sql } from './fixtures.js';

// ข้อมูลรถเป็นข้อมูลจริง: จำสถานะเดิมแล้วคืนค่าหลังทดสอบ · รถร่วมที่ทดสอบใช้ชื่อ TEST และลบทิ้ง
let before;
test.beforeAll(async () => {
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
  await sql(`delete from public.drivers where kind = 'partner' and name like 'TEST%'`);
  await cleanup();
});

const tomorrow = () => {
  const d = new Date(Date.now() + 7 * 3600e3 + 86400e3);
  return d.toISOString().slice(0, 10);
};
const row = (page, text) => page.locator('#rows tr', { hasText: text });

test('fleet data is a list of topics in the same layout as settings', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data');
  await expect(page.getByRole('heading', { name: 'ข้อมูลรถ', level: 1 })).toBeVisible();
  const topics = page.getByRole('tablist', { name: 'หัวข้อข้อมูลรถ' }).getByRole('tab');
  await expect(topics).toHaveText([/^พขร\./, /^หัวลาก/, /^หางกึ่งพ่วง/, /^รถร่วม/, /^วันไม่ว่าง/]);
  await expect(page.locator('#panel h2')).toHaveText('พขร. รถบริษัท');
  // ตารางอ่านอย่างเดียว แก้ผ่านปุ่ม "แก้ไข"
  await expect(page.locator('#rows input, #rows select')).toHaveCount(0);
  // ทะเบียนรถแสดงแบบชีต: หัว - หาง
  await expect(row(page, 'บุญส่ง เคนดา')).toContainText('70-6588');
  await page.getByRole('tab', { name: /^รถร่วม/ }).click();
  await expect(page.locator('#panel h2')).toHaveText('รถร่วม');
  await expect(page).toHaveURL(/topic=partners/);
  await page.getByLabel('ค้นหาในหัวข้อนี้').fill('กำพล');
  await expect(page.locator('#rows tr')).toHaveCount(1);
});

test('planner marks C10 as resigned through the edit form and it persists', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data');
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

test('planner swaps the trailers of two heads', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data');
  const [t2] = await sql(`select t.id from public.trailers t where t.plate = '70-6591'`);
  await row(page, 'บุญส่ง เคนดา').getByRole('button', { name: 'แก้ไข' }).click();
  const form = page.locator('#editor');
  await form.getByLabel('หางกึ่งพ่วง').selectOption(t2.id);
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row(page, 'บุญส่ง เคนดา')).toContainText('70-6591');
  await page.getByRole('tab', { name: /^หางกึ่งพ่วง/ }).click();
  await expect(row(page, '70-6591')).toContainText('บุญส่ง เคนดา');
  await expect(row(page, '70-6589')).toContainText('โสภณ อู่สุวรรณ์');
  const rows = await sql(`select t.plate, h.plate head from public.trailers t join public.heads h on h.id = t.head_id
                           where t.plate in ('70-6589', '70-6591') order by t.plate`);
  expect(rows).toEqual([{ plate: '70-6589', head: '70-6590' }, { plate: '70-6591', head: '70-6588' }]);
});

test('planner adds a partner truck, edits it, and turns it off', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data?topic=partners');
  await page.getByRole('button', { name: '+ เพิ่มรถร่วม' }).click();
  const form = page.locator('#editor');
  await form.getByLabel('ชื่อคนขับรถ').fill('TEST รถร่วม');
  await form.getByLabel('ทะเบียนรถ (หัว - หาง)').fill('99-9999 กรุงเทพฯ - 99-9998');
  await form.getByLabel('โทรศัพท์').fill('090-000-0000');
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row(page, 'TEST รถร่วม')).toContainText('99-9999 กรุงเทพฯ - 99-9998');
  await row(page, 'TEST รถร่วม').getByRole('button', { name: 'แก้ไข' }).click();
  await form.getByLabel('หมายเหตุ').fill('รับอิสระ');
  await form.getByLabel('ใช้งาน').uncheck();
  await form.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row(page, 'TEST รถร่วม')).toContainText('ปิดใช้งาน');
  const [p] = await sql(`select code, note, active from public.drivers where name = 'TEST รถร่วม'`);
  expect(p).toMatchObject({ note: 'รับอิสระ', active: false });
  expect(p.code).toMatch(/^P\d+$/);
});

test('planner adds an unavailability day for C03', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data?topic=unavail');
  await page.getByRole('button', { name: '+ เพิ่มวันไม่ว่าง' }).click();
  const f = page.locator('#editor');
  const [c03] = await sql(`select id from public.drivers where code = 'C03'`);
  await f.getByLabel('คนขับ').selectOption(c03.id);
  await f.getByLabel('ตั้งแต่').fill(tomorrow());
  await f.getByLabel('ถึง').fill(tomorrow());
  await f.getByLabel('เหตุผล').selectOption('ซ่อมรถ');
  await f.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row(page, 'พงศ์ธร สิงห์ลอ')).toContainText('ซ่อมรถ');
});

test('readiness sees fleet data read-only but can add unavailability', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto('/fleet-data');
  await expect(row(page, 'บุญส่ง เคนดา')).toBeVisible();
  await expect(page.locator('#rows').getByRole('button', { name: 'แก้ไข' })).toHaveCount(0);
  await expect(page.locator('#add')).toBeHidden();
  await page.getByRole('tab', { name: /^วันไม่ว่าง/ }).click();
  await expect(page.getByRole('button', { name: '+ เพิ่มวันไม่ว่าง' })).toBeVisible();
});
