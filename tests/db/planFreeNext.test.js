import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

// Senior กด "ยืนยันส่งงาน" ของวัน D → พขร. รถบริษัทที่ไม่ได้รับตู้วัน D เป็น "ว่างงาน" ในวันทำงานถัดไปทันที (ผู้ใช้กำหนด 14 ธ.ค. 69)
// เปลี่ยนเฉพาะคนที่ยังไม่มีสถานะ / รอยืนยัน (ลางาน / ซ่อมรถ คงเดิม) · วันถัดไปที่ Officer ยืนยันแล้ว (ล็อก) ไม่แตะ · D เป็นวันเสาร์ → วันจันทร์
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const D = '2099-03-03';        // อังคาร → พุธ 2099-03-04
const SAT = '2099-03-07';      // เสาร์ → จันทร์ 2099-03-09
const LOCKD = '2099-03-10';    // อังคาร → พุธ 2099-03-11 ที่ Officer ยืนยันแล้ว

let C;
let ids;
const statusOf = async (code, d) =>
  (await sql('select status from public.driver_day_status where driver_id = $1 and day = $2', [C[code].id, d]))[0]?.status ?? null;

async function confirmWith(day, code) {
  const sale = await asRole('sale');
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const job = ok(await sale.rpc('job_create', { p: {
    kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
    effective_date: day, origin: 'LCH', destination: 'MSFZ', container_no: `TEST${randomUUID().slice(0, 7)}`,
  } }));
  ok(await sale.rpc('job_apply_profile', { p_job: job.id, p_profile: null }));
  ok(await sale.rpc('job_check', { p_ids: [job.id] }));
  ok(await (await asRole('readiness')).rpc('driver_roster_send', { p_day: day }));
  const pl = await asRole('planner');
  ok(await pl.rpc('plan_save', { p_date: day, p_rows: [{ job_id: job.id, driver_id: C[code].id, plan_service_type: 'Import Cons' }] }));
  ok(await pl.rpc('plan_confirm', { p_date: day }));
}

describe('confirming a plan makes unpicked company drivers ว่างงาน on the next working day', () => {
  beforeAll(async () => {
    const rows = await sql(`select id, code from public.drivers where kind = 'company' and employment = 'employed' and active order by code`);
    C = Object.fromEntries(rows.map((r) => [r.code, r]));
    ids = rows.map((r) => r.id);
    const rd = await asRole('readiness');
    ok(await rd.rpc('driver_day_set', { p_driver: C.C02.id, p_day: '2099-03-04', p_status: 'รอยืนยัน', p_note: null }));
    ok(await rd.rpc('driver_day_set', { p_driver: C.C03.id, p_day: '2099-03-04', p_status: 'ลางาน', p_note: 'ลาป่วย' }));
  });
  afterAll(cleanup);

  it('everyone not picked on D becomes ว่างงาน on D+1; the picked driver and leave stay as they were', async () => {
    await confirmWith(D, 'C01');
    expect(await statusOf('C01', '2099-03-04')).toBe(null);       // รับตู้วัน D → D+1 ไม่ว่าง (คำนวณจากแพลน)
    expect(await statusOf('C02', '2099-03-04')).toBe('ว่างงาน');   // รอยืนยัน → ว่างงาน
    expect(await statusOf('C03', '2099-03-04')).toBe('ลางาน');     // ลางาน คงเดิม
    const free = await sql(`select count(*)::int n from public.driver_day_status where day = '2099-03-04' and status = 'ว่างงาน' and driver_id = any($1)`, [ids]);
    expect(free[0].n).toBe(ids.length - 2);
  });

  it('a Saturday plan frees drivers on Monday, not on the Sunday holiday', async () => {
    await confirmWith(SAT, 'C01');
    expect(await statusOf('C02', '2099-03-08')).toBe(null);
    expect(await statusOf('C02', '2099-03-09')).toBe('ว่างงาน');
  });

  it('a next day the officer already confirmed is locked and left alone', async () => {
    const rd = await asRole('readiness');
    ok(await rd.rpc('driver_day_set', { p_driver: C.C02.id, p_day: '2099-03-11', p_status: 'รอยืนยัน', p_note: null }));
    ok(await rd.rpc('driver_roster_send', { p_day: '2099-03-11' }));
    await confirmWith(LOCKD, 'C01');
    expect(await statusOf('C02', '2099-03-11')).toBe('รอยืนยัน');
    expect(await statusOf('C04', '2099-03-11')).toBe(null);
  });
});
