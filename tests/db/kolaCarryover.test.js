import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { sql, cleanup } from './helpers.js';

// ตู้ตกค้างจากหน้ากลางของ ERP KOLA (2026122401_carry_keeps_driver.sql)
// op 'move' ที่มี carry = ลากไม่ทัน ย้ายทั้ง BL ไปวันใหม่ แม้แพลนวันเดิมยืนยันแล้ว · ทุกแถวของการทดสอบขึ้นต้น TEST-
const KEY = randomUUID();
const tag = randomUUID().slice(0, 8).toUpperCase();
const BL = `TESTBL${tag}`;
const DAY1 = '2099-11-23', DAY2 = '2099-11-24', DAY3 = '2099-11-25';
const ref = (n) => `TEST-${tag}-${n}`;
const row = (n, day, over = {}) => ({
  source_ref: ref(n), source_job_no: `KJ-${n}`, plan_date: day, customer: 'kola shipping', bl_no: BL,
  container_no: `TEST${tag}${n}`, weight_doc_kg: '12,500', port: 'B1', destination: 'msfz', shipping: 'NAMKANG', shipline: 'ONE',
  eta: '2099-11-15', pic: 'TEST PIC', ...over,
});
const carry = (count, from, over = {}) => ({ count, first: DAY1, from, reason: 'รถไม่พอ', ...over });
const move = (rows, to, extra = {}) => ({ action: 'move', bl: BL, source: 'MAESOT FREEZONE', transportDate: to, fromDate: DAY1, fields: {}, customer: 'TEST', boxes: rows.length, test: false, rows, ...extra });

let n = 0;
async function round(ops) {
  const id = `TEST-${tag}-R${++n}`;
  await sql('select public.kola_receive_round($1, $2)', [KEY, JSON.stringify({ id, sent_at: `2099-11-01T00:00:${String(n).padStart(2, '0')}Z`, sent_by: 'TEST NAM', ops })]);
  const [{ r }] = await sql('select public.kola_round_ack_by_key($1, $2, $3) as r', [KEY, [id], 'TEST NAM']);
  return r.done[0].summary;
}
const job = async (k) => (await sql(`select id, status, driver_id, kola_carry, to_char(effective_date, 'YYYY-MM-DD') d from public.jobs where source_ref = $1`, [ref(k)]))[0];
const setDay = (day, status) => sql(`insert into public.plan_days (plan_date, status) values ($1, $2) on conflict (plan_date) do update set status = excluded.status`, [day, status]);
const dayStatus = async (day) => (await sql('select status from public.plan_days where plan_date = $1', [day]))[0]?.status;

