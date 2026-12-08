import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { anon, asRole, sql, cleanup } from './helpers.js';

// รอบการส่งแพลนจาก ERP KOLA ที่รอ Sale KOLA รับทราบ (2026120715_kola_rounds.sql)
// ทุกรอบของการทดสอบมี id ขึ้นต้น TEST- และรับทราบด้วย p_ids เสมอ — ไม่แตะรอบจริงที่ค้างอยู่ในฐานข้อมูล
const KEY = randomUUID();
const tag = randomUUID().slice(0, 8).toUpperCase();
const BL = `TESTBL${tag}`;
const ref = (n) => `TEST-${tag}-${n}`;
const rid = (n) => `TEST-${tag}-R${n}`;
const row = (n, over = {}) => ({
  source_ref: ref(n), source_job_no: `KJ-${n}`, plan_date: '2099-12-20', customer: 'kola shipping', bl_no: BL,
  container_no: `TEST${tag}${n}`, weight_doc_kg: '12,500', port: 'B1', destination: 'msfz', shipping: 'NAMKANG', shipline: 'ONE',
  eta: '2099-12-15', pic: 'TEST PIC', ...over,
});
const op = (action, rows = [], over = {}) => ({
  action, bl: BL, source: 'MAESOT FREEZONE', transportDate: '2099-12-20', fromDate: '', fields: {}, customer: 'TEST', boxes: rows.length,
  test: false, rows, ...over,
});
const receive = (n, ops, sentAt, key = KEY) => anon().rpc('kola_receive_round', { p_key: key, p_round: { id: rid(n), sent_at: sentAt, sent_by: 'TEST MAY', ops } });
const status = (...ns) => anon().rpc('kola_round_status', { p_key: KEY, p_ids: ns.map(rid) });
const jobs = () => sql(`select status, source_ref, bl_no, kola_cancelled_round r, to_char(effective_date, 'YYYY-MM-DD') d
  from public.jobs where source = 'KOLA' and source_ref like $1 order by source_ref`, [`TEST-${tag}-%`]);

