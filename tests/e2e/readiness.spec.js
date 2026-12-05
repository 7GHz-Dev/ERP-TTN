import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql } from './fixtures.js';
import { asRole } from '../db/helpers.js';

const tag = randomUUID().slice(0, 6).toUpperCase();
const DAY = '2099-07-14';
const ok = (r) => { if (r.error) throw r.error; return r.data; };
let job;
let d;
let base;

test.beforeAll(async () => {
  const sale = await asRole('sale');
  job = ok(await sale.rpc('job_create', { p: {
    kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
    effective_date: DAY, origin: 'LCH', destination: 'MSFZ', container_no: `TSTU${String(Date.now()).slice(-7)}`,
  } }));
  ok(await sale.rpc('job_apply_profile', { p_job: job.id, p_profile: null }));
  ok(await sale.rpc('job_check', { p_ids: [job.id] }));
  ok(await sale.rpc('request_invoice', { p_job_ids: [job.id], p_child_ids: [], p_credit_days: 30 }));
  const rows = await sql(`select id, code, name from public.drivers where code in ('C01', 'C02', 'C03') order by code`);
  d = Object.fromEntries(rows.map((r) => [r.code, r]));
  [{ n: base }] = await sql(`select count(*)::int n from public.drivers where kind = 'company' and employment = 'employed' and active`);
});
test.afterAll(cleanup);

test('planner sends C01–C03; Fleet marks C02 not ready; planner sees it live and C02 drops out of the plan', async ({ browser }) => {
  test.setTimeout(120000);
  const senior = await (await browser.newContext()).newPage();
  const fleet = await (await browser.newContext()).newPage();

  await loginAs(senior, 'planner');
  await senior.goto(`/plan?view=check&date=${DAY}`);
  for (const c of ['C01', 'C02', 'C03']) await senior.getByLabel(`เลือก ${c}`).check();
  await senior.getByRole('button', { name: /ส่งให้สตางค์เช็ค/ }).click();
  await expect(senior.locator('.toast.ok', { hasText: 'ส่งรายชื่อ' })).toBeVisible();

  await loginAs(fleet, 'readiness');
  await fleet.goto(`/plan?view=check&date=${DAY}`);
  const item = (p, c) => p.locator(`[data-item="${d[c].id}"]`);
  await expect(fleet.locator('[data-item]')).toHaveCount(3);
  await item(fleet, 'C01').getByRole('button', { name: 'พร้อม', exact: true }).click();
  await item(fleet, 'C03').getByRole('button', { name: 'พร้อม', exact: true }).click();
  await item(fleet, 'C02').getByRole('button', { name: 'ไม่พร้อม' }).click();
  await item(fleet, 'C02').getByLabel('หมายเหตุ').fill('รถเข้าศูนย์');
  await item(fleet, 'C02').getByLabel('ว่างตั้งแต่').fill('2099-07-16');
  await fleet.getByRole('button', { name: 'ส่งผลยืนยันให้ไลอ้อน' }).click();
  await expect(fleet.locator('.toast.ok', { hasText: 'ส่งผล' })).toBeVisible();

  // หน้าของไลอ้อนอัปเดตเองโดยไม่ต้องรีโหลด
  await expect(item(senior, 'C02')).toContainText('ไม่พร้อม');
  await expect(item(senior, 'C02')).toContainText('รถเข้าศูนย์');
  await expect(item(senior, 'C01')).toContainText('พร้อม');

  await senior.goto(`/plan?date=${DAY}`);
  await expect(senior.locator(`[data-chip="${DAY}"]`)).toContainText(`รถว่าง ${base - 1} คัน`);
  await senior.locator(`tr[data-job="${job.id}"]`).getByRole('combobox', { name: /^คนขับ/ }).click();
  await expect(senior.getByRole('option', { name: new RegExp(d.C01.name) })).toHaveCount(1);
  await expect(senior.getByRole('option', { name: new RegExp(d.C02.name) })).toHaveCount(0);
});
