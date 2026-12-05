import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql } from './fixtures.js';
import { asRole } from '../db/helpers.js';

const tag = randomUUID().slice(0, 6).toUpperCase();
const DAY = '2099-06-10';
const NEXT = '2099-06-11';
const ok = (r) => { if (r.error) throw r.error; return r.data; };
const jobs = [];
let c01;
let base;

test.beforeAll(async () => {
  const sale = await asRole('sale');
  for (let i = 1; i <= 2; i++) {
    const j = ok(await sale.rpc('job_create', { p: {
      kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
      effective_date: DAY, origin: 'LCH', destination: 'MSFZ', container_no: `TSTU${String(Date.now()).slice(-6)}${i}`,
    } }));
    ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
    ok(await sale.rpc('job_check', { p_ids: [j.id] }));
    jobs.push(j);
  }
  ok(await sale.rpc('request_invoice', { p_job_ids: jobs.map((j) => j.id), p_child_ids: [], p_credit_days: 30 }));
  [c01] = await sql(`select id, name from public.drivers where code = 'C01'`);
  [{ n: base }] = await sql(`select count(*)::int n from public.drivers where kind = 'company' and employment = 'employed' and active`);
});
test.afterAll(cleanup);

test('assigning C01 removes it from other rows; confirming takes it off this day and the next', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  await expect(page.locator(`[data-chip="${DAY}"]`)).toContainText(`รถว่าง ${base} คัน`);
  await expect(page.locator(`[data-bl="TESTBL${tag}"]`)).toContainText('2 ตู้');

  const row = (i) => page.locator(`tr[data-job="${jobs[i].id}"]`);
  await row(0).getByRole('combobox', { name: /^คนขับ/ }).click();
  await page.getByRole('option', { name: new RegExp(c01.name) }).click();
  await expect(row(0).getByRole('combobox', { name: /^คนขับ/ })).toHaveValue(new RegExp(c01.name));
  await row(1).getByRole('combobox', { name: /^คนขับ/ }).click();
  await expect(page.getByRole('option')).not.toHaveCount(0);
  await expect(page.getByRole('option', { name: new RegExp(c01.name) })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'บันทึกร่าง' }).click();
  await expect(page.locator('.toast.ok', { hasText: 'บันทึกร่าง' })).toBeVisible();
  const [j] = await sql(`select driver_id from public.jobs where id = $1`, [jobs[0].id]);
  expect(j.driver_id).toBe(c01.id);

  await page.getByRole('button', { name: 'ยืนยันส่งงาน' }).click();
  await expect(page.locator('#plan-status')).toContainText('ยืนยันแล้ว');
  await expect(row(0).getByRole('combobox', { name: /^คนขับ/ })).toBeDisabled();
  await expect(page.locator(`[data-chip="${DAY}"]`)).toContainText(`รถว่าง ${base - 1} คัน`);
  await expect(page.locator(`[data-chip="${NEXT}"]`)).toContainText(`รถว่าง ${base - 1} คัน`);

  await page.getByRole('button', { name: 'แก้ไข', exact: true }).click();
  await expect(page.locator('#plan-status')).toContainText('ร่าง');
  await expect(row(0).getByRole('combobox', { name: /^คนขับ/ })).toBeEnabled();
});
