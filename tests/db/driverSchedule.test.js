import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, sql, cleanup } from './helpers.js';

// จัดการ พขร. (docs/superpowers/specs/2026-12-14-driver-management-design.md)
// สถานะรายวัน (driver_day_status) · ส่งยืนยันให้ Senior (driver_rosters) · สถานะตู้ + รูปหน้างาน (job_status_logs + bucket site-photos)
// เขียนผ่านฟังก์ชันเท่านั้น · Fleet Officer / Fleet Manager / admin เขียนได้ · Senior Fleet ดูอย่างเดียว
const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const errOf = (r) => r.error?.message || '';
const day = `2099-0${1 + Math.floor(Math.random() * 9)}-${String(10 + Math.floor(Math.random() * 18))}`;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

let C;          // code -> driver row
let partner;    // รถร่วม 1 คน
let jobA;       // ตู้ที่ Senior จัด C02 ไว้ในแพลนวัน day
let jobB;       // ตู้อีกตู้ จัด C03 (ใช้ทดสอบรูปของตู้อื่น)

const statusOf = async (code, d = day) =>
  (await sql('select status, note, by_name from public.driver_day_status where driver_id = $1 and day = $2', [C[code].id, d]))[0];

describe('driver schedule: day status, roster, container status with photo', () => {
  beforeAll(async () => {
    const rows = await sql(`select id, code, kind from public.drivers where code in ('C01','C02','C03','C04') order by code`);
    C = Object.fromEntries(rows.map((r) => [r.code, r]));
    [partner] = await sql(`select id from public.drivers where kind = 'partner' order by code limit 1`);
    const sale = await asRole('sale');
    const tag = randomUUID().slice(0, 6).toUpperCase();
    const mk = async () => {
      const j = ok(await sale.rpc('job_create', { p: {
        kind: 'TR', customer: `TEST ลูกค้า ${tag}`, service_type: 'Import Cons', description: 'Used car', bl_no: `TESTBL${tag}`,
        effective_date: day, origin: 'LCH', destination: 'MSFZ', container_no: `TEST${randomUUID().slice(0, 7)}`,
      } }));
      ok(await sale.rpc('job_apply_profile', { p_job: j.id, p_profile: null }));
      return j.id;
    };
    jobA = await mk();
    jobB = await mk();
    ok(await sale.rpc('job_check', { p_ids: [jobA, jobB] }));
    ok(await sale.rpc('request_invoice', { p_job_ids: [jobA, jobB], p_child_ids: [], p_credit_days: 7 }));
    ok(await (await asRole('planner')).rpc('plan_save', { p_date: day, p_rows: [
      { job_id: jobA, driver_id: C.C02.id }, { job_id: jobB, driver_id: C.C03.id },
    ] }));
  });
  afterAll(cleanup);

  it('officer sets leave and back to free; planner and sale cannot', async () => {
    const rd = await asRole('readiness');
    ok(await rd.rpc('driver_day_set', { p_driver: C.C01.id, p_day: day, p_status: 'ลางาน', p_note: 'ลากิจ' }));
    expect(await statusOf('C01')).toMatchObject({ status: 'ลางาน', note: 'ลากิจ' });
    expect((await statusOf('C01')).by_name).toBeTruthy();
    ok(await rd.rpc('driver_day_set', { p_driver: C.C01.id, p_day: day, p_status: 'ซ่อมรถ', p_note: null }));
    expect(await statusOf('C01')).toMatchObject({ status: 'ซ่อมรถ', note: null });
    // ว่างงานที่ Officer ตั้งเองเก็บเป็นแถว (หน้าเว็บแยกจาก "รอยืนยัน" ที่ยังไม่มีใครตั้ง) · ไม่มีหมายเหตุ
    ok(await rd.rpc('driver_day_set', { p_driver: C.C01.id, p_day: day, p_status: 'ว่างงาน', p_note: 'ไม่ควรเก็บ' }));
    expect(await statusOf('C01')).toMatchObject({ status: 'ว่างงาน', note: null });
    ok(await (await asRole('manager')).rpc('driver_day_set', { p_driver: C.C04.id, p_day: day, p_status: 'ลางาน', p_note: null }));
    for (const role of ['planner', 'sale', 'account']) {
      const r = await (await asRole(role)).rpc('driver_day_set', { p_driver: C.C01.id, p_day: day, p_status: 'ลางาน', p_note: null });
      expect(r.error?.code).toBe('42501');
    }
    const direct = await rd.from('driver_day_status').insert({ driver_id: C.C01.id, day, status: 'ลางาน' });
    expect(direct.error).not.toBeNull();
  });

  it('driver_day_set rejects past days, partner drivers and unknown statuses', async () => {
    const rd = await asRole('readiness');
    expect(errOf(await rd.rpc('driver_day_set', { p_driver: C.C01.id, p_day: '2020-01-01', p_status: 'ลางาน', p_note: null }))).toBe('ตั้งสถานะย้อนหลังไม่ได้');
    expect(errOf(await rd.rpc('driver_day_set', { p_driver: partner.id, p_day: day, p_status: 'ลางาน', p_note: null }))).toBe('ตั้งสถานะได้เฉพาะ พขร. รถบริษัท');
    expect(errOf(await rd.rpc('driver_day_set', { p_driver: C.C01.id, p_day: day, p_status: 'ไปเที่ยว', p_note: null }))).toBe('สถานะไม่ถูกต้อง');
  });

  it('driver_day_set rejects leave for an assigned driver', async () => {
    const rd = await asRole('readiness');
    const r = await rd.rpc('driver_day_set', { p_driver: C.C02.id, p_day: day, p_status: 'ลางาน', p_note: null });
    expect(errOf(r)).toBe('คนขับมีงานในแพลนวันนี้แล้ว');
    expect(await statusOf('C02')).toBeUndefined();
  });

  it('roster send: officer only, sending again keeps one row per day', async () => {
    const rd = await asRole('readiness');
    const a = ok(await rd.rpc('driver_roster_send', { p_day: day }));
    expect(a.day).toBe(day);
    expect(a.by_name).toBeTruthy();
    const b = ok(await rd.rpc('driver_roster_send', { p_day: day }));
    expect(new Date(b.sent_at) >= new Date(a.sent_at)).toBe(true);
    const [{ n }] = await sql('select count(*)::int n from public.driver_rosters where day = $1', [day]);
    expect(n).toBe(1);
    expect((await (await asRole('planner')).rpc('driver_roster_send', { p_day: day })).error?.code).toBe('42501');
    expect(errOf(await rd.rpc('driver_roster_send', { p_day: '2020-01-01' }))).toBe('ส่งย้อนหลังไม่ได้');
    // ทุกบทบาทอ่านได้
    expect(ok(await (await asRole('sale')).from('driver_rosters').select('day').eq('day', day))).toHaveLength(1);
  });

  it('job_status_add requires an uploaded photo under the job folder', async () => {
    const rd = await asRole('readiness');
    const missing = await rd.rpc('job_status_add', { p_job: jobA, p_status: 'รับตู้สินค้าแล้ว', p_photo: `${jobA}/none.jpg`, p_note: null });
    expect(errOf(missing)).toBe('ต้องแนบรูปหน้างาน');

    const path = `${jobA}/${randomUUID()}.jpg`;
    ok(await rd.storage.from('site-photos').upload(path, JPEG, { contentType: 'image/jpeg' }));
    const row = ok(await rd.rpc('job_status_add', { p_job: jobA, p_status: 'รับตู้สินค้าแล้ว', p_photo: path, p_note: 'ถึงท่าเรือ' }));
    expect(row).toMatchObject({ job_id: jobA, driver_id: C.C02.id, status: 'รับตู้สินค้าแล้ว', photo_path: path, note: 'ถึงท่าเรือ' });
    expect(row.by_name).toBeTruthy();

    // รูปของตู้ A ใช้กับตู้ B ไม่ได้
    expect(errOf(await rd.rpc('job_status_add', { p_job: jobB, p_status: 'รับตู้เปล่า', p_photo: path, p_note: null }))).toBe('ต้องแนบรูปหน้างาน');
    expect(errOf(await rd.rpc('job_status_add', { p_job: jobA, p_status: 'ไปเที่ยว', p_photo: path, p_note: null }))).toBe('สถานะไม่ถูกต้อง');

    // Senior อัปโหลด / บันทึกไม่ได้ แต่เปิดดูรูปได้
    const pl = await asRole('planner');
    expect((await pl.storage.from('site-photos').upload(`${jobA}/${randomUUID()}.jpg`, JPEG, { contentType: 'image/jpeg' })).error).not.toBeNull();
    expect((await pl.rpc('job_status_add', { p_job: jobA, p_status: 'รับตู้เปล่า', p_photo: path, p_note: null })).error?.code).toBe('42501');
    expect(ok(await pl.storage.from('site-photos').createSignedUrl(path, 60)).signedUrl).toMatch(/^https:/);
    expect(ok(await pl.from('job_status_logs').select('status').eq('job_id', jobA))).toHaveLength(1);
    // ลบรูปหลักฐานไม่ได้
    await rd.storage.from('site-photos').remove([path]);
    const [{ n }] = await sql(`select count(*)::int n from storage.objects where bucket_id = 'site-photos' and name = $1`, [path]);
    expect(n).toBe(1);
  });

  it('job_status_add rejects containers without a company driver', async () => {
    const rd = await asRole('readiness');
    ok(await (await asRole('planner')).rpc('plan_save', { p_date: day, p_rows: [{ job_id: jobB, driver_id: partner.id }] }));
    const path = `${jobB}/${randomUUID()}.jpg`;
    ok(await rd.storage.from('site-photos').upload(path, JPEG, { contentType: 'image/jpeg' }));
    expect(errOf(await rd.rpc('job_status_add', { p_job: jobB, p_status: 'รับตู้เปล่า', p_photo: path, p_note: null })))
      .toBe('ตู้นี้ไม่อยู่ในงานของ พขร. บริษัท');
  });

  it('Senior Fleet can bind vehicles through the RPC while direct edits stay restricted', async () => {
    const rd = await asRole('readiness');
    const a = await rd.from('drivers').update({ note: null }).eq('code', 'C01').select('id');
    expect(a.error).toBeNull();
    expect(a.data).toHaveLength(1);
    const pl = await asRole('planner');
    const b = await pl.from('drivers').update({ note: 'x' }).eq('code', 'C01').select('id');
    expect(b.data ?? []).toHaveLength(0);
    const [current] = await sql('select head_id from public.drivers where id = $1', [C.C01.id]);
    expect((await pl.rpc('fleet_set_head', { p_driver: C.C01.id, p_head: current.head_id })).error).toBeNull();
    // บัญชีธนาคารรถร่วม: Officer เห็นแล้ว (เพราะแก้ได้) · Senior ยังเห็นเหมือนเดิม
    const [{ n }] = await sql('select count(*)::int n from public.partner_payees');
    expect(n).toBeGreaterThan(0);
    expect(ok(await rd.from('partner_payees').select('driver_id'))).toHaveLength(n);
    expect(ok(await pl.from('partner_payees').select('driver_id'))).toHaveLength(n);
  });
});
