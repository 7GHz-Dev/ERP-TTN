-- รูปแบบรายได้ (จากใบเสนอราคา) + Draft ใบแจ้งหนี้ต่อ Job

create table public.revenue_profiles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  quote_ref text,
  quote_pdf_path text,
  customer text,                       -- null = ทุกลูกค้า
  origin text not null,
  destination text not null,
  service_type text not null,
  description text not null,
  credit_days int not null default 30,
  notes text,
  status text not null default 'draft' check (status in ('draft', 'active', 'inactive')),
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index revenue_profiles_active_uq on public.revenue_profiles
  (coalesce(customer, ''), origin, destination, service_type, description) where status = 'active';

create table public.revenue_profile_lines (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.revenue_profiles on delete cascade,
  sort int not null default 0,
  revenue_type text not null,
  unit numeric not null default 1,
  basis text not null default 'excl' check (basis in ('excl', 'incl', 'net')),
  amount numeric not null default 0,
  unit_price numeric not null default 0,
  vat_rate numeric not null default 0 check (vat_rate in (0, 7)),
  wht_rate numeric not null default 0 check (wht_rate in (0, 1, 3, 5))
);
create index revenue_profile_lines_profile_idx on public.revenue_profile_lines (profile_id);

alter table public.jobs add constraint jobs_profile_fk foreign key (profile_id) references public.revenue_profiles on delete set null;

alter table public.revenue_profiles enable row level security;
create policy revenue_profiles_select on public.revenue_profiles for select to authenticated using (public.my_role() is not null);
create policy revenue_profiles_write on public.revenue_profiles for all to authenticated
  using (public.is_role('sale', 'account', 'admin')) with check (public.is_role('sale', 'account', 'admin'));
alter table public.revenue_profile_lines enable row level security;
create policy revenue_profile_lines_select on public.revenue_profile_lines for select to authenticated using (public.my_role() is not null);
create policy revenue_profile_lines_write on public.revenue_profile_lines for all to authenticated
  using (public.is_role('sale', 'account', 'admin')) with check (public.is_role('sale', 'account', 'admin'));
revoke all on public.revenue_profiles, public.revenue_profile_lines from anon;

create function public.profile_activate(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('sale', 'account', 'admin') then raise exception 'ไม่มีสิทธิ์' using errcode = '42501'; end if;
  if not exists (select 1 from public.revenue_profile_lines where profile_id = p_id) then
    raise exception 'รูปแบบรายได้ต้องมีรายการราคาอย่างน้อย 1 รายการ';
  end if;
  begin
    update public.revenue_profiles set status = 'active', updated_at = now() where id = p_id;
  exception when unique_violation then
    raise exception 'มีรูปแบบรายได้ที่ใช้งานอยู่แล้วสำหรับเงื่อนไขนี้';
  end;
  if not found then raise exception 'ไม่พบรูปแบบรายได้'; end if;
end $$;

create function public.job_apply_profile(p_job uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.jobs; p public.revenue_profiles;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์' using errcode = '42501'; end if;
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'ไม่พบงาน'; end if;
  if j.status <> 'draft' then raise exception 'งาน % ต้องเป็น Draft ก่อนใส่ราคา', j.job_no; end if;
  delete from public.job_lines where job_id = p_job;
  if p_profile is null then
    insert into public.job_lines (job_id, sort, revenue_type, unit, unit_price, vat_rate, wht_rate)
    values (p_job, 1, case when j.kind = 'SV' then 'ค่าบริการ' else 'ค่าขนส่ง' end, 1, 0,
            case when j.kind = 'SV' then 7 else 0 end, case when j.kind = 'SV' then 3 else 1 end);
    update public.jobs set credit_days = 30, profile_id = null, updated_at = now() where id = p_job;
  else
    select * into p from public.revenue_profiles where id = p_profile;
    if not found then raise exception 'ไม่พบรูปแบบรายได้'; end if;
    if p.status <> 'active' then raise exception 'รูปแบบรายได้นี้ยังไม่เปิดใช้งาน'; end if;
    insert into public.job_lines (job_id, sort, revenue_type, unit, unit_price, vat_rate, wht_rate)
    select p_job, l.sort, l.revenue_type, l.unit, l.unit_price, l.vat_rate, l.wht_rate
      from public.revenue_profile_lines l where l.profile_id = p_profile order by l.sort;
    update public.jobs set credit_days = p.credit_days, invoice_note = p.notes, profile_id = p.id, updated_at = now()
     where id = p_job;
  end if;
end $$;

create function public.job_check(p_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare j record;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์' using errcode = '42501'; end if;
  for j in select * from public.jobs where id = any(p_ids) order by job_no for update loop
    if j.status <> 'draft' then raise exception 'งาน % ไม่ใช่ Draft', j.job_no; end if;
    if not exists (select 1 from public.job_lines where job_id = j.id) then
      raise exception 'งาน % ยังไม่มีรายการราคา', j.job_no;
    end if;
  end loop;
  if (select count(*) from public.jobs where id = any(p_ids)) <> cardinality(p_ids) then raise exception 'ไม่พบงานบางรายการ'; end if;
  update public.jobs set status = 'checked', updated_at = now() where id = any(p_ids);
end $$;

create function public.job_uncheck(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_status text; v_no text;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์' using errcode = '42501'; end if;
  select status, job_no into v_status, v_no from public.jobs where id = p_id for update;
  if not found then raise exception 'ไม่พบงาน'; end if;
  if v_status <> 'checked' then raise exception 'งาน % ไม่ใช่สถานะตรวจแล้ว', v_no; end if;
  update public.jobs set status = 'draft', updated_at = now() where id = p_id;
end $$;

revoke execute on function public.profile_activate(uuid), public.job_apply_profile(uuid, uuid), public.job_check(uuid[]),
  public.job_uncheck(uuid) from public, anon;
grant execute on function public.profile_activate(uuid), public.job_apply_profile(uuid, uuid), public.job_check(uuid[]),
  public.job_uncheck(uuid) to authenticated;
