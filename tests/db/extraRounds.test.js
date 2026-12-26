import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

// หน้า งานทั้งหมด: ตู้ที่ยืนยันแพลนแล้วทุกวัน (all_jobs) + ตั้งเบิกรอบ 2 ขึ้นไปของรถร่วม (job_extra_rounds · ผู้ใช้กำหนด 26 ธ.ค. 69)
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const errOf = (r) => r.error?.message || '';
const tag = randomUUID().slice(0, 6).toUpperCase();
const BANK = `TEST BANK ${tag}`;
const D1 = '2099-03-10';
const D2 = '2099-03-11';
const DRAFT = '2099-04-15';
const ACC = { tax_name: 'TEST ผู้เสียภาษี', account_name: 'TEST บัญชี', bank: BANK, account_no: '111-1' };
const round = (over = {}) => ({ item: 'ค่าคืนตู้', amount: 1500, wht_rate: 1, account: ACC, ...over });

let partner, partner2, company;
let a, b, c, d; // a,b = รถร่วม D1 / D2 · c = รถบริษัท D2 · d = รถร่วม วันที่ยังไม่ยืนยัน
const rpc = async (role, fn, args) => (await asRole(role)).rpc(fn, args);
const list = async (p = {}, role = 'planner') => ok(await rpc(role, 'all_jobs', { p: { q: `TESTBL${tag}`, ...p } }));
const rowOf = (r, id) => r.rows.find((x) => x.id === id);

