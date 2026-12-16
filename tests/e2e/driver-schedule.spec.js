import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import { loginAs, cleanup, sql, sendRoster } from './fixtures.js';
import { asRole } from '../db/helpers.js';

// จัดการ พขร. › ตารางงาน พขร. บริษัท (docs/superpowers/specs/2026-12-14-driver-management-design.md)
// ตารางสถานะ 10 วัน: กดช่อง → ตั้ง ว่างงาน / ลางาน / ซ่อมรถ ที่แถบด้านขวา → "ยืนยันสถานะ" ใต้คอลัมน์วันนั้น ส่งให้ Senior
// ยืนยันแล้วคนว่างเป็นพร้อมรับงาน (แพลนเลือกได้เฉพาะคนนี้) · ยังไม่ยืนยันขึ้นรอยืนยัน · Senior บันทึกแพลนวัน D แล้ว D+1 ไม่ว่างทันที

const tag = randomUUID().slice(0, 6).toUpperCase();
const D = '2099-09-07';   // จันทร์
const D1 = '2099-09-08';  // อังคาร (วันอาทิตย์เป็นวันหยุด จึงไม่ใช้)
const ok = (r) => { if (r.error) throw r.error; return r.data; };
let C;
let job;
let job1;   // ตู้ของวัน D1: ใช้เปิดรายชื่อคนขับในแพลนวัน D1
// ตู้ทดสอบ 1 ตู้ของวันนั้น (ผ่านเช็กแล้ว เข้า Transport plan)
const make = async (day, k) => {
  const sale = await asRole('sale');
  const j = ok(await sale.rpc('job_create', { p: {
    kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${k}${tag}`,
    effective_date: day, origin: 'LCH', destination: 'MSFZ', container_no: `TSD${k}${String(Date.now()).slice(-7)}`,
  } }));
  ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
  ok(await sale.rpc('job_check', { p_ids: [j.id] }));
  return j;
};

test.beforeAll(async () => {
  const rows = await sql(`select id, code, name from public.drivers where code in ('C01','C02','C03','C04','C05','C06','C07') order by code`);
  C = Object.fromEntries(rows.map((r) => [r.code, r]));
  job = await make(D, 'A');
  job1 = await make(D1, 'B');
});
test.afterAll(cleanup);

const cell = (page, code, day = D) => page.locator(`td[data-drv="${C[code].id}"][data-day="${day}"] button`);
const side = (page) => page.locator('#ds-pop');   // pop-up ตั้งสถานะข้างช่องที่กด
// คำขอจริงของ พขร. คนเดียวกันอาจค้างอยู่ใน pop-up แดง: เลือกเฉพาะรายการของวันทดสอบ (ปี 2099)
// pop-up บังช่องข้าง ๆ: ปิดก่อน (Esc) แล้วค่อยกดช่องใหม่ — เหมือนผู้ใช้
async function openCell(page, code, day = D) {
  if (await side(page).isVisible()) await page.keyboard.press('Escape');
  await expect(side(page)).toBeHidden();
  await cell(page, code, day).click();
  await expect(side(page)).toContainText(C[code].code);
}
const rowOf = async (code, day = D) =>
  (await sql('select status, note from public.driver_day_status where driver_id = $1 and day = $2', [C[code].id, day]))[0];

async function setStatus(page, code, status, { day = D, to, note } = {}) {
  await openCell(page, code, day);
  await side(page).getByRole('button', { name: status, exact: true }).click();
  if (to) await side(page).getByLabel(/^ถึงวันที่/).fill(to);
  if (note) await side(page).getByLabel('หมายเหตุ').fill(note);
  await side(page).getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.locator('.toast.ok', { hasText: `${C[code].code} ${status}` }).last()).toBeVisible();
}

test('Fleet Officer sets statuses in the grid, confirms a day, and the plan offers only ready drivers', async ({ page, browser }) => {
  await loginAs(page, 'readiness');
  await expect(page).toHaveURL(/\/fleet-data/); // Fleet Officer เริ่มที่หน้า จัดการ พขร.
  await page.goto(`/fleet-data?date=${D}`);
  await expect(page.getByRole('tab', { name: /^ตารางงาน พขร\. บริษัท/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'ตารางสถานะ' })).toHaveAttribute('aria-pressed', 'true');
  await expect(cell(page, 'C04')).toHaveText('รอยืนยัน'); // ว่างอัตโนมัติ ยังไม่ยืนยัน
  await expect(page.locator('#ds-rows')).toHaveCount(0); // ไม่มีตารางตั้งค่าด้านบนแล้ว

  // ลางาน 2 วันต่อกัน พร้อมหมายเหตุ
  await setStatus(page, 'C01', 'ลางาน', { to: D1, note: 'ลากิจ' });
  expect(await rowOf('C01')).toEqual({ status: 'ลางาน', note: 'ลากิจ' });
  expect(await rowOf('C01', D1)).toEqual({ status: 'ลางาน', note: 'ลากิจ' });
  await expect(cell(page, 'C01')).toHaveText('ลางาน');
  await expect(cell(page, 'C01', D1)).toHaveText('ลางาน');

  await setStatus(page, 'C02', 'ซ่อมรถ');
  expect((await rowOf('C02')).status).toBe('ซ่อมรถ');
  await expect(cell(page, 'C02', D1)).toHaveText('รอยืนยัน'); // ซ่อมรถตั้งเป็นรายวัน

  await openCell(page, 'C05');
  await expect(side(page).getByRole('button', { name: 'รอยืนยัน', exact: true })).toHaveAttribute('aria-pressed', 'true'); // ว่างอัตโนมัติ
  await expect(side(page).getByLabel('หมายเหตุ')).toBeHidden(); // มีหมายเหตุเฉพาะ ลางาน / ซ่อมรถ
  await setStatus(page, 'C05', 'ว่างงาน');
  expect(await rowOf('C05')).toEqual({ status: 'ว่างงาน', note: null });
  await expect(cell(page, 'C05')).toHaveText('ว่างงาน');
  // ตั้ง "รอยืนยัน" = ยังไม่พร้อม แม้ยืนยันวันนั้นแล้ว
  await setStatus(page, 'C06', 'รอยืนยัน');
  expect(await rowOf('C06')).toEqual({ status: 'รอยืนยัน', note: null });
  await page.keyboard.press('Escape');

  // ยืนยันสถานะใต้คอลัมน์ D → คนว่างเป็นพร้อมรับงาน · คอลัมน์ D1 ยังไม่ยืนยัน
  await page.locator(`[data-send="${D}"]`).click();
  await expect(page.locator(`td[data-sent="${D}"]`)).toContainText('ส่งแล้ว');
  await expect(page.locator(`[data-send="${D}"]`)).toHaveCount(0);
  await expect(cell(page, 'C04')).toHaveText('พร้อมรับงาน');
  await expect(cell(page, 'C05')).toHaveText('พร้อมรับงาน');
  await expect(cell(page, 'C01')).toHaveText('ลางาน');
  await expect(cell(page, 'C06')).toHaveText('รอยืนยัน');
  await expect(cell(page, 'C04', D1)).toHaveText('รอยืนยัน');
  await expect(page.locator(`[data-send="${D1}"]`)).toBeVisible();

  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const senior = await ctx.newPage();
  await loginAs(senior, 'planner');
  await senior.goto(`/plan?date=${D}`);
  await senior.locator(`tr[data-job="${job.id}"]`).getByRole('combobox', { name: /^คนขับ/ }).click();
  await expect(senior.getByRole('option', { name: new RegExp(C.C04.name) })).toHaveCount(1);
  await expect(senior.getByRole('option', { name: new RegExp(C.C05.name) })).toHaveCount(1);
  await expect(senior.getByRole('option', { name: new RegExp(C.C01.name) })).toHaveCount(0);
  await expect(senior.getByRole('option', { name: new RegExp(C.C02.name) })).toHaveCount(0);
  await expect(senior.getByRole('option', { name: new RegExp(C.C06.name) })).toHaveCount(0);
  await ctx.close();
});

test('once Senior saves a driver into the plan, that day shows มีงาน and the next day ไม่ว่าง at once', async ({ page, browser }) => {
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(cell(page, 'C03')).toHaveText('พร้อมรับงาน');
  const pl = await asRole('planner');
  ok(await pl.rpc('plan_save', { p_date: D, p_rows: [{ job_id: job.id, driver_id: C.C03.id }] })); // บันทึกเท่านั้น ยังไม่ยืนยันแพลน
  await expect(cell(page, 'C03')).toHaveText('มีงาน'); // ขึ้นเองทันที (Realtime)
  await expect(cell(page, 'C03', D1)).toHaveText('ไม่ว่าง');
  await openCell(page, 'C03');   // มีงาน: ขอแก้ได้เฉพาะ ลางาน / ซ่อมรถ ส่งให้ Senior อนุมัติ
  await expect(side(page).getByRole('button', { name: 'ลางาน', exact: true })).toBeVisible();
  await expect(side(page).getByRole('button', { name: 'ซ่อมรถ', exact: true })).toBeVisible();
  await expect(side(page).getByRole('button', { name: 'อื่นๆ', exact: true })).toBeVisible();
  await expect(side(page).getByRole('button', { name: 'ว่างงาน', exact: true })).toHaveCount(0);
  await expect(side(page).getByRole('button', { name: 'รอยืนยัน', exact: true })).toHaveCount(0);
  await expect(side(page).getByRole('button', { name: 'ขอแก้ไข' })).toBeDisabled();
  await openCell(page, 'C03', D1);
  await expect(side(page)).toContainText('ต่อเที่ยวจากวันรับตู้ 07/09');
  await expect(side(page).getByRole('button', { name: 'ลางาน' })).toHaveCount(0);

  // แพลนวัน D1 (ยืนยันสถานะแล้ว) ไม่มี C03 ให้เลือก
  await sendRoster(D1);
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const senior = await ctx.newPage();
  await loginAs(senior, 'planner');
  await senior.goto(`/plan?date=${D1}`);
  await senior.locator(`tr[data-job="${job1.id}"]`).getByRole('combobox', { name: /^คนขับ/ }).click();
  await expect(senior.getByRole('option', { name: new RegExp(C.C04.name) })).toHaveCount(1);
  await expect(senior.getByRole('option', { name: new RegExp(C.C03.name) })).toHaveCount(0);
  await ctx.close();
});

test('a confirmed day is locked: the officer asks for a change, Senior approves in the red notice, and the status changes', async ({ page, browser }) => {
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await openCell(page, 'C04');
  await expect(side(page).getByRole('button', { name: 'บันทึก' })).toHaveCount(0);
  await expect(side(page).getByLabel(/^ถึงวันที่/)).toHaveCount(0); // ขอแก้ไขทีละวัน
  const ask = side(page).getByRole('button', { name: 'ขอแก้ไข' });
  await expect(ask).toBeDisabled(); // ยังเลือกสถานะเดิม
  await side(page).getByRole('button', { name: 'ลางาน', exact: true }).click();
  await side(page).getByLabel('หมายเหตุ').fill('ลาป่วย');
  await ask.click();
  await expect(page.locator('.toast.ok', { hasText: 'ส่งคำขอแก้ไขแล้ว' })).toBeVisible();
  await expect(side(page).locator('#pop-req')).toContainText('พร้อมรับงาน → ลางาน');
  await expect(page.locator(`td.req[data-drv="${C.C04.id}"][data-day="${D}"]`)).toBeVisible(); // จุดแดงในช่อง
  await expect(cell(page, 'C04')).toHaveText('พร้อมรับงาน'); // ยังไม่เปลี่ยนจนกว่าจะอนุมัติ
  expect((await rowOf('C04'))).toBeUndefined();

  // Senior: ปุ่มแดงที่หัวหน้า + pop-up หัวแดงเด้งเอง บอกรายการ / เดิม → ใหม่
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const senior = await ctx.newPage();
  await loginAs(senior, 'planner');
  const notice = senior.getByRole('dialog', { name: /^คำขอแก้สถานะ พขร\./ });
  await expect(notice).toBeVisible();
  const item = notice.locator('li', { hasText: C.C04.name }).filter({ hasText: '/2099' });
  await expect(item).toContainText('พร้อมรับงาน → ลางาน');
  await expect(item).toContainText('ลาป่วย');
  await expect(item).toContainText('วันที่รับตู้ 07/09/2099');
  await expect(item.locator('.dr-job')).toHaveText('ยังไม่มีตู้ในแพลนวันนั้น');
  await expect(senior.locator('#dr-bell')).toBeVisible();
  await item.getByRole('button', { name: 'อนุมัติ', exact: true }).click();
  await expect(senior.locator('.toast.ok', { hasText: 'อนุมัติแล้ว' })).toBeVisible();
  await expect(item).toHaveCount(0);
  await ctx.close();

  expect(await rowOf('C04')).toEqual({ status: 'ลางาน', note: 'ลาป่วย' });
  await expect(cell(page, 'C04')).toHaveText('ลางาน'); // Officer เห็นเองทันที (Realtime)
  await expect(page.locator(`td.req[data-drv="${C.C04.id}"]`)).toHaveCount(0);
  await expect(side(page).locator('#pop-last')).toContainText('อนุมัติแล้ว');
});

test('the officer can cancel a change request, and Fleet Manager can reject one', async ({ page, browser }) => {
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await openCell(page, 'C07');
  await side(page).getByRole('button', { name: 'ซ่อมรถ', exact: true }).click();
  await side(page).getByRole('button', { name: 'ขอแก้ไข' }).click();
  await expect(side(page).locator('#pop-req')).toContainText('พร้อมรับงาน → ซ่อมรถ');
  await side(page).getByRole('button', { name: 'ยกเลิกคำขอ' }).click();
  await expect(side(page).locator('#pop-req')).toHaveCount(0);
  await expect(side(page).locator('#pop-last')).toContainText('ยกเลิกคำขอแล้ว');

  await side(page).getByRole('button', { name: 'รอยืนยัน', exact: true }).click();
  await side(page).getByRole('button', { name: 'ขอแก้ไข' }).click();
  await expect(side(page).locator('#pop-req')).toContainText('พร้อมรับงาน → รอยืนยัน');
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const mgr = await ctx.newPage();
  await loginAs(mgr, 'manager');
  const notice = mgr.getByRole('dialog', { name: /^คำขอแก้สถานะ พขร\./ });
  await notice.locator('li', { hasText: C.C07.name }).filter({ hasText: '/2099' }).getByRole('button', { name: 'ไม่อนุมัติ' }).click();
  await expect(mgr.locator('.toast.ok', { hasText: 'ไม่อนุมัติแล้ว' })).toBeVisible();
  await ctx.close();
  await expect(side(page).locator('#pop-last')).toContainText('ไม่อนุมัติ');
  await expect(cell(page, 'C07')).toHaveText('พร้อมรับงาน');
  expect(await rowOf('C07')).toBeUndefined();
});

test('a plan cancelled for ERP KOLA frees the driver again', async ({ page }) => {
  await sql(`update public.jobs set plan_cancel = 'requested' where id = $1`, [job.id]);
  ok(await (await asRole('planner')).rpc('plan_cancel_fleet', { p_id: job.id }));
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(cell(page, 'C03')).toHaveText('พร้อมรับงาน');
  await expect(cell(page, 'C03', D1)).toHaveText('พร้อมรับงาน');
});

test('a driver with a container in a confirmed plan: the officer asks for ซ่อมรถ, Senior approves, the driver leaves the container and the plan returns to draft', async ({ page, browser }) => {
  const D2 = '2099-09-09';   // พุธ
  const j = await make(D2, 'C');
  const pl = await asRole('planner');
  ok(await pl.rpc('plan_save', { p_date: D2, p_rows: [{ job_id: j.id, driver_id: C.C06.id }] }));
  ok(await pl.rpc('plan_confirm', { p_date: D2 }));
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D2}`);
  await expect(cell(page, 'C06', D2)).toHaveText('มีงาน');
  await openCell(page, 'C06', D2);
  await expect(side(page)).toContainText('เอาคนขับออกจากตู้');
  await expect(side(page).getByLabel(/^ถึงวันที่/)).toHaveCount(0); // ขอทีละวัน
  await side(page).getByRole('button', { name: 'ซ่อมรถ', exact: true }).click();
  await side(page).getByLabel('หมายเหตุ').fill('ยางแตก');
  await side(page).getByRole('button', { name: 'ขอแก้ไข' }).click();
  await expect(page.locator('.toast.ok', { hasText: 'ส่งคำขอแก้ไขแล้ว' })).toBeVisible();
  await expect(side(page).locator('#pop-req')).toContainText('มีงาน → ซ่อมรถ');
  expect((await sql('select driver_id from public.jobs where id = $1', [j.id]))[0].driver_id).toBe(C.C06.id);

  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const senior = await ctx.newPage();
  await loginAs(senior, 'planner');
  const item = senior.getByRole('dialog', { name: /^คำขอแก้สถานะ พขร\./ }).locator('li', { hasText: C.C06.name }).filter({ hasText: '/2099' });
  await expect(item).toContainText('มีงาน → ซ่อมรถ');
  await expect(item).toContainText('อนุมัติแล้วคนขับจะถูกเอาออกจากตู้');
  await expect(item).toContainText('วันที่รับตู้ 09/09/2099');
  await expect(item.locator('.dr-job')).toHaveText(`TEST ลูกค้า ${tag} · Import Cons · ตู้ ${j.container_no}`);
  await item.getByRole('button', { name: 'อนุมัติ', exact: true }).click();
  await expect(senior.locator('.toast.ok', { hasText: 'เอาคนขับออกจากตู้แล้ว' })).toBeVisible();
  await ctx.close();

  expect((await sql('select driver_id from public.jobs where id = $1', [j.id]))[0].driver_id).toBeNull();
  expect((await sql('select status from public.plan_days where plan_date = $1', [D2]))[0].status).toBe('draft');
  expect(await rowOf('C06', D2)).toEqual({ status: 'ซ่อมรถ', note: 'ยางแตก' });
  await expect(cell(page, 'C06', D2)).toHaveText('ซ่อมรถ');
});

test('อื่นๆ needs a note: without one nothing is saved; with one the cell shows อื่นๆ and the note', async ({ page }) => {
  const D3 = '2099-09-11';   // ศุกร์ (10/09 ถูกตั้งว่างงานอัตโนมัติจากการยืนยันแพลน 09/09)
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D3}`);
  await openCell(page, 'C07', D3);
  await side(page).getByRole('button', { name: 'อื่นๆ', exact: true }).click();
  await expect(side(page).getByLabel(/^หมายเหตุ/)).toHaveAttribute('placeholder', 'จำเป็น · ระบุเหตุผล');
  await side(page).getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.locator('.toast.err', { hasText: 'สถานะ อื่นๆ ต้องใส่หมายเหตุ' })).toBeVisible();
  await expect(side(page).getByLabel(/^หมายเหตุ/)).toBeFocused();
  expect(await rowOf('C07', D3)).toBeUndefined();
  await side(page).getByLabel(/^หมายเหตุ/).fill('ไปอบรมขับขี่');
  await side(page).getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.locator('.toast.ok', { hasText: 'C07 อื่นๆ' })).toBeVisible();
  expect(await rowOf('C07', D3)).toEqual({ status: 'อื่นๆ', note: 'ไปอบรมขับขี่' });
  await expect(cell(page, 'C07', D3)).toHaveText('อื่นๆ');
  await openCell(page, 'C07', D3);
  await expect(side(page)).toContainText('ไปอบรมขับขี่');
});

test('Senior Fleet sees the schedule read-only', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(cell(page, 'C01')).toHaveText('ลางาน');
  await openCell(page, 'C01');
  await expect(side(page)).toContainText('ดูอย่างเดียว');
  await expect(side(page).getByRole('button', { name: 'ลางาน' })).toHaveCount(0);
  await expect(side(page).locator('input')).toHaveCount(0);
  await expect(page.locator('[data-send]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ดึงข้อมูลจากชีต' })).toHaveCount(0);
});

test('a past date is read-only for the Fleet Officer too', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto('/fleet-data?date=2020-01-01');
  await openCell(page, 'C01', '2020-01-01');
  await expect(side(page)).toContainText('วันที่ผ่านมาแล้ว');
  await expect(side(page).getByRole('button', { name: 'ลางาน' })).toHaveCount(0);
  await expect(page.locator('[data-send]')).toHaveCount(0);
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
    await expect(jobRow(page, 'Y')).toHaveCount(0);
    const driverFilter = page.getByLabel('กรองคนขับ');
    await expect(driverFilter.locator('option', { hasText: /^C06/ })).toHaveCount(0);
    const driverId = await jobRow(page, 'T').getAttribute('data-trip-driver');
    await driverFilter.selectOption(driverId);
    await expect(jobRow(page, 'T')).toBeVisible();

    await jobRow(page, 'T').getByRole('button', { name: 'อัปเดตสถานะ' }).click();
    const dlg = page.getByRole('dialog', { name: /^อัปเดตสถานะตู้/ });
    await expect(dlg).toBeVisible();
    const save = dlg.getByRole('button', { name: 'บันทึก' });
    await expect(dlg.locator('[data-pick]')).toHaveText(['1.1 รับตู้สินค้าแล้ว', '1.2 รับตู้เปล่า']);
    await dlg.getByRole('button', { name: 'รับตู้สินค้าแล้ว' }).click();
    await expect(dlg.getByRole('button', { name: 'รับตู้สินค้าแล้ว' })).toHaveAttribute('aria-pressed', 'true');
    await expect(save).toBeDisabled(); // ต้องแนบรูปก่อน
    await dlg.getByLabel('รูปหน้างาน').setInputFiles([photo, { ...photo, name: 'site-2.png' }]);
    await expect(dlg.locator('.ds-photo img')).toHaveCount(2);
    await dlg.getByLabel('หมายเหตุ').fill('ถึงลานตู้');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.locator('.toast.ok', { hasText: 'บันทึกสถานะ' })).toBeVisible();
    await expect(dlg).toBeHidden();
    await expect(jobRow(page, 'T')).toContainText('รับตู้สินค้าแล้ว');
    const [log] = await sql('select status, note, photo_path, photo_paths from public.job_status_logs where job_id = $1', [tripJobs.T.id]);
    expect(log).toMatchObject({ status: 'รับตู้สินค้าแล้ว', note: 'ถึงลานตู้' });
    expect(log.photo_paths).toHaveLength(2);
    expect(log.photo_path).toMatch(new RegExp(`^${tripJobs.T.id}/.+\\.jpg$`));
    const [obj] = await sql(`select metadata->>'mimetype' mime from storage.objects where bucket_id = 'site-photos' and name = $1`, [log.photo_path]);
    expect(obj.mime).toBe('image/jpeg');

    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
    const senior = await ctx.newPage();
    await loginAs(senior, 'planner');
    await senior.goto(`/fleet-data?view=today&date=${T}`);
    await expect(jobRow(senior, 'T')).toContainText('รับตู้สินค้าแล้ว');
    await expect(senior.getByRole('button', { name: 'อัปเดตสถานะ' })).toHaveCount(0);
    await expect(jobRow(senior, 'T').locator('img')).toHaveCount(0);
    await jobRow(senior, 'T').getByRole('button', { name: 'ดูรูป' }).click();
    const history = senior.getByRole('dialog', { name: /^ประวัติสถานะตู้/ });
    await expect(history.locator('img:visible')).toHaveCount(2);
    await expect(history).toContainText('ถึงลานตู้');
    await expect(history.getByRole('button', { name: 'แก้รูป' })).toHaveCount(0);
    await ctx.close();

    await jobRow(page, 'T').getByRole('button', { name: 'ดูรูป' }).click();
    const officerHistory = page.getByRole('dialog', { name: /^ประวัติสถานะตู้/ });
    await officerHistory.getByRole('button', { name: 'แก้รูป' }).click();
    const editor = page.getByRole('dialog', { name: /^แก้รูปหน้างาน/ });
    await expect(editor.locator('.ds-photo img')).toHaveCount(2);
    await editor.getByRole('button', { name: 'เอารูปที่ 1 ออก' }).click();
    await editor.getByRole('button', { name: 'บันทึก' }).click();
    await expect(officerHistory.locator('img:visible')).toHaveCount(1);
    const [edited] = await sql('select status, photo_paths from public.job_status_logs where job_id = $1', [tripJobs.T.id]);
    expect(edited).toEqual({ status: log.status, photo_paths: [log.photo_paths[1]] });
  });

  test('switching the pickup date shows only its containers and drivers', async ({ page }) => {
    await loginAs(page, 'readiness');
    await page.goto(`/fleet-data?view=today&date=${T}`);
    await expect(jobRow(page, 'T')).toBeVisible();
    await expect(jobRow(page, 'Y')).toHaveCount(0);
    await page.locator('#ds-date').fill(Y);
    await expect(jobRow(page, 'Y')).toBeVisible();
    await expect(jobRow(page, 'T')).toHaveCount(0);
    await expect(page.getByLabel('กรองคนขับ').locator('option', { hasText: /^C05/ })).toHaveCount(0);
    const dlg = page.getByRole('dialog', { name: /^อัปเดตสถานะตู้/ });
    for (const status of ['รับตู้สินค้าแล้ว', 'ลงสินค้าเรียบร้อย', 'คืนตู้เปล่าแล้ว']) {
      await jobRow(page, 'Y').getByRole('button', { name: 'อัปเดตสถานะ' }).click();
      if (status === 'รับตู้สินค้าแล้ว') await expect(dlg.locator('[data-pick]')).toHaveCount(2);
      else await expect(dlg.locator('[data-pick]')).toHaveText([new RegExp(status)]);
      await dlg.getByRole('button', { name: status }).click();
      await dlg.getByLabel('รูปหน้างาน').setInputFiles(photo);
      await dlg.getByRole('button', { name: 'บันทึก' }).click();
      await expect(dlg).toBeHidden();
      if (status !== 'คืนตู้เปล่าแล้ว') await expect(jobRow(page, 'Y')).toContainText(status);
    }
    await expect(jobRow(page, 'Y')).toContainText('คืนตู้เปล่าแล้ว');
    await jobRow(page, 'Y').getByRole('button', { name: 'ดูรูป' }).click();
    await expect(page.getByRole('dialog', { name: /^ประวัติสถานะตู้/ }).locator('.ds-history-step h3')).toHaveText([
      '1. รับตู้', '2. ลงหรือบรรจุสินค้า', '3. คืนตู้',
    ]);
    const history = page.getByRole('dialog', { name: /^ประวัติสถานะตู้/ });
    await expect(history.getByRole('button', { name: 'ย้อนสถานะ', exact: true })).toHaveCount(1);
    page.once('dialog', (confirm) => confirm.accept());
    await history.getByRole('button', { name: 'ย้อนสถานะ', exact: true }).click();
    const returnStep = history.locator('.ds-history-step').nth(2);
    await expect(returnStep.getByText('ย้อนสถานะแล้ว')).toBeVisible();
    await expect(returnStep.locator('img:visible')).toHaveCount(1);
    await history.getByRole('button', { name: 'ปิดหน้าต่าง' }).click();
    await expect(jobRow(page, 'Y')).toContainText('ลงสินค้าเรียบร้อย');
    await jobRow(page, 'Y').getByRole('button', { name: 'อัปเดตสถานะ' }).click();
    await expect(dlg.locator('[data-pick]')).toHaveText(['3.1 คืนตู้เปล่าแล้ว']);
  });
});

test('Sunday is a holiday: a solid วันหยุด cell, nothing to set and no confirm button', async ({ page }) => {
  const SUN = '2099-09-13';
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(cell(page, 'C04', SUN)).toHaveText('วันหยุด');
  await expect(page.locator(`[data-send="${SUN}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-send="${D}"], td[data-sent="${D}"]`)).toHaveCount(1);
  await openCell(page, 'C04', SUN);
  await expect(side(page)).toContainText('วันอาทิตย์เป็นวันหยุด');
  await expect(side(page).getByRole('button', { name: 'ลางาน' })).toHaveCount(0);
});

test('switching views while the schedule is still loading keeps the view you picked', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${D}`);
  await expect(page.locator('#g-rows tr').first()).toBeVisible();
  // เลื่อนช่วงวันแล้วข้อมูลตารางสถานะโหลดช้า → กดไปมุมมองสถานะงานวันนี้ก่อนโหลดเสร็จ
  let slowed = 0;
  await page.route('**/rest/v1/driver_rosters*', async (route) => { slowed++; await new Promise((r) => setTimeout(r, 2500)); await route.continue(); });
  await page.getByRole('button', { name: 'ถัดไป 7 วัน' }).click();
  await expect(page).toHaveURL(/date=2099-09-14/);
  await expect.poll(() => slowed).toBe(1);
  await page.getByRole('button', { name: 'สถานะงานวันนี้' }).click();
  await expect(page.locator('#ds-jobs')).toBeVisible();
  await page.waitForTimeout(3500);
  await expect(page.locator('#ds-jobs')).toBeVisible();
  await expect(page.locator('#g-rows')).toHaveCount(0);
});
