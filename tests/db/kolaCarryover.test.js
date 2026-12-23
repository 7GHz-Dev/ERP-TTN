import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { sql, cleanup } from './helpers.js';

// ตู้ตกค้างจากหน้ากลางของ ERP KOLA (2026122302_kola_carryover.sql)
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
  let driver;
  beforeAll(async () => {
    await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [createHash('sha256').update(KEY).digest('hex')]);
    await sql(`insert into public.lookups (kind, code, label) values ('place', 'MSFZ', 'แม่สอดฟรีโซน') on conflict (kind, label) do nothing`);
    [{ id: driver }] = await sql(`insert into public.drivers (code, name, kind) values ($1, $1, 'company') returning id`, [`TEST ${tag}`]);
    await round([{ ...move([row(1, DAY1), row(2, DAY1), row(3, DAY1)], DAY1), action: 'add', fromDate: '' }]);
    await sql(`update public.jobs set status = 'checked' where source_ref like $1`, [`TEST-${tag}-%`]);
    await sql(`update public.jobs set driver_id = $1 where source_ref = $2`, [driver, ref(1)]);
    await setDay(DAY1, 'confirmed');
  });
  afterAll(async () => {
    await sql(`delete from public.company_advance_lines where job_id in (select id from public.jobs where source_ref like $1)`, [`TEST-${tag}-%`]);
    await sql('delete from public.jobs where source_ref like $1', [`TEST-${tag}-%`]);
    await sql('delete from public.drivers where id = $1', [driver]);
    await cleanup();
  });

  it('an ordinary move still keeps the date of a confirmed day', async () => {
    expect(await round([move([row(1, DAY2), row(2, DAY2), row(3, DAY2)], DAY2)])).toMatch(/^ไม่เปลี่ยนวัน 3 /);
    expect(await job(1)).toMatchObject({ d: DAY1, driver_id: driver, kola_carry: null });
  });

  it('a carry-over moves the BL off a confirmed day onto another confirmed day, drops the driver and keeps the old day confirmed', async () => {
    await setDay(DAY2, 'confirmed');
    const c = carry(1, DAY1, { log: [{ from: DAY1, to: DAY2, reason: 'รถไม่พอ' }] });
    expect(await round([move([row(1, DAY2), row(2, DAY2), row(3, DAY2)], DAY2, { carry: c })])).toBe('อัปเดต 3 · ตกค้างย้ายวัน 3');
    for (const k of [1, 2, 3]) expect(await job(k)).toMatchObject({ d: DAY2, status: 'checked', driver_id: null, kola_carry: c });
    // แถวทึบของวันเดิมใน Transport plan หาจาก log (public/js/pages/plan.js)
    const left = await sql(`select count(*)::int n from public.jobs where source_ref = any($1) and kola_carry @> $2::jsonb`,
      [[1, 2, 3].map(ref), JSON.stringify({ log: [{ from: DAY1 }] })]);
    expect(left[0].n).toBe(3);
    expect(await dayStatus(DAY1)).toBe('confirmed');
  });

  it('a container already picked up stays with its driver and is reported by BL; an undone pickup does not count', async () => {
    await sql(`update public.jobs set driver_id = $1 where source_ref = any($2)`, [driver, [ref(1), ref(2)]]);
    const log = (k, reverted) => sql(`insert into public.job_status_logs (job_id, driver_id, status, photo_path, reverted_at)
      values ($1, $2, 'รับตู้สินค้าแล้ว', 'TEST', $3)`, [k, driver, reverted]);
    await log((await job(1)).id, null);
    await log((await job(2)).id, '2099-11-01T00:00:00Z');
    const c = carry(2, DAY2);
    expect(await round([move([row(1, DAY3), row(2, DAY3), row(3, DAY3)], DAY3, { fromDate: DAY2, carry: c })]))
      .toBe(`อัปเดต 3 · ตกค้างย้ายวัน 2 · รับตู้แล้วไม่ย้าย 1 (${BL})`);
    expect(await job(1)).toMatchObject({ d: DAY2, driver_id: driver, kola_carry: carry(1, DAY1) });
    expect(await job(2)).toMatchObject({ d: DAY3, driver_id: null, kola_carry: c });
    await sql(`delete from public.job_status_logs where photo_path = 'TEST' and driver_id = $1`, [driver]);
  });

  it('undo moves back; count 0 clears the label and the round says so', async () => {
    expect(await round([move([row(1, DAY2), row(2, DAY2), row(3, DAY2)], DAY2, { fromDate: DAY3, carry: carry(1, DAY1) })])).toBe('อัปเดต 3 · ตกค้างย้ายวัน 2');
    expect(await round([move([row(1, DAY1), row(2, DAY1), row(3, DAY1)], DAY1, { fromDate: DAY2, carry: { count: 0, first: '', from: '', reason: '' } })]))
      .toBe('อัปเดต 3 · ยกเลิกตกค้าง 3');
    for (const k of [1, 2, 3]) expect(await job(k)).toMatchObject({ d: DAY1, kola_carry: null });
  });

  it('money already transferred is reported and left alone', async () => {
    const j = await job(1);
    await sql(`update public.jobs set driver_id = $1 where id = $2`, [driver, j.id]);
    // ยืนยันแพลน = ระบบตั้งยอดรอโอนให้เอง → บันทึกว่าโอนแล้ว
    await sql(`update public.company_advance_lines set ref = 'TX1', attachments = '[{"name":"a","path":"b"}]' where job_id = $1 and kind = 'advance'`, [j.id]);
    const line = () => sql('select to_jsonb(l) x from public.company_advance_lines l where job_id = $1', [j.id]);
    const before = await line();
    expect(before[0].x).toMatchObject({ planned_only: false, ref: 'TX1' });
    expect(await round([move([row(1, DAY2), row(2, DAY2), row(3, DAY2)], DAY2, { carry: carry(1, DAY1) })]))
      .toBe('อัปเดต 3 · ตกค้างย้ายวัน 3 · โอนเงินทดรองแล้ว 1 ตู้ ให้ Fleet ตรวจคนขับ');
    expect(await line()).toEqual(before);
    expect((await job(1)).driver_id).toBeNull();
  });

  it('a job Sale cancelled does not move', async () => {
    await sql(`update public.jobs set status = 'cancelled' where source_ref = $1`, [ref(3)]);
    expect(await round([move([row(1, DAY3), row(2, DAY3), row(3, DAY3)], DAY3, { fromDate: DAY2, carry: carry(2, DAY2) })]))
      .toMatch(/^อัปเดต 2 · ตกค้างย้ายวัน 2 · ไม่เปลี่ยนวัน 1 .* · โอนเงินทดรองแล้ว 1 ตู้/);
    expect(await job(3)).toMatchObject({ d: DAY2, status: 'cancelled' });
  });

  it('a BL added again starts without the label', async () => {
    await setDay(DAY3, 'draft');
    await round([{ ...move([row(1, DAY3), row(2, DAY3)], DAY3), action: 'add', fromDate: '' }]);
    expect((await job(1)).kola_carry).toBeNull();
  });
});
