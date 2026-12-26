import { fmtMoney } from '../../public/js/lib/money.js';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAs, cleanup, sql, sendRoster } from './fixtures.js';
import { asRole } from '../db/helpers.js';
import { todayBkk, nextWorkDay } from '../../public/js/lib/dates.js';

const tag = randomUUID().slice(0, 6).toUpperCase();
const DAY = '2099-06-10';
const NEXT = '2099-06-11';
const ok = (r) => { if (r.error) throw r.error; return r.data; };
const jobs = [];
let c01;
let base;

test.beforeAll(async () => {
  const sale = await asRole('sale');
  for (let i = 1; i <= 2; i++) {
    const j = ok(await sale.rpc('job_create', { p: {
      kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
      effective_date: DAY, origin: 'LCH', destination: 'MSFZ', container_no: `TSTU${String(Date.now()).slice(-6)}${i}`,
    } }));
    ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
    ok(await sale.rpc('job_check', { p_ids: [j.id] }));
    jobs.push(j);
  }
  ok(await sale.rpc('request_invoice', { p_job_ids: jobs.map((j) => j.id), p_child_ids: [], p_credit_days: 30 }));
  [c01] = await sql(`select id, name from public.drivers where code = 'C01'`);
  [{ n: base }] = await sql(`select count(*)::int n from public.drivers where kind = 'company' and employment = 'employed' and active`);
  await sendRoster(DAY);
  await sendRoster(NEXT);
});
test.afterAll(cleanup);

test('assigning C01 removes it from other rows; confirming takes it off this day and the next', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  await expect(page.locator(`[data-chip="${DAY}"]`)).toContainText(`รถว่าง ${base} คัน`);
  await expect(page.locator(`[data-bl="TESTBL${tag}"]`)).toContainText('2 ตู้');

  const row = (i) => page.locator(`tr[data-job="${jobs[i].id}"]`);
  await row(0).getByRole('combobox', { name: /^คนขับ/ }).click();
  await page.getByRole('option', { name: new RegExp(c01.name) }).click();
  await expect(row(0).getByRole('combobox', { name: /^คนขับ/ })).toHaveValue(new RegExp(c01.name));
  await row(1).getByRole('combobox', { name: /^คนขับ/ }).click();
  await expect(page.getByRole('option')).not.toHaveCount(0);
  await expect(page.getByRole('option', { name: new RegExp(c01.name) })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'บันทึกร่าง' }).click();
  await expect(page.locator('.toast.ok', { hasText: 'บันทึกร่าง' })).toBeVisible();
  const [j] = await sql(`select driver_id from public.jobs where id = $1`, [jobs[0].id]);
  expect(j.driver_id).toBe(c01.id);

  await page.getByRole('button', { name: 'ยืนยันส่งงาน' }).click();
  await expect(page.locator('#plan-status')).toContainText('ยืนยันแล้ว');
  await expect(row(0).getByRole('combobox', { name: /^คนขับ/ })).toBeDisabled();
  await expect(page.locator(`[data-chip="${DAY}"]`)).toContainText(`รถว่าง ${base - 1} คัน`);
  await expect(page.locator(`[data-chip="${NEXT}"]`)).toContainText(`รถว่าง ${base - 1} คัน`);

  await page.getByRole('button', { name: 'แก้ไข', exact: true }).click();
  await expect(page.locator('#plan-status')).toContainText('ร่าง');
  await expect(row(0).getByRole('combobox', { name: /^คนขับ/ })).toBeEnabled();
});

// ----- รายชื่อคนขับแบบชัดเจน · คัดลอกข้อความ -----
const plates = (r) => [[r.h_plate, r.h_prov], [r.t_plate, r.t_prov]].map((p) => p.filter(Boolean).map((s) => s.trim()).join(' ')).filter(Boolean).join(' - ');
const DRIVER_SQL = `select d.id, d.name, d.phone, d.plate_text, h.plate h_plate, h.province h_prov, t.plate t_plate, t.province t_prov
  from public.drivers d left join public.heads h on h.id = d.head_id left join public.trailers t on t.head_id = h.id`;
const lines = (...rows) => rows.join('\n');

