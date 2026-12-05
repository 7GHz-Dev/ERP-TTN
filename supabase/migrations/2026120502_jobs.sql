-- งาน (Job) + รายการราคา + เลข Job + วันแพลน (KOLA ใช้ตรวจว่าแพลนยืนยันแล้ว)

create table public.job_counters (
  prefix text not null check (prefix in ('TR', 'SV')),
  yymm text not null,
  last int not null default 0,
  primary key (prefix, yymm)
);
alter table public.job_counters enable row level security;
revoke all on public.job_counters from anon, authenticated;

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  job_no text not null unique,
  kind text not null check (kind in ('TR', 'SV')),
  status text not null default 'wait_info' check (status in ('wait_info', 'draft', 'checked', 'sent', 'cancelled')),
  customer text, pic text, bl_no text, service_type text, description text,
  eta date, effective_date date, shipping_line text,
  origin text, destination text, pod text, container_no text, cargo_weight_kg numeric,
  customer_requirement text, shipping_agent text, credit_days int, invoice_note text,
  profile_id uuid, driver_id uuid, plan_service_type text,
  source text, source_ref text, source_job_no text, source_data jsonb, source_sent_at timestamptz,
  kola_resent_after_cancel boolean not null default false,
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, source_ref)
);
create index jobs_effective_date_idx on public.jobs (effective_date);
create index jobs_bl_no_idx on public.jobs (bl_no);

create table public.job_lines (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs on delete cascade,
  sort int not null default 0,
  revenue_type text not null,
  unit numeric not null default 1,
  unit_price numeric not null default 0,
  vat_rate numeric not null default 0 check (vat_rate in (0, 7)),
  wht_rate numeric not null default 0 check (wht_rate in (0, 1, 3, 5)),
  created_at timestamptz not null default now()
);
create index job_lines_job_idx on public.job_lines (job_id);

create table public.plan_days (
  plan_date date primary key,
  status text not null default 'draft' check (status in ('draft', 'confirmed')),
  saved_at timestamptz, saved_by uuid references auth.users on delete set null,
  confirmed_at timestamptz, confirmed_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now()
);

-- ช่องที่ต้องครบก่อนเป็น Draft · ต้องตรงกับ REQUIRED ใน public/js/lib/jobs.js
create function public.job_required_missing(j public.jobs) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(f), '{}') from unnest(
    case when j.kind = 'SV'
      then array['customer', 'service_type', 'description', 'bl_no', 'effective_date', 'origin', 'destination']
      else array['customer', 'service_type', 'description', 'bl_no', 'effective_date', 'origin', 'destination', 'container_no'] end
  ) f
  where coalesce(btrim(to_jsonb(j) ->> f), '') = ''
$$;

