// เลขรันใบเบิก: ฟังก์ชันที่เรียกผ่านเว็บ (role authenticator โหลด safeupdate) ห้ามมี UPDATE ที่ไม่มี WHERE
// ทดสอบด้วยการตั้งเลขรันเป็นค่าเดิม → ไม่เปลี่ยนข้อมูลจริง
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql, asRole, cleanup } from './helpers.js';

describe('advance voucher counter through the API', () => {
  let account, before;
  beforeAll(async () => {
    account = await asRole('account');
    [{ next_no: before }] = await sql('select next_no from public.advance_voucher_counter');
  });
  afterAll(async () => {
    await sql('update public.advance_voucher_counter set next_no = $1 where singleton', [before]);
    await cleanup();
  });

  it('account can set the next voucher number (no "UPDATE requires a WHERE clause")', async () => {
    const { error } = await account.rpc('advance_set_next_number', { p_next: before });
    expect(error?.message ?? null).toBeNull();
  });

  it('no advance function updates the counter without WHERE', async () => {
    const rows = await sql(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'advance_%'
        and prosrc ~* 'update\\s+public\\.advance_voucher_counter\\s+set\\s+next_no\\s*=\\s*[a-z_]+\\s*;'`);
    expect(rows.map((r) => r.proname)).toEqual([]);
  });
});
