-- Dispatch contacts belong to the transport job. The backup contact is shared across the plan.
create table public.plan_shipping_contacts (
  job_id uuid primary key references public.jobs on delete cascade,
  name text,
  phone text
);

create table public.plan_driver_message_settings (
  singleton boolean primary key default true check (singleton),
  backup_name text,
  backup_phone text
);
insert into public.plan_driver_message_settings (backup_name, backup_phone) values ('พี่เมย์', '093-673-1908');

alter table public.plan_shipping_contacts enable row level security;
alter table public.plan_driver_message_settings enable row level security;
revoke all on public.plan_shipping_contacts, public.plan_driver_message_settings from public, anon, authenticated;
grant select on public.plan_shipping_contacts, public.plan_driver_message_settings to authenticated;
grant all on public.plan_shipping_contacts, public.plan_driver_message_settings to service_role;
create policy plan_shipping_contacts_read on public.plan_shipping_contacts for select to authenticated
  using ((select public.my_role()) is not null);
create policy plan_driver_message_settings_read on public.plan_driver_message_settings for select to authenticated
  using ((select public.my_role()) is not null);
grant update (backup_name, backup_phone) on public.plan_driver_message_settings to authenticated;
create policy plan_driver_message_settings_write on public.plan_driver_message_settings for update to authenticated
  using ((select public.is_role('planner', 'admin')))
  with check ((select public.is_role('planner', 'admin')));
alter publication supabase_realtime add table public.plan_shipping_contacts;

create function public.plan_set_shipping_contact(p_job uuid, p_name text, p_phone text)
returns public.plan_shipping_contacts language plpgsql security definer set search_path = '' as $$
declare
  contact public.plan_shipping_contacts;
begin
  if not public.is_role('planner', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้ข้อมูลชิปปิ้ง' using errcode = '42501';
  end if;
  perform 1 from public.jobs where id = p_job and kind = 'TR' and status in ('checked', 'sent') for share;
  if not found then raise exception 'ตู้นี้ไม่อยู่ใน Transport plan'; end if;

  insert into public.plan_shipping_contacts (job_id, name, phone)
    values (p_job, nullif(btrim(p_name), ''), nullif(btrim(p_phone), ''))
    on conflict (job_id) do update set name = excluded.name, phone = excluded.phone
    returning * into contact;
  return contact;
end $$;

create function public.plan_update_partner_vehicle(p_driver uuid, p_head text, p_trailer text, p_phone text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  head text := nullif(btrim(p_head), '');
  trailer text := nullif(btrim(p_trailer), '');
  vehicle public.drivers;
begin
  if not public.is_role('planner', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้ข้อมูลรถร่วมจาก Transport plan' using errcode = '42501';
  end if;
  if head is null and trailer is not null then raise exception 'กรุณากรอกทะเบียนหัวลาก'; end if;

  update public.drivers set
    plate_text = nullif(concat_ws(' - ', head, trailer), ''),
    phone = nullif(btrim(p_phone), '')
  where id = p_driver and kind = 'partner'
  returning * into vehicle;
  if not found then raise exception 'ไม่พบรถร่วมที่เลือก'; end if;
  return jsonb_build_object('plate_text', vehicle.plate_text, 'phone', vehicle.phone);
end $$;

revoke all on function public.plan_set_shipping_contact(uuid, text, text),
  public.plan_update_partner_vehicle(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.plan_set_shipping_contact(uuid, text, text),
  public.plan_update_partner_vehicle(uuid, text, text, text) to authenticated;
