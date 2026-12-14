-- Senior กด "ยืนยันส่งงาน" ของวัน D → พขร. รถบริษัทที่ไม่ได้รับตู้วัน D เป็น "ว่างงาน" ในวันทำงานถัดไปทันที (ผู้ใช้กำหนด 14 ธ.ค. 69)
-- วันทำงานถัดไป = D+1 · ตรงวันอาทิตย์ (วันหยุด) ข้ามไปวันจันทร์
-- เปลี่ยนเฉพาะคนที่ยังไม่มีสถานะ หรือ รอยืนยัน · ลางาน / ซ่อมรถ คงเดิม · วันที่ Officer ยืนยันแล้ว (driver_rosters = ล็อก) ไม่แตะ · วันที่ผ่านไปแล้วไม่แตะ
-- คนที่รับตู้วัน D ไม่ได้ตั้งอะไร: วัน D+1 ขึ้น "ไม่ว่าง" จากกฎเที่ยวรถอยู่แล้ว (คำนวณจากแพลน)

create or replace function public.plan_free_next(p_date date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_next date := p_date + 1;
begin
  if extract(dow from v_next) = 0 then v_next := v_next + 1; end if;
  if v_next < (now() at time zone 'Asia/Bangkok')::date then return; end if;
  perform 1 from public.driver_rosters r where r.day = v_next;
  if found then return; end if;
  insert into public.driver_day_status as s (driver_id, day, status, note, by_name, at, created_by)
  select d.id, v_next, 'ว่างงาน', null, 'อัตโนมัติ · ยืนยันแพลน ' || to_char(p_date, 'DD/MM/YYYY'), now(), auth.uid()
  from public.drivers d
  where d.kind = 'company' and d.employment = 'employed' and d.active
    and not exists (select 1 from public.jobs j where j.driver_id = d.id and j.effective_date = p_date
                    and j.kind = 'TR' and j.status in ('checked', 'sent'))
  on conflict (driver_id, day) do update set status = 'ว่างงาน', note = null, by_name = excluded.by_name,
    at = excluded.at, created_by = excluded.created_by
  where s.status = 'รอยืนยัน';
end $$;
revoke all on function public.plan_free_next(date) from public, anon, authenticated;

create or replace function public.plan_confirm(p_date date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์ยืนยันแพลน' using errcode = '42501'; end if;
  insert into public.plan_days (plan_date, status) values (p_date, 'draft') on conflict (plan_date) do nothing;
  update public.plan_days set status = 'confirmed', confirmed_at = now(), confirmed_by = auth.uid() where plan_date = p_date;
  perform public.plan_free_next(p_date);
end $$;

-- แพลนที่ยืนยันไปแล้วก่อนมีกฎนี้ (เช่น 15 ธ.ค. 69 → 16 ธ.ค.) ทำย้อนให้ครั้งเดียว · วันที่ผ่านไป / ล็อกแล้วฟังก์ชันข้ามเอง
do $$
declare r record;
begin
  for r in select plan_date from public.plan_days where status = 'confirmed' and plan_date >= (now() at time zone 'Asia/Bangkok')::date - 1 loop
    perform public.plan_free_next(r.plan_date);
  end loop;
end $$;
