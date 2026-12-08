import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { anon, asRole, sql, cleanup } from './helpers.js';

// 2026120817_draft_gate.sql + 2026120818_draft_tools.sql
//   ส่งชุดงานไปหน้า Draft ใบแจ้งหนี้ · คัดลอกรายการราคา · งานตรวจแล้วขึ้น Transport plan
//   ERP KOLA ขอยกเลิกแพลนของงานที่ขึ้น Transport plan แล้ว = Fleet ยกเลิกก่อน แล้ว Sale ยืนยัน
// ทุกรอบของการทดสอบมี id ขึ้นต้น TEST- และรับทราบด้วย p_ids เสมอ — ไม่แตะรอบจริงที่ค้างอยู่ในฐานข้อมูล
const KEY = randomUUID();
const tag = randomUUID().slice(0, 8).toUpperCase();
const BL = `TESTBL${tag}`;
const DAY = '2099-11-20';
const ref = (n) => `TEST-${tag}-${n}`;
const rid = (n) => `TEST-${tag}-R${n}`;
const row = (n) => ({
  source_ref: ref(n), source_job_no: `KJ-${n}`, plan_date: DAY, customer: 'kola shipping', bl_no: BL,
  container_no: `TEST${tag}${n}`, destination: 'msfz', shipper: 'TEST SHIPPER', pic: 'TEST PIC',
});
const op = (action, rows = []) => ({ action, bl: BL, transportDate: DAY, fromDate: '', fields: {}, customer: 'TEST', boxes: rows.length, test: false, rows });
const receive = (n, ops) => anon().rpc('kola_receive_round', { p_key: KEY, p_round: { id: rid(n), sent_at: `2099-11-01T0${n}:00:00Z`, sent_by: 'TEST', ops } });
const jobs = () => sql(`select id, job_no, status, plan_cancel c, plan_cancel_round cr, kola_cancelled_round r, driver_id d
  from public.jobs where source = 'KOLA' and source_ref like $1 order by source_ref`, [`TEST-${tag}-%`]);
const msg = (r) => r.error?.message || '';

