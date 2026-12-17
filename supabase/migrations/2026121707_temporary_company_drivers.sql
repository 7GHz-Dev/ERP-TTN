alter table public.drivers drop constraint drivers_employment_check;
alter table public.drivers add constraint drivers_employment_check
  check (employment in ('employed', 'temporary', 'resigned', 'suspended'));

create function public.fleet_add_company_driver(p_name text, p_phone text, p_employment text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare driver_id uuid;
begin
  if not public.is_role('planner', 'readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์เพิ่ม พขร. รถบริษัท' using errcode = '42501';
  end if;
  if nullif(btrim(p_name), '') is null then raise exception 'กรุณากรอกชื่อคนขับ'; end if;

  if p_employment is null or p_employment not in ('employed', 'temporary') then
    raise exception 'สถานะ พขร. ใหม่ไม่ถูกต้อง';
  end if;

  lock table public.drivers in share row exclusive mode;
  insert into public.drivers (code, kind, name, phone, employment)
    values (public.fleet_next_code('C'), 'company', btrim(p_name), nullif(btrim(p_phone), ''), p_employment)
    returning id into driver_id;
  return driver_id;
end $$;

revoke all on function public.fleet_add_company_driver(text, text, text) from public, anon, authenticated;
grant execute on function public.fleet_add_company_driver(text, text, text) to authenticated;

create or replace function public.fleet_add_company_driver(p_name text, p_phone text)
returns uuid language sql security definer set search_path = '' as $$
  select public.fleet_add_company_driver(p_name, p_phone, 'employed');
$$;

create or replace function public.fleet_edit_company_driver(
  p_id uuid, p_name text, p_phone text, p_employment text, p_head uuid, p_trailer uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare old_head uuid;
begin
  if not public.is_role('planner', 'readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้ข้อมูลรถ' using errcode = '42501';
  end if;
  if nullif(btrim(p_name), '') is null then raise exception 'กรุณากรอกชื่อคนขับ'; end if;
  if p_employment is null or p_employment not in ('employed', 'temporary', 'resigned', 'suspended') then
    raise exception 'สถานะ พขร. รถบริษัทไม่ถูกต้อง';
  end if;

  -- Lock in the same order as fleet_set_head before reading the current bindings.
  perform 1 from public.drivers where kind = 'company' for update;
  select d.head_id into old_head from public.drivers d where d.id = p_id and d.kind = 'company';
  if not found then raise exception 'ไม่พบ พขร. รถบริษัท'; end if;

  if p_employment = 'suspended' and old_head is not null then
    perform public.fleet_set_trailer(old_head, null);
  end if;
  if p_employment in ('employed', 'temporary') then
    update public.drivers set employment = p_employment where id = p_id and employment = 'suspended';
  else
    p_head := null;
  end if;
  perform public.fleet_set_head(p_id, p_head);
  if p_head is not null then
    perform public.fleet_set_trailer(p_head, p_trailer);
  end if;
  update public.drivers set name = btrim(p_name), phone = nullif(btrim(p_phone), ''), employment = p_employment
    where id = p_id;
end $$;

create or replace function public.jobs_company_driver_employment_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare driver_name text; driver_employment text;
begin
  if new.kind <> 'TR' or new.driver_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.driver_id is not distinct from old.driver_id then return new; end if;

  select name, employment into driver_name, driver_employment
    from public.drivers where id = new.driver_id and kind = 'company' for share;
  if driver_employment not in ('employed', 'temporary') then
    raise exception 'พขร. % มีสถานะพักงานหรือลาออก กรุณาเลือกคนขับคนอื่น', driver_name;
  end if;
  return new;
end $$;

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
  where d.kind = 'company' and d.employment in ('employed', 'temporary') and d.active
    and not exists (select 1 from public.jobs j where j.driver_id = d.id and j.effective_date = p_date
                    and j.kind = 'TR' and j.status in ('checked', 'sent'))
  on conflict (driver_id, day) do update set status = 'ว่างงาน', note = null, by_name = excluded.by_name,
    at = excluded.at, created_by = excluded.created_by
  where s.status = 'รอยืนยัน';
end $$;
-- Keep the employment type on matching sheet rows. Apply the existing offboarding rule to both working statuses.
do $$
declare
  definition text := pg_get_functiondef('public.fleet_sync(jsonb)'::regprocedure);
  import_update text := $fragment$employment = 'employed', active = true, head_id = v_head$fragment$;
  import_resign text := $fragment$employment = 'employed' and id <> all (v_ids)$fragment$;
begin
  if position(import_update in definition) = 0 or position(import_resign in definition) = 0 then
    raise exception 'ไม่พบขั้นตอนอัปเดตสถานะพนักงานใน fleet_sync';
  end if;
  definition := replace(definition, import_update,
    $fragment$employment = case when employment = 'temporary' then employment else 'employed' end, active = true, head_id = v_head$fragment$);
  execute replace(definition, import_resign, $fragment$employment in ('employed', 'temporary') and id <> all (v_ids)$fragment$);
end $$;
