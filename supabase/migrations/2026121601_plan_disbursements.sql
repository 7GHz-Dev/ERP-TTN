-- One fleet-wide default. Each saved company assignment keeps its own amount.
create table public.company_freight_settings (
  singleton boolean primary key default true check (singleton),
  amount numeric(12,2) not null check (amount between 0 and 9999999)
);
insert into public.company_freight_settings (amount) values (5000);
alter table public.company_freight_settings enable row level security;
revoke all on public.company_freight_settings from anon, authenticated;
grant select, update (amount) on public.company_freight_settings to authenticated;
grant all on public.company_freight_settings to service_role;
create policy company_freight_read on public.company_freight_settings for select to authenticated
  using ((select public.is_role('planner', 'readiness', 'account', 'admin')));
create policy company_freight_edit on public.company_freight_settings for update to authenticated
  using ((select public.is_role('readiness', 'admin')))
  with check ((select public.is_role('readiness', 'admin')));
alter publication supabase_realtime add table public.company_freight_settings;

create function public.plan_init_company_cost() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.drivers where id = new.driver_id and kind = 'company') then
    insert into public.job_costs as c (job_id, advance)
      select new.id, amount from public.company_freight_settings
      on conflict (job_id) do update set advance = excluded.advance where c.advance is null;
  end if;
  return new;
end $$;
revoke all on function public.plan_init_company_cost() from public, anon, authenticated;
create trigger plan_init_company_cost after insert or update of driver_id on public.jobs
  for each row when (new.kind = 'TR' and new.driver_id is not null)
  execute function public.plan_init_company_cost();

-- Freeze the former default for existing assignments, preserving manual overrides.
insert into public.job_costs as c (job_id, advance)
  select j.id, 5000 from public.jobs j join public.drivers d on d.id = j.driver_id
  where j.kind = 'TR' and d.kind = 'company'
  on conflict (job_id) do update set advance = excluded.advance where c.advance is null;

-- freight_total replaces both parts of a legacy partner fare atomically.
create or replace function public.plan_set_cost(p_job uuid, p_field text, p_amount numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_amt numeric := round(p_amount, 2); c public.job_costs;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์กรอกค่าขนส่ง' using errcode = '42501'; end if;
  if coalesce(p_field, '') not in ('freight', 'freight_total', 'extra', 'advance') then raise exception 'ช่องค่าใช้จ่ายไม่ถูกต้อง'; end if;
  perform 1 from public.jobs j where j.id = p_job and j.kind = 'TR' and j.status in ('checked', 'sent');
  if not found then raise exception 'ตู้นี้ไม่อยู่ใน Transport plan'; end if;
  if v_amt < 0 or v_amt > 9999999 then raise exception 'จำนวนเงินต้องไม่ติดลบ และไม่เกิน 9,999,999 บาท'; end if;
  insert into public.job_costs as t (job_id, freight, extra, advance, by_name, at)
  values (p_job, case when p_field in ('freight', 'freight_total') then v_amt end, case when p_field = 'extra' then v_amt end,
    case when p_field = 'advance' then v_amt end, public.fleet_by_name(), now())
  on conflict (job_id) do update set
    freight = case when p_field in ('freight', 'freight_total') then v_amt else t.freight end,
    extra = case p_field when 'freight_total' then null when 'extra' then v_amt else t.extra end,
    advance = case when p_field = 'advance' then v_amt else t.advance end,
    by_name = excluded.by_name, at = excluded.at
  returning t.* into c;
  if c.freight is null and c.extra is null and c.advance is null then
    delete from public.job_costs t where t.job_id = p_job;
  end if;
  return jsonb_build_object('job_id', c.job_id, 'freight', c.freight, 'extra', c.extra, 'advance', c.advance, 'by_name', c.by_name, 'at', c.at);
end $$;