test('the driver list shows who is a company truck or a partner, with head - trailer plates, phone and free status', async ({ page }) => {
  const [c] = await sql(`${DRIVER_SQL} where d.code = 'C01'`);
  const [p] = await sql(`${DRIVER_SQL} where d.kind = 'partner' and d.active and d.plate_text is not null and d.phone is not null order by d.code limit 1`);
  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  // C01 จับคู่กับตู้แรกอยู่ (จากการทดสอบก่อนหน้า) จึงอยู่ในรายการของตู้แรกเท่านั้น
  await page.locator(`tr[data-job="${jobs[0].id}"]`).getByRole('combobox', { name: /^คนขับ/ }).click();

  const company = page.locator(`#dd [data-driver="${c.id}"]`);
  await expect(company.locator('.o-name b')).toHaveText(c.name.trim());
  await expect(company.locator('.badge')).toHaveText('รถบริษัทฯ');
  await expect(company.locator('.o-plate')).toHaveText(plates(c));
  await expect(company.locator('.o-tel')).toHaveText(`${c.phone.trim()} · ว่าง`);

  await page.keyboard.press('Escape');
  await page.locator(`tr[data-job="${jobs[1].id}"]`).getByRole('combobox', { name: /^คนขับ/ }).click();
  const partner = page.locator(`#dd [data-driver="${p.id}"]`);
  await expect(partner.locator('.badge')).toHaveText('รถร่วม');
  await expect(partner.locator('.o-plate')).toHaveText(p.plate_text.trim());
  await expect(partner.locator('.o-tel')).toHaveText(p.phone.trim());

  // เลือกแล้ว ช่องคนขับของแถวบอกประเภทรถ ทะเบียน และเบอร์โทรด้วย
  await partner.click();
  const picked = page.locator(`tr[data-job="${jobs[1].id}"] .picked`);
  await expect(picked.locator('.badge')).toHaveText('รถร่วม');
  await expect(picked.locator('.picked-contact')).toContainText(p.plate_text.trim(), { useInnerText: false });
  await expect(picked).toContainText(p.phone.trim());
});

test('after the plan is saved, the BL copies as one SHIPME message and each container as a message for its driver', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const [c] = await sql(`${DRIVER_SQL} where d.code = 'C01'`);
  const [p] = await sql(`${DRIVER_SQL} where d.kind = 'partner' and d.active and d.plate_text is not null and d.phone is not null order by d.code limit 1`);
  await sql(`update public.jobs set pod = '2853 (SiamCSP)' where id = any($1)`, [jobs.map((j) => j.id)]);
  const planner = await asRole('planner');
  ok(await planner.rpc('plan_save', { p_date: DAY, p_rows: [
    { job_id: jobs[0].id, driver_id: c.id, plan_service_type: 'Import Cons' },
    { job_id: jobs[1].id, driver_id: p.id, plan_service_type: 'Import Cons' },
  ] }));
  const boxes = await sql(`select id, container_no from public.jobs where id = any($1) order by job_no`, [jobs.map((j) => j.id)]);
  const head = ['ชุด 2 ตู้', `BL : TESTBL${tag}`, 'PORT : 2853 SIAM COMMERCIAL', 'ปลายทาง : แม่สอดฟรีโซน'];
  const block = (box, d, plate) => [`เลขตู้ : ${box}`, `ชื่อ พขร : ${d.name.trim()}`, `ทะเบียน : ${plate}`, `โทรศัพท์ : ${d.phone.trim()}`];
  // Windows เก็บตัวขึ้นบรรทัดใน clipboard เป็น CRLF
  const clip = async () => (await page.evaluate(() => navigator.clipboard.readText())).split(String.fromCharCode(13)).join('');

  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  const group = page.locator(`[data-bl="TESTBL${tag}"]`);
  await group.getByRole('button', { name: 'คัดลอกส่ง SHIPME' }).click();
  await expect(page.locator('.toast.ok', { hasText: 'คัดลอกข้อความส่ง SHIPME แล้ว' })).toBeVisible();
  expect(await clip()).toBe(lines(...head, '',
    '1.', ...block(boxes[0].container_no, c, plates(c)), '',
    '2.', ...block(boxes[1].container_no, p, p.plate_text.trim())));

  const row = (i) => page.locator(`tr[data-job="${jobs[i].id}"]`);
  await row(1).getByRole('button', { name: /^คัดลอกข้อความให้ พขร\./ }).click();
  await expect(page.locator('.toast.ok', { hasText: `คัดลอกข้อความของ ${p.name.trim()} แล้ว` })).toBeVisible();
  const driverMessage = await clip();
  expect(driverMessage).toContain(lines('วันที่รับงาน 10/06/2099', `BL : TESTBL${tag}`, `เลขตู้ : ${boxes[1].container_no}`));
  expect(driverMessage).toContain('ต้นทางปล่อยตู้ : 2853 SIAM COMMERCIAL');
  expect(driverMessage).toContain(lines(`ชื่อพขร. : ${p.name.trim()}`, `ทะเบียน : ${p.plate_text.trim()}`, `โทรศัพท์ : ${p.phone.trim()}`));

  // แก้คนขับแล้วยังไม่บันทึก = คัดลอกไม่ได้จนกว่าจะบันทึก
  await row(0).getByRole('button', { name: /^ล้างคนขับ/ }).click();
  await expect(group.getByRole('button', { name: 'คัดลอกส่ง SHIPME' })).toBeDisabled();
  await expect(row(1).getByRole('button', { name: /^คัดลอกข้อความให้ พขร\./ })).toBeEnabled();
  await expect(row(0).getByRole('button', { name: /^คัดลอกข้อความให้ พขร\./ })).toHaveCount(0);
});

