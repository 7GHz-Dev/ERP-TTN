// fleet_sync: ชีตเป็นหลัก · รันใน transaction ในฐานะผู้ใช้ทดสอบแล้ว rollback ทุกครั้ง ข้อมูลรถจริงไม่ถูกแตะ
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { asRole, idOf, cleanup, sql } from './helpers.js';

let client;
let C01 = ''; // ชื่อจริงของ C01 — เปลี่ยนได้ จึงอ่านจากฐานข้อมูล
beforeAll(async () => {
  C01 = (await sql(`select name from public.drivers where code = 'C01'`))[0].name.trim();
  SHEET.company[0].name = C01;
  await asRole('readiness');
  await asRole('planner');
  await asRole('sale');
  client = new pg.Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();
});
afterAll(async () => {
  await client?.end();
  await sql(`delete from public.drivers where kind = 'partner' and name like 'TEST%'`);
  await cleanup();
});

// เรียก fn ในฐานะผู้ใช้ (role authenticated + jwt sub) ภายใน transaction ที่ rollback เสมอ
async function asUserRolledBack(username, fn) {
  await client.query('begin');
  try {
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: idOf(username), role: 'authenticated' })]);
    await client.query('set local role authenticated');
    return await fn((text, params) => client.query(text, params).then((r) => r.rows));
  } finally {
    await client.query('rollback');
  }
}

const SHEET = {
  company: [
    // คนเดิม สลับไปใช้หาง 70-6591 · คนใหม่กับหัว/หางใหม่
    { name: 'C01 (ชื่อจริงใส่ใน beforeAll)', phone: '090-111-1111', head: { plate: '70-6588', province: 'ตาก' }, trailer: { plate: '70-6591', province: 'ตาก' } },
    { name: 'TEST คนใหม่', phone: null, head: { plate: 'TEST-H1', province: 'ตาก' }, trailer: { plate: 'TEST-T1', province: null } },
  ],
  partners: [
    { name: 'กำพล แสงทิม', plate_text: '73-3947 สมุทรปราการ - 73-3948 สมุทรปราการ', phone: '063-000-0000', note: null,
      payee: { payee_type: 'บุคคล', tax_name: 'TEST ผู้เสียภาษี', account_name: 'TEST ชื่อบัญชี', bank: 'TEST ธนาคาร', account_no: '000-0-00000-0' } },
    { name: 'TEST ร่วมใหม่', plate_text: '99-9999', phone: null, note: 'รับอิสระ' },
  ],
};

