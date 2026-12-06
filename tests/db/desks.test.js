// Sale แยก 2 ฝั่ง: งานจาก KOLA (บทบาท sale_kola) / งานทั่วไป (บทบาท sale) · บัญชีแยกคิวตามฝั่ง
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { anon, sql, asRole, cleanup } from './helpers.js';

const KEY = randomUUID();
const tag = randomUUID().slice(0, 8).toUpperCase();
const CUSTOMER = `TEST ลูกค้า ${tag}`;
const ok = (r) => { if (r.error) throw r.error; return r.data; };
const msg = (r) => r.error?.message || '';
let kolaSale; let sale; let acc; let adm;

// งาน KOLA ที่ Sale KOLA เติมข้อมูลครบแล้วและตรวจแล้ว
async function kolaJob(n) {
  ok(await anon().rpc('kola_receive_plan', { p_key: KEY, p_rows: [{
    source_ref: `TEST-${tag}-${n}`, plan_date: '2099-08-10', customer: CUSTOMER, bl_no: `TESTBL${tag}`, container_no: `TSTU${tag.slice(0, 4)}${n}`,
    destination: 'MSFZ',
  }] }));
  const [j] = await sql(`select id, job_no, desk from public.jobs where source = 'KOLA' and source_ref = $1`, [`TEST-${tag}-${n}`]);
  ok(await kolaSale.rpc('job_update', { p_id: j.id, p: { service_type: 'Import Cons', description: 'Used car', origin: 'LCH', customer: CUSTOMER } }));
  ok(await kolaSale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
  ok(await kolaSale.rpc('job_check', { p_ids: [j.id] }));
  return j;
}

async function generalJob(n) {
  const j = ok(await sale.rpc('job_create', { p: {
    kind: 'TR', customer: CUSTOMER, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
    effective_date: '2099-08-10', origin: 'LCH', destination: 'MSFZ', container_no: `TSTV${tag.slice(0, 4)}${n}`,
  } }));
  ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
  ok(await sale.rpc('job_check', { p_ids: [j.id] }));
  return j;
}

describe('sale desks', () => {
  beforeAll(async () => {
    await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [createHash('sha256').update(KEY).digest('hex')]);
    kolaSale = await asRole('sale_kola');
    sale = await asRole('sale');
    acc = await asRole('account');
    adm = await asRole('admin');
  });
  afterAll(cleanup);

  it('each job belongs to a desk by its source', async () => {
    const k = await kolaJob(1);
    const g = await generalJob(1);
    expect(k.desk).toBe('kola');
    const [row] = await sql(`select desk from public.jobs where id = $1`, [g.id]);
    expect(row.desk).toBe('general');
  });

  it('Sale งานทั่วไป cannot edit a KOLA job, and Sale KOLA cannot open or edit general jobs', async () => {
    const k = await kolaJob(2);
    const g = await generalJob(2);
    expect(msg(await sale.rpc('job_uncheck', { p_id: k.id }))).toContain('Sale KOLA');
    expect(msg(await kolaSale.rpc('job_uncheck', { p_id: g.id }))).toContain('Sale งานทั่วไป');
    expect(msg(await kolaSale.rpc('job_create', { p: { kind: 'SV', customer: CUSTOMER } }))).toContain('Sale งานทั่วไป');
    // job_lines ของงานอีกฝั่งแก้ไม่ได้ (draft ของ KOLA)
    ok(await kolaSale.rpc('job_uncheck', { p_id: k.id }));
    const r = await sale.from('job_lines').update({ unit_price: 9 }).eq('job_id', k.id).select();
    expect(r.error?.message || (r.data.length === 0 ? 'blocked' : '')).toBeTruthy();
    const [l] = await sql(`select unit_price::float p from public.job_lines where job_id = $1`, [k.id]);
    expect(l.p).not.toBe(9);
    // ฝั่งเดียวกันทำได้ตามปกติ และ Sale KOLA ใช้รูปแบบรายได้ได้
    ok(await kolaSale.from('job_lines').update({ unit_price: 1500 }).eq('job_id', k.id));
    expect((await kolaSale.from('revenue_profiles').select('id').limit(1)).error).toBeNull();
  });

  it('one invoice request never mixes desks; the request and its batch carry the desk', async () => {
    const k = await kolaJob(3);
    const g = await generalJob(3);
    expect(msg(await adm.rpc('request_invoice', { p_job_ids: [k.id, g.id], p_child_ids: [], p_credit_days: 7 }))).toContain('คนละฝั่ง');
    expect(msg(await sale.rpc('request_invoice', { p_job_ids: [k.id], p_child_ids: [], p_credit_days: 7 }))).toContain('Sale KOLA');

    const rk = ok(await kolaSale.rpc('request_invoice', { p_job_ids: [k.id], p_child_ids: [], p_credit_days: 7 }));
    const rg = ok(await sale.rpc('request_invoice', { p_job_ids: [g.id], p_child_ids: [], p_credit_days: 7 }));
    expect(rk.desk).toBe('kola');
    expect(rg.desk).toBe('general');
    ok(await acc.rpc('request_approve', { p_id: rk.id }));
    ok(await acc.rpc('request_approve', { p_id: rg.id }));
    expect(msg(await acc.rpc('office_batch_create', { p_request_ids: [rk.id, rg.id] }))).toContain('คนละฝั่ง');
    const b = ok(await acc.rpc('office_batch_create', { p_request_ids: [rk.id] }));
    expect(b.desk).toBe('kola');

    ok(await acc.rpc('request_set_invoice', { p_id: rk.id, p_invoice_no: `TEST-BL${tag}0001`, p_pdf_path: `${rk.id}/x.pdf` }));
    ok(await acc.rpc('request_confirm', { p_id: rk.id }));
    expect(msg(await sale.rpc('request_send_customer', { p_id: rk.id }))).toContain('Sale KOLA');
    ok(await kolaSale.rpc('request_send_customer', { p_id: rk.id }));
  });
});
