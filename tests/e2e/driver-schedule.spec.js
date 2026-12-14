import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import { loginAs, cleanup, sql } from './fixtures.js';
import { asRole } from '../db/helpers.js';

// จัดการ พขร. › ตารางงาน พขร. บริษัท (docs/superpowers/specs/2026-12-14-driver-management-design.md)
// Fleet Officer ตั้ง ว่างงาน / ลางาน / ซ่อมรถ ของวันถัดไป → ส่งยืนยันให้ Senior → แพลนวันนั้นเลือกรถบริษัทได้เฉพาะคนพร้อมรับงาน
const tag = randomUUID().slice(0, 6).toUpperCase();
const D = '2099-09-05';
const D1 = '2099-09-06';
const ok = (r) => { if (r.error) throw r.error; return r.data; };
let C;
let job;

test.beforeAll(async () => {
  const rows = await sql(`select id, code, name from public.drivers where code in ('C01','C02','C03','C04') order by code`);
  C = Object.fromEntries(rows.map((r) => [r.code, r]));
  const sale = await asRole('sale');
  job = ok(await sale.rpc('job_create', { p: {
    kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
    effective_date: D, origin: 'LCH', destination: 'MSFZ', container_no: `TSTD${String(Date.now()).slice(-7)}`,
  } }));
  ok(await sale.rpc('job_apply_profile', { p_job: job.id, p_profile: null }));
  ok(await sale.rpc('job_check', { p_ids: [job.id] }));
});
test.afterAll(cleanup);

const line = (page, code) => page.locator(`#ds-rows tr[data-drv="${C[code].id}"]`);
const stateOf = async (code, day = D) =>
  (await sql('select status from public.driver_day_status where driver_id = $1 and day = $2', [C[code].id, day]))[0]?.status;

