-- จัดการ พขร. (ผู้ใช้กำหนด 15 ธ.ค. 69): เพิ่มสถานะ "อื่นๆ" = ไม่ว่างด้วยเหตุอื่น (รับตู้ไม่ได้ เหมือน ลางาน / ซ่อมรถ)
-- · ต้องใส่หมายเหตุเสมอ (บอก Senior ว่าเพราะอะไร) · ตั้งตรงได้ในวันที่ยังไม่ยืนยัน · ขอแก้ไขได้ทั้งวันที่ยืนยันแล้วและคนขับที่มีตู้แล้ว
-- · plan_free_next ไม่แตะ (เปลี่ยนเฉพาะ ไม่มีสถานะ / รอยืนยัน) · หน้าแพลนนับเป็นไม่ว่างเอง (ทุกสถานะที่ไม่ใช่ ว่างงาน)
alter table public.driver_day_status drop constraint driver_day_status_status_check;
alter table public.driver_day_status add constraint driver_day_status_status_check
  check (status in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ', 'อื่นๆ'));
alter table public.driver_day_requests drop constraint driver_day_requests_to_status_check;
alter table public.driver_day_requests add constraint driver_day_requests_to_status_check
  check (to_status in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ', 'อื่นๆ'));

create or replace function public.driver_day_apply(p_driver uuid, p_day date, p_status text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_status, '') not in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ', 'อื่นๆ') then raise exception 'สถานะไม่ถูกต้อง'; end if;
  if p_status = 'อื่นๆ' and nullif(btrim(p_note), '') is null then raise exception 'สถานะ อื่นๆ ต้องใส่หมายเหตุ'; end if;
  if p_day < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ตั้งสถานะย้อนหลังไม่ได้'; end if;
  perform 1 from public.drivers d where d.id = p_driver and d.kind = 'company';
  if not found then raise exception 'ตั้งสถานะได้เฉพาะ พขร. รถบริษัท'; end if;
  if p_status in ('ลางาน', 'ซ่อมรถ', 'อื่นๆ') then
    perform 1 from public.jobs j where j.driver_id = p_driver and j.effective_date = p_day and j.kind = 'TR' and j.status in ('checked', 'sent');
    if found then raise exception 'คนขับมีงานในแพลนวันนี้แล้ว'; end if;
  end if;
  insert into public.driver_day_status as s (driver_id, day, status, note, by_name, at, created_by)
  values (p_driver, p_day, p_status, case when p_status in ('ลางาน', 'ซ่อมรถ', 'อื่นๆ') then nullif(btrim(p_note), '') end,
    public.fleet_by_name(), now(), auth.uid())
  on conflict (driver_id, day) do update set status = excluded.status, note = excluded.note, by_name = excluded.by_name,
    at = excluded.at, created_by = excluded.created_by;
end $$;
revoke all on function public.driver_day_apply(uuid, date, text, text) from public, anon, authenticated;

create or replace function public.driver_day_request(p_driver uuid, p_day date, p_status text, p_note text) returns public.driver_day_requests
language plpgsql security definer set search_path = '' as $$
declare v_from text; r public.driver_day_requests;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ขอแก้ไขสถานะ พขร.' using errcode = '42501'; end if;
  if coalesce(p_status, '') not in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ', 'อื่นๆ') then raise exception 'สถานะไม่ถูกต้อง'; end if;
  if p_status = 'อื่นๆ' and nullif(btrim(p_note), '') is null then raise exception 'สถานะ อื่นๆ ต้องใส่หมายเหตุ'; end if;
  if p_day < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ตั้งสถานะย้อนหลังไม่ได้'; end if;
  perform 1 from public.drivers d where d.id = p_driver and d.kind = 'company';
  if not found then raise exception 'ตั้งสถานะได้เฉพาะ พขร. รถบริษัท'; end if;
  perform 1 from public.jobs j where j.driver_id = p_driver and j.effective_date = p_day and j.kind = 'TR' and j.status in ('checked', 'sent');
  if found then
    if p_status not in ('ลางาน', 'ซ่อมรถ', 'อื่นๆ') then raise exception 'คนขับมีงานในแพลนวันนี้ ขอได้เฉพาะ ลางาน / ซ่อมรถ / อื่นๆ'; end if;
    v_from := 'มีงาน';
  else
    perform 1 from public.driver_rosters x where x.day = p_day;
    if not found then raise exception 'วันนี้ยังไม่ยืนยันสถานะ บันทึกได้เลย'; end if;
    select public.driver_day_shown(s.status) into v_from from public.driver_day_status s where s.driver_id = p_driver and s.day = p_day;
    v_from := coalesce(v_from, 'พร้อมรับงาน');
    if v_from = public.driver_day_shown(p_status) then raise exception 'สถานะเดิมอยู่แล้ว'; end if;
  end if;
  perform 1 from public.driver_day_requests q where q.driver_id = p_driver and q.day = p_day and q.state = 'pending';
  if found then raise exception 'มีคำขอรออนุมัติอยู่แล้ว'; end if;
  insert into public.driver_day_requests (driver_id, day, from_status, to_status, note, by_name, created_by)
  values (p_driver, p_day, v_from, p_status, case when p_status in ('ลางาน', 'ซ่อมรถ', 'อื่นๆ') then nullif(btrim(p_note), '') end,
    public.fleet_by_name(), auth.uid())
  returning * into r;
  return r;
end $$;