// Shipper อยู่ในแถว BL หน้า PIC (ไม่มีคอลัมน์แล้ว) · Service Type แสดงอย่างเดียว เปลี่ยนไม่ได้ (ผู้ใช้กำหนด 14 ธ.ค. 69)
test('the BL row shows the Shipper KOLA sent before PIC; Service Type is shown, not changeable', async ({ page }) => {
  await sql(`update public.jobs set source_data = jsonb_build_object('shipper', $2::text) where id = $1`, [jobs[0].id, ` TEST SHIPPER ${tag} `]);
  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  const heads = page.locator('thead th');
  await expect(heads.nth(2)).toHaveText('Service Type');
  await expect(heads.filter({ hasText: 'Shipper' })).toHaveCount(0);
  // ไม่มีคอลัมน์ ชิปปิ้ง (ผู้ใช้ขอเอาออก 14 ธ.ค. 69)
  await expect(heads).toHaveText(['ลำดับ', 'Job No. / Container No.', 'Service Type', 'Description', 'ETA', 'วันที่รับตู้', 'น้ำหนักตามเอกสาร (KG)', 'น้ำหนักจริง (KG)', 'สายเรือ', 'ต้นทาง', 'เลขท่าเรือ', 'ปลายทาง', 'คนขับ',
    'ค่าขนส่ง (บาท)', 'หัก ณ ที่จ่าย (%)', 'ยอดสุทธิ (บาท)', 'บัญชีรับเงิน']);
  await expect(page.locator(`[data-bl="TESTBL${tag}"] .group-label`)).toHaveText(`TESTBL${tag} · TEST ลูกค้า ${tag} · TEST SHIPPER ${tag} · PIC – · 2 ตู้`);
  await expect(page.locator(`tr[data-job="${jobs[0].id}"] > td`).nth(2)).toHaveText('Import Cons');
  // ลำดับงานนับต่อกันทั้งวัน · จำนวนตู้รวมบนตาราง (ผู้ใช้ขอ 14 ธ.ค. 69)
  const all = page.locator('#rows tr[data-job]');
  const n = await all.count();
  await expect(all.locator('td.seq')).toHaveText(Array.from({ length: n }, (_, i) => String(i + 1)));
  const bls = await page.locator('#rows tr.grp').count();
  await expect(page.locator('#sum')).toHaveText(`รวม ${n} ตู้ · ${bls} BL`);
  await expect(page.locator('[data-svc], tr[data-job] select:not([data-rate]):not([data-add-extra])')).toHaveCount(0);
  await expect(page.locator(`[data-bl="TESTBL${tag}"] > td`).first()).toHaveAttribute('colspan', String(await heads.count()));
});

// ----- 3 ตำแหน่ง: Senior Fleet จัดแพลน + แก้น้ำหนักจริง (14 ธ.ค. 69) · Fleet Officer กรอกน้ำหนักจริง · Fleet Manager ทำได้ทั้งสองอย่าง -----
const weightBox = (scope, i) => scope.locator(`tr[data-job="${jobs[i].id}"]`).getByRole('textbox', { name: /^น้ำหนักจริง/ });
const kgOf = async (i) => (await sql('select kg::float8 kg from public.job_weights where job_id = $1', [jobs[i].id]))[0]?.kg;
const asUser = async (browser, role) => {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const p = await ctx.newPage();
  await loginAs(p, role);
  await p.goto(`/plan?date=${DAY}`);
  return p;
};

