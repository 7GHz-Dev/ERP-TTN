import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql } from './fixtures.js';
import { asRole } from '../db/helpers.js';
import { todayBkk } from '../../public/js/lib/dates.js';
import { thaiDate } from '../../public/js/lib/planCost.js';

// หน้า งานทั้งหมด: ตู้ที่ยืนยันแพลนแล้วทุกวันในตารางเดียว + ตั้งเบิกรอบ 2 ขึ้นไปของรถร่วม (ผู้ใช้กำหนด 26 ธ.ค. 69)
const tag = randomUUID().slice(0, 6).toUpperCase();
const ok = (r) => { if (r.error) throw r.error; return r.data; };
const BANK = `TEST BANK ${tag}`;
const DAYS = ['2099-07-08', '2099-07-09'];
let near; let far; let truck; let partner;

test.beforeAll(async () => {
  const sale = await asRole('sale');
  const mk = async (day, n) => {
    const j = ok(await sale.rpc('job_create', { p: {
      kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
      effective_date: day, eta: '2099-07-01', shipping_line: 'TEST LINE', pod: 'A0', cargo_weight_kg: 7297.5, origin: 'LCH', destination: 'MSFZ', container_no: `TSTU${tag}${n}`,
    } }));
    ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
    ok(await sale.rpc('job_check', { p_ids: [j.id] }));
    return j;
  };
  [near, far, truck] = [await mk(DAYS[1], 1), await mk(DAYS[0], 2), await mk(DAYS[0], 3)];
  [partner] = await sql(`select d.id, btrim(d.name) name, d.plate_text, pp.bank, pp.account_no from public.drivers d join public.partner_payees pp on pp.driver_id = d.id
    where d.kind = 'partner' and d.active and d.plate_text is not null and pp.account_no <> '' and pp.bank <> '' order by d.code limit 1`);
  const [company] = await sql(`select id from public.drivers where code = 'C01'`);
  for (const [j, d] of [[near, partner], [far, partner], [truck, company]]) await sql('update public.jobs set driver_id = $2 where id = $1', [j.id, d.id]);
  const pl = await asRole('planner');
  for (const j of [near, far]) ok(await pl.rpc('plan_set_cost', { p_job: j.id, p_field: 'freight_total', p_amount: 22500 }));
  for (const d of DAYS) ok(await pl.rpc('plan_confirm', { p_date: d }));
});
test.afterAll(async () => {
  await sql('delete from public.job_extra_rounds where account_id in (select id from public.payment_accounts where bank = $1)', [BANK]);
  await sql('delete from public.payment_accounts where bank = $1', [BANK]);
  await cleanup();
});

const search = async (page) => {
  await page.getByRole('searchbox', { name: /^ค้นหา BL/ }).fill(`TESTBL${tag}`);
  await expect(page.locator('#sum')).toContainText('3 ตู้');
};