describe('kola carry-over', () => {
  let driver, driver2;
  beforeAll(async () => {
    await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [createHash('sha256').update(KEY).digest('hex')]);
    await sql(`insert into public.lookups (kind, code, label) values ('place', 'MSFZ', 'แม่สอดฟรีโซน') on conflict (kind, label) do nothing`);
    [{ id: driver }] = await sql(`insert into public.drivers (code, name, kind) values ($1, $1, 'company') returning id`, [`TEST ${tag}`]);
    [{ id: driver2 }] = await sql(`insert into public.drivers (code, name, kind) values ($1, $1, 'company') returning id`, [`TEST2 ${tag}`]);
    await round([{ ...move([row(1, DAY1), row(2, DAY1), row(3, DAY1)], DAY1), action: 'add', fromDate: '' }]);
    await sql(`update public.jobs set status = 'checked' where source_ref like $1`, [`TEST-${tag}-%`]);
    await sql(`update public.jobs set driver_id = $1 where source_ref = $2`, [driver, ref(1)]);
    await setDay(DAY1, 'confirmed');
  });
  afterAll(async () => {
    await sql(`delete from public.company_advance_lines where job_id in (select id from public.jobs where source_ref like $1)`, [`TEST-${tag}-%`]);
    await sql('delete from public.jobs where source_ref like $1', [`TEST-${tag}-%`]);
    await sql('delete from public.driver_day_status where driver_id = any($1)', [[driver, driver2]]);
    await sql('delete from public.drivers where id = any($1)', [[driver, driver2]]);
    await cleanup();
  });

  it('an ordinary move still keeps the date of a confirmed day', async () => {
    expect(await round([move([row(1, DAY2), row(2, DAY2), row(3, DAY2)], DAY2)])).toMatch(/^ไม่เปลี่ยนวัน 3 /);
    expect(await job(1)).toMatchObject({ d: DAY1, driver_id: driver, kola_carry: null });
  });

  it('a carry-over moves the BL off a confirmed day onto another confirmed day, keeps each driver and keeps the old day confirmed', async () => {
    await setDay(DAY2, 'confirmed');
    const c = carry(1, DAY1, { log: [{ from: DAY1, to: DAY2, reason: 'รถไม่พอ' }] });
    expect(await round([move([row(1, DAY2), row(2, DAY2), row(3, DAY2)], DAY2, { carry: c })])).toBe('อัปเดต 3 · ตกค้างย้ายวัน 3');
    for (const k of [1, 2, 3]) expect(await job(k)).toMatchObject({ d: DAY2, status: 'checked', driver_id: k === 1 ? driver : null, kola_carry: c });
    // แถวทึบของวันเดิมใน Transport plan หาจาก log (public/js/pages/plan.js)
    const left = await sql(`select count(*)::int n from public.jobs where source_ref = any($1) and kola_carry @> $2::jsonb`,
      [[1, 2, 3].map(ref), JSON.stringify({ log: [{ from: DAY1 }] })]);
    expect(left[0].n).toBe(3);
    expect(await dayStatus(DAY1)).toBe('confirmed');
  });

  it('a container already picked up stays with its driver and is reported by BL; an undone pickup does not count', async () => {
    await sql(`update public.jobs set driver_id = $1 where source_ref = $2`, [driver2, ref(2)]);
    const log = (k, reverted) => sql(`insert into public.job_status_logs (job_id, driver_id, status, photo_path, reverted_at)
      values ($1, $2, 'รับตู้สินค้าแล้ว', 'TEST', $3)`, [k, driver, reverted]);
    await log((await job(1)).id, null);
    await log((await job(2)).id, '2099-11-01T00:00:00Z');
    const c = carry(2, DAY2);
    expect(await round([move([row(1, DAY3), row(2, DAY3), row(3, DAY3)], DAY3, { fromDate: DAY2, carry: c })]))
      .toBe(`อัปเดต 3 · ตกค้างย้ายวัน 2 · รับตู้แล้วไม่ย้าย 1 (${BL})`);
    expect(await job(1)).toMatchObject({ d: DAY2, driver_id: driver, kola_carry: carry(1, DAY1) });
    expect(await job(2)).toMatchObject({ d: DAY3, driver_id: driver2, kola_carry: c });
    await sql(`delete from public.job_status_logs where photo_path = 'TEST' and driver_id = $1`, [driver]);
  });

  it('undo moves back; count 0 clears the label and the round says so', async () => {
    expect(await round([move([row(1, DAY2), row(2, DAY2), row(3, DAY2)], DAY2, { fromDate: DAY3, carry: carry(1, DAY1) })])).toBe('อัปเดต 3 · ตกค้างย้ายวัน 2');
    expect(await round([move([row(1, DAY1), row(2, DAY1), row(3, DAY1)], DAY1, { fromDate: DAY2, carry: { count: 0, first: '', from: '', reason: '' } })]))
      .toBe('อัปเดต 3 · ยกเลิกตกค้าง 3');
    for (const k of [1, 2, 3]) expect(await job(k)).toMatchObject({ d: DAY1, driver_id: [driver, driver2, null][k - 1], kola_carry: null });
  });

  const line = async (k) => (await sql(`select to_jsonb(l) x from public.company_advance_lines l where kind = 'advance' and job_id = $1`, [k]))[0]?.x;
  const cost = async (k) => (await sql('select freight, extra, advance from public.job_costs where job_id = $1', [k]))[0];
  const all = (day, extra) => round([move([row(1, day), row(2, day), row(3, day)], day, extra)]);

  it('freight, withholding, account and the money line come along; a planned transfer takes the new day, a real one is untouched', async () => {
    const [j1, j2] = [await job(1), await job(2)];
    await sql('update public.job_costs set advance = 4321, freight = 777 where job_id = $1', [j2.id]);
    const [{ id: account }] = await sql(`insert into public.payment_accounts (tax_name, account_name, bank, account_no) values ('T', 'T', 'KBANK', $1) returning id`, [tag]);
    await sql('insert into public.plan_payment_terms (job_id, driver_id, wht_rate, account_id) values ($1, $2, 1, $3)', [j2.id, driver2, account]);
    await setDay(DAY1, 'draft'); await setDay(DAY1, 'confirmed');   // ยืนยันแพลน = ระบบตั้งยอดรอโอนให้เอง
    await sql(`update public.company_advance_lines set ref = 'TX1', attachments = '[{"name":"a","path":"b"}]' where job_id = $1 and kind = 'advance'`, [j1.id]);
    const [paid, costs] = [await line(j1.id), await cost(j2.id)];
    expect(paid).toMatchObject({ planned_only: false, ref: 'TX1' });
    expect(await line(j2.id)).toMatchObject({ planned_only: true, doc_date: DAY1 });

    expect(await all(DAY2, { carry: carry(1, DAY1) })).toBe('อัปเดต 3 · ตกค้างย้ายวัน 3');
    expect(await line(j1.id)).toEqual(paid);
    expect(await line(j2.id)).toMatchObject({ planned_only: true, doc_date: DAY2, driver_id: driver2, before_tax: 4321 });
    expect(await cost(j2.id)).toEqual(costs);
    const terms = await sql(`select t.wht_rate::int wht, t.account_id from public.plan_payment_terms t join public.jobs j on j.id = t.job_id and j.driver_id = t.driver_id where j.id = $1`, [j2.id]);
    expect(terms).toEqual([{ wht: 1, account_id: account }]);
  });

  it('a job that lands on a confirmed day gets its planned transfer, as if that day had been confirmed with it', async () => {
    const j2 = await job(2);
    await sql('delete from public.company_advance_lines where job_id = $1', [j2.id]);
    await setDay(DAY3, 'confirmed');
    await all(DAY3, { fromDate: DAY2, carry: carry(2, DAY2) });
    expect(await line(j2.id)).toMatchObject({ planned_only: true, doc_date: DAY3, driver_id: driver2, before_tax: 4321 });
    await all(DAY2, { fromDate: DAY3, carry: carry(1, DAY1) });
  });

  // งานอื่นนอก BL นี้ในวันที่กำหนด
  const other = async (day, who) => {
    const r = { ...row(9, day), bl_no: `${BL}X` };
    await round([{ ...move([r], day), bl: `${BL}X`, action: 'add', fromDate: '' }]);
    await sql(`update public.jobs set status = 'checked', driver_id = $1, effective_date = $2 where source_ref = $3`, [who, day, ref(9)]);
  };
  const dropOther = () => sql('delete from public.jobs where source_ref = $1', [ref(9)]);

  it('a driver who already has another job on the new day stays with that job, and the round names who to replace', async () => {
    await other(DAY3, driver);
    expect(await all(DAY3, { fromDate: DAY2, carry: carry(2, DAY2) }))
      .toBe(`อัปเดต 3 · ตกค้างย้ายวัน 3 · ต้องเลือก พขร. ใหม่ 1 ตู้ (TEST ${tag} มีงานอื่นวันนั้น) · โอนเงินทดรองแล้ว 1 ตู้ ให้ Fleet ตรวจคนขับ`);
    expect((await job(1)).driver_id).toBeNull();
    expect((await job(2)).driver_id).toBe(driver2);
    expect((await job(9)).driver_id).toBe(driver);
    await dropOther();
    await all(DAY2, { fromDate: DAY3, carry: carry(1, DAY1) });
    await sql(`update public.jobs set driver_id = $1 where source_ref = $2`, [driver, ref(1)]);
  });

  it('a driver on leave that day is not brought along; "รอยืนยัน" does not matter', async () => {
    const off = (who, status) => sql(`insert into public.driver_day_status (driver_id, day, status) values ($1, $2, $3)`, [who, DAY3, status]);
    await off(driver, 'ลางาน'); await off(driver2, 'รอยืนยัน');
    expect(await all(DAY3, { fromDate: DAY2, carry: carry(2, DAY2) })).toContain(`ต้องเลือก พขร. ใหม่ 1 ตู้ (TEST ${tag} ลางาน)`);
    expect((await job(1)).driver_id).toBeNull();
    expect((await job(2)).driver_id).toBe(driver2);
    await sql('delete from public.driver_day_status where driver_id = any($1)', [[driver, driver2]]);
    await all(DAY2, { fromDate: DAY3, carry: carry(1, DAY1) });
    await sql(`update public.jobs set driver_id = $1 where source_ref = $2`, [driver, ref(1)]);
  });

  it('a job the day after keeps the driver but is pointed out (a trip uses the truck two days)', async () => {
    await other('2099-11-26', driver);
    expect(await all(DAY3, { fromDate: DAY2, carry: carry(2, DAY2) }))
      .toBe(`อัปเดต 3 · ตกค้างย้ายวัน 3 · พขร. มีงานวันติดกัน 1 ตู้ ให้ Fleet ตรวจ (TEST ${tag})`);
    expect((await job(1)).driver_id).toBe(driver);
    await dropOther();
    await all(DAY2, { fromDate: DAY3, carry: carry(1, DAY1) });
  });

  it('two BLs of one driver moved in the same round, one after the other, both keep the driver', async () => {
    await other(DAY3, driver);
    const x = { ...row(9, '2099-11-27'), bl_no: `${BL}X` };
    const summary = await round([
      move([row(1, DAY3), row(2, DAY3), row(3, DAY3)], DAY3, { fromDate: DAY2, carry: carry(2, DAY2) }),
      { ...move([x], '2099-11-27', { fromDate: DAY3, carry: carry(1, DAY3) }), bl: `${BL}X` }]);
    expect(summary).toBe('อัปเดต 4 · ตกค้างย้ายวัน 4');
    expect([(await job(1)).driver_id, (await job(9)).driver_id]).toEqual([driver, driver]);
    await dropOther();
    await all(DAY2, { fromDate: DAY3, carry: carry(1, DAY1) });
  });

  it('a job Sale cancelled does not move', async () => {
    await sql(`update public.jobs set status = 'cancelled' where source_ref = $1`, [ref(3)]);
    expect(await round([move([row(1, DAY3), row(2, DAY3), row(3, DAY3)], DAY3, { fromDate: DAY2, carry: carry(2, DAY2) })]))
      .toMatch(/^อัปเดต 2 · ตกค้างย้ายวัน 2 · ไม่เปลี่ยนวัน 1 /);
    expect(await job(3)).toMatchObject({ d: DAY2, status: 'cancelled' });
  });

  // 25 ธ.ค. 69: KOLA ยกเลิก BL แล้วส่งกลับมาวันใหม่ ระหว่างนั้นแพลนวันเดิมยืนยันไปแล้ว → งานเปิดกลับแต่ค้างวันเดิม
  // งานที่ยังไม่อยู่ในแพลน (ยังไม่ตรวจ Draft) ไม่ถูกล็อกด้วยแพลนที่ยืนยันแล้ว → ใช้วันที่ KOLA ส่งมา
  it('a job not yet in the plan takes the new date even if its old day is confirmed (re-added after KOLA cancelled it, or still a draft)', async () => {
    const BL2 = `${BL}X`;
    const add = (rows, day) => ({ ...move(rows, day), bl: BL2, action: 'add', fromDate: '' });
    expect(await round([add([row(7, DAY1, { bl_no: BL2 }), row(8, DAY1, { bl_no: BL2 })], DAY1)])).toBe('งานใหม่ 2');
    await sql(`update public.jobs set status = 'checked' where source_ref = $1`, [ref(8)]);
    expect(await dayStatus(DAY1)).toBe('confirmed');
    expect(await round([{ ...add([], DAY1), action: 'remove', rows: [] }])).toMatch(/ยกเลิก 1/);
    expect(await round([add([row(7, DAY3, { bl_no: BL2 }), row(8, DAY3, { bl_no: BL2 })], DAY3)])).toMatch(/^อัปเดต 1 · เปิดงานกลับ 1 · ไม่เปลี่ยนวัน 1 /);
    expect(await job(7)).toMatchObject({ d: DAY3, status: 'draft' });
    expect(await job(8)).toMatchObject({ d: DAY1, status: 'checked' }); // อยู่ในแพลนที่ยืนยันแล้ว = คงวันเดิม (กติกาเดิม)
  });

  it('a BL added again starts without the label', async () => {
    await setDay(DAY3, 'draft');
    await round([{ ...move([row(1, DAY3), row(2, DAY3)], DAY3), action: 'add', fromDate: '' }]);
    expect((await job(1)).kola_carry).toBeNull();
  });
});
