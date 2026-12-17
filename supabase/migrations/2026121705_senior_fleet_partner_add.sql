create function public.fleet_add_partner_driver(
  p_name text, p_phone text, p_note text, p_plates text, p_payee jsonb
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  driver_id uuid;
begin
  if not public.is_role('planner', 'readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์เพิ่มข้อมูลรถร่วม' using errcode = '42501';
  end if;
  if nullif(btrim(p_name), '') is null then raise exception 'กรุณากรอกชื่อคนขับ'; end if;

  -- Allocate the code under the same lock as fleet_sync.
  lock table public.drivers in share row exclusive mode;
  insert into public.drivers (code, kind, name)
    values (public.fleet_next_code('P'), 'partner', btrim(p_name))
    returning id into driver_id;
  perform public.fleet_edit_partner_driver(driver_id, p_name, p_phone, p_note, true, p_plates, p_payee);
  return driver_id;
end $$;

revoke all on function public.fleet_add_partner_driver(text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.fleet_add_partner_driver(text, text, text, text, jsonb) to authenticated;
