import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

const rnd = () => randomUUID().slice(0, 8);
const invNo = () => `TEST-BL${rnd()}`;

// Job ที่ตรวจแล้ว (checked) ของลูกค้าที่กำหนด
async function checkedJobs(sale, customer, n = 1) {
  const ids = [];
  for (let i = 0; i < n; i++) {
    const j = await sale.rpc('job_create', { p: {
      kind: 'TR', customer, service_type: 'Import Cons', description: 'Used car', bl_no: 'TESTBL', effective_date: '2026-12-10',
      origin: 'LCH', destination: 'MSFZ', container_no: `TEST${rnd()}`,
    } });
    if (j.error) throw j.error;
    await sale.rpc('job_apply_profile', { p_job: j.data.id, p_profile: null });
    const c = await sale.rpc('job_check', { p_ids: [j.data.id] });
    if (c.error) throw c.error;
    ids.push(j.data.id);
  }
  return ids;
}

const status = async (id) => (await sql('select status from public.invoice_requests where id = $1', [id]))[0].status;
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };

// ตั้งแต่ขอ จนยืนยันเลขใบแจ้งหนี้
async function toConfirmed(sale, acc, jobIds, childIds = []) {
  const rq = ok(await sale.rpc('request_invoice', { p_job_ids: jobIds, p_child_ids: childIds, p_credit_days: 7 }));
  ok(await acc.rpc('request_approve', { p_id: rq.id }));
  const b = ok(await acc.rpc('office_batch_create', { p_request_ids: [rq.id] }));
  ok(await acc.rpc('office_batch_set_excel', { p_batch: b.id, p_path: `exports/${b.batch_no}.xlsx` }));
  ok(await acc.rpc('request_set_invoice', { p_id: rq.id, p_invoice_no: invNo(), p_pdf_path: `invoices/${rq.req_no}.pdf` }));
  ok(await acc.rpc('request_confirm', { p_id: rq.id }));
  return rq;
}

