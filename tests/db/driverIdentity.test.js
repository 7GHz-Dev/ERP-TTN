// เลขบัตร/สำเนาบัตร พขร.: เฉพาะ admin · บัญชี · Senior Fleet · Fleet Officer · ใบเบิกที่ระบบสร้างทับไฟล์เดิม
// ใช้ C01 แล้วคืนค่าเดิมหลังทดสอบ
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql, asRole, cleanup } from './helpers.js';

describe('driver_identity + advance_set_voucher_file', () => {
  let account, readiness, sale, driver, before;
  beforeAll(async () => {
    [account, readiness, sale] = await Promise.all([asRole('account'), asRole('readiness'), asRole('sale')]);
    [{ id: driver }] = await sql(`select id from public.drivers where code = 'C01'`);
    before = await sql('select * from public.driver_identity where driver_id = $1', [driver]);
  });
  afterAll(async () => {
    await sql('delete from public.driver_identity where driver_id = $1', [driver]);
    if (before.length) {
      const b = before[0];
      await sql('insert into public.driver_identity (driver_id, national_id, id_card, updated_by, updated_at) values ($1,$2,$3,$4,$5)',
        [b.driver_id, b.national_id, b.id_card, b.updated_by, b.updated_at]);
    }
    await cleanup();
  });

  it('account saves and reads the national ID; Fleet Officer reads it', async () => {
    const w = await account.from('driver_identity').upsert({ driver_id: driver, national_id: '1111111111119' }).select('national_id');
    expect(w.error).toBeNull();
    const r = await readiness.from('driver_identity').select('national_id').eq('driver_id', driver);
    expect(r.data).toEqual([{ national_id: '1111111111119' }]);
  });

  it('sale cannot read or write it', async () => {
    const r = await sale.from('driver_identity').select('national_id').eq('driver_id', driver);
    expect(r.data).toEqual([]);
    const w = await sale.from('driver_identity').upsert({ driver_id: driver, national_id: '2222222222228' });
    expect(w.error).not.toBeNull();
  });

  it('national ID must be 13 digits', async () => {
    const w = await account.from('driver_identity').upsert({ driver_id: driver, national_id: '12345' });
    expect(w.error?.message).toMatch(/check/i);
  });

  it('ID card file must live under the driver folder', async () => {
    const w = await account.from('driver_identity').upsert({ driver_id: driver, id_card: { path: 'other/x.jpg', name: 'x.jpg' } });
    expect(w.error?.message).toMatch(/check/i);
  });

  it('only accounting replaces the voucher file, and only on a real advance line', async () => {
    const s = await sale.rpc('advance_set_voucher_file', { p_line: driver, p_file: {} });
    expect(s.error?.message).toBe('ไม่มีสิทธิ์สร้างใบเบิก');
    const a = await account.rpc('advance_set_voucher_file', { p_line: driver, p_file: {} });
    expect(a.error?.message).toBe('ไม่พบยอดเงินทดรอง');
  });
});