create function public.next_job_no(p_kind text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_yymm text := to_char(now() at time zone 'Asia/Bangkok', 'YYMM'); v_last int;
begin
  if p_kind not in ('TR', 'SV') then raise exception 'ประเภทงานไม่ถูกต้อง: %', p_kind; end if;
  insert into public.job_counters as c (prefix, yymm, last) values (p_kind, v_yymm, 1)
  on conflict (prefix, yymm) do update set last = c.last + 1
  returning last into v_last;
  return p_kind || v_yymm || lpad(v_last::text, 4, '0');
end $$;
revoke execute on function public.next_job_no(text) from public, anon, authenticated;

-- ช่องที่ Sale แก้ได้ผ่าน job_create / job_update
create function public.job_apply_fields(j public.jobs, p jsonb) returns public.jobs
language plpgsql immutable set search_path = '' as $$
declare k text;
begin
  if p is null or p = '{}'::jsonb then return j; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('customer', 'pic', 'bl_no', 'service_type', 'description', 'eta', 'effective_date', 'shipping_line',
                 'origin', 'destination', 'pod', 'container_no', 'cargo_weight_kg', 'customer_requirement',
                 'shipping_agent', 'credit_days', 'invoice_note', 'driver_id', 'plan_service_type') then
      raise exception 'แก้ช่อง % ไม่ได้', k;
    end if;
  end loop;
  j := jsonb_populate_record(j, (select jsonb_object_agg(key, case when jsonb_typeof(value) = 'string' and btrim(value #>> '{}') = '' then 'null'::jsonb else value end)
                                    from jsonb_each(p)));
  return j;
end $$;

create function public.job_create(p jsonb) returns public.jobs
language plpgsql security definer set search_path = '' as $$
declare j public.jobs; v_kind text := coalesce(p ->> 'kind', 'TR');
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์สร้างงาน' using errcode = '42501'; end if;
  if v_kind not in ('TR', 'SV') then raise exception 'ประเภทงานไม่ถูกต้อง'; end if;
  j.kind := v_kind;
  j := public.job_apply_fields(j, p - 'kind');
  j.id := gen_random_uuid();
  j.job_no := public.next_job_no(v_kind);
  j.status := case when cardinality(public.job_required_missing(j)) = 0 then 'draft' else 'wait_info' end;
  j.kola_resent_after_cancel := false;
  j.created_by := auth.uid();
  j.created_at := now();
  j.updated_at := now();
  insert into public.jobs select j.*;
  return j;
end $$;

create function public.job_update(p_id uuid, p jsonb) returns public.jobs
language plpgsql security definer set search_path = '' as $$
declare j public.jobs;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์แก้งาน' using errcode = '42501'; end if;
  select * into j from public.jobs where id = p_id for update;
  if not found then raise exception 'ไม่พบงาน'; end if;
  if j.status not in ('wait_info', 'draft') then
    raise exception 'งาน % สถานะ % แก้ไม่ได้', j.job_no, j.status;
  end if;
  j := public.job_apply_fields(j, p - 'kind');
  j.status := case when cardinality(public.job_required_missing(j)) = 0 then 'draft' else 'wait_info' end;
  j.updated_at := now();
  update public.jobs t set (customer, pic, bl_no, service_type, description, eta, effective_date, shipping_line, origin,
    destination, pod, container_no, cargo_weight_kg, customer_requirement, shipping_agent, credit_days, invoice_note,
    driver_id, plan_service_type, status, updated_at)
  = (j.customer, j.pic, j.bl_no, j.service_type, j.description, j.eta, j.effective_date, j.shipping_line, j.origin,
    j.destination, j.pod, j.container_no, j.cargo_weight_kg, j.customer_requirement, j.shipping_agent, j.credit_days,
    j.invoice_note, j.driver_id, j.plan_service_type, j.status, j.updated_at)
  where t.id = p_id;
  return j;
end $$;

create function public.job_cancel(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_status text; v_no text;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์ยกเลิกงาน' using errcode = '42501'; end if;
  select status, job_no into v_status, v_no from public.jobs where id = p_id for update;
  if not found then raise exception 'ไม่พบงาน'; end if;
  if v_status = 'sent' then raise exception 'งาน % ส่งบัญชีแล้ว ยกเลิกไม่ได้', v_no; end if;
  update public.jobs set status = 'cancelled', updated_at = now() where id = p_id;
end $$;

revoke execute on function public.job_create(jsonb), public.job_update(uuid, jsonb), public.job_cancel(uuid) from public, anon;
grant execute on function public.job_create(jsonb), public.job_update(uuid, jsonb), public.job_cancel(uuid) to authenticated;

alter table public.jobs enable row level security;
create policy jobs_select on public.jobs for select to authenticated using (public.my_role() is not null);
revoke insert, update, delete on public.jobs from anon, authenticated;
revoke all on public.jobs from anon;

alter table public.job_lines enable row level security;
create policy job_lines_select on public.job_lines for select to authenticated using (public.my_role() is not null);
create policy job_lines_write on public.job_lines for all to authenticated
  using (public.is_role('sale', 'admin') and exists (select 1 from public.jobs j where j.id = job_id and j.status = 'draft'))
  with check (public.is_role('sale', 'admin') and exists (select 1 from public.jobs j where j.id = job_id and j.status = 'draft'));
revoke all on public.job_lines from anon;

alter table public.plan_days enable row level security;
create policy plan_days_select on public.plan_days for select to authenticated using (public.my_role() is not null);
revoke insert, update, delete on public.plan_days from anon, authenticated;
revoke all on public.plan_days from anon;
