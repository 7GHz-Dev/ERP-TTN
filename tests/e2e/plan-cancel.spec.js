import { test, expect } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { loginAs, logout, cleanup, sql } from './fixtures.js';
import { asRole, anon } from '../db/helpers.js';

// งานจาก KOLA (Used car) ลัดไปแท็บ 2 → กดตรวจแล้ว = ขึ้น Transport plan ทันที
// ERP KOLA ขอยกเลิกแพลน → Sale ยกเลิก / ดึงกลับเองไม่ได้ → Fleet กด "ยกเลิกแพลน" ที่ Transport plan → ป๊อปอัปเด้งที่ฝั่ง Sale ให้กดรับทราบ (หรือรับทราบที่แท็บ 2)
const KEY = randomUUID();
const tag = randomUUID().slice(0, 6).toUpperCase();
const BL = `TESTBL${tag}P`;
const DAY = '2099-08-15';
const BOX = `KOLP${String(Date.now()).slice(-7)}`;
const rid = (n) => `TEST-${tag}-P${n}`;
const row = { source_ref: `TEST-${tag}-P`, source_job_no: 'KJ-P', plan_date: DAY, customer: 'kola shipping', bl_no: BL, container_no: BOX,
  destination: 'msfz', shipper: `TEST SHIPPER ${tag}`, pic: 'TEST PIC' };
const round = (n, action, rows, bl = BL) => anon().rpc('kola_receive_round', { p_key: KEY, p_round: { id: rid(n), sent_at: `2099-08-01T0${n}:00:00Z`, sent_by: 'TEST',
  ops: [{ action, bl, transportDate: DAY, fromDate: '', fields: {}, customer: 'TEST', boxes: rows.length, test: false, rows }] } });
const ok = (r) => { if (r.error) throw r.error; return r.data; };
let job;
const popup = (page) => page.getByRole('dialog', { name: 'Fleet ยกเลิกแพลนแล้ว · รอ Sale รับทราบ' });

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
  await expect(page.locator('.toast.ok', { hasText: `ยกเลิกแพลน ${job.job_no} แล้ว · แจ้ง Sale ให้กดรับทราบแล้ว` })).toBeVisible();
  await expect(prow).toHaveCount(0);
  expect(await sql(`select status, plan_cancel from public.jobs where id = $1`, [job.id])).toEqual([{ status: 'draft', plan_cancel: 'fleet_done' }]);
  await logout(page);

  // ฝั่ง Sale: ป๊อปอัปเด้งให้รับทราบ · กด "ไว้ทีหลัง" แล้วงานยังรออยู่ที่แท็บ 2 (เลือกส่งต่อไม่ได้ · กด "รับทราบ · ยกเลิกงาน" จึงยกเลิกสมบูรณ์)
  await loginAs(page, 'sale_kola');
  await page.goto('/sale?tab=drafts');
  await expect(popup(page)).toBeVisible();
  await expect(popup(page)).toContainText(BOX);
  await expect(popup(page)).toContainText(job.job_no);
  await popup(page).getByRole('button', { name: 'ไว้ทีหลัง' }).click();
  await expect(popup(page)).toHaveCount(0);
  await expect(page.locator('#shown')).toHaveText(/\(\d+\)/);
  await page.getByLabel('ค้นหา Draft').fill(BL);
  await expect(item.locator('.badge', { hasText: 'Fleet ยกเลิกแพลนแล้ว · รอ Sale รับทราบ' })).toBeVisible();
  await expect(page.getByLabel(`เลือก ${job.job_no}`)).toBeDisabled();
  await item.click();
  const editor = page.locator('#editor');
  await expect(editor.locator('.banner.err')).toContainText('ERP KOLA ขอยกเลิกแพลนของงานนี้');
  await expect(editor.getByRole('button', { name: 'ตรวจแล้ว', exact: true })).toBeHidden();
  page.once('dialog', (d) => d.accept());
  await editor.getByRole('button', { name: 'รับทราบ · ยกเลิกงาน' }).click();
  await expect(page.locator('.toast.ok', { hasText: `ยกเลิกแพลน ${job.job_no} แล้ว` })).toBeVisible();
  await expect(item).toHaveCount(0);
  expect(await sql(`select status, plan_cancel, kola_cancelled_round r from public.jobs where id = $1`, [job.id]))
    .toEqual([{ status: 'cancelled', plan_cancel: null, r: rid(2) }]);
});

