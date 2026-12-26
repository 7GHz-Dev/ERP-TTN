import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { asRole, sql, cleanup } from './helpers.js';

// วันหยุดบริษัท (company_holidays · ตั้งที่ จัดการ พขร. · ผู้ใช้กำหนด 26 ธ.ค. 69): วันอาทิตย์หยุดเสมอ + วันที่ตั้งเพิ่ม · เปิดทำงานวันอาทิตย์ได้เป็นรายวัน
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const errOf = (r) => r.error?.message || '';
const rpc = async (role, fn, args) => (await asRole(role)).rpc(fn, args);
const save = (p_from, p_to, p_name, p_off = true, role = 'readiness') => rpc(role, 'holiday_save', { p_from, p_to, p_name, p_off });
const off = async (day) => (await sql('select public.is_holiday($1::date) x', [day]))[0].x;
// 2099: 4 พ.ค. = จันทร์ · 10 พ.ค. = อาทิตย์
const [MON, TUE, WED, FRI, SAT, SUN, MON2, TUE2] = ['2099-05-04', '2099-05-05', '2099-05-06', '2099-05-08', '2099-05-09', '2099-05-10', '2099-05-11', '2099-05-12'];

describe('company holidays', () => {
  beforeAll(async () => { await asRole('readiness'); });
  afterAll(cleanup);

  it('Sunday is a holiday by default; other days are not', async () => {
    expect(await off(SUN)).toBe(true);
    expect(await off(MON)).toBe(false);
  });

  it('the Fleet Officer sets a range with a name, renames it, and removes one day of it', async () => {
    ok(await save(TUE, WED, 'TEST หยุดยาว'));
    expect([await off(MON), await off(TUE), await off(WED)]).toEqual([false, true, true]);
    ok(await save(TUE, TUE, 'TEST ชื่อใหม่'));
    const rows = ok(await (await asRole('sale')).from('company_holidays').select('day, off, name').gte('day', MON).lte('day', WED).order('day'));
    expect(rows).toEqual([{ day: TUE, off: true, name: 'TEST ชื่อใหม่' }, { day: WED, off: true, name: 'TEST หยุดยาว' }]);
    ok(await rpc('planner', 'holiday_remove', { p_from: WED, p_to: WED }));
    expect(await off(WED)).toBe(false);
  });

  it('a Sunday can be opened as a working day, and set back', async () => {
    ok(await save(SUN, SUN, null, false, 'manager'));
    expect(await off(SUN)).toBe(false);
    ok(await rpc('manager', 'holiday_remove', { p_from: SUN, p_to: SUN }));
    expect(await off(SUN)).toBe(true);
  });

  it('refuses past days, a missing name, a wrong range, and opening a day that is not Sunday', async () => {
    expect(errOf(await save('2020-01-01', '2020-01-01', 'TEST'))).toBe('ตั้งวันหยุดย้อนหลังไม่ได้');
    expect(errOf(await save(MON, MON, ' '))).toBe('กรุณาใส่ชื่อวันหยุด');
    expect(errOf(await save(WED, TUE, 'TEST'))).toBe('ช่วงวันที่ไม่ถูกต้อง');
    expect(errOf(await save(MON, '2099-07-04', 'TEST'))).toBe('ตั้งได้ไม่เกิน 31 วันต่อครั้ง');
    expect(errOf(await save(MON, MON, null, false))).toBe('เปิดทำงานได้เฉพาะวันอาทิตย์');
    expect(errOf(await rpc('readiness', 'holiday_remove', { p_from: '2020-01-01', p_to: '2020-01-01' }))).toBe('แก้วันหยุดย้อนหลังไม่ได้');
  });

  it('Sale and account cannot change holidays, and nobody writes the table directly', async () => {
    for (const role of ['sale', 'account']) {
      expect((await save(MON, MON, 'TEST', true, role)).error?.code).toBe('42501');
      expect((await rpc(role, 'holiday_remove', { p_from: TUE, p_to: TUE })).error?.code).toBe('42501');
    }
    const direct = await (await asRole('planner')).from('company_holidays').delete().eq('day', TUE).select('day');
    expect(direct.error?.code).toBe('42501');
  });

  it('setting a holiday withdraws the confirmed driver list of that day only', async () => {
    for (const day of [MON2, TUE2]) ok(await rpc('readiness', 'driver_roster_send', { p_day: day }));
    ok(await save(MON2, MON2, 'TEST'));
    const left = (await sql('select day::text from public.driver_rosters where day = any($1::date[])', [[MON2, TUE2]])).map((r) => r.day);
    expect(left).toEqual([TUE2]);
    ok(await rpc('readiness', 'holiday_remove', { p_from: MON2, p_to: MON2 }));
  });

  it('confirming a plan sets drivers free on the next working day, skipping holidays and Sunday', async () => {
    ok(await save(SAT, SAT, 'TEST'));
    ok(await save(MON2, MON2, 'TEST'));
    await sql('delete from public.driver_rosters where day = $1', [TUE2]);
    ok(await rpc('planner', 'plan_confirm', { p_date: FRI }));
    const days = (await sql(`select distinct day::text from public.driver_day_status where day between $1 and $2 order by 1`, [SAT, '2099-05-15'])).map((r) => r.day);
    expect(days).toEqual([TUE2]); // ศ. 8 → ข้าม ส. (วันหยุด) อา. และ จ. (วันหยุด) → อ. 12
  });
});
