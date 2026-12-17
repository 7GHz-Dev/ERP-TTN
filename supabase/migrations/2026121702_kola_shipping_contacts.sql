-- ชิปปิ้งต้นทาง + เบอร์ติดต่อ จาก ERP SHIPME (ผ่าน ERP KOLA) เติมให้ตู้ใน Transport plan เอง (ผู้ใช้กำหนด 17 ธ.ค. 69)
--
-- ERP KOLA ถามชื่อ / เบอร์ชิปปิ้งที่รับผิดชอบในแพลนงานของ SHIPME (หน้ากลางแพลนลากตู้ ไม่แสดงเบอร์) แล้วส่งมาที่ kola_set_shipping_contacts
-- รายการ: [{ bl, plan_date, name, phone }] → ทุกตู้ของงาน KOLA ที่ BL + วันรับตู้ตรงกัน และอยู่ใน Transport plan (checked / sent)
-- ค่าที่ Senior Fleet แก้เองที่ Transport plan (plan_set_shipping_contact) ชนะเสมอ — KOLA เติม / แก้ได้เฉพาะแถวที่มาจาก KOLA (from_kola)
-- name / phone ว่างจาก KOLA = ไม่แตะช่องนั้น (SHIPME ยังไม่กำหนดชิปปิ้ง / ผู้ใช้ไม่มีเบอร์)

alter table public.plan_shipping_contacts add column from_kola boolean not null default false;

-- แก้เองที่ Transport plan = ไม่ใช่ของ KOLA แล้ว (เนื้อเดิมจาก 2026121701_plan_driver_message.sql · เพิ่ม from_kola = false)
create or replace function public.plan_set_shipping_contact(p_job uuid, p_name text, p_phone text)
returns public.plan_shipping_contacts language plpgsql security definer set search_path = '' as $$
declare
  contact public.plan_shipping_contacts;
begin
  if not public.is_role('planner', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้ข้อมูลชิปปิ้ง' using errcode = '42501';
  end if;
  perform 1 from public.jobs where id = p_job and kind = 'TR' and status in ('checked', 'sent') for share;
  if not found then raise exception 'ตู้นี้ไม่อยู่ใน Transport plan'; end if;

  insert into public.plan_shipping_contacts (job_id, name, phone, from_kola)
    values (p_job, nullif(btrim(p_name), ''), nullif(btrim(p_phone), ''), false)
    on conflict (job_id) do update set name = excluded.name, phone = excluded.phone, from_kola = false
    returning * into contact;
  return contact;
end $$;

create function public.kola_set_shipping_contacts(p_key text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb; v_name text; v_phone text; v_date date; v_key text;
  v_set int := 0; v_kept int := 0;
begin
  perform public.kola_check_key(p_key);
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'rows must be an array'; end if;
  if jsonb_array_length(p_rows) > 1000 then raise exception 'too many rows'; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_key := public.kola_key(r ->> 'bl');
    v_name := nullif(btrim(left(coalesce(r ->> 'name', ''), 120)), '');
    v_phone := nullif(btrim(left(coalesce(r ->> 'phone', ''), 60)), '');
    if v_key = '' or coalesce(r ->> 'plan_date', '') !~ '^\d{4}-\d{2}-\d{2}$' or (v_name is null and v_phone is null) then continue; end if;
    v_date := (r ->> 'plan_date')::date;

    with target as (
      select j.id from public.jobs j
       where j.source = 'KOLA' and j.kind = 'TR' and j.status in ('checked', 'sent')
         and j.effective_date = v_date and public.kola_key(j.bl_no) = v_key
    ), up as (
      insert into public.plan_shipping_contacts (job_id, name, phone, from_kola)
        select t.id, v_name, v_phone, true from target t
        on conflict (job_id) do update
          set name = coalesce(excluded.name, public.plan_shipping_contacts.name),
              phone = coalesce(excluded.phone, public.plan_shipping_contacts.phone)
          where public.plan_shipping_contacts.from_kola
            and (public.plan_shipping_contacts.name is distinct from coalesce(excluded.name, public.plan_shipping_contacts.name)
              or public.plan_shipping_contacts.phone is distinct from coalesce(excluded.phone, public.plan_shipping_contacts.phone))
        returning 1
    )
    select v_set + (select count(*) from up)::int, v_kept + (select count(*) from target)::int - (select count(*) from up)::int
      into v_set, v_kept;
  end loop;
  return jsonb_build_object('set', v_set, 'unchanged', v_kept);
end $$;

revoke all on function public.kola_set_shipping_contacts(text, jsonb) from public;
grant execute on function public.kola_set_shipping_contacts(text, jsonb) to anon, authenticated, service_role;
revoke all on function public.plan_set_shipping_contact(uuid, text, text) from public, anon, authenticated;
grant execute on function public.plan_set_shipping_contact(uuid, text, text) to authenticated;