describe('KOLA asks to cancel a plan that is already on the Transport plan', () => {
  let kola, planner, a, b;
  beforeAll(async () => {
    await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [createHash('sha256').update(KEY).digest('hex')]);
    await sql(`insert into public.lookups (kind, code, label) values ('place', 'MSFZ', 'แม่สอดฟรีโซน') on conflict (kind, label) do nothing`);
    kola = await asRole('sale_kola');
    planner = await asRole('planner');
    expect((await receive(1, [op('add', [row(1), row(2)])])).error).toBeNull();
    expect((await kola.rpc('kola_round_ack', { p_ids: [rid(1)] })).error).toBeNull();
    [a, b] = await jobs();
    expect([a.status, b.status]).toEqual(['draft', 'draft']);
  });
  afterAll(cleanup);

  it('a checked job is on the Transport plan before it is sent to accounting', async () => {
    expect((await kola.rpc('job_apply_profile', { p_job: a.id, p_profile: null })).error).toBeNull();
    expect((await kola.rpc('job_check', { p_ids: [a.id] })).error).toBeNull();
    const [d] = await sql(`select id from public.drivers where active order by code limit 1`);
    const saved = await planner.rpc('plan_save', { p_date: DAY, p_rows: [{ job_id: a.id, driver_id: d?.id || '' }] });
    expect(saved.error).toBeNull();
    // งานที่ยังเป็น Draft ไม่อยู่ในแพลน
    expect(msg(await planner.rpc('plan_save', { p_date: DAY, p_rows: [{ job_id: b.id, driver_id: '' }] }))).toContain('ไม่อยู่ในแพลนวันนี้');
  });

  it('acknowledging the cancel round marks the planned job and cancels the unplanned one', async () => {
    expect((await receive(2, [op('remove')])).error).toBeNull();
    const r = await kola.rpc('kola_round_ack', { p_ids: [rid(2)] });
    expect(r.error).toBeNull();
    expect(r.data.done[0].summary).toContain('ยกเลิก 1');
    expect(r.data.done[0].summary).toContain(`รอ Fleet ยกเลิกแพลน 1 (${a.job_no})`);
    const [x, y] = await jobs();
    expect([x.status, x.c, x.cr]).toEqual(['checked', 'requested', rid(2)]);
    expect([y.status, y.c, y.r]).toEqual(['cancelled', null, rid(2)]);
  });

  it('while Fleet has not cancelled, Sale cannot cancel, pull back, invoice or confirm it', async () => {
    expect(msg(await kola.rpc('job_cancel', { p_id: a.id }))).toContain('ให้ Fleet กด "ยกเลิกแพลน" ก่อน');
    expect(msg(await kola.rpc('job_uncheck', { p_id: a.id }))).toContain('ให้ Fleet กด "ยกเลิกแพลน" ก่อน');
    expect(msg(await kola.rpc('request_invoice', { p_job_ids: [a.id], p_child_ids: [], p_credit_days: 30 }))).toContain('มีคำขอยกเลิกแพลนจาก ERP KOLA ค้างอยู่');
    expect(msg(await kola.rpc('plan_cancel_confirm', { p_id: a.id }))).toContain('Fleet ต้องกดยกเลิกแพลนก่อน');
    expect((await kola.rpc('plan_cancel_fleet', { p_id: a.id })).error?.code).toBe('42501');
    expect((await jobs())[0].status).toBe('checked');
  });

  it('Fleet cancels on the Transport plan → the job returns to the draft tab without its driver', async () => {
    expect((await planner.rpc('plan_cancel_fleet', { p_id: a.id })).error).toBeNull();
    const [x] = await jobs();
    expect([x.status, x.c, x.d]).toEqual(['draft', 'fleet_done', null]);
    expect(msg(await planner.rpc('plan_cancel_fleet', { p_id: a.id }))).toContain('ไม่มีคำขอยกเลิกแพลน');
    // รอยืนยันยกเลิก: ตรวจส่งต่อไม่ได้
    expect(msg(await kola.rpc('job_check', { p_ids: [a.id] }))).toContain('มีคำขอยกเลิกแพลนจาก ERP KOLA ค้างอยู่');
    expect((await planner.rpc('plan_cancel_confirm', { p_id: a.id })).error?.code).toBe('42501');
  });

  it('Sale confirms → cancelled as a KOLA cancellation, so KOLA can send it again', async () => {
    expect((await kola.rpc('plan_cancel_confirm', { p_id: a.id })).error).toBeNull();
    let [x] = await jobs();
    expect([x.status, x.c, x.cr, x.r]).toEqual(['cancelled', null, null, rid(2)]);
    expect((await receive(3, [op('add', [row(1), row(2)])])).error).toBeNull();
    expect((await kola.rpc('kola_round_ack', { p_ids: [rid(3)] })).error).toBeNull();
    [x] = await jobs();
    expect([x.status, x.r]).toEqual(['draft', null]);
  });

  it('KOLA sending the container again withdraws a pending cancel request', async () => {
    expect((await kola.rpc('job_check', { p_ids: [a.id] })).error).toBeNull();
    expect((await receive(4, [op('remove')])).error).toBeNull();
    expect((await kola.rpc('kola_round_ack', { p_ids: [rid(4)] })).error).toBeNull();
    expect((await jobs())[0].c).toBe('requested');
    expect((await receive(5, [op('add', [row(1), row(2)])])).error).toBeNull();
    expect((await kola.rpc('kola_round_ack', { p_ids: [rid(5)] })).error).toBeNull();
    const [x] = await jobs();
    expect([x.status, x.c, x.cr]).toEqual(['checked', null, null]);
  });
});

