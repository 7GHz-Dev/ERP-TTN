-- คำขอรวมใบแจ้งหนี้ (RQ) · ชุดส่งสำนักงานบัญชี (SB) · การรวมใบเดิมเป็นใบใหม่
-- คำขอ "ยังใช้อยู่" = สถานะไม่ใช่ returned / merged

create table public.doc_counters (
  prefix text not null,
  period text not null,
  last int not null default 0,
  primary key (prefix, period)
);
alter table public.doc_counters enable row level security;
revoke all on public.doc_counters from anon, authenticated;

create function public.next_doc_no(p_prefix text, p_period text, p_width int) returns text
language plpgsql security definer set search_path = '' as $$
declare v_last int;
begin
  insert into public.doc_counters as c (prefix, period, last) values (p_prefix, p_period, 1)
  on conflict (prefix, period) do update set last = c.last + 1
  returning last into v_last;
  return p_prefix || p_period || lpad(v_last::text, p_width, '0');
end $$;
revoke execute on function public.next_doc_no(text, text, int) from public, anon, authenticated;

create table public.office_batches (
  id uuid primary key default gen_random_uuid(),
  batch_no text not null unique,
  excel_path text,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);

create table public.invoice_requests (
  id uuid primary key default gen_random_uuid(),
  req_no text not null unique,
  customer text not null,
  credit_days int,
  status text not null default 'requested' check (status in
    ('requested', 'returned', 'approved', 'at_office', 'numbered', 'confirmed', 'sent_customer', 'paid', 'merged')),
  invoice_no text unique,
  pdf_path text,
  office_batch_id uuid references public.office_batches on delete set null,
  merged_into uuid references public.invoice_requests on delete set null,
  return_reason text,
  created_by uuid default auth.uid() references auth.users on delete set null,
  requested_at timestamptz not null default now(),
  approved_at timestamptz, numbered_at timestamptz, confirmed_at timestamptz,
  sent_customer_at timestamptz, paid_at timestamptz
);
create index invoice_requests_status_idx on public.invoice_requests (status);

create table public.invoice_request_items (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.invoice_requests on delete cascade,
  job_id uuid references public.jobs on delete restrict,
  child_request_id uuid references public.invoice_requests on delete restrict,
  check ((job_id is null) <> (child_request_id is null))
);
create index invoice_request_items_req_idx on public.invoice_request_items (request_id);
create index invoice_request_items_job_idx on public.invoice_request_items (job_id);
create index invoice_request_items_child_idx on public.invoice_request_items (child_request_id);

-- Job ทั้งหมดของคำขอ รวมที่อยู่ในใบเดิมที่ถูกรวมเข้ามา
create view public.request_jobs with (security_invoker = true) as
with recursive t(request_id, node_id, job_id) as (
  select i.request_id, i.child_request_id, i.job_id from public.invoice_request_items i
  union all
  select t.request_id, i.child_request_id, i.job_id
    from t join public.invoice_request_items i on i.request_id = t.node_id
)
select request_id, job_id from t where job_id is not null;

