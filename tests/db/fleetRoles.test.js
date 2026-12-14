import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

// 3 ตำแหน่งของหน้า Transport plan: Senior Fleet (planner) · Fleet Officer (readiness) · Fleet Manager (manager = ทั้งสองอย่าง)
// และน้ำหนักจริงต่อตู้ (job_weights) ที่บันทึกผ่าน plan_set_weight เท่านั้น
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const day = `2099-0${1 + Math.floor(Math.random() * 9)}-${String(10 + Math.floor(Math.random() * 18))}`;
const BOUNDS = 'น้ำหนักจริงต้องมากกว่า 0 และไม่เกิน 99,999 กก.';

let sent = [];   // ส่งบัญชีแล้ว (อยู่ในแพลน)
let checked;     // ตรวจแล้ว ยังไม่ส่งบัญชี (อยู่ในแพลน)
let notInPlan;   // ยังไม่ตรวจ
const weightOf = async (id) => (await sql('select kg::float8 kg, by_name from public.job_weights where job_id = $1', [id]))[0];

describe('fleet roles and actual weight', () => {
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
    for (let i = 0; i < 2; i++) sent.push(await mk());
    checked = await mk();
    notInPlan = await mk();
    ok(await sale.rpc('job_check', { p_ids: [...sent, checked] }));
    ok(await sale.rpc('request_invoice', { p_job_ids: sent, p_child_ids: [], p_credit_days: 7 }));
  });
  afterAll(cleanup);

  it('Fleet Manager can do Senior work: plan_save works', async () => {
    const m = await asRole('manager');
    ok(await m.rpc('plan_save', { p_date: day, p_rows: [{ job_id: sent[0], driver_id: null, plan_service_type: 'Import Cons' }] }));
  });

  it('Fleet Officer saves the actual weight; who saved it is kept', async () => {
    const rd = await asRole('readiness');
    const r = ok(await rd.rpc('plan_set_weight', { p_job: sent[0], p_kg: 12345.5 }));
    expect(Number(r.kg)).toBe(12345.5);
    expect(r.job_id).toBe(sent[0]);
    expect(r.at).toBeTruthy();
    const w = await weightOf(sent[0]);
    expect(w.kg).toBe(12345.5);
    expect(w.by_name).toBeTruthy();
    expect(r.by_name).toBe(w.by_name);
  });

  it('a container that Sale checked but has not sent to accounting is on the plan too', async () => {
    const rd = await asRole('readiness');
    ok(await rd.rpc('plan_set_weight', { p_job: checked, p_kg: 8000 }));
    expect((await weightOf(checked)).kg).toBe(8000);
  });

  // Senior Fleet แก้น้ำหนักจริงได้ด้วย (ผู้ใช้กำหนด 14 ธ.ค. 69)
  it('Senior Fleet, Fleet Manager and admin can set the weight; Sale and account cannot', async () => {
    ok(await (await asRole('planner')).rpc('plan_set_weight', { p_job: sent[1], p_kg: 500 }));
    expect((await weightOf(sent[1])).kg).toBe(500);
    ok(await (await asRole('manager')).rpc('plan_set_weight', { p_job: sent[1], p_kg: 1000 }));
    ok(await (await asRole('admin')).rpc('plan_set_weight', { p_job: sent[1], p_kg: 2000 }));
    for (const role of ['sale', 'sale_kola', 'account']) {
      const r = await (await asRole(role)).rpc('plan_set_weight', { p_job: sent[1], p_kg: 3000 });
      expect(r.error?.message, role).toBe('ไม่มีสิทธิ์กรอกน้ำหนักจริง');
    }
    expect((await weightOf(sent[1])).kg).toBe(2000);
  });

  it('the weight must be more than 0 and at most 99,999', async () => {
    const rd = await asRole('readiness');
    for (const kg of [0, -5, 100000]) {
      expect((await rd.rpc('plan_set_weight', { p_job: sent[1], p_kg: kg })).error?.message, String(kg)).toBe(BOUNDS);
    }
    ok(await rd.rpc('plan_set_weight', { p_job: sent[1], p_kg: 99999 }));
    expect((await weightOf(sent[1])).kg).toBe(99999);
  });

  it('null clears the weight', async () => {
    const rd = await asRole('readiness');
    const r = ok(await rd.rpc('plan_set_weight', { p_job: sent[1], p_kg: null }));
    expect(r.kg).toBeNull();
    expect(await weightOf(sent[1])).toBeUndefined();
  });

  it('a container that is not on the plan is refused', async () => {
    const r = await (await asRole('readiness')).rpc('plan_set_weight', { p_job: notInPlan, p_kg: 5000 });
    expect(r.error?.message).toBe('ตู้นี้ไม่อยู่ใน Transport plan');
    expect(await weightOf(notInPlan)).toBeUndefined();
  });

  it('job_weights is readable by everyone but cannot be written directly', async () => {
    const rd = await asRole('readiness');
    expect((await rd.from('job_weights').insert({ job_id: notInPlan, kg: 1 })).error).not.toBeNull();
    await rd.from('job_weights').update({ kg: 1 }).eq('job_id', sent[0]);
    expect((await weightOf(sent[0])).kg).toBe(12345.5);
    const seen = ok(await (await asRole('sale')).from('job_weights').select('kg').eq('job_id', sent[0]));
    expect(seen.map((x) => Number(x.kg))).toEqual([12345.5]);
  });

  it('job_weights is in the realtime publication', async () => {
    const rows = await sql(`select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'job_weights'`);
    expect(rows).toHaveLength(1);
  });
});
