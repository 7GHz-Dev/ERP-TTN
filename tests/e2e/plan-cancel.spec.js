import { test, expect } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { loginAs, logout, cleanup, sql } from './fixtures.js';
import { asRole, anon } from '../db/helpers.js';

// งานจาก KOLA (Used car) ลัดไปแท็บ 2 → กดตรวจแล้ว = ขึ้น Transport plan ทันที
// ERP KOLA ขอยกเลิกแพลน → Fleet กด "ยกเลิกแพลน" ที่ Transport plan → งานกลับไปแท็บ 2 → Sale กด "ยืนยันยกเลิกแพลน"
const KEY = randomUUID();
const tag = randomUUID().slice(0, 6).toUpperCase();
const BL = `TESTBL${tag}P`;
const DAY = '2099-08-15';
const BOX = `KOLP${String(Date.now()).slice(-7)}`;
const rid = (n) => `TEST-${tag}-P${n}`;
const row = { source_ref: `TEST-${tag}-P`, source_job_no: 'KJ-P', plan_date: DAY, customer: 'kola shipping', bl_no: BL, container_no: BOX,
  destination: 'msfz', shipper: `TEST SHIPPER ${tag}`, pic: 'TEST PIC' };
const round = (n, action, rows) => anon().rpc('kola_receive_round', { p_key: KEY, p_round: { id: rid(n), sent_at: `2099-08-01T0${n}:00:00Z`, sent_by: 'TEST',
  ops: [{ action, bl: BL, transportDate: DAY, fromDate: '', fields: {}, customer: 'TEST', boxes: rows.length, test: false, rows }] } });
const ok = (r) => { if (r.error) throw r.error; return r.data; };
let job;

test.beforeAll(async () => {
  await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [createHash('sha256').update(KEY).digest('hex')]);
  await sql(`insert into public.lookups (kind, code, label) values ('place', 'MSFZ', 'แม่สอดฟรีโซน') on conflict (kind, label) do nothing`);
  const kola = await asRole('sale_kola');
  ok(await round(1, 'add', [row]));
  ok(await kola.rpc('kola_round_ack', { p_ids: [rid(1)] }));
  [job] = await sql(`select id, job_no, status from public.jobs where source_ref = $1`, [row.source_ref]);
  expect(job.status).toBe('draft');
});
test.afterAll(cleanup);

test('checked in the draft tab → on the Transport plan; KOLA cancel = Fleet cancels first, then Sale confirms', async ({ page }) => {
  // Sale KOLA: งาน Used car จาก KOLA อยู่แท็บ 2 เลย (ไม่ต้องติ๊กส่งจากแท็บ 1) → ตรวจแล้ว = ขึ้น Transport plan
  await loginAs(page, 'sale_kola');
  await page.goto('/sale?tab=drafts');
  await expect(page.locator('#shown')).toHaveText(/\(\d+\)/);
  await page.getByLabel('ค้นหา Draft').fill(BL);
  const item = page.locator(`#list [data-open="${job.id}"]`);
  await expect(item).toContainText(`TEST SHIPPER ${tag} · PIC TEST PIC`);
  await page.getByLabel(`เลือก ${job.job_no}`).check();
  await page.getByRole('button', { name: 'ตรวจแล้ว · ส่ง Transport plan (1)' }).click();
  await expect(page.locator('.toast.ok', { hasText: 'งาน TR ขึ้น Transport plan แล้ว' })).toBeVisible();
  await logout(page);

  // Fleet เห็นงานที่ตรวจแล้วในแพลนของวันรับตู้ (ยังไม่ต้องส่งบัญชี)
  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  const prow = page.locator(`tr[data-job="${job.id}"]`);
  await expect(prow).toContainText(BOX);
  await expect(prow.getByRole('button', { name: 'ยกเลิกแพลน' })).toHaveCount(0);

  // KOLA ลดแพลน → Sale KOLA รับทราบ: งานยังไม่ยกเลิก ติดคำขอไว้ที่ Transport plan
  const kola = await asRole('sale_kola');
  ok(await round(2, 'remove', []));
  const ack = ok(await kola.rpc('kola_round_ack', { p_ids: [rid(2)] }));
  expect(ack.done[0].summary).toContain('รอ Fleet ยกเลิกแพลน 1');
  await page.goto(`/plan?date=${DAY}`);
  await expect(page.locator('#cancel-notice')).toContainText('ERP KOLA ขอยกเลิกแพลน');
  await expect(prow.locator('.badge', { hasText: 'KOLA ขอยกเลิกแพลน' })).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await prow.getByRole('button', { name: 'ยกเลิกแพลน' }).click();
  await expect(page.locator('.toast.ok', { hasText: `ยกเลิกแพลน ${job.job_no} แล้ว · รอ Sale ยืนยัน` })).toBeVisible();
  await expect(prow).toHaveCount(0);
  expect(await sql(`select status, plan_cancel from public.jobs where id = $1`, [job.id])).toEqual([{ status: 'draft', plan_cancel: 'fleet_done' }]);
  await logout(page);

  // งานกลับไปแท็บ 2: เลือกส่งต่อไม่ได้ · กด "ยืนยันยกเลิกแพลน" จึงยกเลิกสมบูรณ์
  await loginAs(page, 'sale_kola');
  await page.goto('/sale?tab=drafts');
  await expect(page.locator('#shown')).toHaveText(/\(\d+\)/);
  await page.getByLabel('ค้นหา Draft').fill(BL);
  await expect(item.locator('.badge', { hasText: 'Fleet ยกเลิกแพลนแล้ว · รอ Sale ยืนยัน' })).toBeVisible();
  await expect(page.getByLabel(`เลือก ${job.job_no}`)).toBeDisabled();
  await item.click();
  const editor = page.locator('#editor');
  await expect(editor.locator('.banner.err')).toContainText('ERP KOLA ขอยกเลิกแพลนของงานนี้');
  await expect(editor.getByRole('button', { name: 'ตรวจแล้ว', exact: true })).toBeHidden();
  page.once('dialog', (d) => d.accept());
  await editor.getByRole('button', { name: 'ยืนยันยกเลิกแพลน' }).click();
  await expect(page.locator('.toast.ok', { hasText: `ยกเลิกแพลน ${job.job_no} แล้ว` })).toBeVisible();
  await expect(item).toHaveCount(0);
  expect(await sql(`select status, plan_cancel, kola_cancelled_round r from public.jobs where id = $1`, [job.id]))
    .toEqual([{ status: 'cancelled', plan_cancel: null, r: rid(2) }]);
});
