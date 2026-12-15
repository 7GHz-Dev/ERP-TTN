import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

// จัดการ พขร. — คนขับที่มีตู้ในแพลนแล้ว (แม้ Senior ยืนยันแพลนแล้ว) Fleet Officer ขอแก้เป็น ลางาน / ซ่อมรถ ได้
// ส่งคำขอไปให้ Senior Fleet อนุมัติ · อนุมัติแล้ว = เอาคนขับออกจากตู้ทันที + แพลนวันนั้นกลับเป็นร่างให้ Senior จัดใหม่
// แก้ได้ช้าสุดคือวันปัจจุบัน (วันที่ผ่านแล้วขอไม่ได้ อนุมัติไม่ได้)
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const errOf = (r) => r.error?.message || '';
const day = `2099-05-${String(10 + Math.floor(Math.random() * 18))}`;   // พ.ค. 2099 (คนละช่วงกับเทสต์ พขร. อื่น)
const yesterday = new Date(Date.now() + 7 * 3600e3 - 86400e3).toISOString().slice(0, 10);

let C;
const jobs = {};
const day2 = day.replace('2099-05-', '2099-04-');   // วันที่ยังไม่ยืนยันสถานะ (ตั้งตรงได้)
const statusOf = async (code, d = day) =>
  (await sql('select status, note from public.driver_day_status where driver_id = $1 and day = $2', [C[code].id, d]))[0];
const driverOf = async (id) => (await sql('select driver_id from public.jobs where id = $1', [id]))[0].driver_id;
const planStatus = async () => (await sql('select status from public.plan_days where plan_date = $1', [day]))[0]?.status;