test('one long table over all confirmed days; Senior adds, copies, edits and cancels round 2 of a partner container', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await loginAs(page, 'planner');
  await page.getByRole('link', { name: 'งานทั้งหมด' }).click();
  await expect(page).toHaveURL(/\/all-jobs$/);
  await search(page);
  await expect(page.locator('tr[data-job]')).toHaveCount(3);
  await expect(page.locator('tr[data-job]').first()).toHaveAttribute('data-job', near.id);
  await expect(page.locator('#sum')).toContainText('ครั้งที่ 1 49,550');   // 22,275 × 2 + เงินทดรอง 5,000
  const row = (j) => page.locator(`tr[data-job="${j.id}"]`);
  await expect(page.locator('thead th')).toHaveText(['ลำดับ', 'Job No. / Container No.', 'BL', 'ลูกค้า', 'Shipper', 'Service Type', 'Description', 'วันที่รับตู้', 'ปลายทาง', 'คนขับ', 'ยอดรวมหลังภาษี (บาท)', 'ยอดชำระ (บาท)']);
  await expect(row(near).locator('[data-gross]')).toHaveText(/ครั้งที่ 1 =\s+ค่าขนส่ง 22,500/);
  await expect(row(near).locator('[data-paid]')).toHaveText(/ครั้งที่ 1 =\s+ค่าขนส่ง 22,275/);
  await expect(row(truck).locator('[data-paid]')).toHaveText(/ครั้งที่ 1 =\s+เงินทดรองจ่าย 5,000/);
  await expect(row(truck).getByRole('button', { name: /เบิกเพิ่ม/ })).toHaveCount(0);

  // เพิ่มรอบ 2: บัญชีตั้งต้นตามรอบ 1 · เพิ่มบัญชีใหม่ในหน้าต่างเดียวกันได้
  await row(near).getByRole('button', { name: /^\+ เบิกเพิ่ม/ }).click();
  const dlg = page.getByRole('dialog', { name: /ตั้งเบิกเพิ่ม/ });
  await expect(dlg).toContainText('ครั้งที่ 2');
  await expect(dlg.locator('[data-account]')).toContainText(partner.account_no);
  await dlg.getByLabel('รายการที่เบิก').fill('TEST ค่าคืนตู้');
  await dlg.getByLabel('ยอดเงินก่อนหัก (บาท)').fill('1500');
  await expect(dlg.locator('[data-net]')).toHaveText('1,485 บาท');
  await dlg.locator('[data-account]').click();
  const pop = page.getByRole('dialog', { name: 'เลือกบัญชีรับเงิน' });
  await pop.getByRole('button', { name: '+ เพิ่มบัญชีรับเงิน' }).click();
  for (const [label, value] of [['ชื่อผู้เสียภาษี', 'TEST'], ['ชื่อบัญชี', 'TEST บัญชี'], ['บัญชีธนาคาร', BANK], ['เลขที่บัญชี', '222-2']]) await pop.getByLabel(label).fill(value);
  await pop.getByRole('button', { name: 'บันทึกและเลือก' }).click();
  await expect(dlg.locator('[data-account]')).toContainText('222-2');
  await page.screenshot({ path: 'test-results/all-jobs-dialog.png' });
  await dlg.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(dlg).toHaveCount(0);
  const r2 = row(near).locator('[data-round]').first();
  await expect(r2).toContainText('ครั้งที่ 2');
  await expect(r2).toContainText('TEST ค่าคืนตู้');
  await expect(r2).toContainText('1,485');
  await expect(row(near).locator('[data-gross]')).toContainText('1,500');
  await expect(page.locator('#sum')).toContainText('ครั้งที่ 2 ขึ้นไป 1,485');
  // สองช่องยอดเงินอยู่ระดับเดียวกันทุกบรรทัด
  const tops = (cell) => row(near).locator(`${cell} .pay`).evaluateAll((list) => list.map((n) => Math.round(n.getBoundingClientRect().top)));
  expect(await tops('[data-gross]')).toEqual(await tops('[data-paid]'));

  await r2.getByRole('button', { name: /^คัดลอก/ }).click();
  await expect(page.locator('.toast.ok', { hasText: 'คัดลอกข้อความตั้งเบิกครั้งที่ 2 แล้ว' })).toBeVisible();
  const text = (await page.evaluate(() => navigator.clipboard.readText())).split(String.fromCharCode(13)).join('');
  expect(text).toBe([`เบิกชำระค่าบริการลากตู้เพิ่มเติม รอบที่ 2 วันที่ ${thaiDate(todayBkk())}`, 'ดังนี้', `BL : TESTBL${tag}`, `เลขตู้ : TSTU${tag}1`,
    'วันที่รับตู้ : 09/07/2642', `ชื่อพขร : ${partner.name}`, `ทะเบียน : ${partner.plate_text.trim()}`, 'รายการ : TEST ค่าคืนตู้',
    `บัญชีธนาคาร : ${BANK}`, 'เลขบัญชี : 222-2', 'ชื่อบัญชี : TEST บัญชี', 'ยอดโอน : 1,485 บาท'].join('\n'));

  await r2.getByRole('button', { name: /^แก้ไข/ }).click();
  await dlg.getByLabel('หัก ณ ที่จ่าย').selectOption('0');
  await dlg.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(r2).toContainText('1,500');
  await expect(page.locator('#sum')).toContainText('ครั้งที่ 2 ขึ้นไป 1,500');

  await page.getByLabel('เฉพาะที่เบิกเพิ่ม').check();
  await expect(page.locator('tr[data-job]')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/all-jobs-extra.png' });
  await page.getByLabel('เฉพาะที่เบิกเพิ่ม').uncheck();
  await expect(page.locator('tr[data-job]')).toHaveCount(3);
  await page.screenshot({ path: 'test-results/all-jobs-list.png' });

  page.once('dialog', (d) => d.accept());
  await r2.getByRole('button', { name: /^แก้ไข/ }).click();
  await dlg.getByRole('button', { name: 'ยกเลิกครั้งนี้' }).click();
  await expect(r2).toContainText('ยกเลิก');
  await expect(r2.getByRole('button')).toHaveCount(0);
  await expect(page.locator('#sum')).toContainText('ครั้งที่ 2 ขึ้นไป 0');
  await row(near).locator('[data-gross] [data-tip="2"]').hover();
  await expect(page.getByRole('tooltip')).toContainText(/ยกเลิก \d{2}\/\d{2}\/\d{4} · /);
});

