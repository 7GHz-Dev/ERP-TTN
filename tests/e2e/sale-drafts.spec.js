import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql } from './fixtures.js';
import { asRole } from '../db/helpers.js';

const tag = randomUUID().slice(0, 6);
const CUSTOMER = `TEST ลูกค้า ${tag}`;
let jobId;
const BL_M = `TESTBL${tag}M`;
const monthly = [];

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
  // งานรายเดือน: พ.ย. 2 ตู้ + ธ.ค. 1 ตู้ (ปี 2099) ใช้ทดสอบกรองวันที่ Effective → เลือกทั้งหมด → ดูฉบับร่าง → ส่งทีเดียว
  for (const [n, day] of [[1, '2099-11-10'], [2, '2099-11-20'], [3, '2099-12-05']]) {
    const m = await sale.rpc('job_create', { p: { kind: 'TR', ...cond, bl_no: BL_M, effective_date: day, container_no: `TSTM${String(Date.now()).slice(-6)}${n}` } });
    if (m.error) throw m.error;
    monthly.push(m.data);
  }
  // แท็บ 2 แสดงเฉพาะงานที่ Sale ส่งมาจากแท็บ 1 แล้ว (ติ๊กชุดงาน → ส่งไปหน้า Draft ใบแจ้งหนี้)
  const sent = await sale.rpc('jobs_to_draft', { p_ids: [jobId, ...monthly.map((m) => m.id)] });
  if (sent.error) throw sent.error;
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
  // VAT / WHT มีตัวเลือก "ไม่มี" (คิดเป็น 0 · เก็บเป็นค่าว่าง)
  await expect(line.getByLabel('VAT').locator('option')).toHaveText(['ไม่มี', '0%', '7%']);
  await expect(line.getByLabel('WHT').locator('option')).toHaveText(['ไม่มี', '0%', '1%', '3%', '5%']);
  await line.getByLabel('WHT').selectOption({ label: 'ไม่มี' });
  await expect(totals).toHaveText(['23,750.00', '52.50', '23,802.50', '230.00', '23,572.50']);

  await editor.getByRole('button', { name: 'ตรวจแล้ว', exact: true }).click();
  await expect(page.locator('.toast.ok')).toContainText('ตรวจแล้ว');
  const [j] = await sql(`select status from public.jobs where id = $1`, [jobId]);
  expect(j.status).toBe('checked');
  const lines = await sql(`select revenue_type, unit_price::float p, vat_rate::float v, wht_rate::float w from public.job_lines where job_id = $1 order by sort`, [jobId]);
  expect(lines).toEqual([
    { revenue_type: 'ค่าขนส่ง', p: 23000, v: 0, w: 1 },
    { revenue_type: 'ค่าบริการ', p: 750, v: 7, w: null },
  ]);
  await expect(page.getByRole('tab', { name: /3 · รวมชุดส่งบัญชี/ }).locator('.count')).toHaveText(/^\d+$/);
});