describe('driver change request on a day the driver already has a container', () => {
  beforeAll(async () => {
    const rows = await sql(`select id, code from public.drivers where code in ('C01','C02','C03') order by code`);
    C = Object.fromEntries(rows.map((r) => [r.code, r]));
    const sale = await asRole('sale');
    const tag = randomUUID().slice(0, 6).toUpperCase();
    for (const code of ['C01', 'C02', 'C03']) {
      const j = ok(await sale.rpc('job_create', { p: {
        kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
        effective_date: day, origin: 'LCH', destination: 'MSFZ', container_no: `TEST${randomUUID().slice(0, 7)}`,
      } }));
      ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
      ok(await sale.rpc('job_check', { p_ids: [j.id] }));
      jobs[code] = j;
    }
    const pl = await asRole('planner');
    ok(await pl.rpc('plan_save', { p_date: day, p_rows: [
      { job_id: jobs.C01.id, driver_id: C.C01.id }, { job_id: jobs.C02.id, driver_id: C.C02.id }, { job_id: jobs.C03.id, driver_id: C.C03.id },
    ] }));
    ok(await pl.rpc('plan_confirm', { p_date: day }));
  });
  afterAll(cleanup);

  it('officer can request ลางาน for a driver with a container, even before the day roster is sent; from = มีงาน', async () => {
    const q = ok(await (await asRole('readiness')).rpc('driver_day_request',
      { p_driver: C.C01.id, p_day: day, p_status: 'ลางาน', p_note: 'ไม่สบาย' }));
    expect(q).toMatchObject({ driver_id: C.C01.id, day, from_status: 'มีงาน', to_status: 'ลางาน', note: 'ไม่สบาย', state: 'pending' });
    expect(await driverOf(jobs.C01.id)).toBe(C.C01.id);   // ยังไม่เปลี่ยนจนกว่าจะอนุมัติ
    expect(await planStatus()).toBe('confirmed');
  });

  it('only ลางาน / ซ่อมรถ / อื่นๆ can be requested for a driver with a container; past days are refused', async () => {
    const rd = await asRole('readiness');
    for (const s of ['ว่างงาน', 'รอยืนยัน']) {
      expect(errOf(await rd.rpc('driver_day_request', { p_driver: C.C02.id, p_day: day, p_status: s, p_note: null })))
        .toBe('คนขับมีงานในแพลนวันนี้ ขอได้เฉพาะ ลางาน / ซ่อมรถ / อื่นๆ');
    }
    expect(errOf(await rd.rpc('driver_day_request', { p_driver: C.C02.id, p_day: yesterday, p_status: 'ลางาน', p_note: null })))
      .toBe('ตั้งสถานะย้อนหลังไม่ได้');
  });

  it('Senior approves: the driver leaves the container, the day plan returns to draft, the status is set', async () => {
    const [q] = await sql(`select id from public.driver_day_requests where driver_id = $1 and day = $2 and state = 'pending'`, [C.C01.id, day]);
    const r = ok(await (await asRole('planner')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: true }));
    expect(r).toMatchObject({ state: 'approved' });
    expect(await driverOf(jobs.C01.id)).toBeNull();
    expect(await driverOf(jobs.C02.id)).toBe(C.C02.id);   // ตู้อื่นไม่แตะ
    expect(await planStatus()).toBe('draft');
    expect(await statusOf('C01')).toEqual({ status: 'ลางาน', note: 'ไม่สบาย' });
  });

  it('Fleet Manager rejects: the driver keeps the container and the plan is unchanged', async () => {
    ok(await (await asRole('planner')).rpc('plan_confirm', { p_date: day }));
    const q = ok(await (await asRole('readiness')).rpc('driver_day_request',
      { p_driver: C.C02.id, p_day: day, p_status: 'ซ่อมรถ', p_note: null }));
    ok(await (await asRole('manager')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: false }));
    expect(await driverOf(jobs.C02.id)).toBe(C.C02.id);
    expect(await planStatus()).toBe('confirmed');
    expect(await statusOf('C02')).toBeUndefined();
  });

  it('approval still works if Senior already took the driver off the container', async () => {
    const pl = await asRole('planner');
    const q = ok(await (await asRole('readiness')).rpc('driver_day_request',
      { p_driver: C.C02.id, p_day: day, p_status: 'ซ่อมรถ', p_note: 'เบรก' }));
    ok(await pl.rpc('plan_reopen', { p_date: day }));
    ok(await pl.rpc('plan_save', { p_date: day, p_rows: [{ job_id: jobs.C02.id, driver_id: null }] }));
    ok(await pl.rpc('driver_day_request_decide', { p_id: q.id, p_approve: true }));
    expect(await statusOf('C02')).toEqual({ status: 'ซ่อมรถ', note: 'เบรก' });
    expect(await planStatus()).toBe('draft');
  });

  it('อื่นๆ: needs a note; requested for a driver with a container and approved, the driver leaves the container', async () => {
    const rd = await asRole('readiness');
    expect(errOf(await rd.rpc('driver_day_request', { p_driver: C.C03.id, p_day: day, p_status: 'อื่นๆ', p_note: '  ' })))
      .toBe('สถานะ อื่นๆ ต้องใส่หมายเหตุ');
    expect(errOf(await rd.rpc('driver_day_set', { p_driver: C.C03.id, p_day: day, p_status: 'อื่นๆ', p_note: 'ไปธุระ' })))
      .toBe('คนขับมีงานในแพลนวันนี้แล้ว');   // ตั้งตรงไม่ได้ ต้องขอแก้ไข
    const q = ok(await rd.rpc('driver_day_request', { p_driver: C.C03.id, p_day: day, p_status: 'อื่นๆ', p_note: 'ไปงานศพ' }));
    expect(q).toMatchObject({ from_status: 'มีงาน', to_status: 'อื่นๆ', note: 'ไปงานศพ' });
    ok(await (await asRole('planner')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: true }));
    expect(await driverOf(jobs.C03.id)).toBeNull();
    expect(await statusOf('C03')).toEqual({ status: 'อื่นๆ', note: 'ไปงานศพ' });
  });

  it('อื่นๆ can be set directly on a day not yet confirmed, with its note; never without one', async () => {
    const rd = await asRole('readiness');
    expect(errOf(await rd.rpc('driver_day_set', { p_driver: C.C01.id, p_day: day2, p_status: 'อื่นๆ', p_note: null })))
      .toBe('สถานะ อื่นๆ ต้องใส่หมายเหตุ');
    ok(await rd.rpc('driver_day_set', { p_driver: C.C01.id, p_day: day2, p_status: 'อื่นๆ', p_note: ' อบรม ' }));
    expect(await statusOf('C01', day2)).toEqual({ status: 'อื่นๆ', note: 'อบรม' });
  });
});