describe('kola plan rounds', () => {
  let kola, general;
  beforeAll(async () => {
    const hash = createHash('sha256').update(KEY).digest('hex');
    await sql(`insert into public.integration_keys (name, key_hash, note) values ('KOLA', $1, 'test')`, [hash]);
    await sql(`insert into public.lookups (kind, code, label) values ('place', 'MSFZ', 'แม่สอดฟรีโซน') on conflict (kind, label) do nothing`);
    kola = await asRole('sale_kola');
    general = await asRole('sale');
  });
  afterAll(cleanup);

  it('a round waits: nothing changes until Sale KOLA acknowledges', async () => {
    const r = await receive(1, [op('add', [row(1), row(2)])], '2099-12-01T01:00:00Z');
    expect(r.error).toBeNull();
    expect(r.data).toEqual({ status: 'pending' });
    expect(await jobs()).toHaveLength(0);
    expect((await status(1)).data).toMatchObject([{ id: rid(1), status: 'pending' }]);
  });

  it('wrong key, bad rows and other roles are refused', async () => {
    expect((await receive(9, [], '2099-12-01T01:00:00Z', 'wrong')).error?.code).toBe('28000');
    expect((await receive(9, [op('add', [row(1, { container_no: '' })])], '2099-12-01T01:00:00Z')).error).not.toBeNull();
    expect((await receive(9, [op('add', [])], '2099-12-01T01:00:00Z')).error).not.toBeNull();
    expect((await general.rpc('kola_round_ack', { p_ids: [rid(1)] })).error?.code).toBe('42501');
    expect((await anon().rpc('kola_round_ack', { p_ids: [rid(1)] })).error).not.toBeNull();
    expect((await anon().from('kola_plan_rounds').select('id')).data ?? []).toHaveLength(0);
  });

  it('acknowledge applies the round and tells KOLA who did it', async () => {
    const r = await kola.rpc('kola_round_ack', { p_ids: [rid(1)] });
    expect(r.error).toBeNull();
    expect(r.data.done).toEqual([{ id: rid(1), summary: 'งานใหม่ 2' }]);
    expect((await jobs()).map((j) => [j.source_ref, j.status, j.d])).toEqual([[ref(1), 'draft', '2099-12-20'], [ref(2), 'draft', '2099-12-20']]);
    const [s] = (await status(1)).data;
    expect(s).toMatchObject({ status: 'acked', acked_by: 'ทดสอบ sale_kola', summary: 'งานใหม่ 2' });
    expect(s.acked_at).toBeTruthy();
    expect((await receive(1, [op('remove')], '2099-12-01T01:00:00Z')).data).toEqual({ status: 'acked' });
    expect((await jobs()).every((j) => j.status === 'draft')).toBe(true);
  });

  it('rounds apply in the order KOLA sent them: remove, then add back reopens the jobs', async () => {
    await receive(3, [op('add', [row(1), row(2)])], '2099-12-01T04:00:00Z');
    await receive(2, [op('remove')], '2099-12-01T03:00:00Z');
    const r = await kola.rpc('kola_round_ack', { p_ids: [rid(3), rid(2)] });
    expect(r.data.done).toEqual([{ id: rid(2), summary: 'ยกเลิก 2' }, { id: rid(3), summary: 'อัปเดต 2 · เปิดงานกลับ 2' }]);
    expect((await jobs()).map((j) => [j.status, j.r])).toEqual([['draft', null], ['draft', null]]);
  });

  it('a container KOLA dropped from the BL is cancelled; a job already sent to accounting is kept', async () => {
    await sql(`update public.jobs set status = 'sent' where source_ref = $1`, [ref(2)]);
    await receive(4, [op('move', [row(1, { plan_date: '2099-12-22' }), row(3, { plan_date: '2099-12-22' })], { fromDate: '2099-12-20', transportDate: '2099-12-22' })], '2099-12-01T05:00:00Z');
    const r = await kola.rpc('kola_round_ack', { p_ids: [rid(4)] });
    expect(r.data.done[0].summary).toMatch(/^งานใหม่ 1 · อัปเดต 1 · ยกเลิกไม่ได้ 1 \(ส่งบัญชีแล้ว: TR/);
    expect((await jobs()).map((j) => [j.source_ref, j.status, j.d])).toEqual([[ref(1), 'draft', '2099-12-22'], [ref(2), 'sent', '2099-12-20'], [ref(3), 'draft', '2099-12-22']]);
    await sql(`update public.jobs set status = 'draft' where source_ref = $1`, [ref(2)]);
    await receive(5, [op('edit', [row(1, { plan_date: '2099-12-22' }), row(3, { plan_date: '2099-12-22' })], { transportDate: '2099-12-22' })], '2099-12-01T06:00:00Z');
    expect((await kola.rpc('kola_round_ack', { p_ids: [rid(5)] })).data.done[0].summary).toBe('อัปเดต 2 · ยกเลิก 1');
    expect((await jobs()).find((j) => j.source_ref === ref(2))).toMatchObject({ status: 'cancelled', r: rid(5) });
  });

  it('a changed reference for the same container keeps the same job', async () => {
    const [{ id }] = await sql(`select id from public.jobs where source_ref = $1`, [ref(1)]);
    await receive(6, [op('edit', [row(1, { source_ref: ref('1B'), plan_date: '2099-12-22', bl_no: `${BL}A` }), row(3, { plan_date: '2099-12-22', bl_no: `${BL}A` })],
      { bl: `${BL}A`, prevBl: BL, transportDate: '2099-12-22' })], '2099-12-01T07:00:00Z');
    expect((await kola.rpc('kola_round_ack', { p_ids: [rid(6)] })).error).toBeNull();
    const [j] = await sql(`select source_ref, bl_no, status from public.jobs where id = $1`, [id]);
    expect(j).toEqual({ source_ref: ref('1B'), bl_no: `${BL}A`, status: 'draft' });
    expect((await jobs()).filter((x) => x.status !== 'cancelled')).toHaveLength(2);
  });

  // หน้ากลางแพลนลากตู้ของ KOLA ส่งชนิดสินค้า / PORT OF DISCHARGE มาด้วย (2026120816_kola_product_pod.sql)
  // Description / Origin ของ TTN เป็นตัวเลือกที่ใช้จับคู่รูปแบบรายได้ — รับเฉพาะค่าที่ตรงตัวเลือก นอกนั้นคงค่าเดิมและเก็บค่าที่ KOLA ส่งไว้ให้ Sale เห็น
  it('product / pod from KOLA fill Description / Origin when they match a TTN option; what Sale chose is kept', async () => {
    const BL2 = `${BL}P`;
    const DESC = `TEST DESC ${tag}`;
    const r2 = (n, over = {}) => row(n, { bl_no: BL2, ...over });
    const info = async (n) => (await sql(`select description, origin, source_data ->> 'product_raw' p, source_data ->> 'pod_raw' o
      from public.jobs where source_ref = $1`, [ref(n)]))[0];
    await sql(`insert into public.lookups (kind, label) values ('description', $1)`, [DESC]);
    try {
      await receive(7, [op('add', [r2(11, { product: ` ${DESC.toLowerCase()} `, pod: 'msfz' }), r2(12), r2(13, { product: 'Unknown goods', pod: 'Nowhere' })], { bl: BL2 })], '2099-12-01T08:00:00Z');
      expect((await kola.rpc('kola_round_ack', { p_ids: [rid(7)] })).error).toBeNull();
      expect(await info(11)).toEqual({ description: DESC, origin: 'MSFZ', p: null, o: null });
      expect(await info(12)).toEqual({ description: 'Used car', origin: 'LCH', p: null, o: null });   // ไม่ส่งมา = ค่าคงที่เดิม
      expect(await info(13)).toEqual({ description: 'Used car', origin: 'LCH', p: 'Unknown goods', o: 'Nowhere' });   // ไม่ตรงตัวเลือก

      await sql(`update public.jobs set description = 'Household goods' where source_ref = $1`, [ref(12)]);
      await sql(`update public.jobs set description = '', origin = null where source_ref = $1`, [ref(13)]);
      await receive(8, [op('edit', [r2(11), r2(12, { product: DESC, pod: 'MSFZ' }), r2(13, { product: DESC, pod: 'MSFZ' })], { bl: BL2 })], '2099-12-01T09:00:00Z');
      expect((await kola.rpc('kola_round_ack', { p_ids: [rid(8)] })).error).toBeNull();
      expect(await info(12)).toMatchObject({ description: 'Household goods', origin: 'LCH' });   // มีค่าอยู่แล้ว ไม่ทับ
      expect(await info(13)).toMatchObject({ description: DESC, origin: 'MSFZ', p: null });       // ช่องว่าง = เติมจาก KOLA
    } finally {
      await sql(`delete from public.lookups where kind = 'description' and label = $1`, [DESC]);
    }
  });
});