test('Fleet Officer types the actual weight and cannot change drivers; Senior Fleet sees it and can correct it', async ({ page, browser }) => {
  await loginAs(page, 'readiness');
  await page.goto(`/plan?date=${DAY}`);
  const row = (i) => page.locator(`tr[data-job="${jobs[i].id}"]`);
  await expect(row(0).getByRole('combobox', { name: /^คนขับ/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'บันทึกร่าง' })).toHaveCount(0);
  await weightBox(page, 0).fill('12,345.5');
  await weightBox(page, 0).press('Enter');
  await expect(page.locator('.toast.ok', { hasText: 'บันทึกน้ำหนักจริงแล้ว' })).toBeVisible();
  await expect(weightBox(page, 1)).toBeFocused(); // Enter ไปช่องของตู้ถัดไป
  expect(await kgOf(0)).toBe(12345.5);
  await expect(weightBox(page, 0)).toHaveValue('12,345.5');

  const senior = await asUser(browser, 'planner');
  await expect(weightBox(senior, 0)).toHaveValue('12,345.5');
  await expect(weightBox(senior, 0)).toHaveAttribute('title', /^กรอกโดย /);
  await weightBox(senior, 0).fill('12,300');
  await weightBox(senior, 0).press('Enter');
  await expect(senior.locator('.toast.ok', { hasText: 'บันทึกน้ำหนักจริงแล้ว' })).toBeVisible();
  expect(await kgOf(0)).toBe(12300);
  await expect(weightBox(page, 0)).toHaveValue('12,300'); // ขึ้นจอ Officer ทันที
  await senior.context().close();
});

test("Fleet Officer's weight shows up live on Senior's screen without losing an unsaved driver choice", async ({ browser }) => {
  const senior = await asUser(browser, 'planner');
  const officer = await asUser(browser, 'readiness');
  const pick = senior.locator(`tr[data-job="${jobs[1].id}"]`).getByRole('combobox', { name: /^คนขับ/ });
  await pick.click();
  await senior.locator('#dd').getByRole('option').first().click();
  const chosen = await pick.inputValue();
  expect(chosen).not.toBe('');

  await weightBox(officer, 1).fill('8000');
  await weightBox(officer, 1).press('Enter');
  await expect(officer.locator('.toast.ok', { hasText: 'บันทึกน้ำหนักจริงแล้ว' })).toBeVisible();
  await expect(weightBox(senior, 1)).toHaveValue('8,000');
  await expect(pick).toHaveValue(chosen);
  await expect(senior.locator('#notice')).toHaveText('');
  await senior.context().close();
  await officer.context().close();
});

test('a plan saved by Senior Fleet does not wipe what Fleet Officer is typing', async ({ browser }) => {
  const officer = await asUser(browser, 'readiness');
  await weightBox(officer, 0).fill('777');
  const planner = await asRole('planner');
  ok(await planner.rpc('plan_save', { p_date: DAY, p_rows: [{ job_id: jobs[0].id, driver_id: c01.id, plan_service_type: 'Import Cons' }] }));
  await officer.waitForTimeout(1500); // realtime ของ jobs มาถึงแล้ว
  await expect(weightBox(officer, 0)).toHaveValue('777');
  await expect(weightBox(officer, 0)).toBeFocused();
  await weightBox(officer, 0).press('Enter');
  await expect(officer.locator('.toast.ok', { hasText: 'บันทึกน้ำหนักจริงแล้ว' })).toBeVisible();
  expect(await kgOf(0)).toBe(777);
  await officer.context().close();
});

test('a bad weight is refused and the box goes back to the saved value', async ({ page }) => {
  ok(await (await asRole('readiness')).rpc('plan_set_weight', { p_job: jobs[1].id, p_kg: 4321 }));
  await loginAs(page, 'readiness');
  await page.goto(`/plan?date=${DAY}`);
  for (const bad of ['0', 'abc', '100000']) {
    await weightBox(page, 1).fill(bad);
    await weightBox(page, 1).press('Enter');
    await expect(page.locator('.toast.err', { hasText: 'น้ำหนักจริงต้องมากกว่า 0 และไม่เกิน 99,999 กก.' }).first()).toBeVisible();
    await expect(weightBox(page, 1)).toHaveValue('4,321');
  }
  expect(await kgOf(1)).toBe(4321);
});

test('Fleet Manager starts on the plan and can both pick drivers and type the weight', async ({ page }) => {
  await loginAs(page, 'manager');
  await expect(page).toHaveURL(/\/plan/);
  await page.goto(`/plan?date=${DAY}`);
  await expect(page.locator(`tr[data-job="${jobs[0].id}"]`).getByRole('combobox', { name: /^คนขับ/ })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'บันทึกร่าง' })).toBeVisible();
  await weightBox(page, 0).fill('9,999');
  await weightBox(page, 0).press('Enter');
  await expect(page.locator('.toast.ok', { hasText: 'บันทึกน้ำหนักจริงแล้ว' })).toBeVisible();
  expect(await kgOf(0)).toBe(9999);
});