describe('draft tab tools', () => {
  const CUSTOMER = `TEST ลูกค้า ${tag}`;
  const p = (n, over = {}) => ({ kind: 'TR', customer: CUSTOMER, service_type: 'Import Cons', description: 'Used car', bl_no: `${BL}G`,
    effective_date: '2099-10-10', origin: 'LCH', destination: 'MSFZ', container_no: `TSTG${tag.slice(0, 6)}${n}`, ...over });
  let sale, j1, j2, j3;
  beforeAll(async () => {
    await sql(`insert into public.lookups (kind, label, sort) values ('customer', $1, 99)`, [CUSTOMER]);
    sale = await asRole('sale');
    j1 = (await sale.rpc('job_create', { p: p(1) })).data;
    j2 = (await sale.rpc('job_create', { p: p(2) })).data;
    j3 = (await sale.rpc('job_create', { p: p(3, { description: '' }) })).data;
  });
  afterAll(cleanup);

  it('jobs_to_draft marks Draft jobs once; waiting-for-info jobs and other roles are refused', async () => {
    expect(j1.to_draft_at ?? null).toBeNull();
    expect((await sale.rpc('jobs_to_draft', { p_ids: [j1.id, j2.id] })).data).toBe(2);
    expect((await sale.rpc('jobs_to_draft', { p_ids: [j1.id] })).data).toBe(0);
    expect(msg(await sale.rpc('jobs_to_draft', { p_ids: [j3.id] }))).toContain('ต้องเป็นงานสถานะ Draft');
    expect((await (await asRole('planner')).rpc('jobs_to_draft', { p_ids: [j1.id] })).error?.code).toBe('42501');
    expect((await (await asRole('sale_kola')).rpc('jobs_to_draft', { p_ids: [j1.id] })).error?.code).toBe('42501');
    const rows = await sql(`select to_draft_at is not null s from public.jobs where id = any($1) order by job_no`, [[j1.id, j2.id, j3.id]]);
    expect(rows.map((r) => r.s)).toEqual([true, true, false]);
  });

  it('job_lines_copy replaces price lines, unit, credit term and note on the selected Draft jobs', async () => {
    expect((await sale.rpc('job_apply_profile', { p_job: j1.id, p_profile: null })).error).toBeNull();
    expect((await sql(`select unit_label from public.job_lines where job_id = $1`, [j1.id]))[0].unit_label).toBe('ตู้');
    expect((await sale.from('job_lines').insert({ job_id: j1.id, sort: 2, revenue_type: 'ค่าบริการ', unit: 1, unit_label: 'BL', unit_price: 750, vat_rate: 7, wht_rate: 3 })).error).toBeNull();
    expect((await sale.rpc('job_update', { p_id: j1.id, p: { credit_days: 45, invoice_note: 'TEST หมายเหตุ' } })).error).toBeNull();
    expect((await sale.rpc('job_apply_profile', { p_job: j2.id, p_profile: null })).error).toBeNull();

    expect((await sale.rpc('job_lines_copy', { p_from: j1.id, p_to: [j2.id, j1.id] })).data).toBe(1);
    const lines = await sql(`select sort, revenue_type, unit::float unit, unit_label, unit_price::float price, vat_rate::float vat, wht_rate::float wht
      from public.job_lines where job_id = $1 order by sort`, [j2.id]);
    expect(lines).toEqual([
      { sort: 1, revenue_type: 'ค่าขนส่ง', unit: 1, unit_label: 'ตู้', price: 0, vat: 0, wht: 1 },
      { sort: 2, revenue_type: 'ค่าบริการ', unit: 1, unit_label: 'BL', price: 750, vat: 7, wht: 3 },
    ]);
    expect(await sql(`select credit_days, invoice_note from public.jobs where id = $1`, [j2.id])).toEqual([{ credit_days: 45, invoice_note: 'TEST หมายเหตุ' }]);

    // ปลายทางต้องเป็น Draft · ฝั่งอื่นคัดลอกไม่ได้
    expect(msg(await sale.rpc('job_lines_copy', { p_from: j1.id, p_to: [j3.id] }))).toContain('ไม่ใช่ Draft');
    expect(msg(await sale.rpc('job_lines_copy', { p_from: j1.id, p_to: [] }))).toContain('ยังไม่ได้เลือกงานปลายทาง');
    expect((await (await asRole('sale_kola')).rpc('job_lines_copy', { p_from: j1.id, p_to: [j2.id] })).error).not.toBeNull();
  });
});
