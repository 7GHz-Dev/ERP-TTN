import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, logout, cleanup, sql, admin } from './fixtures.js';
import { asRole } from '../db/helpers.js';

const tag = randomUUID().slice(0, 6).toUpperCase();
const CUSTOMER = `TEST ลูกค้า ${tag}`;
const NO = (n) => `TEST-BL${tag}${String(n).padStart(4, '0')}`;
const PDF = { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') };
const reqs = [];

test.beforeAll(async () => {
  const sale = await asRole('sale');
  for (let i = 1; i <= 2; i++) {
    const j = await sale.rpc('job_create', { p: {
      kind: 'TR', customer: CUSTOMER, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`, effective_date: '2099-04-10',
      origin: 'LCH', destination: 'MSFZ', container_no: `TSTU${String(Date.now()).slice(-6)}${i}`,
    } });
    await sale.rpc('job_apply_profile', { p_job: j.data.id, p_profile: null });
    await sale.from('job_lines').update({ unit_price: 1000 * i }).eq('job_id', j.data.id);
    await sale.rpc('job_check', { p_ids: [j.data.id] });
    const r = await sale.rpc('request_invoice', { p_job_ids: [j.data.id], p_child_ids: [], p_credit_days: 7 });
    if (r.error) throw r.error;
    reqs.push(r.data);
  }
});
test.afterAll(cleanup);

const card = (page, reqNo) => page.locator('[data-req]', { hasText: reqNo });
// หน้าบัญชีแยกแท็บตามขั้นตอน: 1 ตรวจคำขอ · 2 Export Excel · 3 ใส่เลข + PDF · ยืนยัน · 4 ส่งลูกค้า · รับเงิน · 5 ทั้งหมด
const accTab = (page, name) => page.getByRole('tab', { name }).click();

async function exportAndCheckExcel(page, reqNos) {
  await accTab(page, /Export Excel/);
  for (const r of reqNos) await page.getByLabel(`เลือก ${r}`).check();
  await page.getByRole('button', { name: /Export Excel ส่งสำนักงานบัญชี/ }).click();
  await expect(page.locator('.toast.ok', { hasText: /SB\d{12}/ })).toBeVisible();
  await accTab(page, /ใส่เลข \+ PDF/);
  const [b] = await sql(`select b.batch_no, b.excel_path from public.office_batches b join public.invoice_requests r on r.office_batch_id = b.id
                         where r.req_no = $1`, [reqNos[0]]);
  expect(b.excel_path).toBe(`${b.batch_no}.xlsx`);
  await expect(page.getByRole('link', { name: `⬇ ${b.batch_no}.xlsx` })).toBeVisible();
  const { data } = await admin().storage.from('exports').download(b.excel_path);
  const b64 = Buffer.from(await data.arrayBuffer()).toString('base64');
  const rows = await page.evaluate(async (s) => {
    const X = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const wb = X.read(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), { type: 'array' });
    return X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  }, b64);
  expect(rows[0]).toHaveLength(22);
  expect(rows[1]).toHaveLength(22);
  return b.batch_no;
}

async function setInvoice(page, reqNo, no) {
  const c = card(page, reqNo);
  await c.getByLabel('เลขใบแจ้งหนี้').fill(no);
  await c.getByLabel('ไฟล์ PDF ใบแจ้งหนี้').setInputFiles(PDF);
  await c.getByRole('button', { name: 'บันทึกเลข + PDF' }).click();
}

test('accounting cycle, then merging two confirmed invoices into a third', async ({ page }) => {
  test.setTimeout(180000);
  await loginAs(page, 'account');
  await page.goto('/account?desk=general');
  for (const r of reqs) {
    await card(page, r.req_no).getByRole('button', { name: 'ตรวจผ่าน' }).click();
    await expect(card(page, r.req_no)).toHaveCount(0);   // ไปอยู่แท็บ 2
  }
  await accTab(page, /Export Excel/);
  for (const r of reqs) await expect(card(page, r.req_no)).toContainText('บัญชีตรวจผ่าน');
  await exportAndCheckExcel(page, reqs.map((r) => r.req_no));

  await setInvoice(page, reqs[0].req_no, NO(1));
  await expect(card(page, reqs[0].req_no)).toContainText('ได้เลข + PDF');
  await setInvoice(page, reqs[1].req_no, NO(2));
  await expect(card(page, reqs[1].req_no)).toContainText('ได้เลข + PDF');
  for (const r of reqs) {
    await card(page, r.req_no).getByRole('button', { name: 'ยืนยัน', exact: true }).click();
    await expect(card(page, r.req_no)).toHaveCount(0);   // ไปอยู่แท็บ 4
  }
  await accTab(page, /ส่งลูกค้า · รับเงิน/);
  for (const r of reqs) await expect(card(page, r.req_no)).toContainText('ยืนยันแล้ว');

  // Sale ขอรวม 2 ใบเป็นใบใหม่ที่แท็บ 3
  await logout(page);
  await loginAs(page, 'sale');
  await page.goto('/sale?tab=request');
  await page.getByLabel(`เลือก ${NO(1)}`).check();
  await page.getByLabel(`เลือก ${NO(2)}`).check();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /ขอรวมเป็น 1 ใบ/ }).click();
  await expect(page.locator('.toast.ok')).toContainText(/RQ\d{9}/);
  const [m] = await sql(`select req_no from public.invoice_requests where customer = $1 and status = 'requested'`, [CUSTOMER]);

  await logout(page);
  await loginAs(page, 'account');
  await page.goto('/account?desk=general');
  await card(page, m.req_no).getByRole('button', { name: 'ตรวจผ่าน' }).click();
  await expect(card(page, m.req_no)).toHaveCount(0);
  await exportAndCheckExcel(page, [m.req_no]);
  await setInvoice(page, m.req_no, NO(1));
  await expect(page.locator('.toast.err')).toContainText('เลขใบแจ้งหนี้นี้มีในระบบแล้ว');
  await setInvoice(page, m.req_no, NO(3));
  await expect(card(page, m.req_no)).toContainText('ได้เลข + PDF');
  page.once('dialog', (d) => d.accept()); // เตือนว่าใบเดิมจะถูกรวม
  await card(page, m.req_no).getByRole('button', { name: 'ยืนยัน', exact: true }).click();
  await accTab(page, /ส่งลูกค้า · รับเงิน/);
  await expect(card(page, m.req_no)).toContainText('ยืนยันแล้ว');
  await accTab(page, /ทั้งหมด/);
  for (const r of reqs) await expect(card(page, r.req_no)).toContainText(`ถูกรวมเข้า ${NO(3)}`);
});

test('a batch whose Excel upload failed can build its Excel again from the batch card', async ({ page }) => {
  const sale = await asRole('sale');
  const acc = await asRole('account');
  const j = await sale.rpc('job_create', { p: {
    kind: 'TR', customer: CUSTOMER, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`, effective_date: '2099-04-11',
    origin: 'LCH', destination: 'MSFZ', container_no: `TSTU${String(Date.now()).slice(-6)}9`,
  } });
  await sale.rpc('job_apply_profile', { p_job: j.data.id, p_profile: null });
  await sale.rpc('job_check', { p_ids: [j.data.id] });
  const r = (await sale.rpc('request_invoice', { p_job_ids: [j.data.id], p_child_ids: [], p_credit_days: 7 })).data;
  await acc.rpc('request_approve', { p_id: r.id });
  const b = (await acc.rpc('office_batch_create', { p_request_ids: [r.id] })).data; // ไฟล์ไม่ได้อัปโหลด

  await loginAs(page, 'account');
  await page.goto('/account?desk=general&tab=office');
  await page.getByRole('button', { name: `สร้างไฟล์ Excel ${b.batch_no}` }).click();
  await expect(page.getByRole('link', { name: `⬇ ${b.batch_no}.xlsx` })).toBeVisible();
  const [row] = await sql(`select excel_path from public.office_batches where id = $1`, [b.id]);
  expect(row.excel_path).toBe(`${b.batch_no}.xlsx`);
});
