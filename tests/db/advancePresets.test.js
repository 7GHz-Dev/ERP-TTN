// รายการประจำของใบเคลียร์: บัญชีตั้งค่าได้ · Sale อ่าน/เขียนไม่ได้ · VAT มีแค่ 0 หรือ 7% · ยอดต้องมากกว่า 0
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql, asRole, cleanup } from './helpers.js';

const LABEL = 'zz-test ค่าเข้าท่า';
describe('advance_presets', () => {
  let account, sale;
  beforeAll(async () => { [account, sale] = await Promise.all([asRole('account'), asRole('sale')]); });
  afterAll(async () => { await sql("delete from public.advance_presets where label like 'zz-test%'"); await cleanup(); });

  it('account saves and reads a preset', async () => {
    const w = await account.from('advance_presets').insert({ label: LABEL, item: 'ค่าเข้าท่า', gross: 100, vat_rate: 7, receipt_type: 'ใบเสร็จ/ใบกำกับภาษี' });
    expect(w.error).toBeNull();
    const r = await account.from('advance_presets').select('item,gross,vat_rate').eq('label', LABEL);
    expect(r.data).toEqual([{ item: 'ค่าเข้าท่า', gross: 100, vat_rate: 7 }]);
  });

  it('sale cannot read or write presets', async () => {
    expect((await sale.from('advance_presets').select('id').eq('label', LABEL)).data).toEqual([]);
    expect((await sale.from('advance_presets').insert({ label: 'zz-test sale', item: 'x' })).error).not.toBeNull();
  });

  it('rejects VAT other than 0 / 7% and a zero amount', async () => {
    expect((await account.from('advance_presets').insert({ label: 'zz-test vat', item: 'x', vat_rate: 10 })).error?.message).toMatch(/check/i);
    expect((await account.from('advance_presets').insert({ label: 'zz-test zero', item: 'x', gross: 0 })).error?.message).toMatch(/check/i);
  });
});
