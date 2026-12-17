alter table public.drivers drop constraint drivers_employment_check;
alter table public.drivers add constraint drivers_employment_check
  check (employment in ('employed', 'resigned', 'suspended'));
alter table public.drivers add constraint drivers_suspended_without_head
  check (kind <> 'company' or employment <> 'suspended' or head_id is null);

create function public.fleet_add_company_driver(p_name text, p_phone text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare driver_id uuid;
begin
  if not public.is_role('planner', 'readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์เพิ่ม พขร. รถบริษัท' using errcode = '42501';
  end if;
  if nullif(btrim(p_name), '') is null then raise exception 'กรุณากรอกชื่อคนขับ'; end if;

  lock table public.drivers in share row exclusive mode;
  insert into public.drivers (code, kind, name, phone)
    values (public.fleet_next_code('C'), 'company', btrim(p_name), nullif(btrim(p_phone), ''))
    returning id into driver_id;
  return driver_id;
end $$;

revoke all on function public.fleet_add_company_driver(text, text) from public, anon, authenticated;
grant execute on function public.fleet_add_company_driver(text, text) to authenticated;

create or replace function public.fleet_edit_company_driver(
  p_id uuid, p_name text, p_phone text, p_employment text, p_head uuid, p_trailer uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare old_head uuid;
begin
  if not public.is_role('planner', 'readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้ข้อมูลรถ' using errcode = '42501';
  end if;
  if nullif(btrim(p_name), '') is null then raise exception 'กรุณากรอกชื่อคนขับ'; end if;
  if p_employment is null or p_employment not in ('employed', 'resigned', 'suspended') then
    raise exception 'สถานะ พขร. รถบริษัทไม่ถูกต้อง';
  end if;

  -- Lock in the same order as fleet_set_head before reading the current bindings.
  perform 1 from public.drivers where kind = 'company' for update;
  select d.head_id into old_head from public.drivers d where d.id = p_id and d.kind = 'company';
  if not found then raise exception 'ไม่พบ พขร. รถบริษัท'; end if;

  if p_employment = 'suspended' and old_head is not null then
    perform public.fleet_set_trailer(old_head, null);
  end if;
  if p_employment <> 'employed' then p_head := null; end if;
  if p_employment = 'employed' then
    update public.drivers set employment = 'employed' where id = p_id and employment <> 'employed';
  end if;
  perform public.fleet_set_head(p_id, p_head);
  if p_head is not null then
    perform public.fleet_set_trailer(p_head, p_trailer);
  end if;
  update public.drivers set name = btrim(p_name), phone = nullif(btrim(p_phone), ''), employment = p_employment
    where id = p_id;
end $$;

-- An import must leave a suspended driver unassigned, even if the sheet still lists their old truck.
do $$
declare
  definition text := pg_get_functiondef('public.fleet_sync(jsonb)'::regprocedure);
  marker text := $fragment$    select id into v_head from public.heads where plate = r->'head'->>'plate';$fragment$;
  guard text := $fragment$    if (select employment from public.drivers
        where kind = 'company' and regexp_replace(name, '\s', '', 'g') = regexp_replace(r->>'name', '\s', '', 'g')
        order by code limit 1) = 'suspended' then
      continue;
    end if;
$fragment$;
begin
  if position(marker in definition) = 0 then raise exception 'ไม่พบขั้นตอนผูกหัวลากใน fleet_sync'; end if;
  execute replace(definition, marker, guard || marker);
end $$;

create function public.jobs_company_driver_employment_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare driver_name text; driver_employment text;
begin
  if new.kind <> 'TR' or new.driver_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.driver_id is not distinct from old.driver_id then return new; end if;

  select name, employment into driver_name, driver_employment
    from public.drivers where id = new.driver_id and kind = 'company' for share;
  if driver_employment <> 'employed' then
    raise exception 'พขร. % มีสถานะพักงานหรือลาออก กรุณาเลือกคนขับคนอื่น', driver_name;
  end if;
  return new;
end $$;

revoke all on function public.jobs_company_driver_employment_guard() from public, anon, authenticated;
create trigger jobs_company_driver_employment_guard before insert or update of driver_id on public.jobs
for each row execute function public.jobs_company_driver_employment_guard();

alter publication supabase_realtime add table public.drivers;