describe('invoice requests and office batches', () => {
  afterAll(cleanup);

  it('full path: request → approve → batch → invoice no → confirm → send → paid', async () => {
    const sale = await asRole('sale');
    const acc = await asRole('account');
    const cust = `TEST ลูกค้า ${rnd()}`;
    const jobs = await checkedJobs(sale, cust, 2);
    const rq = ok(await sale.rpc('request_invoice', { p_job_ids: jobs, p_child_ids: [], p_credit_days: 7 }));
    expect(rq.req_no).toMatch(/^RQ\d{6}\d{3}$/);
    expect(rq.customer).toBe(cust);
    const js = await sql('select status from public.jobs where id = any($1)', [jobs]);
    expect(js.every((j) => j.status === 'sent')).toBe(true);

    ok(await acc.rpc('request_approve', { p_id: rq.id }));
    const b = ok(await acc.rpc('office_batch_create', { p_request_ids: [rq.id] }));
    expect(b.batch_no).toMatch(/^SB\d{8}\d{4}$/);
    expect(await status(rq.id)).toBe('at_office');
    const no = `TEST-BL202611300001-${rnd()}`;
    ok(await acc.rpc('request_set_invoice', { p_id: rq.id, p_invoice_no: no, p_pdf_path: 'invoices/x.pdf' }));
    expect(await status(rq.id)).toBe('numbered');
    ok(await acc.rpc('request_confirm', { p_id: rq.id }));
    expect(await status(rq.id)).toBe('confirmed');
    ok(await sale.rpc('request_send_customer', { p_id: rq.id }));
    expect(await status(rq.id)).toBe('sent_customer');
    ok(await acc.rpc('request_mark_paid', { p_id: rq.id }));
    expect(await status(rq.id)).toBe('paid');
    const rj = await sql('select job_id from public.request_jobs where request_id = $1', [rq.id]);
    expect(rj.map((r) => r.job_id).sort()).toEqual([...jobs].sort());
  });

  it('merge two confirmed invoices into a new one; children become merged with merged_into', async () => {
    const sale = await asRole('sale');
    const acc = await asRole('account');
    const cust = `TEST ลูกค้า ${rnd()}`;
    const a = await toConfirmed(sale, acc, await checkedJobs(sale, cust));
    const b = await toConfirmed(sale, acc, await checkedJobs(sale, cust));
    const m = await toConfirmed(sale, acc, [], [a.id, b.id]);
    const rows = await sql('select id, status, merged_into from public.invoice_requests where id = any($1) order by req_no', [[a.id, b.id]]);
    expect(rows.every((r) => r.status === 'merged' && r.merged_into === m.id)).toBe(true);
    const rj = await sql('select count(*)::int n from public.request_jobs where request_id = $1', [m.id]);
    expect(rj[0].n).toBe(2);
    // ใบที่ถูกรวมแล้วรวมซ้ำไม่ได้
    const again = await sale.rpc('request_invoice', { p_job_ids: [], p_child_ids: [a.id], p_credit_days: 7 });
    expect(again.error).not.toBeNull();
  });

  it('a paid invoice cannot be merged', async () => {
    const sale = await asRole('sale');
    const acc = await asRole('account');
    const cust = `TEST ลูกค้า ${rnd()}`;
    const a = await toConfirmed(sale, acc, await checkedJobs(sale, cust));
    ok(await sale.rpc('request_send_customer', { p_id: a.id }));
    ok(await acc.rpc('request_mark_paid', { p_id: a.id }));
    const b = await toConfirmed(sale, acc, await checkedJobs(sale, cust));
    const r = await sale.rpc('request_invoice', { p_job_ids: [], p_child_ids: [a.id, b.id], p_credit_days: 7 });
    expect(r.error).not.toBeNull();
  });

  it('request_return puts jobs back to draft', async () => {
    const sale = await asRole('sale');
    const acc = await asRole('account');
    const jobs = await checkedJobs(sale, `TEST ลูกค้า ${rnd()}`);
    const rq = ok(await sale.rpc('request_invoice', { p_job_ids: jobs, p_child_ids: [], p_credit_days: 7 }));
    ok(await acc.rpc('request_return', { p_id: rq.id, p_reason: 'ราคาผิด' }));
    expect(await status(rq.id)).toBe('returned');
    const [j] = await sql('select status from public.jobs where id = $1', [jobs[0]]);
    expect(j.status).toBe('draft');
  });

  it('concurrent request_invoice for the same job: exactly one succeeds', async () => {
    const s1 = await asRole('sale');
    const s2 = await asRole('sale', 't_sale2');
    const jobs = await checkedJobs(s1, `TEST ลูกค้า ${rnd()}`);
    const res = await Promise.all([
      s1.rpc('request_invoice', { p_job_ids: jobs, p_child_ids: [], p_credit_days: 7 }),
      s2.rpc('request_invoice', { p_job_ids: jobs, p_child_ids: [], p_credit_days: 7 }),
    ]);
    expect(res.filter((r) => !r.error)).toHaveLength(1);
    expect(res.find((r) => r.error).error.message).toMatch(/[ก-๙]/);
    const [{ n }] = await sql(`select count(*)::int n from public.invoice_request_items i join public.invoice_requests r on r.id = i.request_id
                               where i.job_id = $1 and r.status not in ('returned', 'merged')`, [jobs[0]]);
    expect(n).toBe(1);
  });

  it('duplicate invoice_no is refused and the row is unchanged', async () => {
    const sale = await asRole('sale');
    const acc = await asRole('account');
    const cust = `TEST ลูกค้า ${rnd()}`;
    const a = await toConfirmed(sale, acc, await checkedJobs(sale, cust));
    const [{ invoice_no: used }] = await sql('select invoice_no from public.invoice_requests where id = $1', [a.id]);
    const rq = ok(await sale.rpc('request_invoice', { p_job_ids: await checkedJobs(sale, cust), p_child_ids: [], p_credit_days: 7 }));
    ok(await acc.rpc('request_approve', { p_id: rq.id }));
    ok(await acc.rpc('office_batch_create', { p_request_ids: [rq.id] }));
    const r = await acc.rpc('request_set_invoice', { p_id: rq.id, p_invoice_no: used, p_pdf_path: 'invoices/y.pdf' });
    expect(r.error?.message).toBe('เลขใบแจ้งหนี้นี้มีในระบบแล้ว');
    const [row] = await sql('select status, invoice_no, pdf_path from public.invoice_requests where id = $1', [rq.id]);
    expect(row).toEqual({ status: 'at_office', invoice_no: null, pdf_path: null });
  });

  it('sale cannot approve; two customers cannot be mixed; clients cannot write directly', async () => {
    const sale = await asRole('sale');
    const a = await checkedJobs(sale, `TEST ลูกค้า ${rnd()}`);
    const b = await checkedJobs(sale, `TEST ลูกค้า ${rnd()}`);
    expect((await sale.rpc('request_invoice', { p_job_ids: [...a, ...b], p_child_ids: [], p_credit_days: 7 })).error).not.toBeNull();
    const rq = ok(await sale.rpc('request_invoice', { p_job_ids: a, p_child_ids: [], p_credit_days: 7 }));
    expect((await sale.rpc('request_approve', { p_id: rq.id })).error).not.toBeNull();
    const upd = await sale.from('invoice_requests').update({ status: 'approved' }).eq('id', rq.id).select();
    expect(upd.data ?? []).toHaveLength(0);
    expect(await status(rq.id)).toBe('requested');
  });
});