test('filter by Effective date → select all shown → Draft invoice form in the right drawer → send once', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/sale?tab=drafts');
  await page.getByLabel('ค้นหา Draft').fill(BL_M);
  const rows = page.locator('#list [data-open]');
  await expect(rows).toHaveCount(3);
  await page.getByLabel('วันที่ Effective ตั้งแต่').fill('2099-11-01');
  await page.getByLabel('วันที่ Effective ถึง').fill('2099-11-30');
  await expect(rows).toHaveCount(2);
  await expect(page.locator('#list')).not.toContainText(monthly[2].job_no);

  await page.getByLabel('เลือกทั้งหมดที่แสดง').check();
  await expect(page.getByRole('button', { name: 'ตรวจแล้ว · ส่ง Transport plan (2)' })).toBeEnabled();
  await page.getByRole('button', { name: 'ดูใบแจ้งหนี้ฉบับร่าง · ส่งทีเดียว (2)' }).click();

  // ฟอร์มแบบใบวางบิล/ใบแจ้งหนี้ แต่เป็นฉบับร่าง · 2 Job ราคาเดียวกัน = บรรทัดเดียว
  const drawer = page.getByRole('dialog', { name: 'ใบแจ้งหนี้ฉบับร่าง (Draft) · 2 Job' });
  await expect(drawer).toBeVisible();
  const paper = drawer.getByRole('article', { name: 'ใบวางบิล/ใบแจ้งหนี้ ฉบับร่าง' });
  await expect(paper).toContainText('ใบวางบิล/ใบแจ้งหนี้');
  await expect(paper).toContainText('ฉบับร่าง (Draft)');
  await expect(paper.locator('[data-inv="customer"]')).toContainText(CUSTOMER);
  await expect(paper.locator('[data-inv="no"]')).toHaveText('ออกโดยสำนักงานบัญชี');
  const line = paper.locator('[data-inv-line]');
  await expect(line).toHaveCount(1);
  await expect(line.locator('td')).toHaveText(['1', 'ค่าขนส่ง', '2', 'ตู้', '23,000.00', '', 'ยกเว้น', '1%', '46,000.00']);   // หน่วยตามรายการราคา (งาน TR = ตู้)
  await expect(paper.locator('[data-inv="incl"]')).toHaveText('46,000.00 บาท');
  await expect(paper.locator('[data-inv="wht"]')).toHaveText('460.00 บาท');
  await expect(paper.locator('[data-inv="net"]')).toHaveText('45,540.00 บาท');
  await expect(paper.locator('[data-inv="words"]')).toHaveText('(สี่หมื่นหกพันบาทถ้วน)');
  await expect(drawer.locator('.inv-jobs')).toContainText(monthly[0].job_no);
  await expect(drawer.locator('.inv-jobs')).toContainText(monthly[1].job_no);

  // เครดิตตามรูปแบบรายได้ (7 วัน) เปลี่ยนได้ก่อนส่ง
  await expect(drawer.getByLabel('Credit Term ของใบนี้')).toHaveValue('7');
  await drawer.getByLabel('Credit Term ของใบนี้').selectOption('30');
  await expect(paper.locator('[data-inv="credit"]')).toHaveText('30 วัน');

  page.once('dialog', (d) => d.accept());
  await drawer.getByRole('button', { name: 'ตรวจแล้ว · ขอรวมเป็น 1 ใบ · ส่งบัญชี + Fleet (2)' }).click();
  await expect(page.locator('.toast.ok')).toContainText(/RQ\d{9}/);
  await expect(drawer).toBeHidden();

  const st = await sql(`select status from public.jobs where id = any($1) order by effective_date`, [monthly.map((j) => j.id)]);
  expect(st.map((r) => r.status)).toEqual(['sent', 'sent', 'draft']);
  const rq = await sql(`select r.credit_days, r.status, count(i.*)::int n from public.invoice_requests r join public.invoice_request_items i on i.request_id = r.id
                        where r.customer = $1 group by r.id`, [CUSTOMER]);
  expect(rq).toEqual([{ credit_days: 30, status: 'requested', n: 2 }]);

  // งานที่เหลือ: แถวในรายการแสดง %VAT และ %WHT
  await page.getByLabel('วันที่ Effective ตั้งแต่').fill('');
  await page.getByLabel('วันที่ Effective ถึง').fill('');
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(rows.first()).toContainText('VAT 0%');
  await expect(rows.first()).toContainText('WHT 1%');
});

test('the drawer closes without sending; jobs of two customers cannot be sent as one invoice', async ({ page }) => {
  const sale = await asRole('sale');
  const other = `TEST ลูกค้า ${tag} สอง`;
  await sql(`insert into public.lookups (kind, label, sort) values ('customer', $1, 99)`, [other]);
  const BL_X = `TESTBL${tag}X`;
  const made = [];
  for (const [n, customer] of [[1, CUSTOMER], [2, other]]) {
    const j = await sale.rpc('job_create', { p: { kind: 'TR', customer, origin: 'LCH', destination: 'MSFZ', service_type: 'Import Cons', description: 'Used car',
      bl_no: BL_X, effective_date: '2099-10-01', container_no: `TSTX${String(Date.now()).slice(-6)}${n}` } });
    if (j.error) throw j.error;
    made.push(j.data);
  }
  const sent = await sale.rpc('jobs_to_draft', { p_ids: made.map((m) => m.id) });
  if (sent.error) throw sent.error;
  await loginAs(page, 'sale');
  await page.goto('/sale?tab=drafts');
  await page.getByLabel('ค้นหา Draft').fill(BL_X);
  await expect(page.locator('#list [data-open]')).toHaveCount(2);
  await page.getByLabel('เลือกทั้งหมดที่แสดง').check();
  await page.getByRole('button', { name: 'ดูใบแจ้งหนี้ฉบับร่าง · ส่งทีเดียว (2)' }).click();
  const drawer = page.getByRole('dialog', { name: /ใบแจ้งหนี้ฉบับร่าง \(Draft\)/ });
  await expect(drawer.locator('.banner.err').first()).toContainText('ลูกค้ารายเดียวกัน');
  await expect(drawer.getByRole('button', { name: /ส่งบัญชี \+ Fleet/ })).toBeDisabled();
  await drawer.getByRole('button', { name: 'ปิด', exact: true }).click();
  await expect(drawer).toBeHidden();
  const st = await sql(`select status from public.jobs where id = any($1)`, [made.map((j) => j.id)]);
  expect(st.map((r) => r.status)).toEqual(['draft', 'draft']);
  // เอาตัวเลือกทั้งหมดออก = ไม่มีงานถูกเลือก
  await page.getByLabel('เลือกทั้งหมดที่แสดง').uncheck();
  await expect(page.getByRole('button', { name: 'ดูใบแจ้งหนี้ฉบับร่าง · ส่งทีเดียว (0)' })).toBeDisabled();
});

