import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup } from './fixtures.js';
import { asRole } from '../db/helpers.js';

const tag = randomUUID().slice(0, 6).toUpperCase();
const CUSTOMER = `TEST ลูกค้า ${tag}`;
const BL = `TESTBL${tag}`;
const NO = (n) => `TEST-BL${tag}${String(n).padStart(4, '0')}`;
const ok = (r) => { if (r.error) throw r.error; return r.data; };

async function job(sale, price, n) {
  const j = ok(await sale.rpc('job_create', { p: {
    kind: 'TR', customer: CUSTOMER, service_type: 'Import Cons', description: 'Used car', bl_no: BL, effective_date: '2099-05-10',
    origin: 'LCH', destination: 'MSFZ', container_no: `TSTU${String(Date.now()).slice(-6)}${n}`,
  } }));
  ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
  ok(await sale.from('job_lines').update({ unit_price: price }).eq('job_id', j.id));
  return j;
}

async function confirmed(sale, acc, jobIds, childIds, no) {
  if (jobIds.length) ok(await sale.rpc('job_check', { p_ids: jobIds }));
  const rq = ok(await sale.rpc('request_invoice', { p_job_ids: jobIds, p_child_ids: childIds, p_credit_days: 7 }));
  ok(await acc.rpc('request_approve', { p_id: rq.id }));
  ok(await acc.rpc('office_batch_create', { p_request_ids: [rq.id] }));
  ok(await acc.rpc('request_set_invoice', { p_id: rq.id, p_invoice_no: no, p_pdf_path: `${rq.id}/x.pdf` }));
  ok(await acc.rpc('request_confirm', { p_id: rq.id }));
  return rq;
}

test.beforeAll(async () => {
  const sale = await asRole('sale');
  const acc = await asRole('account');
  const j1 = await job(sale, 1000, 1); // TR VAT0 WHT1 → สุทธิ 990
  const j2 = await job(sale, 2000, 2); // → 1,980
  await job(sale, 500, 3); // ยังไม่มีใบแจ้งหนี้
  const a = await confirmed(sale, acc, [j1.id], [], NO(1));
  const b = await confirmed(sale, acc, [j2.id], [], NO(2));
  await confirmed(sale, acc, [], [a.id, b.id], NO(3));
});
test.afterAll(cleanup);

test('searching a Bill of Lading shows its invoices; merged ones are greyed and not counted', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/sale?tab=find');
  await page.getByLabel('ค้นหา').fill(BL.toLowerCase());
  await page.getByRole('button', { name: 'ค้นหา', exact: true }).click();

  const g = page.locator(`[data-bl="${BL}"]`);
  await expect(g).toBeVisible();
  await expect(g.locator('[data-inv]')).toHaveCount(3);
  for (const n of [1, 2]) {
    const row = g.locator('[data-inv]', { hasText: NO(n) });
    await expect(row).toHaveClass(/merged/);
    await expect(row).toContainText(`ถูกรวมเข้า ${NO(3)}`);
  }
  await expect(g.locator('[data-inv]:not(.merged)')).toHaveCount(1);
  await expect(g.locator('[data-inv]:not(.merged)')).toContainText(NO(3));
  await expect(g.locator('[data-inv]:not(.merged)')).toContainText('2,970.00');
  await expect(g.locator('[data-total="net"]')).toHaveText('2,970.00');
  await expect(g.locator('[data-total="unpaid"]')).toHaveText('2,970.00');
  await expect(g.locator('[data-pending] [data-job]')).toHaveCount(1);

  // ค้นด้วยเลขใบแจ้งหนี้เดิมก็เจอกลุ่มเดียวกัน
  await page.getByLabel('ค้นหา').fill(NO(1));
  await page.getByLabel('ค้นหา').press('Enter');
  await expect(page.locator(`[data-bl="${BL}"] [data-inv]`)).toHaveCount(3);
});

test('the search box in the top bar: press / anywhere, type, Enter → Sale search tab with results', async ({ page }) => {
  await loginAs(page, 'sale');
  await page.goto('/revenue');
  const box = page.getByRole('searchbox', { name: /ค้นทั้งระบบ/ });
  await expect(box).toBeVisible();
  await page.locator('body').press('/');
  await expect(box).toBeFocused();
  await box.fill(NO(3));
  await box.press('Enter');
  await expect(page).toHaveURL(/\/sale\?tab=find&q=/);
  await expect(page.locator(`[data-bl="${BL}"] [data-inv]`)).toHaveCount(3);
});

test('Fleet roles have no invoice search in the top bar', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/plan');
  await expect(page.locator('.app-nav a').first()).toBeVisible();
  await expect(page.getByRole('searchbox', { name: /ค้นทั้งระบบ/ })).toHaveCount(0);
});
