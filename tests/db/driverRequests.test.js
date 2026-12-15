import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

// จัดการ พขร. — วันที่ยืนยันสถานะให้ Senior แล้ว (driver_rosters) แก้ตรงไม่ได้ ต้องขอแก้ไข (driver_day_requests)
// Fleet Officer ขอ / ยกเลิกคำขอ · Senior Fleet / Fleet Manager / admin อนุมัติ (สถานะเปลี่ยนทันที) หรือไม่อนุมัติ
// "รอยืนยัน" ตั้งได้: เก็บเป็นแถว = คนนี้ยังไม่พร้อม แม้ยืนยันวันนั้นแล้วก็เลือกในแพลนไม่ได้
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const errOf = (r) => r.error?.message || '';
const day = `2099-1${Math.floor(Math.random() * 3)}-${String(10 + Math.floor(Math.random() * 18))}`;   // ต.ค.–ธ.ค. 2099 (คนละช่วงกับ driverSchedule.test.js)
const open = '2099-07-20';   // วันที่ยังไม่ยืนยัน

let C;
let job;
const statusOf = async (code, d = day) =>
  (await sql('select status, note from public.driver_day_status where driver_id = $1 and day = $2', [C[code].id, d]))[0];
const reqOf = async (id) => (await sql('select * from public.driver_day_requests where id = $1', [id]))[0];