test('draft list layout, Shipper search, unit dropdown and copying prices to the other selected jobs', async ({ page }) => {
  const sale = await asRole('sale');
  const BL_C = `TESTBL${tag}C`;
  const A = `TEST SHIPPER A ${tag}`;
  const B = `TEST SHIPPER B ${tag}`;
  const made = [];
  for (const n of [1, 2, 3]) {
    const j = await sale.rpc('job_create', { p: { kind: 'TR', customer: CUSTOMER, origin: 'LCH', destination: 'MSFZ', service_type: 'Import Cons', description: 'Used car',
      bl_no: BL_C, pic: 'TEST PIC', effective_date: '2099-09-01', container_no: `TSTC${String(Date.now()).slice(-6)}${n}` } });
    if (j.error) throw j.error;
    made.push(j.data);
    await sql(`update public.jobs set source_data = $1 where id = $2`, [JSON.stringify({ shipper: n === 3 ? B : A }), j.data.id]);
  }
  const sent = await sale.rpc('jobs_to_draft', { p_ids: made.map((m) => m.id) });
  if (sent.error) throw sent.error;

  await loginAs(page, 'sale');
  await page.goto('/sale?tab=drafts');
  await expect(page.locator('#shown')).toHaveText(/\(\d+\)/);
  await page.getByLabel('ค้นหา Draft').fill(BL_C);
  const items = page.locator('#list [data-open]');
  await expect(items).toHaveCount(3);

  // รายการ: Job No. เล็กจาง · รับตู้ตัวหนา / ลูกค้า / Shipper · PIC / BL · เลขตู้ตัวหนาใหญ่ / ยอดรวมภาษี
  const first = page.locator(`#list [data-open="${made[0].id}"]`);
  await first.click();
  await expect(first).toHaveText(`${made[0].job_no} · รับตู้ 01/09/2099 ${CUSTOMER} ${A} · PIC TEST PIC BL ${BL_C} · ${made[0].container_no} ยอดรวมภาษี 23,000.00 VAT 0% · WHT 1%`);
  const look = await first.evaluate((b) => ['.d-job', '.d-eff', '.d-cno'].map((c) => {
    const cs = getComputedStyle(b.querySelector(c));
    return [parseFloat(cs.fontSize), Number(cs.fontWeight)];
  }));
  expect(look[0][1]).toBeLessThan(look[1][1]);          // Job No. ไม่หนา · รับตู้หนา
  expect(look[2][0]).toBeGreaterThan(look[0][0]);       // เลขตู้ใหญ่กว่า Job No.
  expect(look[2][1]).toBeGreaterThanOrEqual(700);

  // ค้นหา Shipper: พิมพ์แล้วกรองทันที · เลือกจากรายชื่อได้ · ล้างได้
  const shipper = page.getByRole('combobox', { name: 'ค้นหา Shipper' });
  await shipper.click();
  await expect(page.getByRole('option', { name: new RegExp(`${A} · 2 งาน`) })).toBeVisible();
  await shipper.fill(`shipper b ${tag.toLowerCase()}`);
  await expect(page.locator('#shipper-dd [role="option"]')).toHaveCount(1);
  await expect(items).toHaveCount(1);
  await expect(items).toContainText(B);
  await page.getByRole('button', { name: 'ล้าง Shipper' }).click();
  await expect(items).toHaveCount(3);
  await shipper.click();
  await page.getByRole('option', { name: new RegExp(A) }).click();
  await expect(shipper).toHaveValue(A);
  await expect(items).toHaveCount(2);
  await page.getByRole('button', { name: 'ล้าง Shipper' }).click();
  await expect(items).toHaveCount(3);

  // Unit = จำนวน + หน่วย (ตู้ / BL / ...) · บันทึกแล้วคัดลอกราคาชุดนี้ไปงานอื่นที่ติ๊กเลือก
  const editor = page.locator('#editor');
  const line = editor.locator('#lines tr').first();
  await expect(line.getByLabel('หน่วย')).toHaveValue('ตู้');
  await line.getByLabel('หน่วย').selectOption('BL');
  await line.getByLabel('Unit Price').fill('1000');
  const copy = editor.getByRole('button', { name: /^คัดลอกราคาชุดนี้ไปงานที่เลือก/ });
  await expect(copy).toBeDisabled();
  await page.getByLabel(`เลือก ${made[1].job_no}`).check();
  await page.getByLabel(`เลือก ${made[2].job_no}`).check();
  await expect(copy).toHaveText('คัดลอกราคาชุดนี้ไปงานที่เลือก (2)');
  page.once('dialog', (d) => d.accept());
  await copy.click();
  await expect(page.locator('.toast.ok', { hasText: `คัดลอกราคาของ ${made[0].job_no} ไป 2 งานแล้ว` })).toBeVisible();
  const lines = await sql(`select j.job_no, l.unit_label, l.unit_price::float price from public.job_lines l join public.jobs j on j.id = l.job_id
    where j.bl_no = $1 order by j.job_no, l.sort`, [BL_C]);
  expect(lines).toEqual(made.map((m) => ({ job_no: m.job_no, unit_label: 'BL', price: 1000 })));
  await expect(page.locator(`#list [data-open="${made[2].id}"]`)).toContainText('ยอดรวมภาษี 1,000.00');
});
