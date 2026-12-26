import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

// ค่าขนส่งต่อตู้ในหน้า Transport plan (job_costs ผ่าน plan_set_cost เท่านั้น · ผู้ใช้กำหนด 15 ธ.ค. 69)
// รถร่วม: freight (ค่าขนส่ง) + overweight (น้ำหนักเกิน) + overnight (ค่าค้างคืน) ก่อนหัก ณ ที่จ่าย · extra = ผลรวมของสองหัวข้อหลัง (26 ธ.ค. 69) · รถบริษัท: advance (เงินทดรองจ่าย ว่าง = 5,000)
// กรอก: Senior Fleet / Fleet Manager / admin (แม้ยืนยันแพลนแล้ว) · ดู: + Fleet Officer, บัญชี · Sale ไม่เห็น
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const errOf = (r) => r.error?.message || '';
const day = `2099-0${1 + Math.floor(Math.random() * 9)}-${String(10 + Math.floor(Math.random() * 18))}`;
const BOUNDS = 'จำนวนเงินต้องไม่ติดลบ และไม่เกิน 9,999,999 บาท';

let inPlan;
let notInPlan;
const costOf = async (id) => (await sql('select freight::float8 freight, extra::float8 extra, overweight::float8 overweight, overnight::float8 overnight, advance::float8 advance, by_name from public.job_costs where job_id = $1', [id]))[0];

describe('transport costs per container', () => {
  beforeAll(async () => {
    const sale = await asRole('sale');
    const cust = `TEST ลูกค้า ${randomUUID().slice(0, 6)}`;
    const mk = async () => {
      const j = ok(await sale.rpc('job_create', { p: {
        kind: 'TR', customer: cust, service_type: 'Import Cons', description: 'Used car', bl_no: 'TESTBL',
        effective_date: day, origin: 'LCH', destination: 'MSFZ', container_no: `TEST${randomUUID().slice(0, 7)}`,
      } }));
      ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
      return j.id;
    };
    inPlan = await mk();
    notInPlan = await mk();
    ok(await sale.rpc('job_check', { p_ids: [inPlan] }));
  });
  afterAll(cleanup);

  it('Senior Fleet sets ค่าขนส่ง and Fleet Manager adds น้ำหนักเกิน and ค่าค้างคืน on the same container; each is kept apart and who typed is kept', async () => {
    const r = ok(await (await asRole('planner')).rpc('plan_set_cost', { p_job: inPlan, p_field: 'freight', p_amount: 22000 }));
    expect(r).toMatchObject({ job_id: inPlan, freight: 22000, extra: null, advance: null });
    ok(await (await asRole('manager')).rpc('plan_set_cost', { p_job: inPlan, p_field: 'overweight', p_amount: 500.5 }));
    const both = ok(await (await asRole('manager')).rpc('plan_set_cost', { p_job: inPlan, p_field: 'overnight', p_amount: 1000 }));
    expect(both).toMatchObject({ freight: 22000, overweight: 500.5, overnight: 1000, extra: 1500.5 });
    expect(await costOf(inPlan)).toMatchObject({ freight: 22000, overweight: 500.5, overnight: 1000, extra: 1500.5, advance: null });
    ok(await (await asRole('planner')).rpc('plan_set_cost', { p_job: inPlan, p_field: 'overnight', p_amount: 0 }));
    expect(await costOf(inPlan)).toMatchObject({ overweight: 500.5, overnight: null, extra: 500.5 });
    expect((await costOf(inPlan)).by_name).toBeTruthy();
  });

  it('works after the plan is confirmed', async () => {
    const pl = await asRole('planner');
    ok(await pl.rpc('plan_confirm', { p_date: day }));
    ok(await pl.rpc('plan_set_cost', { p_job: inPlan, p_field: 'advance', p_amount: 3000 }));
    expect((await costOf(inPlan)).advance).toBe(3000);
  });

  it('Fleet Officer, Sale and account cannot type amounts; officer and account can read them, Sale cannot', async () => {
    for (const role of ['readiness', 'sale', 'account']) {
      const r = await (await asRole(role)).rpc('plan_set_cost', { p_job: inPlan, p_field: 'freight', p_amount: 1 });
      expect(r.error?.code).toBe('42501');
    }
    for (const role of ['readiness', 'account', 'planner']) {
      expect(ok(await (await asRole(role)).from('job_costs').select('job_id').eq('job_id', inPlan))).toHaveLength(1);
    }
    expect(ok(await (await asRole('sale')).from('job_costs').select('job_id').eq('job_id', inPlan))).toHaveLength(0);
    const direct = await (await asRole('planner')).from('job_costs').update({ freight: 1 }).eq('job_id', inPlan).select('job_id');
    expect(direct.data ?? []).toHaveLength(0);
    expect((await costOf(inPlan)).freight).toBe(22000);
  });

  it('refuses a container not in the plan, a bad field and bad amounts', async () => {
    const pl = await asRole('planner');
    expect(errOf(await pl.rpc('plan_set_cost', { p_job: notInPlan, p_field: 'freight', p_amount: 1 }))).toBe('ตู้นี้ไม่อยู่ใน Transport plan');
    expect(errOf(await pl.rpc('plan_set_cost', { p_job: inPlan, p_field: 'driver_id', p_amount: 1 }))).toBe('ช่องค่าใช้จ่ายไม่ถูกต้อง');
    for (const bad of [-1, 10000000]) {
      expect(errOf(await pl.rpc('plan_set_cost', { p_job: inPlan, p_field: 'freight', p_amount: bad }))).toBe(BOUNDS);
    }
    ok(await pl.rpc('plan_set_cost', { p_job: inPlan, p_field: 'freight', p_amount: 1.005 }));
    expect((await costOf(inPlan)).freight).toBe(1.01); // เก็บ 2 ตำแหน่ง
  });

  it('additions need the main freight, and it cannot be cleared under them; a new total replaces everything', async () => {
    const pl = await asRole('planner');
    const set = (p_field, p_amount) => pl.rpc('plan_set_cost', { p_job: inPlan, p_field, p_amount });
    expect(errOf(await set('freight', null))).toBe('ลบค่าขนส่งเพิ่มเติมของตู้นี้ก่อน แล้วจึงลบค่าขนส่ง');
    expect(errOf(await set('freight', 9999999))).toBe('ค่าขนส่งรวมต้องไม่เกิน 9,999,999 บาท');
    expect(ok(await set('freight_total', 23000))).toMatchObject({ freight: 23000, extra: null, overweight: null, overnight: null });
    ok(await set('freight', null));
    expect(errOf(await set('overnight', 500))).toBe('ใส่ค่าขนส่งก่อน แล้วจึงใส่ค่าขนส่งเพิ่มเติม');
    ok(await set('freight', 100));
    ok(await set('overweight', 50));
  });

  it('clearing every box removes the row', async () => {
    const pl = await asRole('planner');
    for (const f of ['overweight', 'freight']) ok(await pl.rpc('plan_set_cost', { p_job: inPlan, p_field: f, p_amount: null }));
    expect(await costOf(inPlan)).toMatchObject({ freight: null, extra: null, advance: 3000 });
    const r = ok(await pl.rpc('plan_set_cost', { p_job: inPlan, p_field: 'advance', p_amount: null }));
    expect(r).toMatchObject({ job_id: inPlan, freight: null, extra: null, advance: null });
    expect(await costOf(inPlan)).toBeUndefined();
  });
});