test('Fleet Officer sets leave and repair, sends, and the plan offers only ready drivers', async ({ page, browser }) => {
  await loginAs(page, 'readiness');
  await expect(page).toHaveURL(/\/fleet-data/); // Fleet Officer เริ่มที่หน้า จัดการ พขร.
  await page.goto(`/fleet-data?date=${D}`);
  await expect(page.getByRole('tab', { name: /^ตารางงาน พขร\. บริษัท/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'ตั้งค่าวันถัดไป' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('วันที่', { exact: true })).toHaveValue(D);
  await expect(line(page, 'C04')).toContainText('ว่างงาน');

  await line(page, 'C01').getByRole('button', { name: 'ลางาน' }).click();
  await expect(line(page, 'C01').getByRole('button', { name: 'ลางาน' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => stateOf('C01')).toBe('ลางาน');
  await line(page, 'C01').getByLabel(/^หมายเหตุ/).fill('ลากิจ');
  await line(page, 'C01').getByLabel(/^หมายเหตุ/).press('Enter');
  await expect.poll(async () => (await sql('select note from public.driver_day_status where driver_id = $1 and day = $2', [C.C01.id, D]))[0]?.note).toBe('ลากิจ');
  await line(page, 'C02').getByRole('button', { name: 'ซ่อมรถ' }).click();
  await expect.poll(() => stateOf('C02')).toBe('ซ่อมรถ');
  await expect(line(page, 'C04').getByLabel(/^หมายเหตุ/)).toHaveCount(0); // ว่างงานไม่มีหมายเหตุ

  await expect(page.locator('#ds-sent')).toContainText('ยังไม่ส่ง');
  await page.getByRole('button', { name: /ส่งยืนยันให้ Senior Fleet/ }).click();
  await expect(page.locator('#ds-sent')).toContainText('ส่งให้ Senior แล้ว');
  await expect(page.getByRole('button', { name: /ส่งยืนยันให้ Senior Fleet/ })).toHaveCount(0);
  await expect(line(page, 'C04')).toContainText('พร้อมรับงาน');
  await expect(line(page, 'C01')).toContainText('ลางาน');

  // ตาราง 14 วัน: แถบลาในช่องของวันนั้น · กดช่องวันอื่น = เปิดวันนั้นด้านบน
  await expect(page.locator(`td[data-drv="${C.C01.id}"][data-day="${D}"] i.lv`)).toBeVisible();
  await expect(page.locator(`td[data-drv="${C.C02.id}"][data-day="${D}"] i.rp`)).toBeVisible();
  await page.locator(`td[data-drv="${C.C02.id}"][data-day="${D1}"]`).click();
  await expect(page.getByLabel('วันที่', { exact: true })).toHaveValue(D1);
  await expect(page).toHaveURL(new RegExp(`date=${D1}`));
  await expect(line(page, 'C02')).toContainText('ว่างงาน'); // ซ่อมรถตั้งเป็นรายวัน
  await expect(page.locator('#ds-sent')).toContainText('ยังไม่ส่ง');

  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const senior = await ctx.newPage();
  await loginAs(senior, 'planner');
  await senior.goto(`/plan?date=${D}`);
  await senior.locator(`tr[data-job="${job.id}"]`).getByRole('combobox', { name: /^คนขับ/ }).click();
  await expect(senior.getByRole('option', { name: new RegExp(C.C04.name) })).toHaveCount(1);
  await expect(senior.getByRole('option', { name: new RegExp(C.C01.name) })).toHaveCount(0);
  await expect(senior.getByRole('option', { name: new RegExp(C.C02.name) })).toHaveCount(0);
  await ctx.close();
});

test('an assigned driver shows มีงาน and is locked; after confirming, the next day shows ต่อเที่ยว', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(line(page, 'C03')).toContainText('พร้อมรับงาน');
  const pl = await asRole('planner');
  ok(await pl.rpc('plan_save', { p_date: D, p_rows: [{ job_id: job.id, driver_id: C.C03.id }] }));
  await expect(line(page, 'C03')).toContainText(`มีงาน · TESTBL${tag}`); // ขึ้นเองทันที (Realtime)
  await expect(line(page, 'C03').getByRole('button', { name: 'ลางาน' })).toHaveCount(0);
  ok(await pl.rpc('plan_confirm', { p_date: D }));
  await page.getByLabel('วันที่', { exact: true }).fill(D1);
  await expect(line(page, 'C03')).toContainText('ไม่ว่าง · ต่อเที่ยวจาก 05/09');
  await expect(line(page, 'C03').getByRole('button', { name: 'ลางาน' })).toHaveCount(0);
});

test('a plan cancelled for ERP KOLA frees the driver again', async ({ page }) => {
  await sql(`update public.jobs set plan_cancel = 'requested' where id = $1`, [job.id]);
  ok(await (await asRole('planner')).rpc('plan_cancel_fleet', { p_id: job.id }));
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(line(page, 'C03')).toContainText('พร้อมรับงาน');
  await page.getByLabel('วันที่', { exact: true }).fill(D1);
  await expect(line(page, 'C03')).toContainText('ว่างงาน');
});

test('Senior Fleet sees the schedule read-only', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(line(page, 'C01')).toContainText('ลางาน');
  await expect(page.locator('#ds-rows').getByRole('button', { name: 'ลางาน' })).toHaveCount(0);
  await expect(page.locator('#ds-rows input')).toHaveCount(0);
  await page.goto(`/fleet-data?date=${D1}`);
  await expect(page.getByRole('button', { name: /ส่งยืนยันให้ Senior Fleet/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ดึงข้อมูลจากชีต' })).toHaveCount(0);
});

test('a past date is read-only for the Fleet Officer too', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto('/fleet-data?date=2020-01-01');
  await expect(line(page, 'C01')).toBeVisible();
  await expect(page.locator('#ds-rows').getByRole('button', { name: 'ลางาน' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /ส่งยืนยันให้ Senior Fleet/ })).toHaveCount(0);
});

// ----- สถานะงานวันนี้: อัปเดตสถานะตู้ + รูปหน้างาน (บังคับ) -----
// รูปทดสอบสร้างในเทสต์ (PNG สี่เหลี่ยมสีเดียว) — หน้าเว็บย่อและแปลงเป็น JPEG ก่อนอัปโหลด
function png(w = 64, h = 48) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x9a)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const photo = { name: 'site.png', mimeType: 'image/png', buffer: png() };

const T = '2099-10-10';
const Y = '2099-10-09';
const tripJobs = {};
test.describe('สถานะงานวันนี้', () => {
  test.beforeAll(async () => {
    const rows = await sql(`select id, code from public.drivers where code in ('C05','C06') order by code`);
    const sale = await asRole('sale');
    const pl = await asRole('planner');
    for (const [k, day, code] of [['T', T, 'C05'], ['Y', Y, 'C06']]) {
      const j = ok(await sale.rpc('job_create', { p: {
        kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${k}${tag}`,
        effective_date: day, origin: 'LCH', destination: 'MSFZ', container_no: `TST${k}${String(Date.now()).slice(-7)}`,
      } }));
      ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
      ok(await sale.rpc('job_check', { p_ids: [j.id] }));
      ok(await pl.rpc('plan_save', { p_date: day, p_rows: [{ job_id: j.id, driver_id: rows.find((r) => r.code === code).id }] }));
      tripJobs[k] = j;
    }
  });

  const jobRow = (page, k) => page.locator(`#ds-jobs tr[data-job="${tripJobs[k].id}"]`);

  test('Fleet Officer updates a container with a site photo; Senior Fleet sees the status and the photo', async ({ page, browser }) => {
    await loginAs(page, 'readiness');
    await page.goto(`/fleet-data?view=today&date=${T}`);
    await expect(page.getByRole('button', { name: 'สถานะงานวันนี้' })).toHaveAttribute('aria-pressed', 'true');
    await expect(jobRow(page, 'T')).toContainText(tripJobs.T.container_no);
    await expect(jobRow(page, 'T')).toContainText('ยังไม่มีสถานะ');
    await expect(jobRow(page, 'Y')).toBeVisible(); // ตู้เมื่อวานที่ยังไม่คืนตู้

    await jobRow(page, 'T').getByRole('button', { name: 'อัปเดตสถานะ' }).click();
    const dlg = page.getByRole('dialog', { name: /^อัปเดตสถานะตู้/ });
    await expect(dlg).toBeVisible();
    const save = dlg.getByRole('button', { name: 'บันทึก' });
    await dlg.getByRole('button', { name: 'รับตู้สินค้าแล้ว' }).click();
    await expect(dlg.getByRole('button', { name: 'รับตู้สินค้าแล้ว' })).toHaveAttribute('aria-pressed', 'true');
    await expect(save).toBeDisabled(); // ต้องแนบรูปก่อน
    await dlg.getByLabel('รูปหน้างาน').setInputFiles(photo);
    await expect(dlg.locator('.ds-photo img')).toBeVisible();
    await dlg.getByLabel('หมายเหตุ').fill('ถึงลานตู้');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.locator('.toast.ok', { hasText: 'บันทึกสถานะ' })).toBeVisible();
    await expect(dlg).toBeHidden();
    await expect(jobRow(page, 'T')).toContainText('รับตู้สินค้าแล้ว');
    const [log] = await sql('select status, note, photo_path from public.job_status_logs where job_id = $1', [tripJobs.T.id]);
    expect(log).toMatchObject({ status: 'รับตู้สินค้าแล้ว', note: 'ถึงลานตู้' });
    expect(log.photo_path).toMatch(new RegExp(`^${tripJobs.T.id}/.+\\.jpg$`));
    const [obj] = await sql(`select metadata->>'mimetype' mime from storage.objects where bucket_id = 'site-photos' and name = $1`, [log.photo_path]);
    expect(obj.mime).toBe('image/jpeg');

    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
    const senior = await ctx.newPage();
    await loginAs(senior, 'planner');
    await senior.goto(`/fleet-data?view=today&date=${T}`);
    await expect(jobRow(senior, 'T')).toContainText('รับตู้สินค้าแล้ว');
    await expect(senior.getByRole('button', { name: 'อัปเดตสถานะ' })).toHaveCount(0);
    await jobRow(senior, 'T').getByRole('button', { name: /^รูป/ }).click();
    const view = senior.getByRole('dialog', { name: /^รูปหน้างาน/ });
    await expect(view.locator('img')).toHaveAttribute('src', /^https:\/\/.+site-photos/);
    await expect(view).toContainText('ถึงลานตู้');
    await ctx.close();
  });

  test("yesterday's container stays on the list until it is returned", async ({ page }) => {
    await loginAs(page, 'readiness');
    await page.goto(`/fleet-data?view=today&date=${T}`);
    await jobRow(page, 'Y').getByRole('button', { name: 'อัปเดตสถานะ' }).click();
    const dlg = page.getByRole('dialog', { name: /^อัปเดตสถานะตู้/ });
    await dlg.getByRole('button', { name: 'คืนตู้เปล่าแล้ว' }).click();
    await dlg.getByLabel('รูปหน้างาน').setInputFiles(photo);
    await dlg.getByRole('button', { name: 'บันทึก' }).click();
    await expect(page.locator('.toast.ok', { hasText: 'บันทึกสถานะ' })).toBeVisible();
    await expect(jobRow(page, 'Y')).toHaveCount(0);
    await expect(jobRow(page, 'T')).toBeVisible();
    // ประวัติของตู้วันนี้อยู่ในหน้าต่างอัปเดต
    await jobRow(page, 'T').getByRole('button', { name: 'อัปเดตสถานะ' }).click();
    await expect(page.getByRole('dialog', { name: /^อัปเดตสถานะตู้/ }).locator('.ds-hist li')).toHaveCount(1);
  });
});

test('switching views while the schedule is still loading keeps the view you picked', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(page.locator('#ds-rows tr').first()).toBeVisible();
  // เปลี่ยนวันแล้วข้อมูลมุมมองตั้งค่าโหลดช้า → กดไปมุมมองสถานะงานวันนี้ก่อนโหลดเสร็จ
  let slowed = 0;
  await page.route('**/rest/v1/driver_rosters*', async (route) => { slowed++; await new Promise((r) => setTimeout(r, 2500)); await route.continue(); });
  await page.getByLabel('วันที่', { exact: true }).fill(D1);
  await expect.poll(() => slowed).toBe(1);
  await page.getByRole('button', { name: 'สถานะงานวันนี้' }).click();
  await expect(page.locator('#ds-jobs')).toBeVisible();
  await page.waitForTimeout(3500);
  await expect(page.locator('#ds-jobs')).toBeVisible();
  await expect(page.locator('#ds-rows')).toHaveCount(0);
});