test('while KOLA waits on Fleet, Sale cannot cancel or pull the job back; Fleet cancels → a popup asks Sale to acknowledge', async ({ page }) => {
  // งานที่ 2 (BL แยก): ขึ้น Transport plan แล้ว แล้ว KOLA ลดแพลน
  const BL2 = `${BL}Q`;
  const BOX2 = `KOLQ${String(Date.now()).slice(-7)}`;
  const kola = await asRole('sale_kola');
  const planner = await asRole('planner');
  ok(await round(3, 'add', [{ ...row, source_ref: `TEST-${tag}-Q`, bl_no: BL2, container_no: BOX2 }], BL2));
  ok(await kola.rpc('kola_round_ack', { p_ids: [rid(3)] }));
  const [j2] = await sql(`select id, job_no from public.jobs where source_ref = $1`, [`TEST-${tag}-Q`]);
  ok(await kola.rpc('job_apply_profile', { p_job: j2.id, p_profile: null }));
  ok(await kola.rpc('job_check', { p_ids: [j2.id] }));
  ok(await round(4, 'remove', [], BL2));
  ok(await kola.rpc('kola_round_ack', { p_ids: [rid(4)] }));
  expect(await sql(`select status, plan_cancel from public.jobs where id = $1`, [j2.id])).toEqual([{ status: 'checked', plan_cancel: 'requested' }]);

  // Sale ยกเลิก / ดึงกลับเองไม่ได้จนกว่า Fleet จะยกเลิกที่ Transport plan (ปุ่มจาง + เหตุผล · ฐานข้อมูลก็กันไว้)
  await loginAs(page, 'sale_kola');
  await page.goto('/sale?tab=request');
  const r3 = page.locator('#jobs tr', { hasText: j2.job_no });
  await expect(r3.getByRole('button', { name: 'ดึงกลับไปแก้' })).toBeDisabled();
  await expect(r3.getByRole('button', { name: 'ดึงกลับไปแก้' })).toHaveAttribute('title', /ต้องให้ Fleet กดยกเลิกที่ Transport plan ก่อน/);
  await page.getByRole('tab', { name: /ใส่ข้อมูลงาน/ }).click();
  await expect(page.locator('#bl-items[data-ready]')).toBeAttached();
  await page.getByLabel('ค้นหาชุดงาน').fill(BOX2);
  await expect(page.locator('.bl-item')).toHaveCount(0);   // ขึ้น Transport plan แล้ว = ไม่อยู่ในแท็บ 1
  expect((await kola.rpc('job_cancel', { p_id: j2.id })).error?.message).toContain('ให้ Fleet กด "ยกเลิกแพลน" ก่อน');

  // Sale เปิดหน้าค้างไว้ · Fleet กดยกเลิกแพลน → ป๊อปอัปเด้งเองโดยไม่ต้องรีเฟรช → กดรับทราบ = งานยกเลิกสมบูรณ์
  const others = await sql(`select count(*)::int n from public.jobs where desk = 'kola' and plan_cancel = 'fleet_done'`);
  test.skip(others[0].n > 0, 'มีงานจริงที่รอ Sale รับทราบอยู่ — ไม่กดรับทราบแทนผู้ใช้');
  await expect(popup(page)).toHaveCount(0);
  ok(await planner.rpc('plan_cancel_fleet', { p_id: j2.id }));
  await expect(popup(page)).toBeVisible({ timeout: 15000 });
  await expect(popup(page)).toContainText(BOX2);
  await expect(popup(page)).toContainText(BL2);
  await popup(page).getByRole('button', { name: 'รับทราบ · ยกเลิกงาน (1)' }).click();
  await expect(page.locator('.toast.ok', { hasText: `รับทราบแล้ว · ยกเลิกงาน 1 ตู้ (${j2.job_no})` })).toBeVisible();
  await expect(popup(page)).toHaveCount(0);
  expect(await sql(`select status, plan_cancel, kola_cancelled_round r from public.jobs where id = $1`, [j2.id]))
    .toEqual([{ status: 'cancelled', plan_cancel: null, r: rid(4) }]);
  await page.reload();
  await expect(page.locator('#jobs-sum, #empty td').first()).toBeAttached();
  await expect(popup(page)).toHaveCount(0);
});
