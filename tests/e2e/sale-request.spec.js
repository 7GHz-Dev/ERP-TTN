import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql } from './fixtures.js';
import { asRole } from '../db/helpers.js';

const tag = randomUUID().slice(0, 6);
const CUSTOMER = `TEST ลูกค้า ${tag}`;
const DAY = '2099-03-15';
const jobs = {};

async function checkedJob(sale, kind, n) {
  const j = await sale.rpc('job_create', { p: {
    kind, customer: CUSTOMER, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`, effective_date: DAY,
    origin: 'LCH', destination: 'MSFZ', container_no: kind === 'TR' ? `TSTU${String(Date.now()).slice(-6)}${n}` : null,
  } });
  if (j.error) throw j.error;
  await sale.rpc('job_apply_profile', { p_job: j.data.id, p_profile: null });
  await sale.from('job_lines').update({ unit_price: 1000 }).eq('job_id', j.data.id);
  const c = await sale.rpc('job_check', { p_ids: [j.data.id] });
  if (c.error) throw c.error;
  return j.data;
}

test.beforeAll(async () => {
  const sale = await asRole('sale');
  jobs.tr1 = await checkedJob(sale, 'TR', 1);
  jobs.tr2 = await checkedJob(sale, 'TR', 2);
  jobs.sv = await checkedJob(sale, 'SV', 3);
});
test.afterAll(cleanup);

test('2 TR + 1 SV → one request; jobs sent; the TR jobs reach the Fleet plan, the SV does not', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/sale?tab=request');
  for (const j of [jobs.tr1, jobs.tr2, jobs.sv]) await page.getByLabel(`เลือก ${j.job_no}`).check();
  await expect(page.locator('#summary')).toContainText('TR 2 ตู้');
  // รายการขอใบแจ้งหนี้แสดง % VAT และ % WHT เช่น 7% · 0% · 1% 3%
  await expect(page.getByRole('columnheader', { name: '% VAT' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: '% WHT' })).toBeVisible();
  // % VAT อยู่ก่อน VAT · % WHT อยู่ก่อน WHT
  await expect(page.locator('table:has(#jobs) thead th')).toHaveText(['เลือก', 'Job No. / Container No.', 'Service Type', 'สินค้า', 'วันรับตู้',
    'Credit Term', 'ส่ง Fleet', 'ก่อน VAT', '% VAT', 'VAT', 'รวม VAT', '% WHT', 'WHT', 'สุทธิ', '']);
  const first = page.locator('#jobs tr', { hasText: jobs.tr1.job_no });
  // แถว: ก่อน VAT · % VAT · VAT · รวม VAT · % WHT · WHT · สุทธิ (ราคา 1,000 ต่อ Job)
  await expect(first.locator('td').nth(7)).toHaveText('1,000.00');
  await expect(first.locator('td').nth(8)).toHaveAttribute('data-rate', 'vat');
  await expect(first.locator('td').nth(11)).toHaveAttribute('data-rate', 'wht');
  // จัดแบบหน้า Transport plan: หัวชุดงานตาม BL (ลูกค้า / BL ย้ายจากคอลัมน์ขึ้นไปอยู่หัวชุด) · เลขตู้ตัวหนาเด่นกว่า Job No.
  await expect(page.locator('#jobs tr.grp', { hasText: `TESTBL${tag}` }).locator('.l1')).toContainText(`TESTBL${tag} · ${CUSTOMER}`);
  const w = await first.evaluate((tr) => ['.jobno', '.cno'].map((c) => Number(getComputedStyle(tr.querySelector(c)).fontWeight)));
  expect(w[1]).toBeGreaterThan(w[0]);
  await expect(first.locator('[data-rate="vat"]')).toHaveText(/^\d+%( \d+%)*$/);
  await expect(first.locator('[data-rate="wht"]')).toHaveText(/^\d+%( \d+%)*$/);
  // ชุดที่เลือก = ใบแจ้งหนี้ฉบับร่าง 1 ใบ ดูในลิ้นชักด้านขวา (ดูอย่างเดียว)
  await page.getByRole('button', { name: 'ดูใบแจ้งหนี้ฉบับร่าง (3)' }).click();
  const drawer = page.getByRole('dialog', { name: 'ใบแจ้งหนี้ฉบับร่าง (Draft) · 3 Job' });
  await expect(drawer.locator('[data-inv="customer"]')).toContainText(CUSTOMER);
  await expect(drawer.locator('[data-inv="incl"]')).toHaveText(/^[\d,]+\.\d\d บาท$/);
  await expect(drawer.getByRole('button', { name: /ส่งบัญชี/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  await page.getByRole('button', { name: /ขอรวมเป็น 1 ใบ · ส่งบัญชี \+ Fleet \(3\)/ }).click();
  await expect(page.locator('.toast.ok')).toContainText(/RQ\d{9}/);

  const st = await sql(`select job_no, status from public.jobs where id = any($1) order by job_no`, [[jobs.tr1.id, jobs.tr2.id, jobs.sv.id]]);
  expect(st.every((r) => r.status === 'sent')).toBe(true);
  // หน้าแพลนแสดง Job TR ที่ส่งแล้วของวันรับตู้นั้น
  const plan = await sql(`select id from public.jobs where kind = 'TR' and status = 'sent' and effective_date = $1 and customer = $2`, [DAY, CUSTOMER]);
  expect(plan.map((r) => r.id).sort()).toEqual([jobs.tr1.id, jobs.tr2.id].sort());
  const [rq] = await sql(`select r.req_no, r.status, count(i.*)::int n from public.invoice_requests r join public.invoice_request_items i on i.request_id = r.id
                          where r.customer = $1 group by r.id`, [CUSTOMER]);
  expect(rq).toMatchObject({ status: 'requested', n: 3 });
  await expect(page.getByLabel(`เลือก ${jobs.tr1.job_no}`)).toHaveCount(0);

  // แท็บ 4: คำขอที่ส่งแล้วดูฉบับร่างได้ อ้างอิงเลขคำขอ และแสดง % VAT / % WHT
  await page.getByRole('button', { name: 'ดูคำขอที่ส่งแล้ว ›' }).click();
  const card = page.locator('[data-req]', { hasText: rq.req_no });
  await expect(card.locator('[data-rates]')).toHaveText(/% VAT \d+%.* · % WHT \d+%/);
  await card.getByRole('button', { name: 'ดูฉบับร่าง' }).click();
  const sent = page.getByRole('dialog', { name: 'ใบแจ้งหนี้ฉบับร่าง (Draft) · 3 Job' });
  await expect(sent.locator('[data-inv="ref"]')).toHaveText(rq.req_no);
  await expect(sent.locator('[data-inv="no"]')).toHaveText('ออกโดยสำนักงานบัญชี');
  await sent.getByRole('button', { name: 'ปิด', exact: true }).click();
  await expect(sent).toBeHidden();
});
