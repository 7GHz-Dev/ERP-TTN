// ใบเคลียร์: หลักฐานรวมต่องาน (advance_clearance) · รายการค่าใช้จ่ายไม่ต้องแนบไฟล์ · แก้วันที่เบิก
// ไม่เขียนข้อมูลจริง: ทดสอบสิทธิ์ / การตรวจข้อมูล และทดสอบ trigger ใน DO block ที่ raise ปิดท้าย (rollback)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql, asRole, cleanup } from './helpers.js';

const NOPE = '00000000-0000-0000-0000-000000000000';
describe('advance clearance evidence + voucher date', () => {
  let account, sale;
  beforeAll(async () => { [account, sale] = await Promise.all([asRole('account'), asRole('sale')]); });
  afterAll(async () => { await cleanup(); });

  it('only accounting saves combined evidence, and only for a job with an advance', async () => {
    const s = await sale.rpc('advance_clearance_save', { p_job: NOPE, p_evidence: [], p_order: [] });
    expect(s.error?.message).toBe('ไม่มีสิทธิ์บันทึกใบเคลียร์');
    const a = await account.rpc('advance_clearance_save', { p_job: NOPE, p_evidence: [], p_order: [] });
    expect(a.error?.message).toBe('ไม่พบยอดเงินทดรองของงานนี้');
  });

  it('rejects evidence files that are not stored under the job', async () => {
    const [job] = await sql(`select job_id from public.company_advance_lines l where kind = 'advance'
      and not exists (select 1 from public.company_advance_lines x where x.job_id = l.job_id and x.office_status <> 'pending') limit 1`);
    if (!job) return;
    const r = await account.rpc('advance_clearance_save', { p_job: job.job_id, p_evidence: [{ path: 'other/x.pdf', name: 'x.pdf' }], p_order: [] });
    expect(r.error?.message).toBe('ไฟล์หลักฐานต้องเป็นของงานนี้ และไม่เกิน 20 ไฟล์');
  });

  it('accepts an expense line without its own files (rolled back)', async () => {
    const [job] = await sql(`select job_id from public.company_advance_lines where kind = 'advance' and not planned_only and office_status = 'pending' limit 1`);
    if (!job) return;
    const run = sql(`do $$ begin
      insert into public.company_advance_lines (job_id,kind,doc_date,ref,item,before_tax,vat,disallowed,note,receipt_type,original,attachments)
      values ('${job.job_id}','expense',current_date,'','zz-test',1,0,0,'','ใบเสร็จรับเงิน','waiting','[]');
      raise exception 'ROLLBACK-OK'; end $$`);
    await expect(run).rejects.toThrow('ROLLBACK-OK');
  });

  it('sale cannot read evidence; queue and delete policy know about combined evidence', async () => {
    expect((await sale.from('advance_clearance').select('job_id')).data).toEqual([]);
    const [{ d }] = await sql(`select pg_get_functiondef('public.company_advance_queue(text,text,integer)'::regprocedure) d`);
    expect(d).toContain('public.advance_clearance c');
    const [{ s }] = await sql(`select pg_get_functiondef('public.company_advance_send(uuid[])'::regprocedure) s`);
    expect(s).toContain('public.advance_clearance c');
    const [{ qual }] = await sql(`select qual from pg_policies where schemaname = 'storage' and policyname = 'advance_documents_delete_unlinked'`);
    expect(qual).toContain('advance_clearance');
  });

  it('allows one page-order entry per scanned page (up to 500)', async () => {
    const [{ d }] = await sql(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'advance_clearance_page_order_check'`);
    expect(d).toContain('<= 500');
    const [{ f }] = await sql(`select pg_get_functiondef('public.advance_clearance_save(uuid,jsonb,jsonb)'::regprocedure) f`);
    expect(f).toContain('jsonb_array_length(p_order) > 500');
  });

  it('only accounting changes the voucher date of an existing voucher', async () => {
    expect((await sale.rpc('advance_set_voucher_date', { p_line: NOPE, p_date: '2026-12-18' })).error?.message).toBe('ไม่มีสิทธิ์แก้ใบเบิก');
    expect((await account.rpc('advance_set_voucher_date', { p_line: NOPE, p_date: '2026-12-18' })).error?.message).toBe('ไม่พบใบเบิก');
  });
});