describe('all confirmed containers and extra rounds', () => {
  beforeAll(async () => {
    const sale = await asRole('sale');
    const mk = async (day, n) => {
      const j = ok(await sale.rpc('job_create', { p: {
        kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
        effective_date: day, eta: '2099-03-01', shipping_line: 'TEST LINE', pod: 'A0', cargo_weight_kg: 7000, origin: 'LCH', destination: 'MSFZ', container_no: `TST_${tag}${n}`,
      } }));
      ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
      ok(await sale.rpc('job_check', { p_ids: [j.id] }));
      return j.id;
    };
    [a, b, c, d] = [await mk(D1, 1), await mk(D2, 2), await mk(D2, 3), await mk(DRAFT, 4)];
    [partner, partner2] = await sql(`select id, name, plate_text from public.drivers where kind = 'partner' and active order by code limit 2`);
    [company] = await sql(`select id, name from public.drivers where kind = 'company' and active and employment = 'employed' order by code limit 1`);
    for (const [id, drv] of [[a, partner], [b, partner], [c, company], [d, partner]]) {
      await sql('update public.jobs set driver_id = $2 where id = $1', [id, drv.id]);
    }
    const pl = await asRole('planner');
    ok(await pl.rpc('plan_set_cost', { p_job: a, p_field: 'freight_total', p_amount: 22500 }));
    ok(await pl.rpc('plan_set_cost', { p_job: b, p_field: 'freight_total', p_amount: 10000 }));
    ok(await pl.rpc('plan_set_cost', { p_job: c, p_field: 'advance', p_amount: 4000 }));
    for (const day of [D1, D2]) ok(await pl.rpc('plan_confirm', { p_date: day }));
  });
  afterAll(async () => {
    await sql(`delete from public.job_extra_rounds r using public.payment_accounts p where p.id = r.account_id and p.bank = $1`, [BANK]).catch(() => {});
    await sql('delete from public.payment_accounts where bank = $1', [BANK]);
    await cleanup();
  });

  it('lists every confirmed day in one list, newest first, with round 1 after WHT; draft days are left out', async () => {
    const r = await list();
    expect(r.rows.map((x) => x.id)).toEqual([b, c, a]);
    expect(rowOf(r, a)).toMatchObject({ date: D1, state: 'confirmed', container_no: `TST_${tag}1`, first: { amount: 22500, rate: 1, net: 22275 }, rounds: [] });
    expect(rowOf(r, a).driver).toMatchObject({ id: partner.id, kind: 'partner' });
    expect(rowOf(r, c).first).toMatchObject({ amount: 4000, rate: 0, net: 4000 });
    expect(r).toMatchObject({ count: 3, first_total: 22275 + 9900 + 4000, extra_total: 0 });
  });

  it('round 1 keeps freight, overweight and overnight apart and adds them up; the row carries what the table and the hover box show', async () => {
    const pl = await asRole('planner');
    ok(await pl.rpc('plan_set_cost', { p_job: a, p_field: 'overnight', p_amount: 500 }));
    ok(await pl.rpc('plan_set_weight', { p_job: a, p_kg: 11090 }));
    // งาน KOLA: Shipper และน้ำหนักรวม BL ที่ส่งมาซ้ำทุกตู้
    await sql(`update public.jobs set source = 'KOLA', source_data = '{"shipper":"TEST SHIPPER"}' where id = any($1)`, [[a, b]]);
    const r = await list({ q: 'test shipper' });
    const x = rowOf(r, a);
    expect(x.first).toEqual({ amount: 23000, rate: 1, net: 22770, freight: 22500, overweight: null, overnight: 500 });
    expect(x).toMatchObject({ shipper: 'TEST SHIPPER', description: 'Used car', eta: '2099-03-01', shipping_line: 'TEST LINE', origin: 'LCH', pod: 'A0',
      cargo_weight_kg: 7000, bl_weights: [7000, 7000], actual_kg: 11090 });
    expect(rowOf(await list(), c)).toMatchObject({ shipper: null, bl_weights: null, actual_kg: null });
    await sql('update public.jobs set source = null, source_data = null where id = any($1)', [[a, b]]);
    ok(await pl.rpc('plan_set_cost', { p_job: a, p_field: 'overnight', p_amount: null }));
  });

  it('pages without changing the totals, and filters by month, truck type and literal text', async () => {
    const p1 = await list({ limit: 2 });
    const p2 = await list({ limit: 2, offset: 2 });
    expect(p1.rows.map((x) => x.id)).toEqual([b, c]);
    expect(p2.rows.map((x) => x.id)).toEqual([a]);
    expect(p1.count).toBe(3);
    expect(p1.first_total).toBe(p2.first_total);
    expect((await list({ month: '2099-03' })).count).toBe(3);
    expect((await list({ month: '2099-04' })).count).toBe(0);
    expect((await list({ kind: 'company' })).rows.map((x) => x.id)).toEqual([c]);
    expect((await list({ kind: 'partner' })).count).toBe(2);
    expect((await list({ q: `tst_${tag}1` })).rows.map((x) => x.id)).toEqual([a]);
    expect((await list({ q: `TST%${tag}` })).count).toBe(0); // % ไม่ใช่ตัวแทนอักขระ
  });

  it('Senior and Manager add rounds 2 and 3; the driver, account and amount after WHT are kept', async () => {
    const r2 = ok(await rpc('planner', 'job_round_save', { p_job: a, p_round: null, p: round() }));
    expect(r2.no).toBe(2);
    const r3 = ok(await rpc('manager', 'job_round_save', { p_job: a, p_round: null, p: round({ item: 'ค่าค้างคืน', amount: 100.55, wht_rate: 3 }) }));
    expect(r3.no).toBe(3);
    const r = await list({ extra: true });
    expect(r.rows.map((x) => x.id)).toEqual([a]);
    expect(r.extra_total).toBe(1485 + 97.53);
    expect(r.rows[0].rounds).toHaveLength(2);
    expect(r.rows[0].rounds[0]).toMatchObject({ no: 2, item: 'ค่าคืนตู้', amount: 1500, rate: 1, net: 1485,
      driver_name: partner.name.trim(), account: ACC, cancelled_at: null });
    expect(r.rows[0].rounds[0].by_name).toBeTruthy();
  });

  it('rounds added at the same time still get different numbers', async () => {
    const res = await Promise.all([1, 2, 3].map(() => rpc('planner', 'job_round_save', { p_job: b, p_round: null, p: round() })));
    expect(res.map((r) => ok(r).no).sort()).toEqual([2, 3, 4]);
  });

  it('a round can be edited, then cancelled: it stays visible, is not counted, cannot change, and its number is not reused', async () => {
    const [r2] = rowOf(await list(), a).rounds;
    ok(await rpc('planner', 'job_round_save', { p_job: a, p_round: r2.id, p: round({ amount: 2000, wht_rate: 0 }) }));
    expect(rowOf(await list(), a).rounds[0]).toMatchObject({ no: 2, amount: 2000, net: 2000 });
    const r3 = rowOf(await list(), a).rounds[1];
    ok(await rpc('manager', 'job_round_cancel', { p_round: r3.id }));
    const after = await list({ q: `TST_${tag}1` });
    expect(after.rows[0].rounds[1].cancelled_at).toBeTruthy();
    expect(after.rows[0].rounds[1].cancelled_by).toBeTruthy();
    expect(after.extra_total).toBe(2000);
    expect(errOf(await rpc('planner', 'job_round_save', { p_job: a, p_round: r3.id, p: round() }))).toBe('รอบนี้ยกเลิกแล้ว');
    expect(errOf(await rpc('planner', 'job_round_cancel', { p_round: r3.id }))).toBe('รอบนี้ยกเลิกแล้ว');
    expect(ok(await rpc('planner', 'job_round_save', { p_job: a, p_round: null, p: round() })).no).toBe(4);
  });

  it('refuses company trucks, unconfirmed days and incomplete values', async () => {
    const add = async (job, over) => errOf(await rpc('planner', 'job_round_save', { p_job: job, p_round: null, p: round(over) }));
    expect(await add(c)).toBe('ตั้งเบิกเพิ่มได้เฉพาะรถร่วม');
    expect(await add(d)).toBe('ตั้งเบิกเพิ่มได้เมื่อยืนยันแพลนของวันนั้นแล้ว');
    expect(await add(a, { item: '  ' })).toBe('กรุณาใส่รายการที่เบิก');
    for (const amount of [0, -1, 10000000, null]) expect(await add(a, { amount })).toBe('ยอดเงินต้องมากกว่า 0 และไม่เกิน 9,999,999 บาท');
    expect(await add(a, { wht_rate: 5 })).toBe('เลือกอัตราหัก ณ ที่จ่าย 0%, 1% หรือ 3%');
    expect(await add(a, { account: { ...ACC, account_no: '' } })).toBe('กรุณาเลือกบัญชีรับเงิน');
    expect(await add(a, { account: null })).toBe('กรุณาเลือกบัญชีรับเงิน');
  });

  it('Officer and account read only; Sale reads nothing; nobody writes the table directly', async () => {
    for (const role of ['readiness', 'account', 'sale']) {
      expect((await rpc(role, 'job_round_save', { p_job: a, p_round: null, p: round() })).error?.code).toBe('42501');
      const id = (await sql('select id from public.job_extra_rounds where job_id = $1 limit 1', [a]))[0].id;
      expect((await rpc(role, 'job_round_cancel', { p_round: id })).error?.code).toBe('42501');
    }
    expect((await list({}, 'readiness')).count).toBe(3);
    expect((await list({}, 'account')).count).toBe(3);
    expect((await rpc('sale', 'all_jobs', { p: {} })).error?.code).toBe('42501');
    expect(ok(await (await asRole('sale')).from('job_extra_rounds').select('id').eq('job_id', a))).toHaveLength(0);
    const direct = await (await asRole('planner')).from('job_extra_rounds').update({ amount: 1 }).eq('job_id', a).select('id');
    expect(direct.error?.code).toBe('42501');
  });

  it('a later driver change leaves the round with its own driver', async () => {
    await sql('update public.jobs set driver_id = $2 where id = $1', [b, partner2.id]);
    const x = rowOf(await list(), b);
    expect(x.driver.id).toBe(partner2.id);
    expect(x.rounds[0].driver_name).toBe(partner.name.trim());
  });

  it('after the day is reopened or the job cancelled, only containers with an active round stay, marked, without round 1', async () => {
    ok(await rpc('planner', 'plan_reopen', { p_date: D2 }));
    const r = await list();
    expect(r.rows.map((x) => x.id)).toEqual([b, a]); // c ไม่มีรอบเพิ่ม → ออกจากหน้า
    expect(rowOf(r, b)).toMatchObject({ state: 'reopened', first: null });
    expect(r.first_total).toBe(22275);
    expect(errOf(await rpc('planner', 'job_round_save', { p_job: b, p_round: null, p: round() }))).toBe('ตั้งเบิกเพิ่มได้เมื่อยืนยันแพลนของวันนั้นแล้ว');
    await sql(`update public.jobs set status = 'cancelled' where id = $1`, [b]);
    expect(rowOf(await list(), b).state).toBe('cancelled');
  });
});
