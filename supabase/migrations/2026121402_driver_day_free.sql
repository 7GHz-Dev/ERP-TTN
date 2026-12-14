-- ตารางงาน พขร. บริษัทแบบตาราง (ผู้ใช้กำหนด 14 ธ.ค. 69): ช่องแสดงข้อความสถานะ
--   ว่างงาน = Officer ตั้งเอง (เก็บเป็นแถว) · ไม่มีแถว = "รอยืนยัน" (ว่างอัตโนมัติ ยังไม่มีใครตั้ง)
--   ทั้งสองแบบเป็น "พร้อมรับงาน" เมื่อส่งยืนยันวันนั้นแล้ว · ลางาน / ซ่อมรถ ไม่เปลี่ยน
alter table public.driver_day_status drop constraint driver_day_status_status_check;
alter table public.driver_day_status add constraint driver_day_status_status_check check (status in ('ว่างงาน', 'ลางาน', 'ซ่อมรถ'));

create or replace function public.driver_day_set(p_driver uuid, p_day date, p_status text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ตั้งสถานะ พขร.' using errcode = '42501'; end if;
  if coalesce(p_status, '') not in ('ว่างงาน', 'ลางาน', 'ซ่อมรถ') then raise exception 'สถานะไม่ถูกต้อง'; end if;
  if p_day < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ตั้งสถานะย้อนหลังไม่ได้'; end if;
  perform 1 from public.drivers d where d.id = p_driver and d.kind = 'company';
  if not found then raise exception 'ตั้งสถานะได้เฉพาะ พขร. รถบริษัท'; end if;
  if p_status <> 'ว่างงาน' then
    perform 1 from public.jobs j where j.driver_id = p_driver and j.effective_date = p_day and j.kind = 'TR' and j.status in ('checked', 'sent');
    if found then raise exception 'คนขับมีงานในแพลนวันนี้แล้ว'; end if;
  end if;
  insert into public.driver_day_status as s (driver_id, day, status, note, by_name, at, created_by)
  values (p_driver, p_day, p_status, case when p_status = 'ว่างงาน' then null else nullif(btrim(p_note), '') end, public.fleet_by_name(), now(), auth.uid())
  on conflict (driver_id, day) do update set status = excluded.status, note = excluded.note, by_name = excluded.by_name,
    at = excluded.at, created_by = excluded.created_by;
end $$;