// ----- รถบริษัทในแพลน = พร้อมรับงานที่ Fleet Officer ส่งยืนยัน (หน้า จัดการ พขร.) -----
test('before the officer sends, the plan has no company drivers and says so', async ({ page }) => {
  const WAIT = '2099-06-20';
  const sale = await asRole('sale');
  const j = ok(await sale.rpc('job_create', { p: {
    kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBLW${tag}`,
    effective_date: WAIT, origin: 'LCH', destination: 'MSFZ', container_no: `TSTW${String(Date.now()).slice(-7)}`,
  } }));
  ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
  ok(await sale.rpc('job_check', { p_ids: [j.id] }));
  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${WAIT}`);
  await expect(page.getByRole('button', { name: 'เช็คพขร. รถบริษัท' })).toHaveCount(0);
  await expect(page.locator(`[data-chip="${WAIT}"]`)).toContainText('รอ Officer');
  await page.locator(`tr[data-job="${j.id}"]`).getByRole('combobox', { name: /^คนขับ/ }).click();
  await expect(page.locator('#dd')).toContainText('รอ Fleet Officer ส่งรายชื่อพร้อมรับงาน');
  await expect(page.getByRole('option', { name: new RegExp(c01.name) })).toHaveCount(0);
  await expect(page.getByRole('option')).not.toHaveCount(0); // รถร่วมยังเลือกได้
});

test('leave approved for a confirmed day removes the driver from the list right away', async ({ page }) => {
  const [c03] = await sql(`select id, name from public.drivers where code = 'C03'`);
  const [c04] = await sql(`select id, name from public.drivers where code = 'C04'`);
  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  const pick = page.locator(`tr[data-job="${jobs[1].id}"]`).getByRole('combobox', { name: /^คนขับ/ });
  await expect(page.locator(`[data-chip="${DAY}"]`)).toContainText(`รถว่าง ${base} คัน`); // แพลนวันนี้เป็นร่าง: คนที่จัดไว้ยังนับเป็นว่าง
  await pick.click();
  await expect(page.locator('#dd')).toContainText('รถบริษัทพร้อมรับงาน');
  await expect(page.getByRole('option', { name: new RegExp(c03.name) })).toHaveCount(1);
  await page.keyboard.press('Escape');
  // วันที่ยืนยันแล้ว: Officer ขอแก้ไข → Senior / Manager อนุมัติ แล้วสถานะเปลี่ยน
  const q = ok(await (await asRole('readiness')).rpc('driver_day_request', { p_driver: c03.id, p_day: DAY, p_status: 'ลางาน', p_note: null }));
  ok(await (await asRole('manager')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: true }));
  await expect(page.locator(`[data-chip="${DAY}"]`)).toContainText(`รถว่าง ${base - 1} คัน`); // ขึ้นเองทันที (Realtime)
  await pick.click();
  await expect(page.getByRole('option', { name: new RegExp(c03.name) })).toHaveCount(0);
  await expect(page.getByRole('option', { name: new RegExp(c04.name) })).toHaveCount(1);
});

// น้ำหนักตามเอกสาร: ERP KOLA ส่งน้ำหนักรวม BL มาทุกตู้ → แพลนแสดงค่าเฉลี่ยต่อตู้ · ตารางกว้างเต็มหน้าจอ (ผู้ใช้กำหนด 14 ธ.ค. 69)
test('document weight of a KOLA BL is averaged per container; the plan fills the browser width', async ({ page }) => {
  const ids = jobs.map((j) => j.id);
  await sql(`update public.jobs set source = 'KOLA', cargo_weight_kg = 10001 where id = any($1)`, [ids]);
  try {
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAs(page, 'planner');
    await page.goto(`/plan?date=${DAY}`);
    const cell = page.locator(`tr[data-job="${jobs[0].id}"] td`).nth(6);   // ลำดับ · Job · Service Type · Description · ETA · วันที่รับตู้ · น้ำหนักตามเอกสาร
    await expect(cell).toHaveText('5,000.5'); // ไม่มีข้อความบอกวิธีคำนวณ (ผู้ใช้ขอเอาออก 14 ธ.ค. 69)
    const w = await page.locator('main.page').evaluate((m) => m.getBoundingClientRect().width);
    expect(w).toBeGreaterThan(2000);
  } finally {
    await sql(`update public.jobs set source = null, cargo_weight_kg = null where id = any($1)`, [ids]);
  }
});

// เปิดหน้าแพลนโดยไม่ระบุวัน → วันทำงานถัดไป (พรุ่งนี้ · ตรงวันอาทิตย์ข้ามไปวันจันทร์) (ผู้ใช้กำหนด 14 ธ.ค. 69)
test('the plan opens on the next working day', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto('/plan');
  await expect(page.locator('#date')).toHaveValue(nextWorkDay(todayBkk()));
});

const PAYEE_SQL = `${DRIVER_SQL} join public.partner_payees pp on pp.driver_id = d.id
  where d.kind = 'partner' and d.active and d.plate_text is not null and pp.bank is not null and pp.account_no is not null order by d.code limit 1`;
async function planWith(company, partner) {
  await sql('delete from public.job_costs where job_id = any($1)', [jobs.map((j) => j.id)]);
  await sql(`update public.plan_days set status = 'draft' where plan_date = $1`, [DAY]);
  ok(await (await asRole('planner')).rpc('plan_save', { p_date: DAY, p_rows: [
    { job_id: jobs[0].id, driver_id: company.id }, { job_id: jobs[1].id, driver_id: partner.id },
  ] }));
}

test('Senior copies separate company and partner disbursements with one freight amount per container', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const [c] = await sql(`${DRIVER_SQL} where d.code = 'C01'`);
  const [p] = await sql(PAYEE_SQL.replace('select d.id,', 'select pp.bank, pp.account_no, pp.account_name, pp.tax_name, d.id,'));
  await planWith(c, p);
  const [box0, box1] = await sql('select job_no, container_no from public.jobs where id = any($1) order by job_no', [jobs.map((j) => j.id)]);
  const clip = async () => (await page.evaluate(() => navigator.clipboard.readText())).split(String.fromCharCode(13)).join('');

  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}&tab=payments`);
  await expect(page).toHaveURL(new RegExp(`/plan\\?date=${DAY}$`));
  await expect(page.getByRole('tablist', { name: 'มุมมอง Transport plan' })).toHaveCount(0);
  const row = (i) => page.locator(`tr[data-job="${jobs[i].id}"]`);
  await expect(page.getByRole('columnheader', { name: 'Description' })).toBeVisible();
  await expect(row(0)).toContainText('Used car');

  const shortcut = page.getByRole('button', { name: 'กรอกค่าขนส่ง' });
  await shortcut.click();
  for (const heading of ['Service Type', 'Description', 'ETA', 'น้ำหนักตามเอกสาร (KG)', 'สายเรือ', 'เลขท่าเรือ']) {
    await expect(page.getByRole('columnheader', { name: heading, exact: true })).toHaveCount(0);
  }
  await page.getByText('เลือกคอลัมน์', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Description', exact: true }).check();
  await expect(page.getByRole('columnheader', { name: 'Description' })).toBeVisible();
  await expect(row(0).locator('[data-rate] option:checked')).toHaveText('ไม่มี');
  await expect(row(0).locator('[data-account]')).toHaveCount(0);
  await expect(row(1).locator('[data-account]')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const tableWrap = page.locator('.tbl-wrap');
  expect(await tableWrap.evaluate((el) => el.scrollWidth)).toBeGreaterThan(390);
  expect(await tableWrap.evaluate((el) => el.clientWidth)).toBeLessThanOrEqual(390);
  const payee = row(1).locator('[data-payee-cell]');
  const taxName = payee.locator('.acct-tax-name');
  if (p.tax_name?.trim()) await expect(taxName).toHaveText(`ผู้เสียภาษี ${p.tax_name.trim()}`);
  else await expect(taxName).toHaveCount(0);
  expect((await payee.boundingBox()).width).toBeGreaterThanOrEqual(240);
  expect(await payee.locator('.acct-number').evaluate((el) => el.getClientRects().length)).toBe(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  const companyFare = row(0).getByLabel(`เงินทดรองจ่าย ${box0.job_no}`);
  const [setting] = await sql('select amount::float8 from public.company_freight_settings');
  await expect(companyFare).toHaveValue(fmtMoney(setting.amount));
  await companyFare.fill('5600.50');
  await companyFare.blur();
  await expect(companyFare).toHaveValue('5,600.50');
  await page.getByRole('button', { name: 'คัดลอกตั้งเบิกรถบริษัท' }).click();
  await expect(page.locator('.toast.ok', { hasText: 'คัดลอกตั้งเบิกรถบริษัทแล้ว' })).toBeVisible();
  const companyMessage = await clip();
  expect(companyMessage).toContain(box0.container_no);
  expect(companyMessage).toContain('เงินทดรองจ่าย : 5,600.50 บาท');
  expect(companyMessage).not.toContain(box1.container_no);

  // รถร่วม
  await expect(page.getByRole('button', { name: 'คัดลอกตั้งเบิกรถร่วม' })).toBeEnabled();
  await page.getByRole('button', { name: 'คัดลอกตั้งเบิกรถร่วม' }).click();
  await expect(page.locator('.toast.err', { hasText: 'ยังไม่มีตู้รถร่วมที่ใส่ค่าขนส่ง' })).toBeVisible();
  const freight = row(1).getByLabel(`ค่าขนส่ง ${box1.job_no}`);
  await freight.fill('22500');
  await freight.press('Enter');
  await expect(page.locator('.toast.ok', { hasText: `บันทึกค่าขนส่งแล้ว · ${box1.container_no}` })).toBeVisible();
  await expect(freight).toHaveValue('22,500.00');
  const rate = row(1).locator('[data-rate]');
  await expect(rate).toHaveValue('1');
  await rate.selectOption('3');
  await expect(row(1).locator('[data-net]')).toHaveText('21,825.00');
  await page.reload();
  await expect(rate).toHaveValue('3');
  expect((await sql('select freight::float8 f, extra from public.job_costs where job_id = $1', [jobs[1].id]))[0]).toEqual({ f: 22500, extra: null });

  await page.getByRole('button', { name: 'คัดลอกตั้งเบิกรถร่วม' }).click();
  await expect(page.locator('.toast.ok', { hasText: 'คัดลอกข้อความตั้งเบิกแล้ว · 1 ตู้' })).toBeVisible();
  expect(await clip()).toBe(lines('เบิกชำระค่าบริการลากตู้ วันที่ 10/06/2642', 'ดังนี้', '1.',
    `BL : TESTBL${tag}`, `เลขตู้ : ${box1.container_no}`, `ชื่อพขร : ${p.name.trim()}`, `ทะเบียน : ${p.plate_text.trim()}`,
    `บัญชีธนาคาร : ${p.bank.trim()}`, `เลขบัญชี : ${p.account_no.trim()}`, `ชื่อบัญชี : ${(p.account_name || '').trim() || '-'}`, 'ยอดโอน : 21,825 บาท'));

  // แก้คนขับแล้วยังไม่บันทึก = คัดลอกไม่ได้จนกว่าจะบันทึก
  await row(0).getByRole('button', { name: /^ล้างคนขับ/ }).click();
  await expect(page.getByRole('button', { name: 'คัดลอกตั้งเบิกรถร่วม' })).toBeDisabled();
});

test('Senior adds น้ำหนักเกิน and ค่าค้างคืน under the partner fare: kept apart, added up for claim 1; × removes one', async ({ page, browser }) => {
  const [c] = await sql(`${DRIVER_SQL} where d.code = 'C01'`);
  const [p] = await sql(PAYEE_SQL);
  await planWith(c, p);
  await sql('delete from public.job_costs where job_id = $1', [jobs[1].id]);
  await sql('delete from public.plan_payment_terms where job_id = $1', [jobs[1].id]); // เทสต์ก่อนหน้าเลือกหัก 3% ไว้ที่ตู้นี้
  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  const row = page.locator(`tr[data-job="${jobs[1].id}"]`);
  const add = row.locator('[data-add-extra]');
  const saved = async () => (await sql('select freight::float8 f, overweight::float8 w, overnight::float8 n, extra::float8 x from public.job_costs where job_id = $1', [jobs[1].id]))[0];
  await expect(page.locator(`tr[data-job="${jobs[0].id}"] [data-add-extra]`)).toHaveCount(0); // รถบริษัทไม่มี
  await expect(add.locator('option')).toHaveText(['+ เพิ่มเติม', 'น้ำหนักเกิน', 'ค่าค้างคืน']);
  const freight = row.getByLabel(/^ค่าขนส่ง TR/);
  await freight.fill('22500');
  await add.selectOption('overnight');
  const overnight = row.getByLabel(/^ค่าค้างคืน/);
  await expect(overnight).toBeFocused();
  await expect(freight).toHaveValue(/^22,?500/);
  await expect.poll(async () => (await saved())?.f).toBe(22500);
  await overnight.fill('500');
  await overnight.press('Enter');
  await expect(row.locator('[data-cost-total]')).toHaveText('23,000');
  await expect(row.locator('[data-net]')).toHaveText('22,770.00');
  await add.selectOption('overweight');
  await row.getByLabel(/^น้ำหนักเกิน/).fill('1000');
  await row.getByLabel(/^น้ำหนักเกิน/).press('Enter');
  await expect(row.locator('[data-cost-total]')).toHaveText('24,000');
  await expect(add).toHaveCount(0);
  expect(await saved()).toEqual({ f: 22500, w: 1000, n: 500, x: 1500 });
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/plan-extras.png' });

  // แก้ค่าขนส่งหลักไม่ล้างรายการเพิ่มเติม · ลบค่าขนส่งหลักทั้งที่ยังมีเพิ่มเติมไม่ได้
  await freight.fill('20000');
  await freight.press('Enter');
  await expect(row.locator('[data-cost-total]')).toHaveText('21,500');
  await freight.fill('');
  await freight.blur();
  await expect(page.locator('.toast.err', { hasText: 'ลบค่าขนส่งเพิ่มเติมของตู้นี้ก่อน' })).toBeVisible();
  await expect(freight).toHaveValue('20,000.00');

  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const officer = await ctx.newPage();
  await loginAs(officer, 'readiness');
  await officer.goto(`/plan?date=${DAY}`);
  const seen = officer.locator(`tr[data-job="${jobs[1].id}"] [data-cost-cell]`);
  await expect(seen).toContainText('ค่าค้างคืน');
  await expect(seen.locator('[data-cost-total]')).toHaveText('21,500');
  await expect(seen.locator('input, select, button')).toHaveCount(0);

  await row.getByRole('button', { name: /^ลบน้ำหนักเกิน/ }).click();
  await expect(row.locator('[data-cost-total]')).toHaveText('20,500');
  await expect(seen.locator('[data-cost-total]')).toHaveText('20,500'); // จอคนอื่นขึ้นสด
  expect(await saved()).toEqual({ f: 20000, w: null, n: 500, x: 500 });
  await ctx.close();
});

test('a bad amount is refused and the box goes back; Fleet Officer sees the amounts but cannot change them', async ({ page, browser }) => {
  const [c] = await sql(`${DRIVER_SQL} where d.code = 'C01'`);
  const [p] = await sql(PAYEE_SQL);
  await planWith(c, p);
  ok(await (await asRole('planner')).rpc('plan_set_cost', { p_job: jobs[1].id, p_field: 'freight', p_amount: 18000 }));
  const [box1] = await sql('select job_no from public.jobs where id = $1', [jobs[1].id]);

  await loginAs(page, 'planner');
  await page.goto(`/plan?date=${DAY}`);
  const freight = page.locator(`tr[data-job="${jobs[1].id}"]`).getByLabel(`ค่าขนส่ง ${box1.job_no}`);
  await freight.fill('-5');
  await freight.blur();
  await expect(page.locator('.toast.err', { hasText: 'จำนวนเงินต้องเป็นตัวเลขไม่ติดลบ' })).toBeVisible();
  await expect(freight).toHaveValue('18,000.00');

  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const officer = await ctx.newPage();
  await loginAs(officer, 'readiness');
  await officer.goto(`/plan?date=${DAY}`);
  const row = officer.locator(`tr[data-job="${jobs[1].id}"]`);
  await expect(row.locator('[data-cost-text="freight"]')).toHaveText('18,000');
  await expect(row.getByLabel(/^ค่าขนส่ง/)).toHaveCount(0);
  await expect(officer.getByRole('button', { name: 'คัดลอกตั้งเบิกรถร่วม' })).toHaveCount(0);
  await ctx.close();
});

test('each row links to its terminal site to check the actual weight, copying the container number', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await context.route(/lcit\.com|hutchisonports/, (r) => r.fulfill({ body: 'terminal' })); // ไม่ออกเว็บท่าเรือจริงตอนทดสอบ
  await sql(`update public.jobs set pod = 'B5' where id = $1`, [jobs[0].id]);
  await sql(`update public.jobs set pod = 'C1C2' where id = $1`, [jobs[1].id]);
  const boxes = await sql(`select id, container_no from public.jobs where id = any($1) order by job_no`, [jobs.map((j) => j.id)]);
  await loginAs(page, 'readiness');
  await page.goto(`/plan?date=${DAY}`);

  const lcit = page.locator(`tr[data-job="${jobs[0].id}"]`).getByRole('link', { name: /เช็คน้ำหนักจริง .* LCIT/ });
  await expect(lcit).toHaveAttribute('href', `https://www.lcit.com/searchContainer?cntr_no=${boxes[0].container_no}`);
  const hpt = page.locator(`tr[data-job="${jobs[1].id}"]`).getByRole('link', { name: /Hutchison/ });
  const [tab] = await Promise.all([context.waitForEvent('page'), hpt.click()]);
  await expect(page.locator('.toast.ok', { hasText: `คัดลอกเลขตู้ ${boxes[1].container_no} แล้ว (วางในช่องค้นหา)` })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(boxes[1].container_no);
  expect(tab.url()).toContain('hutchisonports.co.th');
  // เปิดเป็นหน้าต่าง popup · กดแถวอื่น = หน้าต่างเดิมเปลี่ยนไปเว็บท่าใหม่ ไม่เพิ่มหน้าต่าง
  expect(await tab.evaluate(() => window.name)).toBe('ttn-weight-check');
  await page.locator(`tr[data-job="${jobs[0].id}"]`).getByRole('link', { name: /LCIT/ }).click();
  await expect(tab).toHaveURL(/lcit\.com/);
  expect(context.pages()).toHaveLength(2);
});
