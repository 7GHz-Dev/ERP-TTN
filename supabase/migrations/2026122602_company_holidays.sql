-- ตั้งค่าวันหยุดที่ จัดการ พขร. (ผู้ใช้กำหนด 26 ธ.ค. 69 · docs/superpowers/specs/2026-12-26-company-holidays-design.md)
--   · วันอาทิตย์เป็นวันหยุดเสมอเหมือนเดิม · ตารางนี้เก็บเฉพาะวันที่ต่างจากปกติ: off = true วันหยุดที่ตั้งเพิ่ม · off = false วันอาทิตย์ที่เปิดทำงาน
--   · plan_free_next หา "วันทำงานถัดไป" โดยข้ามวันหยุดทุกวัน (เดิมข้ามเฉพาะวันอาทิตย์) · ตารางว่าง = ทำงานเหมือนเดิมทุกอย่าง
--   · ตั้งวันหยุดทับวันที่ส่งยืนยันรายชื่อ พขร. แล้ว = ถอนการยืนยันวันนั้น (แพลนจะได้ไม่เสนอรถบริษัทในวันหยุด)
create table public.company_holidays (
  day date primary key,
  off boolean not null default true,
  name text check (length(name) <= 100),
  by_name text,
  at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users on delete set null
);
alter table public.company_holidays enable row level security;
create policy company_holidays_select on public.company_holidays for select to authenticated
  using ((select public.my_role()) is not null);
revoke all on public.company_holidays from public, anon, authenticated;
grant select on public.company_holidays to authenticated;
grant all on public.company_holidays to service_role;
alter publication supabase_realtime add table public.company_holidays;

create function public.is_holiday(p_day date) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select h.off from public.company_holidays h where h.day = p_day), extract(dow from p_day) = 0)
$$;

create function public.holiday_save(p_from date, p_to date, p_name text, p_off boolean) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := nullif(btrim(p_name), '');
begin
  if not public.is_role('planner', 'readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ตั้งวันหยุด' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'ช่วงวันที่ไม่ถูกต้อง'; end if;
  if p_from < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ตั้งวันหยุดย้อนหลังไม่ได้'; end if;
  if p_to - p_from >= 31 then raise exception 'ตั้งได้ไม่เกิน 31 วันต่อครั้ง'; end if;
  if p_off is null then raise exception 'ข้อมูลวันหยุดไม่ถูกต้อง'; end if;
  if p_off and v_name is null then raise exception 'กรุณาใส่ชื่อวันหยุด'; end if;
  if length(v_name) > 100 then raise exception 'ชื่อวันหยุดยาวเกิน 100 ตัวอักษร'; end if;
  if not p_off and (p_from <> p_to or extract(dow from p_from) <> 0) then raise exception 'เปิดทำงานได้เฉพาะวันอาทิตย์'; end if;

  insert into public.company_holidays as h (day, off, name, by_name, at, created_by)
    select d::date, p_off, case when p_off then v_name end, public.fleet_by_name(), now(), auth.uid()
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
    on conflict (day) do update set off = excluded.off, name = excluded.name, by_name = excluded.by_name, at = excluded.at, created_by = excluded.created_by;
  if p_off then delete from public.driver_rosters r where r.day between p_from and p_to; end if;
  return p_to - p_from + 1;
end $$;

create function public.holiday_remove(p_from date, p_to date) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if not public.is_role('planner', 'readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ตั้งวันหยุด' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'ช่วงวันที่ไม่ถูกต้อง'; end if;
  if p_from < (now() at time zone 'Asia/Bangkok')::date then raise exception 'แก้วันหยุดย้อนหลังไม่ได้'; end if;
  -- เอา "เปิดทำงานวันอาทิตย์" ออก = กลับเป็นวันหยุด → ถอนการยืนยันรายชื่อของวันนั้นด้วย
  delete from public.driver_rosters r using public.company_holidays h
   where h.day = r.day and not h.off and h.day between p_from and p_to;
  delete from public.company_holidays h where h.day between p_from and p_to;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke all on function public.is_holiday(date), public.holiday_save(date, date, text, boolean), public.holiday_remove(date, date) from public, anon;
grant execute on function public.is_holiday(date), public.holiday_save(date, date, text, boolean), public.holiday_remove(date, date) to authenticated;

-- เนื้อเดิมจาก 2026121707_temporary_company_drivers.sql เปลี่ยนเฉพาะการหาวันทำงานถัดไป — แก้ครั้งหน้าให้แก้จากไฟล์นี้
create or replace function public.plan_free_next(p_date date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_next date := p_date + 1;
begin
  while public.is_holiday(v_next) loop v_next := v_next + 1; end loop;
  if v_next < (now() at time zone 'Asia/Bangkok')::date then return; end if;
  perform 1 from public.driver_rosters r where r.day = v_next;
  if found then return; end if;
  insert into public.driver_day_status as s (driver_id, day, status, note, by_name, at, created_by)
  select d.id, v_next, 'ว่างงาน', null, 'อัตโนมัติ · ยืนยันแพลน ' || to_char(p_date, 'DD/MM/YYYY'), now(), auth.uid()
  from public.drivers d
  where d.kind = 'company' and d.employment in ('employed', 'temporary') and d.active
    and not exists (select 1 from public.jobs j where j.driver_id = d.id and j.effective_date = p_date
                    and j.kind = 'TR' and j.status in ('checked', 'sent'))
  on conflict (driver_id, day) do update set status = 'ว่างงาน', note = null, by_name = excluded.by_name,
    at = excluded.at, created_by = excluded.created_by
  where s.status = 'รอยืนยัน';
end $$;