test('hovering a container shows its details; hovering claim 1 splits the fare when it has additions', async ({ page }) => {
  const pl = await asRole('planner');
  ok(await pl.rpc('plan_set_weight', { p_job: far.id, p_kg: 11090 }));
  ok(await pl.rpc('plan_set_cost', { p_job: far.id, p_field: 'overnight', p_amount: 500 }));
  await loginAs(page, 'planner');
  await page.goto('/all-jobs');
  await search(page);
  const row = (j) => page.locator(`tr[data-job="${j.id}"]`);
  const tip = page.getByRole('tooltip');
  await expect(tip).toBeHidden();
  await row(far).locator('td.job').hover();
  await expect(tip.locator('div')).toHaveText(['ETA 01/07/2099', 'น้ำหนักตามเอกสาร 7,297.50 KG', 'น้ำหนักจริง 11,090 KG', 'สายเรือ TEST LINE', 'ต้นทาง LCH', 'เลขท่าเรือ A0']);
  await page.screenshot({ path: 'test-results/all-jobs-tip-job.png' });

  const first = row(far).locator('[data-gross] [data-tip="1"]');
  await expect(first).toHaveText('ค่าขนส่ง 23,000');
  await expect(row(far).locator('[data-paid]')).toContainText('22,770');
  await first.hover();
  await expect(tip.locator('div')).toHaveText(['ค่าขนส่ง 22,500', 'ค่าค้างคืน 500']);
  await page.screenshot({ path: 'test-results/all-jobs-tip-pay.png' });
  await page.mouse.move(5, 5);
  await expect(tip).toBeHidden();
  await first.focus(); // ใช้แป้นพิมพ์ / แตะ ได้ด้วย
  await expect(tip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await expect(row(near).locator('[data-gross] [data-tip="1"]')).toHaveCount(0); // ไม่มีเพิ่มเติม = ไม่มีกรอบ
  ok(await pl.rpc('plan_set_cost', { p_job: far.id, p_field: 'overnight', p_amount: null }));
});

test('bad values keep the window open with the reason', async ({ page }) => {
  await loginAs(page, 'manager');
  await page.goto('/all-jobs');
  await search(page);
  await page.locator(`tr[data-job="${far.id}"]`).getByRole('button', { name: /^\+ เบิกเพิ่ม/ }).click();
  const dlg = page.getByRole('dialog', { name: /ตั้งเบิกเพิ่ม/ });
  await dlg.getByLabel('รายการที่เบิก').fill('TEST');
  await dlg.getByLabel('ยอดเงินก่อนหัก (บาท)').fill('0');
  await dlg.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(dlg.getByRole('alert')).toContainText('ยอดเงินต้องมากกว่า 0');
  await expect(dlg).toBeVisible();
});

test('scrolling down loads older containers without repeats', async ({ page }) => {
  await loginAs(page, 'planner');
  // ให้ฐานข้อมูลส่งมาครั้งละ 1 ตู้ แทนการสร้างงานทดสอบเกิน 100 ตู้
  await page.route('**/rest/v1/rpc/all_jobs', (route) => {
    const body = route.request().postDataJSON();
    return route.continue({ postData: JSON.stringify({ p: { ...body.p, limit: 1 } }) });
  });
  await page.goto('/all-jobs');
  await search(page);
  await expect(page.locator('tr[data-job]')).toHaveCount(3);
  const ids = await page.locator('tr[data-job]').evaluateAll((rows) => rows.map((r) => r.dataset.job));
  expect(new Set(ids).size).toBe(3);
});

test('Fleet Officer reads only and sees changes live; Sale has no menu and is sent home', async ({ page, browser }) => {
  await loginAs(page, 'readiness');
  await page.goto('/all-jobs');
  await search(page);
  await expect(page.getByRole('button', { name: /เบิกเพิ่ม|แก้ไข|คัดลอก/ })).toHaveCount(0);
  ok(await (await asRole('planner')).rpc('job_round_save', { p_job: far.id, p_round: null, p: {
    item: 'TEST สด', amount: 700, wht_rate: 0, account: { tax_name: 'T', account_name: 'T', bank: BANK, account_no: '333-3' } } }));
  await expect(page.locator(`tr[data-job="${far.id}"]`)).toContainText('TEST สด');

  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const sale = await ctx.newPage();
  await loginAs(sale, 'sale');
  await expect(sale.getByRole('link', { name: 'งานทั้งหมด' })).toHaveCount(0);
  await sale.goto('/all-jobs');
  await expect(sale).toHaveURL(/\/sale/);
  await ctx.close();
});
