import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

const cond = () => ({ customer: `TEST ลูกค้า ${randomUUID().slice(0, 6)}`, origin: 'LCH', destination: 'MSFZ', service_type: 'Import Cons', description: 'Used car' });
const jobP = (c) => ({ kind: 'TR', ...c, bl_no: 'TESTBL', effective_date: '2026-12-10', container_no: 'TEST1111111' });

async function makeProfile(client, c, extra = {}) {
  const p = await client.from('revenue_profiles')
    .insert({ name: 'TEST รูปแบบ', quote_ref: 'QT202612040001', credit_days: 7, notes: 'ค้างคืน 500/คืน', ...c, ...extra })
    .select().single();
  if (p.error) throw p.error;
  const l = await client.from('revenue_profile_lines').insert({
    profile_id: p.data.id, sort: 1, revenue_type: 'ค่าขนส่ง', unit: 1, basis: 'excl', amount: 23000, unit_price: 23000, vat_rate: 0, wht_rate: 1,
  }).select().single();
  if (l.error) throw l.error;
  return { profile: p.data, line: l.data };
}

describe('revenue profiles and drafts', () => {
  afterAll(cleanup);

  it('a second active profile with identical conditions is refused in Thai', async () => {
    const sale = await asRole('sale');
    const c = cond();
    const a = await makeProfile(sale, c);
    const b = await makeProfile(sale, c);
    expect((await sale.rpc('profile_activate', { p_id: a.profile.id })).error).toBeNull();
    const r = await sale.rpc('profile_activate', { p_id: b.profile.id });
    expect(r.error?.message).toContain('มีรูปแบบรายได้ที่ใช้งานอยู่แล้วสำหรับเงื่อนไขนี้');
  });

  it('same conditions can be active together for different Shipper / PIC or for date ranges that do not overlap', async () => {
    const sale = await asRole('sale');
    const c = cond();
    const all = await makeProfile(sale, c);
    const shipper = await makeProfile(sale, c, { shipper: '  TEST SHIPPER  ', pic: 'TEST PIC' });
    const dec = await makeProfile(sale, c, { shipper: 'TEST SHIPPER', pic: 'TEST PIC', valid_from: '2026-12-01', valid_to: '2026-12-31' });
    const jan = await makeProfile(sale, c, { shipper: 'test shipper', pic: 'test pic', valid_from: '2027-01-01' });
    expect(shipper.profile.shipper).toBe('TEST SHIPPER');   // ตัดช่องว่างหัวท้าย
    for (const x of [all, dec, jan]) expect((await sale.rpc('profile_activate', { p_id: x.profile.id })).error).toBeNull();
    // ไม่จำกัดวันที่ = ทับทุกช่วงของ Shipper / PIC เดียวกัน (ไม่สนตัวพิมพ์)
    expect((await sale.rpc('profile_activate', { p_id: shipper.profile.id })).error?.message).toContain('ช่วงวันที่มีผลทับกัน');
    const overlap = await makeProfile(sale, c, { shipper: 'TEST SHIPPER', pic: 'TEST PIC', valid_from: '2026-12-31', valid_to: '2027-01-15' });
    expect((await sale.rpc('profile_activate', { p_id: overlap.profile.id })).error?.message).toContain('ช่วงวันที่มีผลทับกัน');
    const bad = await sale.from('revenue_profiles').insert({ name: 'TEST', ...c, valid_from: '2026-12-31', valid_to: '2026-12-01' });
    expect(bad.error?.message).toContain('revenue_profiles_valid_range');
  });

  it('job_apply_profile copies the lines, credit and notes; later profile edits do not touch the job', async () => {
    const sale = await asRole('sale');
    const c = cond();
    const { profile, line } = await makeProfile(sale, c);
    await sale.rpc('profile_activate', { p_id: profile.id });
    const job = (await sale.rpc('job_create', { p: jobP(c) })).data;
    const r = await sale.rpc('job_apply_profile', { p_job: job.id, p_profile: profile.id });
    expect(r.error).toBeNull();
    const lines = await sql('select revenue_type, unit::float u, unit_price::float p, vat_rate::float v, wht_rate::float w from public.job_lines where job_id = $1', [job.id]);
    expect(lines).toEqual([{ revenue_type: 'ค่าขนส่ง', u: 1, p: 23000, v: 0, w: 1 }]);
    const [j] = await sql('select credit_days, invoice_note, profile_id from public.jobs where id = $1', [job.id]);
    expect(j).toEqual({ credit_days: 7, invoice_note: 'ค้างคืน 500/คืน', profile_id: profile.id });
    await sale.from('revenue_profile_lines').update({ unit_price: 99999, amount: 99999 }).eq('id', line.id);
    const [after] = await sql('select unit_price::float p from public.job_lines where job_id = $1', [job.id]);
    expect(after.p).toBe(23000);
  });

  it('job_apply_profile with no profile gives the default line', async () => {
    const sale = await asRole('sale');
    const job = (await sale.rpc('job_create', { p: { ...jobP(cond()), kind: 'SV', container_no: null } })).data;
    expect((await sale.rpc('job_apply_profile', { p_job: job.id, p_profile: null })).error).toBeNull();
    const lines = await sql('select revenue_type, unit::float u, unit_price::float p from public.job_lines where job_id = $1', [job.id]);
    expect(lines).toEqual([{ revenue_type: 'ค่าบริการ', u: 1, p: 0 }]);
    const [j] = await sql('select credit_days from public.jobs where id = $1', [job.id]);
    expect(j.credit_days).toBe(30);
  });

  it('job_check needs at least one line; account cannot check; uncheck returns to draft', async () => {
    const sale = await asRole('sale');
    const bare = (await sale.rpc('job_create', { p: jobP(cond()) })).data;
    expect((await sale.rpc('job_check', { p_ids: [bare.id] })).error).not.toBeNull();
    await sale.rpc('job_apply_profile', { p_job: bare.id, p_profile: null });
    const acc = await asRole('account');
    expect((await acc.rpc('job_check', { p_ids: [bare.id] })).error).not.toBeNull();
    expect((await sale.rpc('job_check', { p_ids: [bare.id] })).error).toBeNull();
    let [j] = await sql('select status from public.jobs where id = $1', [bare.id]);
    expect(j.status).toBe('checked');
    expect((await sale.rpc('job_uncheck', { p_id: bare.id })).error).toBeNull();
    [j] = await sql('select status from public.jobs where id = $1', [bare.id]);
    expect(j.status).toBe('draft');
  });

  it('readiness cannot write profiles', async () => {
    const rd = await asRole('readiness');
    const r = await rd.from('revenue_profiles').insert({ name: 'TEST x', ...cond() });
    expect(r.error).not.toBeNull();
  });
});