describe('driver day status: confirmed days need an approved change request', () => {
  beforeAll(async () => {
    const rows = await sql(`select id, code from public.drivers where code in ('C01','C02','C03','C04','C05') order by code`);
    C = Object.fromEntries(rows.map((r) => [r.code, r]));
    const rd = await asRole('readiness');
    ok(await rd.rpc('driver_day_set', { p_driver: C.C03.id, p_day: day, p_status: 'ลางาน', p_note: 'ลาป่วย' }));
    ok(await rd.rpc('driver_roster_send', { p_day: day }));
    const sale = await asRole('sale');
    const tag = randomUUID().slice(0, 6).toUpperCase();
    job = ok(await sale.rpc('job_create', { p: {
      kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
      effective_date: day, origin: 'LCH', destination: 'MSFZ', container_no: `TEST${randomUUID().slice(0, 7)}`,
    } }));
    ok(await sale.rpc('job_apply_profile', { p_job: job.id, p_profile: null }));
    ok(await sale.rpc('job_check', { p_ids: [job.id] }));
  });
  afterAll(cleanup);

  it('รอยืนยัน can be set on a day not yet confirmed, and is stored without a note', async () => {
    const rd = await asRole('readiness');
    ok(await rd.rpc('driver_day_set', { p_driver: C.C01.id, p_day: open, p_status: 'รอยืนยัน', p_note: 'ไม่ควรเก็บ' }));
    expect(await statusOf('C01', open)).toEqual({ status: 'รอยืนยัน', note: null });
  });

  it('a confirmed day cannot be changed directly', async () => {
    const r = await (await asRole('readiness')).rpc('driver_day_set', { p_driver: C.C01.id, p_day: day, p_status: 'ลางาน', p_note: null });
    expect(errOf(r)).toBe('วันนี้ยืนยันสถานะแล้ว ต้องขอแก้ไข');
    expect(await statusOf('C01')).toBeUndefined();
  });

  it('officer requests a change: from / to are recorded, one pending request per driver and day', async () => {
    const rd = await asRole('readiness');
    const q = ok(await rd.rpc('driver_day_request', { p_driver: C.C01.id, p_day: day, p_status: 'ลางาน', p_note: 'ลากิจ' }));
    expect(q).toMatchObject({ driver_id: C.C01.id, day, from_status: 'พร้อมรับงาน', to_status: 'ลางาน', note: 'ลากิจ', state: 'pending' });
    expect(q.by_name).toBeTruthy();
    expect(errOf(await rd.rpc('driver_day_request', { p_driver: C.C01.id, p_day: day, p_status: 'ซ่อมรถ', p_note: null })))
      .toBe('มีคำขอรออนุมัติอยู่แล้ว');
    expect(await statusOf('C01')).toBeUndefined(); // ยังไม่เปลี่ยนจนกว่าจะอนุมัติ
    // ทุกบทบาทที่ล็อกอินอ่านได้ · เขียนตรงไม่ได้
    expect(ok(await (await asRole('planner')).from('driver_day_requests').select('id').eq('id', q.id))).toHaveLength(1);
    expect((await rd.from('driver_day_requests').update({ state: 'approved' }).eq('id', q.id).select('id')).data ?? []).toHaveLength(0);
  });

  it('request is refused when the day is not confirmed, the status is unchanged, the driver has a job, or the role is wrong', async () => {
    const rd = await asRole('readiness');
    expect(errOf(await rd.rpc('driver_day_request', { p_driver: C.C02.id, p_day: open, p_status: 'ลางาน', p_note: null })))
      .toBe('วันนี้ยังไม่ยืนยันสถานะ บันทึกได้เลย');
    expect(errOf(await rd.rpc('driver_day_request', { p_driver: C.C02.id, p_day: day, p_status: 'ว่างงาน', p_note: null })))
      .toBe('สถานะเดิมอยู่แล้ว'); // ว่างงานในวันที่ยืนยันแล้ว = พร้อมรับงานอยู่แล้ว
    expect(errOf(await rd.rpc('driver_day_request', { p_driver: C.C03.id, p_day: day, p_status: 'ลางาน', p_note: null })))
      .toBe('สถานะเดิมอยู่แล้ว');
    for (const role of ['planner', 'sale']) {
      const r = await (await asRole(role)).rpc('driver_day_request', { p_driver: C.C02.id, p_day: day, p_status: 'ลางาน', p_note: null });
      expect(r.error?.code).toBe('42501');
    }
    ok(await (await asRole('planner')).rpc('plan_save', { p_date: day, p_rows: [{ job_id: job.id, driver_id: C.C05.id }] }));
    expect(errOf(await rd.rpc('driver_day_request', { p_driver: C.C05.id, p_day: day, p_status: 'ว่างงาน', p_note: null })))
      .toBe('คนขับมีงานในแพลนวันนี้ ขอได้เฉพาะ ลางาน / ซ่อมรถ / อื่นๆ'); // ลา / ซ่อม ขอได้ → driverRequestJob.test.js
  });

  it('Senior Fleet approves: the status changes at once and the decision is recorded; the officer cannot approve', async () => {
    const [q] = await sql(`select id from public.driver_day_requests where driver_id = $1 and day = $2 and state = 'pending'`, [C.C01.id, day]);
    expect((await (await asRole('readiness')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: true })).error?.code).toBe('42501');
    const r = ok(await (await asRole('planner')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: true }));
    expect(r).toMatchObject({ state: 'approved' });
    expect(r.decided_name).toBeTruthy();
    expect(r.decided_at).toBeTruthy();
    expect(await statusOf('C01')).toEqual({ status: 'ลางาน', note: 'ลากิจ' });
    expect(errOf(await (await asRole('planner')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: false })))
      .toBe('คำขอนี้ไม่ได้รออนุมัติแล้ว');
  });

  it('Fleet Manager rejects: nothing changes; รอยืนยัน can be requested to hold a ready driver', async () => {
    const rd = await asRole('readiness');
    const q = ok(await rd.rpc('driver_day_request', { p_driver: C.C02.id, p_day: day, p_status: 'รอยืนยัน', p_note: null }));
    expect(q).toMatchObject({ from_status: 'พร้อมรับงาน', to_status: 'รอยืนยัน' });
    ok(await (await asRole('manager')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: false }));
    expect((await reqOf(q.id)).state).toBe('rejected');
    expect(await statusOf('C02')).toBeUndefined();
    const again = ok(await rd.rpc('driver_day_request', { p_driver: C.C02.id, p_day: day, p_status: 'รอยืนยัน', p_note: null }));
    ok(await (await asRole('manager')).rpc('driver_day_request_decide', { p_id: again.id, p_approve: true }));
    expect(await statusOf('C02')).toEqual({ status: 'รอยืนยัน', note: null });
  });

  it('officer cancels a pending request; Senior cannot cancel', async () => {
    const rd = await asRole('readiness');
    const q = ok(await rd.rpc('driver_day_request', { p_driver: C.C04.id, p_day: day, p_status: 'ซ่อมรถ', p_note: null }));
    expect((await (await asRole('planner')).rpc('driver_day_request_cancel', { p_id: q.id })).error?.code).toBe('42501');
    ok(await rd.rpc('driver_day_request_cancel', { p_id: q.id }));
    expect((await reqOf(q.id)).state).toBe('cancelled');
    expect(errOf(await (await asRole('planner')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: true })))
      .toBe('คำขอนี้ไม่ได้รออนุมัติแล้ว');
  });

  it('approval fails if the driver has been put on a job since the request, and the request stays pending', async () => {
    const rd = await asRole('readiness');
    const q = ok(await rd.rpc('driver_day_request', { p_driver: C.C04.id, p_day: day, p_status: 'ลางาน', p_note: null }));
    ok(await (await asRole('planner')).rpc('plan_save', { p_date: day, p_rows: [{ job_id: job.id, driver_id: C.C04.id }] }));
    expect(errOf(await (await asRole('planner')).rpc('driver_day_request_decide', { p_id: q.id, p_approve: true })))
      .toBe('คนขับมีงานในแพลนวันนี้แล้ว');
    expect((await reqOf(q.id)).state).toBe('pending');
  });
});