describe('fleet_sync (the sheet is the master copy)', () => {
  it('makes the fleet match the sheet; anything not in the sheet is turned off, never deleted', async () => {
    await asUserRolledBack('t_readiness', async (q) => {
      // นับจากข้อมูลจริงตอนนี้ (มาจากชีตจริง) · SHEET มีรถร่วมเดิมแค่ กำพล แสงทิม
      const [now] = await q(`select (select count(*)::int from public.drivers where kind = 'partner' and active) active_partners,
                                    (select count(*)::int from public.drivers where kind = 'partner') partners,
                                    public.fleet_next_code('P') next_p`);
      const [{ fleet_sync: r }] = await q('select public.fleet_sync($1::jsonb)', [JSON.stringify(SHEET)]);
      expect(r).toEqual({
        company_added: 1, company_updated: 1, company_resigned: 9, heads_added: 1, trailers_added: 1,
        heads_off: 9, trailers_off: 9, partners_added: 1, partners_updated: 1, partners_off: now.active_partners - 1,
      });
      const company = await q(`select d.code, d.name, d.phone, d.employment, h.plate head, t.plate trail
                                 from public.drivers d left join public.heads h on h.id = d.head_id
                                 left join public.trailers t on t.head_id = h.id
                                where d.kind = 'company' and d.employment = 'employed' order by d.code`);
      expect(company).toEqual([
        { code: 'C01', name: C01, phone: '090-111-1111', employment: 'employed', head: '70-6588', trail: '70-6591' },
        { code: 'C11', name: 'TEST คนใหม่', phone: null, employment: 'employed', head: 'TEST-H1', trail: 'TEST-T1' },
      ]);
      const [c02] = await q(`select employment, head_id from public.drivers where code = 'C02'`);
      expect(c02).toEqual({ employment: 'resigned', head_id: null });
      const [h] = await q(`select active from public.heads where plate = '70-6590'`);
      expect(h.active).toBe(false);
      const partners = await q(`select code, name, plate_text, phone, note, active from public.drivers where kind = 'partner' and active order by code`);
      expect(partners).toEqual([
        { code: 'P14', name: 'กำพล แสงทิม', plate_text: '73-3947 สมุทรปราการ - 73-3948 สมุทรปราการ', phone: '063-000-0000', note: null, active: true },
        { code: now.next_p, name: 'TEST ร่วมใหม่', plate_text: '99-9999', phone: null, note: 'รับอิสระ', active: true },
      ].sort((a, b) => a.code.localeCompare(b.code)));
      const [{ n }] = await q(`select count(*)::int n from public.drivers where kind = 'partner'`);
      expect(n).toBe(now.partners + 1);
      // ข้อมูลผู้รับเงินของรถร่วมตามชีต · แถวที่ชีตไม่ให้มา = ไม่มีข้อมูลผู้รับเงิน
      const payees = await q(`select d.name, y.payee_type, y.tax_name, y.account_name, y.bank, y.account_no
                                from public.partner_payees y join public.drivers d on d.id = y.driver_id
                               where d.name in ('กำพล แสงทิม', 'TEST ร่วมใหม่')`);
      expect(payees).toEqual([{ name: 'กำพล แสงทิม', payee_type: 'บุคคล', tax_name: 'TEST ผู้เสียภาษี', account_name: 'TEST ชื่อบัญชี',
        bank: 'TEST ธนาคาร', account_no: '000-0-00000-0' }]);
    });
  });

  it('running the same sheet twice changes nothing the second time', async () => {
    await asUserRolledBack('t_readiness', async (q) => {
      await q('select public.fleet_sync($1::jsonb)', [JSON.stringify(SHEET)]);
      const [{ fleet_sync: r }] = await q('select public.fleet_sync($1::jsonb)', [JSON.stringify(SHEET)]);
      expect(r).toEqual({
        company_added: 0, company_updated: 2, company_resigned: 0, heads_added: 0, trailers_added: 0,
        heads_off: 0, trailers_off: 0, partners_added: 0, partners_updated: 2, partners_off: 0,
      });
    });
  });

  it('codes keep counting past the padding (P1000, not a cut-off P10)', async () => {
    await asUserRolledBack('t_readiness', async (q) => {
      await q(`insert into public.drivers (code, kind, name) values ('P999', 'partner', 'TEST เก้าสิบเก้า')`);
      await q('select public.fleet_sync($1::jsonb)', [JSON.stringify({ ...SHEET, partners: [...SHEET.partners, { name: 'TEST เก้าสิบเก้า' }] })]);
      const [p] = await q(`select code from public.drivers where name = 'TEST ร่วมใหม่'`);
      expect(p.code).toBe('P1000');
    });
  });

  it('only Fleet Officer (+ Fleet Manager) and admin may sync; Senior Fleet views only', async () => {
    for (const u of ['t_sale', 't_planner']) {
      await expect(asUserRolledBack(u, (q) => q('select public.fleet_sync($1::jsonb)', [JSON.stringify(SHEET)])), u)
        .rejects.toThrow('ไม่มีสิทธิ์แก้ข้อมูลรถ');
    }
  });
});

describe('partner payee data (bank accounts)', () => {
  it('Fleet Officer writes it, Senior Fleet and account read it, other roles see nothing and account cannot change it', async () => {
    const officer = await asRole('readiness');
    const { data: d, error: e1 } = await officer.from('drivers').insert({ code: 'PT01', kind: 'partner', name: 'TEST ผู้รับเงิน' }).select('id').single();
    expect(e1).toBeNull();
    const row = { driver_id: d.id, payee_type: 'นิติบุคคล', tax_name: 'TEST หจก.', account_name: 'TEST หจก.', bank: 'TEST ธนาคาร', account_no: '000-0-00000-0' };
    expect((await officer.from('partner_payees').upsert(row)).error).toBeNull();

    const account = await asRole('account');
    const seen = await account.from('partner_payees').select('account_no').eq('driver_id', d.id);
    expect(seen.data).toEqual([{ account_no: '000-0-00000-0' }]);
    await account.from('partner_payees').update({ account_no: '999' }).eq('driver_id', d.id);
    expect((await account.from('partner_payees').insert({ ...row, driver_id: d.id })).error).not.toBeNull();
    const [after] = await sql('select account_no from public.partner_payees where driver_id = $1', [d.id]);
    expect(after.account_no).toBe('000-0-00000-0');

    const senior = await asRole('planner');
    expect((await senior.from('partner_payees').select('account_no').eq('driver_id', d.id)).data).toEqual([{ account_no: '000-0-00000-0' }]);
    await senior.from('partner_payees').update({ account_no: '999' }).eq('driver_id', d.id);
    expect((await sql('select account_no from public.partner_payees where driver_id = $1', [d.id]))[0].account_no).toBe('000-0-00000-0');
    for (const role of ['sale', 'sale_kola']) {
      const c = await asRole(role);
      expect((await c.from('partner_payees').select('driver_id')).data, role).toEqual([]);
    }
    // Fleet Manager ทำได้ทุกอย่างของ Fleet Officer — เห็นข้อมูลผู้รับเงินรถร่วมด้วย
    const fm = await asRole('manager');
    expect((await fm.from('partner_payees').select('account_no').eq('driver_id', d.id)).data).toEqual([{ account_no: '000-0-00000-0' }]);
  });
});