do $$
declare t text;
begin
  foreach t in array array['office_batches', 'invoice_requests', 'invoice_request_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.my_role() is not null)', t || '_select', t);
    execute format('revoke insert, update, delete on public.%I from authenticated', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;
revoke all on public.request_jobs from anon;

create function public.request_invoice(p_job_ids uuid[], p_child_ids uuid[], p_credit_days int)
returns public.invoice_requests
language plpgsql security definer set search_path = '' as $$
declare
  v_jobs uuid[] := coalesce(p_job_ids, '{}');
  v_kids uuid[] := coalesce(p_child_ids, '{}');
  j record; c record; v_customers text[]; r public.invoice_requests;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์ขอรวมใบแจ้งหนี้' using errcode = '42501'; end if;
  if cardinality(v_jobs) + cardinality(v_kids) = 0 then raise exception 'ยังไม่ได้เลือกงานหรือใบแจ้งหนี้'; end if;

  -- ล็อกตามลำดับเลขเสมอ กันสองคนกดพร้อมกัน
  for j in select * from public.jobs where id = any(v_jobs) order by job_no for update loop
    if j.status <> 'checked' then raise exception 'งาน % ยังไม่ได้ตรวจ หรือถูกส่งไปแล้ว', j.job_no; end if;
    if exists (select 1 from public.invoice_request_items i join public.invoice_requests q on q.id = i.request_id
                where i.job_id = j.id and q.status not in ('returned', 'merged')) then
      raise exception 'งาน % อยู่ในคำขออื่นแล้ว', j.job_no;
    end if;
  end loop;
  if (select count(*) from public.jobs where id = any(v_jobs)) <> cardinality(v_jobs) then raise exception 'ไม่พบงานบางรายการ'; end if;

  for c in select * from public.invoice_requests where id = any(v_kids) order by req_no for update loop
    if c.status not in ('confirmed', 'sent_customer') then
      raise exception 'ใบแจ้งหนี้ % รวมไม่ได้ (ต้องยืนยันแล้วและยังไม่รับเงิน)', coalesce(c.invoice_no, c.req_no);
    end if;
    if exists (select 1 from public.invoice_request_items i join public.invoice_requests q on q.id = i.request_id
                where i.child_request_id = c.id and q.status not in ('returned', 'merged')) then
      raise exception 'ใบแจ้งหนี้ % อยู่ในคำขอรวมอื่นแล้ว', coalesce(c.invoice_no, c.req_no);
    end if;
  end loop;
  if (select count(*) from public.invoice_requests where id = any(v_kids)) <> cardinality(v_kids) then raise exception 'ไม่พบใบแจ้งหนี้บางรายการ'; end if;

  select array_agg(distinct x) into v_customers from (
    select customer x from public.jobs where id = any(v_jobs)
    union all select customer from public.invoice_requests where id = any(v_kids)) s;
  if cardinality(v_customers) <> 1 or v_customers[1] is null then
    raise exception 'รวมได้เฉพาะงานของลูกค้ารายเดียวกัน';
  end if;

  insert into public.invoice_requests (req_no, customer, credit_days, created_by)
  values (public.next_doc_no('RQ', to_char(now() at time zone 'Asia/Bangkok', 'YYMMDD'), 3), v_customers[1],
          coalesce(p_credit_days, (select min(credit_days) from public.jobs where id = any(v_jobs)),
                   (select min(credit_days) from public.invoice_requests where id = any(v_kids))),
          auth.uid())
  returning * into r;
  insert into public.invoice_request_items (request_id, job_id) select r.id, unnest(v_jobs);
  insert into public.invoice_request_items (request_id, child_request_id) select r.id, unnest(v_kids);
  update public.jobs set status = 'sent', updated_at = now() where id = any(v_jobs);
  return r;
end $$;

-- ตรวจสิทธิ์ + ล็อกคำขอ + ตรวจสถานะตั้งต้น
create function public.request_lock(p_id uuid, p_roles text[], p_from text[]) returns public.invoice_requests
language plpgsql security definer set search_path = '' as $$
declare r public.invoice_requests;
begin
  if not public.is_role(variadic p_roles) then raise exception 'ไม่มีสิทธิ์ทำรายการนี้' using errcode = '42501'; end if;
  select * into r from public.invoice_requests where id = p_id for update;
  if not found then raise exception 'ไม่พบคำขอ'; end if;
  if not (r.status = any(p_from)) then raise exception 'คำขอ % อยู่ในสถานะที่ทำรายการนี้ไม่ได้', r.req_no; end if;
  return r;
end $$;
revoke execute on function public.request_lock(uuid, text[], text[]) from public, anon, authenticated;

create function public.request_return(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.request_lock(p_id, array['account', 'admin'], array['requested', 'approved']);
  if coalesce(btrim(p_reason), '') = '' then raise exception 'กรุณาระบุเหตุผลที่ส่งคืน'; end if;
  update public.invoice_requests set status = 'returned', return_reason = p_reason where id = p_id;
  update public.jobs set status = 'draft', updated_at = now()
   where id in (select job_id from public.invoice_request_items where request_id = p_id and job_id is not null);
end $$;

create function public.request_approve(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.request_lock(p_id, array['account', 'admin'], array['requested']);
  update public.invoice_requests set status = 'approved', approved_at = now() where id = p_id;
end $$;

create function public.office_batch_create(p_request_ids uuid[]) returns public.office_batches
language plpgsql security definer set search_path = '' as $$
declare b public.office_batches; q record;
begin
  if not public.is_role('account', 'admin') then raise exception 'ไม่มีสิทธิ์ทำรายการนี้' using errcode = '42501'; end if;
  if coalesce(cardinality(p_request_ids), 0) = 0 then raise exception 'ยังไม่ได้เลือกคำขอ'; end if;
  for q in select * from public.invoice_requests where id = any(p_request_ids) order by req_no for update loop
    if q.status <> 'approved' then raise exception 'คำขอ % ยังไม่ผ่านการตรวจ', q.req_no; end if;
  end loop;
  if (select count(*) from public.invoice_requests where id = any(p_request_ids)) <> cardinality(p_request_ids) then
    raise exception 'ไม่พบคำขอบางรายการ';
  end if;
  insert into public.office_batches (batch_no, created_by)
  values (public.next_doc_no('SB', to_char(now() at time zone 'Asia/Bangkok', 'YYYYMMDD'), 4), auth.uid())
  returning * into b;
  update public.invoice_requests set status = 'at_office', office_batch_id = b.id where id = any(p_request_ids);
  return b;
end $$;

create function public.office_batch_set_excel(p_batch uuid, p_path text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('account', 'admin') then raise exception 'ไม่มีสิทธิ์ทำรายการนี้' using errcode = '42501'; end if;
  update public.office_batches set excel_path = p_path where id = p_batch;
  if not found then raise exception 'ไม่พบชุดส่งสำนักงานบัญชี'; end if;
end $$;

create function public.request_set_invoice(p_id uuid, p_invoice_no text, p_pdf_path text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_no text := upper(btrim(coalesce(p_invoice_no, '')));
begin
  perform public.request_lock(p_id, array['account', 'admin'], array['at_office', 'numbered']);
  if v_no = '' then raise exception 'กรุณาใส่เลขใบแจ้งหนี้'; end if;
  if coalesce(btrim(p_pdf_path), '') = '' then raise exception 'กรุณาแนบไฟล์ PDF ใบแจ้งหนี้'; end if;
  if exists (select 1 from public.invoice_requests where invoice_no = v_no and id <> p_id) then
    raise exception 'เลขใบแจ้งหนี้นี้มีในระบบแล้ว';
  end if;
  begin
    update public.invoice_requests set status = 'numbered', invoice_no = v_no, pdf_path = p_pdf_path, numbered_at = now()
     where id = p_id;
  exception when unique_violation then
    raise exception 'เลขใบแจ้งหนี้นี้มีในระบบแล้ว';
  end;
end $$;

create function public.request_confirm(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  perform public.request_lock(p_id, array['account', 'admin'], array['numbered']);
  for c in select q.* from public.invoice_requests q join public.invoice_request_items i on i.child_request_id = q.id
            where i.request_id = p_id order by q.req_no for update of q loop
    if c.status not in ('confirmed', 'sent_customer') then
      raise exception 'ใบแจ้งหนี้ % เปลี่ยนสถานะไปแล้ว รวมไม่ได้', coalesce(c.invoice_no, c.req_no);
    end if;
  end loop;
  update public.invoice_requests set status = 'confirmed', confirmed_at = now() where id = p_id;
  update public.invoice_requests set status = 'merged', merged_into = p_id
   where id in (select child_request_id from public.invoice_request_items where request_id = p_id and child_request_id is not null);
end $$;

create function public.request_send_customer(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.request_lock(p_id, array['sale', 'admin'], array['confirmed']);
  update public.invoice_requests set status = 'sent_customer', sent_customer_at = now() where id = p_id;
end $$;

create function public.request_mark_paid(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.request_lock(p_id, array['account', 'admin'], array['sent_customer']);
  update public.invoice_requests set status = 'paid', paid_at = now() where id = p_id;
end $$;

revoke execute on function public.request_invoice(uuid[], uuid[], int), public.request_return(uuid, text),
  public.request_approve(uuid), public.office_batch_create(uuid[]), public.office_batch_set_excel(uuid, text),
  public.request_set_invoice(uuid, text, text), public.request_confirm(uuid), public.request_send_customer(uuid),
  public.request_mark_paid(uuid) from public, anon;
grant execute on function public.request_invoice(uuid[], uuid[], int), public.request_return(uuid, text),
  public.request_approve(uuid), public.office_batch_create(uuid[]), public.office_batch_set_excel(uuid, text),
  public.request_set_invoice(uuid, text, text), public.request_confirm(uuid), public.request_send_customer(uuid),
  public.request_mark_paid(uuid) to authenticated;
