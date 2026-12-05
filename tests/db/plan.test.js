import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
// วันในอนาคตไกล ไม่ชนแพลนจริง
const day = `2099-0${1 + Math.floor(Math.random() * 9)}-${String(10 + Math.floor(Math.random() * 18))}`;

let jobs = [];
let drivers = [];

describe('plan days and readiness', () => {
  beforeAll(async () => {
    const sale = await asRole('sale');
    const cust = `TEST ลูกค้า ${randomUUID().slice(0, 6)}`;
    for (let i = 0; i < 2; i++) {
      const j = ok(await sale.rpc('job_create', { p: {
        kind: 'TR', customer: cust, service_type: 'Import Cons', description: 'Used car', bl_no: 'TESTBL', effective_date: day,
        origin: 'LCH', destination: 'MSFZ', container_no: `TEST${randomUUID().slice(0, 7)}`,
      } }));
      ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
      ok(await sale.rpc('job_check', { p_ids: [j.id] }));
      jobs.push(j.id);
    }
    ok(await sale.rpc('request_invoice', { p_job_ids: jobs, p_child_ids: [], p_credit_days: 7 }));
    drivers = (await sql(`select id from public.drivers where code in ('C01', 'C02') order by code`)).map((r) => r.id);
  });
  afterAll(cleanup);

  it('save → confirm locks the day; reopen → save works again', async () => {
    const pl = await asRole('planner');
    ok(await pl.rpc('plan_save', { p_date: day, p_rows: [{ job_id: jobs[0], driver_id: drivers[0], plan_service_type: 'Import Cons' }] }));
    let [d] = await sql(`select status from public.plan_days where plan_date = $1`, [day]);
    expect(d.status).toBe('draft');
    const [j] = await sql(`select driver_id from public.jobs where id = $1`, [jobs[0]]);
    expect(j.driver_id).toBe(drivers[0]);
    ok(await pl.rpc('plan_confirm', { p_date: day }));
    const again = await pl.rpc('plan_save', { p_date: day, p_rows: [{ job_id: jobs[1], driver_id: drivers[1] }] });
    expect(again.error?.message).toBe('แพลนวันนี้ยืนยันแล้ว');
    ok(await pl.rpc('plan_reopen', { p_date: day }));
    [d] = await sql(`select status from public.plan_days where plan_date = $1`, [day]);
    expect(d.status).toBe('draft');
    ok(await pl.rpc('plan_save', { p_date: day, p_rows: [{ job_id: jobs[1], driver_id: drivers[1] }] }));
  });

  it('the same driver on two jobs of the same day is refused', async () => {
    const pl = await asRole('planner');
    const r = await pl.rpc('plan_save', { p_date: day, p_rows: [
      { job_id: jobs[0], driver_id: drivers[0] }, { job_id: jobs[1], driver_id: drivers[0] },
    ] });
    expect(r.error?.message).toBe('คนขับนี้ถูกจัดให้ตู้อื่นในวันเดียวกันแล้ว');
  });

  it('readiness role cannot save a plan', async () => {
    const rd = await asRole('readiness');
    expect((await rd.rpc('plan_save', { p_date: day, p_rows: [] })).error).not.toBeNull();
  });

  it('readiness round: planner sends, readiness answers not_ready; planner cannot answer', async () => {
    const pl = await asRole('planner');
    const rd = await asRole('readiness');
    const round = ok(await pl.rpc('readiness_send', { p_date: day, p_driver_ids: drivers }));
    const answers = [
      { driver_id: drivers[0], result: 'ready' },
      { driver_id: drivers[1], result: 'not_ready', note: 'ซ่อมรถ', available_from: day },
    ];
    expect((await pl.rpc('readiness_answer', { p_round: round.id, p_answers: answers })).error).not.toBeNull();
    ok(await rd.rpc('readiness_answer', { p_round: round.id, p_answers: answers }));
    const items = await sql(`select result, note from public.readiness_items where round_id = $1 order by result`, [round.id]);
    expect(items).toEqual([{ result: 'not_ready', note: 'ซ่อมรถ' }, { result: 'ready', note: null }]);
    const [r] = await sql(`select replied_at is not null as replied from public.readiness_rounds where id = $1`, [round.id]);
    expect(r.replied).toBe(true);
  });

  it('realtime publication includes plan tables', async () => {
    const rows = await sql(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'`);
    expect(rows.map((r) => r.tablename).sort()).toEqual(expect.arrayContaining(['jobs', 'plan_days', 'readiness_items', 'readiness_rounds']));
  });
});
