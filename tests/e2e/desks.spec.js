import { test, expect } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { loginAs, logout, cleanup, sql } from './fixtures.js';
import { asRole, anon } from '../db/helpers.js';

const KEY = randomUUID();
const tag = randomUUID().slice(0, 6).toUpperCase();
const CUSTOMER = `TEST ลูกค้า ${tag}`;
const ok = (r) => { if (r.error) throw r.error; return r.data; };
let kolaJob; let genJob; let kolaReq; let genReq;

test.beforeAll(async () => {
  await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [createHash('sha256').update(KEY).digest('hex')]);
  const kolaSale = await asRole('sale_kola');
  const sale = await asRole('sale');
  ok(await anon().rpc('kola_receive_plan', { p_key: KEY, p_rows: [{
    source_ref: `TEST-${tag}`, plan_date: '2099-09-10', customer: CUSTOMER, bl_no: `TESTBLK${tag}`, container_no: `TSTU${tag}1`, destination: 'MSFZ',
  }] }));
  [kolaJob] = await sql(`select id, job_no from public.jobs where source_ref = $1`, [`TEST-${tag}`]);
  ok(await kolaSale.rpc('job_update', { p_id: kolaJob.id, p: { service_type: 'Import Cons', description: 'Used car', origin: 'LCH', customer: CUSTOMER } }));
  ok(await kolaSale.rpc('job_apply_profile', { p_job: kolaJob.id, p_profile: null }));
  ok(await kolaSale.rpc('job_check', { p_ids: [kolaJob.id] }));
  kolaReq = ok(await kolaSale.rpc('request_invoice', { p_job_ids: [kolaJob.id], p_child_ids: [], p_credit_days: 30 }));

  genJob = ok(await sale.rpc('job_create', { p: {
    kind: 'TR', customer: CUSTOMER, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBLG${tag}`,
    effective_date: '2099-09-10', origin: 'LCH', destination: 'MSFZ', container_no: `TSTV${tag}2`,
  } }));
  ok(await sale.rpc('job_apply_profile', { p_job: genJob.id, p_profile: null }));
  ok(await sale.rpc('job_check', { p_ids: [genJob.id] }));
  genReq = ok(await sale.rpc('request_invoice', { p_job_ids: [genJob.id], p_child_ids: [], p_credit_days: 30 }));
});
test.afterAll(cleanup);

test('Sale KOLA and Sale งานทั่วไป each see only their own jobs and requests', async ({ page }) => {
  await loginAs(page, 'sale_kola');
  await page.goto('/sale?tab=find');
  await expect(page.locator('#desk-name')).toHaveText('Sale KOLA');
  await page.getByLabel('ค้นหา').fill(tag);
  await page.getByRole('button', { name: 'ค้นหา', exact: true }).click();
  await expect(page.locator(`[data-bl="TESTBLK${tag}"]`)).toBeVisible();
  await expect(page.locator(`[data-bl="TESTBLG${tag}"]`)).toHaveCount(0);
  await page.goto('/sale');
  await expect(page.getByRole('button', { name: '+ เปิดงานใหม่' })).toBeHidden();

  await logout(page);
  await loginAs(page, 'sale');
  await page.goto('/sale?tab=invoices');
  await expect(page.locator('#desk-name')).toHaveText('Sale งานทั่วไป');
  await expect(page.locator('[data-req]', { hasText: genReq.req_no })).toBeVisible();
  await expect(page.locator('[data-req]', { hasText: kolaReq.req_no })).toHaveCount(0);
  await page.goto('/sale');
  await expect(page.getByRole('button', { name: '+ เปิดงานใหม่' })).toBeVisible();
});

test('accounting has its own page with a separate queue per desk; the menu follows the workflow', async ({ page }) => {
  await loginAs(page, 'account');
  await expect(page).toHaveURL(/\/account/);
  await expect(page.locator('.app-nav a')).toHaveText(['Sale', 'บัญชี', 'Transport plan', 'งานทั้งหมด', 'จัดการ พขร.', 'รูปแบบรายได้']);

  // ฝั่ง Sale สลับที่ปุ่มด้านบน · ขั้นตอนของบัญชีเป็นแท็บแบบหน้า Sale
  const desk = page.getByRole('group', { name: 'ฝั่ง Sale' });
  await expect(page.getByRole('tablist', { name: 'ขั้นตอนบัญชี' }).getByRole('tab'))
    .toHaveText([/^1 · ตรวจคำขอ/, /^2 · Export Excel/, /^3 · ใส่เลข \+ PDF · ยืนยัน/, /^4 · ส่งลูกค้า · รับเงิน/, /^5 · ทั้งหมด/]);
  await desk.getByRole('button', { name: /งาน KOLA/ }).click();
  await expect(page.locator('[data-req]', { hasText: kolaReq.req_no })).toBeVisible();
  await expect(page.locator('[data-req]', { hasText: genReq.req_no })).toHaveCount(0);
  await desk.getByRole('button', { name: /งานทั่วไป/ }).click();
  await expect(page).toHaveURL(/desk=general/);
  await expect(page.locator('[data-req]', { hasText: genReq.req_no })).toBeVisible();
  await expect(page.locator('[data-req]', { hasText: kolaReq.req_no })).toHaveCount(0);
  await page.locator('[data-req]', { hasText: genReq.req_no }).getByRole('button', { name: 'ตรวจผ่าน' }).click();
  await expect(page.locator('[data-req]', { hasText: genReq.req_no })).toHaveCount(0);
  await page.getByRole('tab', { name: /Export Excel/ }).click();
  await expect(page).toHaveURL(/tab=export/);
  await expect(page.locator('[data-req]', { hasText: genReq.req_no })).toContainText('บัญชีตรวจผ่าน');
});
