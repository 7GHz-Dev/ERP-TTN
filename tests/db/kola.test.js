import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { anon, sql, cleanup } from './helpers.js';

const KEY = randomUUID();
const tag = randomUUID().slice(0, 8);
const row = (n, over = {}) => ({
  source_ref: `TEST-${tag}-${n}`, source_job_no: `KJ-${n}`, plan_date: '2026-12-20', customer: 'kola shipping',
  bl_no: `TESTBL${n}`, container_no: `TEST000000${n}`, weight_doc_kg: '12500', port: 'B1', destination: 'msfz',
  job_type: 'IMPORT', shipping: 'NAMKANG', return_due_date: '2026-12-28', shipper: 'S', shipline: 'ONE',
  vessel: 'V', eta: '2026-12-15', eta_official: true, do_status: 'OK', dem_free_until: '2026-12-22', det_days: 7,
  bl_containers: 2, ...over,
});
const call = (rows, key = KEY) => anon().rpc('kola_receive_plan', { p_key: key, p_rows: rows });

describe('kola_receive_plan', () => {
  beforeAll(async () => {
    const hash = createHash('sha256').update(KEY).digest('hex');
    await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [hash]);
    await sql(`insert into public.lookups (kind, code, label) values ('customer', null, 'KOLA SHIPPING'), ('place', 'MSFZ', 'แม่สอดฟรีโซน')
               on conflict (kind, label) do nothing`);
  });
  afterAll(cleanup);

  it('inserts new containers as TR jobs with the fixed KOLA values', async () => {
    const r = await call([row(1), row(2, { customer: 'Unknown Co', destination: 'Nowhere' })]);
    expect(r.error).toBeNull();
    expect(r.data).toEqual({ inserted: 2, updated: 0, locked: 0 });
    const jobs = await sql(`select *, to_char(effective_date, 'YYYY-MM-DD') d from public.jobs where source = 'KOLA' and source_ref like $1 order by source_ref`, [`TEST-${tag}-%`]);
    expect(jobs).toHaveLength(2);
    const [a, b] = jobs;
    expect(a.job_no).toMatch(/^TR\d{8}$/);
    // งานจาก KOLA ใช้ค่าเดียวกันเสมอ: Import Cons / Used car / KOLA SHIPPING / LCH
    expect(a).toMatchObject({ service_type: 'Import Cons', description: 'Used car', customer: 'KOLA SHIPPING', origin: 'LCH' });
    expect(b).toMatchObject({ service_type: 'Import Cons', description: 'Used car', customer: 'KOLA SHIPPING', origin: 'LCH' });
    expect(a.status).toBe('draft'); // ครบทุกช่องที่ต้องมีแล้ว
    expect(b.status).toBe('wait_info'); // ยังขาดปลายทาง
    expect(a.kind).toBe('TR');
    expect(a.destination).toBe('MSFZ');
    expect(a.source_data.customer_raw).toBeUndefined();
    expect(a.bl_no).toBe('TESTBL1');
    expect(a.container_no).toBe('TEST0000001');
    expect(Number(a.cargo_weight_kg)).toBe(12500);
    expect(a.pod).toBe('B1');
    expect(a.shipping_agent).toBe('NAMKANG');
    expect(a.shipping_line).toBe('ONE');
    expect(a.source_job_no).toBe('KJ-1');
    expect(a.d).toBe('2026-12-20');
    expect(b.destination).toBeNull();
    expect(b.source_data.customer_raw).toBe('Unknown Co');
    expect(b.source_data.destination_raw).toBe('Nowhere');
    expect(b.source_data.job_type).toBe('IMPORT');
  });

  it('same payload again updates', async () => {
    const r = await call([row(1), row(2, { customer: 'Unknown Co', destination: 'Nowhere' })]);
    expect(r.data).toEqual({ inserted: 0, updated: 2, locked: 0 });
  });

  it('a resend fills the fixed values that are empty, keeps what Sale changed, and moves a complete job to Draft', async () => {
    const ref = `TEST-${tag}-5`;
    await call([row(5, { customer: '', destination: 'Nowhere' })]);
    const [j] = await sql(`select id, status, customer from public.jobs where source_ref = $1`, [ref]);
    expect(j).toMatchObject({ status: 'wait_info', customer: 'KOLA SHIPPING' });
    // Sale เปลี่ยน Service Type เอง · ลบ Origin · เติมปลายทาง
    await sql(`update public.jobs set service_type = 'Import Reefer', origin = null, destination = 'MSFZ' where id = $1`, [j.id]);
    expect((await call([row(5, { customer: '', destination: 'Nowhere' })])).data).toEqual({ inserted: 0, updated: 1, locked: 0 });
    const [k] = await sql(`select status, service_type, description, customer, origin, destination from public.jobs where id = $1`, [j.id]);
    expect(k).toEqual({ status: 'draft', service_type: 'Import Reefer', description: 'Used car', customer: 'KOLA SHIPPING', origin: 'LCH', destination: 'MSFZ' });
  });

  it('pic (CUSTOMER ในชีตของ KOLA) → PIC · weight_doc_kg (WEIGHT น้ำหนักรวม) → Cargo Weight · a resend without them keeps the values', async () => {
    const ref = `TEST-${tag}-6`;
    await call([row(6, { pic: '  TEST ลูกค้า ก  ', weight_doc_kg: 40180 })]);
    const get = async () => (await sql(`select pic, cargo_weight_kg::float w from public.jobs where source_ref = $1`, [ref]))[0];
    expect(await get()).toEqual({ pic: 'TEST ลูกค้า ก', w: 40180 });
    await call([row(6, { pic: 'TEST ลูกค้า ข', weight_doc_kg: '41,000.5' })]);
    expect(await get()).toEqual({ pic: 'TEST ลูกค้า ข', w: 41000.5 });
    await call([row(6, { pic: '', weight_doc_kg: null })]);
    expect(await get()).toEqual({ pic: 'TEST ลูกค้า ข', w: 41000.5 });
  });

  it('a resend does not pull a checked job back to Draft', async () => {
    const [j] = await sql(`select id from public.jobs where source_ref = $1`, [`TEST-${tag}-5`]);
    await sql(`update public.jobs set status = 'checked' where id = $1`, [j.id]);
    await call([row(5)]);
    expect((await sql(`select status from public.jobs where id = $1`, [j.id]))[0].status).toBe('checked');
  });

  it('kola resend locked: cancelled or confirmed-plan jobs keep their date and are not reopened', async () => {
    const [a] = await sql(`select id from public.jobs where source_ref = $1`, [`TEST-${tag}-1`]);
    const [b] = await sql(`select id from public.jobs where source_ref = $1`, [`TEST-${tag}-2`]);
    await sql(`update public.jobs set status = 'cancelled' where id = $1`, [a.id]);
    await sql(`update public.jobs set status = 'checked' where id = $1`, [b.id]); // อยู่ในแพลนแล้ว · งานรอข้อมูล / Draft ไม่ล็อก (2026122501)
    await sql(`insert into public.plan_days (plan_date, status, confirmed_at) values ('2026-12-20', 'confirmed', now())
               on conflict (plan_date) do update set status = 'confirmed'`);
    const r = await call([row(1, { plan_date: '2026-12-24', bl_no: 'TESTBLNEW' }), row(2, { plan_date: '2026-12-24' })]);
    expect(r.data).toEqual({ inserted: 0, updated: 0, locked: 2 });
    const rows = await sql(`select id, status, to_char(effective_date, 'YYYY-MM-DD') d, kola_resent_after_cancel k, bl_no
                            from public.jobs where id in ($1, $2) order by source_ref`, [a.id, b.id]);
    expect(rows[0]).toMatchObject({ status: 'cancelled', d: '2026-12-20', k: true, bl_no: 'TESTBLNEW' });
    expect(rows[1]).toMatchObject({ d: '2026-12-20', k: false });
  });

  it('wrong key → 28000', async () => {
    const r = await call([row(9)], 'wrong-key');
    expect(r.error?.code).toBe('28000');
  });

  it('more than 500 rows or a row without container_no → error', async () => {
    const many = Array.from({ length: 501 }, (_, i) => row(100 + i));
    expect((await call(many)).error).not.toBeNull();
    expect((await call([row(8, { container_no: '' })])).error).not.toBeNull();
  });
});
