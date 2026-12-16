-- Store the beneficiary and withholding choice for the container and assigned driver.
create table public.payment_accounts (
  id uuid primary key default gen_random_uuid(),
  tax_name text not null,
  account_name text not null,
  bank text not null,
  account_no text not null,
  unique (bank, account_no, account_name, tax_name)
);

create table public.plan_payment_terms (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs on delete cascade,
  driver_id uuid not null references public.drivers on delete cascade,
  wht_rate numeric(5,2) check (wht_rate in (0,1,3)),
  account_id uuid references public.payment_accounts,
  unique (job_id, driver_id)
);
alter table public.payment_accounts enable row level security;
alter table public.plan_payment_terms enable row level security;
revoke all on public.payment_accounts, public.plan_payment_terms from public, anon, authenticated;
grant select on public.payment_accounts, public.plan_payment_terms to authenticated;
grant all on public.payment_accounts, public.plan_payment_terms to service_role;
create policy payment_accounts_read on public.payment_accounts for select to authenticated
  using ((select public.is_role('admin','planner','readiness','account')));
create policy plan_payment_terms_read on public.plan_payment_terms for select to authenticated
  using ((select public.is_role('admin','planner','readiness','account')));
alter publication supabase_realtime add table public.plan_payment_terms;

create function public.plan_set_payment(p_job uuid, p_driver uuid, p_change jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  action text := p_change->>'field';
  rate numeric;
  account public.payment_accounts;
  details jsonb;
  terms public.plan_payment_terms;
begin
  if not public.is_role('planner','admin') then
    raise exception 'ไม่มีสิทธิ์แก้การตั้งเบิก' using errcode = '42501';
  end if;
  perform 1 from public.jobs where id = p_job and kind = 'TR' and status in ('checked','sent')
    and driver_id = p_driver for share;
  if not found then raise exception 'กรุณาบันทึกคนขับในแพลนก่อนแก้การตั้งเบิก'; end if;

  case action
  when 'rate' then
    rate := (p_change->>'value')::numeric;
    if rate is null or rate not in (0,1,3) then
      raise exception using message = 'เลือกอัตราหัก ณ ที่จ่าย 0%, 1% หรือ 3%';
    end if;
  when 'account' then
    select * into strict account from public.payment_accounts where id = (p_change->>'id')::uuid;
  when 'driver_default' then
    null;
  when 'partner_account', 'new_account' then
    if action = 'partner_account' then
      select to_jsonb(p) into strict details from public.partner_payees p where p.driver_id = (p_change->>'id')::uuid;
    else
      details := p_change;
    end if;
    account.tax_name := btrim(coalesce(details->>'tax_name',''));
    account.account_name := btrim(coalesce(details->>'account_name',''));
    account.bank := btrim(coalesce(details->>'bank',''));
    account.account_no := btrim(coalesce(details->>'account_no',''));
    if account.account_no = '' or account.bank = '' or
       (action = 'new_account' and (account.tax_name = '' or account.account_name = '')) then
      raise exception 'กรุณากรอกข้อมูลบัญชีรับเงินให้ครบ';
    end if;
    insert into public.payment_accounts (tax_name, account_name, bank, account_no)
      values (account.tax_name, account.account_name, account.bank, account.account_no)
      on conflict (bank, account_no, account_name, tax_name) do update set account_name = excluded.account_name
      returning * into account;
  else raise exception 'ข้อมูลการตั้งเบิกไม่ถูกต้อง';
  end case;

  insert into public.plan_payment_terms as t (job_id, driver_id, wht_rate, account_id)
    values (p_job, p_driver, rate, account.id)
    on conflict (job_id, driver_id) do update set
      wht_rate = case when action = 'rate' then excluded.wht_rate else t.wht_rate end,
      account_id = case when action = 'rate' then t.account_id else excluded.account_id end
    returning * into terms;
  select * into account from public.payment_accounts where id = terms.account_id;
  return to_jsonb(terms) || jsonb_build_object('payment_accounts', case when account.id is not null then to_jsonb(account) end);
end $$;
revoke all on function public.plan_set_payment(uuid,uuid,jsonb) from public, anon;
grant execute on function public.plan_set_payment(uuid,uuid,jsonb) to authenticated;
