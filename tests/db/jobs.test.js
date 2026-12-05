import { describe, it, expect, afterAll } from 'vitest';
import { asRole, sql, cleanup } from './helpers.js';

const bkkYYMM = () => {
  const d = new Date(Date.now() + 7 * 3600e3);
  return String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, '0');
};

const full = {
  kind: 'TR', customer: 'TEST ลูกค้า', service_type: 'Import Cons', description: 'Used car', bl_no: 'TESTBL001',
  effective_date: '2026-12-10', origin: 'LCH', destination: 'MSFZ', container_no: 'TEST1234567',
};

describe('jobs: numbers and status', () => {
  afterAll(cleanup);

  it('two parallel job_create calls get distinct TR numbers for this Bangkok month', async () => {
    const sale = await asRole('sale');
    const [a, b] = await Promise.all([
      sale.rpc('job_create', { p: full }),
      sale.rpc('job_create', { p: { ...full, container_no: 'TEST7654321' } }),
    ]);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    const re = new RegExp(`^TR${bkkYYMM()}\\d{4}$`);
    expect(a.data.job_no).toMatch(re);
    expect(b.data.job_no).toMatch(re);
    expect(a.data.job_no).not.toBe(b.data.job_no);
    expect(a.data.status).toBe('draft');
  });

  it('missing required fields gives wait_info; SV numbers use SV prefix', async () => {
    const sale = await asRole('sale');
    const tr = await sale.rpc('job_create', { p: { ...full, container_no: '' } });
    expect(tr.data.status).toBe('wait_info');
    const sv = await sale.rpc('job_create', { p: { ...full, kind: 'SV', container_no: null } });
    expect(sv.data.job_no).toMatch(/^SV\d{8}$/);
    expect(sv.data.status).toBe('draft');
  });

  it('cancelled job number is not reused', async () => {
    const sale = await asRole('sale');
    const first = (await sale.rpc('job_create', { p: full })).data;
    const c = await sale.rpc('job_cancel', { p_id: first.id });
    expect(c.error).toBeNull();
    const next = (await sale.rpc('job_create', { p: full })).data;
    expect(next.job_no).not.toBe(first.job_no);
    expect(Number(next.job_no.slice(-4))).toBeGreaterThan(Number(first.job_no.slice(-4)));
    const [row] = await sql('select status from public.jobs where id = $1', [first.id]);
    expect(row.status).toBe('cancelled');
  });

  it('job_update recomputes status and is refused once sent', async () => {
    const sale = await asRole('sale');
    const j = (await sale.rpc('job_create', { p: { ...full, bl_no: '' } })).data;
    expect(j.status).toBe('wait_info');
    const u = await sale.rpc('job_update', { p_id: j.id, p: { bl_no: 'TESTBL002' } });
    expect(u.error).toBeNull();
    expect(u.data.status).toBe('draft');
    expect(u.data.bl_no).toBe('TESTBL002');
    await sql(`update public.jobs set status = 'sent' where id = $1`, [j.id]);
    const s = await sale.rpc('job_update', { p_id: j.id, p: { bl_no: 'X' } });
    expect(s.error).not.toBeNull();
    const cx = await sale.rpc('job_cancel', { p_id: j.id });
    expect(cx.error).not.toBeNull();
  });

  it('readiness role cannot create jobs; clients cannot write jobs directly', async () => {
    const rd = await asRole('readiness');
    const r = await rd.rpc('job_create', { p: full });
    expect(r.error).not.toBeNull();
    const sale = await asRole('sale');
    const ins = await sale.from('jobs').insert({ job_no: 'TR00000000', kind: 'TR', status: 'draft' });
    expect(ins.error).not.toBeNull();
    const sel = await rd.from('jobs').select('id').limit(1);
    expect(sel.error).toBeNull();
  });

  it('job_lines writable by sale only while the job is draft', async () => {
    const sale = await asRole('sale');
    const j = (await sale.rpc('job_create', { p: full })).data;
    const line = { job_id: j.id, sort: 1, revenue_type: 'ค่าขนส่ง', unit: 1, unit_price: 23000, vat_rate: 0, wht_rate: 1 };
    const ok = await sale.from('job_lines').insert(line);
    expect(ok.error).toBeNull();
    const acc = await asRole('account');
    expect((await acc.from('job_lines').insert(line)).error).not.toBeNull();
    await sql(`update public.jobs set status = 'checked' where id = $1`, [j.id]);
    expect((await sale.from('job_lines').insert(line)).error).not.toBeNull();
  });
});
