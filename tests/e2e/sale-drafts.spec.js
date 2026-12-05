import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql } from './fixtures.js';
import { asRole } from '../db/helpers.js';

const tag = randomUUID().slice(0, 6);
const CUSTOMER = `TEST ลูกค้า ${tag}`;
let jobId;

test.beforeAll(async () => {
  await sql(`insert into public.lookups (kind, label, sort) values ('customer', $1, 99)`, [CUSTOMER]);
  const sale = await asRole('sale');
  const cond = { customer: CUSTOMER, origin: 'LCH', destination: 'MSFZ', service_type: 'Import Cons', description: 'Used car' };
  const p = await sale.from('revenue_profiles').insert({ name: 'TEST รูปแบบ', credit_days: 7, notes: 'ค้างคืน 500/คืน', ...cond }).select().single();
  await sale.from('revenue_profile_lines').insert({ profile_id: p.data.id, sort: 1, revenue_type: 'ค่าขนส่ง', unit: 1, basis: 'excl', amount: 23000, unit_price: 23000, vat_rate: 0, wht_rate: 1 });
  const a = await sale.rpc('profile_activate', { p_id: p.data.id });
  if (a.error) throw a.error;
  const j = await sale.rpc('job_create', { p: { kind: 'TR', ...cond, bl_no: `TESTBL${tag}`, effective_date: '2026-12-20', container_no: `TSTU${String(Date.now()).slice(-7)}` } });
  if (j.error) throw j.error;
  jobId = j.data.id;
});
test.afterAll(cleanup);

test('a matching job opens with the profile price; adding a line updates the five totals; ตรวจแล้ว moves it on', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto(`/sale?tab=drafts&job=${jobId}`);
  const editor = page.locator('#editor');
  await expect(editor.locator('.banner.ok')).toContainText('TEST รูปแบบ');
  await expect(editor.locator('tr[data-line]')).toHaveCount(1);
  const totals = editor.locator('#totals [data-part]');
  await expect(totals).toHaveText(['23,000.00', '0.00', '23,000.00', '230.00', '22,770.00']);
  await expect(editor.getByLabel('Credit Term')).toHaveValue('7');

  await editor.getByRole('button', { name: '+ เพิ่มรายการ' }).click();
  const line = editor.locator('tr[data-line]').nth(1);
  await line.getByLabel('Revenue Type').selectOption('ค่าบริการ');
  await line.getByLabel('Unit Price').fill('750');
  await line.getByLabel('VAT').selectOption('7');
  await line.getByLabel('WHT').selectOption('3');
  await expect(totals).toHaveText(['23,750.00', '52.50', '23,802.50', '252.50', '23,550.00']);

  await editor.getByRole('button', { name: 'ตรวจแล้ว', exact: true }).click();
  await expect(page.locator('.toast.ok')).toContainText('ตรวจแล้ว');
  const [j] = await sql(`select status from public.jobs where id = $1`, [jobId]);
  expect(j.status).toBe('checked');
  const lines = await sql(`select revenue_type, unit_price::float p, vat_rate::float v, wht_rate::float w from public.job_lines where job_id = $1 order by sort`, [jobId]);
  expect(lines).toEqual([
    { revenue_type: 'ค่าขนส่ง', p: 23000, v: 0, w: 1 },
    { revenue_type: 'ค่าบริการ', p: 750, v: 7, w: 3 },
  ]);
  await expect(page.getByRole('tab', { name: /3 · รวมชุดส่งบัญชี/ })).toContainText('(');
});
