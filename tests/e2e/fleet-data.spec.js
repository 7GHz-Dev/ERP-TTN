import { test, expect } from '@playwright/test';
import { loginAs, cleanup, sql } from './fixtures.js';

// ข้อมูลรถเป็นข้อมูลจริง: จำสถานะเดิมแล้วคืนค่าหลังทดสอบ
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
  await cleanup();
});

const tomorrow = () => {
  const d = new Date(Date.now() + 7 * 3600e3 + 86400e3);
  return d.toISOString().slice(0, 10);
};

test('planner marks C10 as resigned and it persists', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data');
  const driverRow = (name) => page.locator('#drivers tr').filter({ has: page.locator('b', { hasText: name }) });
  const row = driverRow('ถนอง ไชยยัน');
  await row.getByRole('button', { name: /เป็นพนักงาน/ }).click();
  await expect(row.getByRole('button', { name: /ลาออกแล้ว/ })).toBeVisible();
  await page.reload();
  await expect(driverRow('ถนอง ไชยยัน').getByRole('button', { name: /ลาออกแล้ว/ })).toBeVisible();
  const [d] = await sql(`select employment from public.drivers where code = 'C10'`);
  expect(d.employment).toBe('resigned');
});

test('planner swaps the trailers of two heads', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data');
  const [t2] = await sql(`select t.id from public.trailers t where t.plate = '70-6591'`);
  await page.getByLabel('หางของ บุญส่ง เคนดา').selectOption(t2.id);
  await expect(page.locator('#trails tr', { hasText: '70-6591' })).toContainText('บุญส่ง เคนดา');
  await expect(page.locator('#trails tr', { hasText: '70-6589' })).toContainText('โสภณ อู่สุวรรณ์');
  const rows = await sql(`select t.plate, h.plate head from public.trailers t join public.heads h on h.id = t.head_id
                           where t.plate in ('70-6589', '70-6591') order by t.plate`);
  expect(rows).toEqual([{ plate: '70-6589', head: '70-6590' }, { plate: '70-6591', head: '70-6588' }]);
});

test('planner adds an unavailability day for C03', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/fleet-data');
  const f = page.locator('#unavail-form');
  const [c03] = await sql(`select id from public.drivers where code = 'C03'`);
  await f.getByLabel('คนขับ').selectOption(c03.id);
  await f.getByLabel('ตั้งแต่').fill(tomorrow());
  await f.getByLabel('ถึง').fill(tomorrow());
  await f.getByLabel('เหตุผล').selectOption('ซ่อมรถ');
  await f.getByRole('button', { name: 'บันทึกวันไม่ว่าง' }).click();
  await expect(page.locator('#unavail tr', { hasText: 'พงศ์ธร สิงห์ลอ' })).toContainText('ซ่อมรถ');
});

test('readiness sees fleet data read-only but can add unavailability', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto('/fleet-data');
  await expect(page.locator('#drivers tr').first()).toBeVisible();
  await expect(page.getByLabel('หางของ บุญส่ง เคนดา')).toBeDisabled();
  await expect(page.locator('#drivers').getByRole('button', { name: /เป็นพนักงาน|ลาออกแล้ว/ }).first()).toBeDisabled();
  await expect(page.locator('#partner-form')).toBeHidden();
  await expect(page.locator('#unavail-form')).toBeVisible();
});
