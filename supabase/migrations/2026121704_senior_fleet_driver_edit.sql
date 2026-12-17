-- Let Senior Fleet edit existing records with the same binding rules as Fleet Officer.
do $$
declare
  fn regprocedure;
  definition text;
  old_role_check text := $q$is_role('readiness', 'admin')$q$;
begin
  foreach fn in array array['public.fleet_set_head(uuid,uuid)'::regprocedure,
                           'public.fleet_set_trailer(uuid,uuid)'::regprocedure] loop
    definition := pg_get_functiondef(fn);
    if position(old_role_check in definition) = 0 then
      raise exception 'ไม่พบการตรวจสิทธิ์เดิมใน %', fn;
    end if;
    execute replace(definition, old_role_check, $q$is_role('planner', 'readiness', 'admin')$q$);
  end loop;
end $$;

create function public.fleet_edit_company_driver(
  p_id uuid, p_name text, p_phone text, p_employment text, p_head uuid, p_trailer uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare
  head_id uuid := case when p_employment = 'resigned' then null else p_head end;
begin
  if not public.is_role('planner', 'readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้ข้อมูลรถ' using errcode = '42501';
  end if;
  if nullif(btrim(p_name), '') is null then raise exception 'กรุณากรอกชื่อคนขับ'; end if;

  perform public.fleet_set_head(p_id, head_id);
  if head_id is not null then
    perform public.fleet_set_trailer(head_id, p_trailer);
  end if;
  update public.drivers d set name = btrim(p_name), phone = nullif(btrim(p_phone), ''), employment = p_employment
    where d.id = p_id;
end $$;

create function public.fleet_edit_partner_driver(
  p_id uuid, p_name text, p_phone text, p_note text, p_active boolean, p_plates text, p_payee jsonb
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('planner', 'readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้ข้อมูลรถ' using errcode = '42501';
  end if;
  if nullif(btrim(p_name), '') is null then raise exception 'กรุณากรอกชื่อคนขับ'; end if;

  update public.drivers d set name = btrim(p_name), phone = nullif(btrim(p_phone), ''),
    note = nullif(btrim(p_note), ''), active = p_active, plate_text = nullif(btrim(p_plates), '')
    where d.id = p_id and d.kind = 'partner';
  if not found then raise exception 'ไม่พบรถร่วมที่เลือก'; end if;

  if coalesce(jsonb_strip_nulls(p_payee), '{}'::jsonb) = '{}'::jsonb then
    delete from public.partner_payees where driver_id = p_id;
  else
    insert into public.partner_payees (driver_id, payee_type, tax_name, account_name, bank, account_no)
      values (p_id, p_payee->>'payee_type', p_payee->>'tax_name', p_payee->>'account_name', p_payee->>'bank', p_payee->>'account_no')
      on conflict (driver_id) do update set
        payee_type = excluded.payee_type, tax_name = excluded.tax_name, account_name = excluded.account_name,
        bank = excluded.bank, account_no = excluded.account_no, updated_at = now();
  end if;
end $$;

revoke all on function public.fleet_edit_company_driver(uuid, text, text, text, uuid, uuid),
  public.fleet_edit_partner_driver(uuid, text, text, text, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.fleet_edit_company_driver(uuid, text, text, text, uuid, uuid),
  public.fleet_edit_partner_driver(uuid, text, text, text, boolean, text, jsonb) to authenticated;
