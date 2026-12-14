import { describe, it, expect, afterAll } from 'vitest';
import { asRole, sql, cleanup } from './helpers.js';

const SERVICE_TYPES = ['Import Cons', 'Export Cons', 'Transit ตู้เปิด', 'Transit ตู้บรรจุ', 'Import Reefer', 'Export Reefer',
  'Import Open top', 'Export Open top'];

describe('fleet master data and seed', () => {
  afterAll(cleanup);

  it('seeds 10 employed company drivers bound to a head and trailer', async () => {
    const rows = await sql(`select d.code, d.employment, h.plate head, t.plate trail
                              from public.drivers d left join public.heads h on h.id = d.head_id
                              left join public.trailers t on t.head_id = h.id
                             where d.kind = 'company' order by d.code`);
    expect(rows.map((r) => r.code)).toEqual(['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10']);
    expect(rows.every((r) => r.employment === 'employed')).toBe(true);
    expect(rows[0]).toMatchObject({ head: '70-6588', trail: '70-6589' });
    expect(rows[9]).toMatchObject({ head: '71-3796', trail: '71-3801' });
  });

  it('กำพล แสงทิม is partner P14, not a company truck', async () => {
    // ข้อมูลรถร่วมมาจาก Google Sheet (ชีตเป็นหลัก) · จำนวนเปลี่ยนตามชีต
    const [p] = await sql(`select kind, name from public.drivers where code = 'P14'`);
    expect(p).toEqual({ kind: 'partner', name: 'กำพล แสงทิม' });
    const [{ n }] = await sql(`select count(*)::int n from public.drivers where kind = 'company' and name = 'กำพล แสงทิม'`);
    expect(n).toBe(0);
  });

  it('seeds 8 service types in the agreed order, places, customer, descriptions, revenue types', async () => {
    const st = await sql(`select label from public.lookups where kind = 'service_type' order by sort`);
    expect(st.map((r) => r.label)).toEqual(SERVICE_TYPES);
    const places = await sql(`select code, label from public.lookups where kind = 'place' order by sort`);
    expect(places).toEqual([
      { code: 'LCH', label: 'ท่าเรือแหลมฉบัง' }, { code: 'BKK', label: 'ท่าเรือกรุงเทพ' }, { code: 'MSFZ', label: 'แม่สอดฟรีโซน' },
    ]);
    const [c] = await sql(`select label, detail from public.lookups where kind = 'customer'`);
    expect(c).toEqual({ label: 'KOLA SHIPPING', detail: 'บริษัท โก่หล้าชิปปิ้ง จำกัด' });
    const [{ d }] = await sql(`select count(*)::int d from public.lookups where kind = 'description'`);
    expect(d).toBe(4);
    const [{ r }] = await sql(`select count(*)::int r from public.lookups where kind = 'revenue_type'`);
    expect(r).toBe(6);
  });

  it('sale cannot update drivers; Fleet Officer can (Senior Fleet views only since 14 ธ.ค. 69)', async () => {
    const sale = await asRole('sale');
    const s = await sale.from('drivers').update({ note: 'x' }).eq('code', 'C01').select();
    expect(s.data ?? []).toHaveLength(0);
    const officer = await asRole('readiness');
    const p = await officer.from('drivers').update({ note: null }).eq('code', 'C01').select();
    expect(p.error).toBeNull();
    expect(p.data).toHaveLength(1);
  });

  it('readiness can insert unavailability; sale cannot', async () => {
    const [d] = await sql(`select id from public.drivers where code = 'C02'`);
    const rd = await asRole('readiness');
    const ok = await rd.from('driver_unavailability').insert({ driver_id: d.id, date_from: '2026-12-10', date_to: '2026-12-11', reason: 'ลา' });
    expect(ok.error).toBeNull();
    const sale = await asRole('sale');
    const no = await sale.from('driver_unavailability').insert({ driver_id: d.id, date_from: '2026-12-10', date_to: '2026-12-10', reason: 'ลา' });
    expect(no.error).not.toBeNull();
  });

  it('sale cannot rebind trailers (fleet_set_trailer is Fleet Officer/admin)', async () => {
    const sale = await asRole('sale');
    const [h] = await sql(`select id from public.heads limit 1`);
    const r = await sale.rpc('fleet_set_trailer', { p_head: h.id, p_trailer: null });
    expect(r.error).not.toBeNull();
  });
});
