-- Sale แยก 2 ฝั่งตามที่มาของงาน: งานจาก ERP KOLA → Sale KOLA (บทบาท sale_kola) · งานอื่นทั้งหมด → Sale งานทั่วไป (บทบาท sale)
-- Fleet เห็นรวมเหมือนเดิม · คำขอใบแจ้งหนี้และชุดส่งสำนักงานบัญชีอยู่ฝั่งเดียวเสมอ (บัญชีแยกคิวตามฝั่ง)

alter table public.profiles drop constraint profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'sale', 'sale_kola', 'account', 'manager', 'planner', 'readiness'));

-- sale_kola มีสิทธิ์ทุกอย่างที่ให้ 'sale' (รูปแบบรายได้, ไฟล์ใบเสนอราคา ฯลฯ) ส่วนการแยกฝั่งคุมด้วย trigger ด้านล่าง
create or replace function public.is_role(variadic roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() = any(roles) or (public.my_role() = 'sale_kola' and 'sale' = any(roles)), false)
$$;

-- ฝั่งของผู้ใช้: null = ไม่จำกัดฝั่ง (admin, บัญชี, Fleet, KOLA)
create function public.my_desk() returns text
language sql stable security definer set search_path = '' as $$
  select case public.my_role() when 'sale_kola' then 'kola' when 'sale' then 'general' end
$$;

create function public.desk_label(p_desk text) returns text
language sql immutable set search_path = '' as $$
  select case p_desk when 'kola' then 'Sale KOLA' else 'Sale งานทั่วไป' end
$$;
revoke execute on function public.my_desk() from public, anon;

-- ฝั่งของงานคำนวณจาก source ใน trigger (ไม่ใช้ generated column เพราะ job_create แทรกทั้งแถว)
alter table public.jobs add column desk text not null default 'general' check (desk in ('kola', 'general'));
update public.jobs set desk = 'kola' where source = 'KOLA';
create index jobs_desk_idx on public.jobs (desk, status);
alter table public.invoice_requests add column desk text not null default 'general' check (desk in ('kola', 'general'));
alter table public.office_batches add column desk text not null default 'general' check (desk in ('kola', 'general'));

-- งาน: Sale แก้ได้เฉพาะฝั่งตัวเอง (ทั้งผ่านฟังก์ชันและตรง)
create function public.jobs_desk_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare d text := public.my_desk(); v text := case when new.source = 'KOLA' then 'kola' else 'general' end;
begin
  new.desk := v;
  if d is null then return new; end if;
  if tg_op = 'UPDATE' and old.desk <> d then
    raise exception 'งาน % เป็นของ %', old.job_no, public.desk_label(old.desk) using errcode = '42501';
  end if;
  if v <> d then
    raise exception 'งาน % เป็นของ %', coalesce(new.job_no, ''), public.desk_label(v) using errcode = '42501';
  end if;
  return new;
end $$;
create trigger jobs_desk_guard before insert or update on public.jobs for each row execute function public.jobs_desk_guard();

create function public.job_lines_desk_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare d text := public.my_desk(); j record;
begin
  if d is null then return coalesce(new, old); end if;
  select job_no, desk into j from public.jobs where id = coalesce(new.job_id, old.job_id);
  if found and j.desk <> d then
    raise exception 'งาน % เป็นของ %', j.job_no, public.desk_label(j.desk) using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
create trigger job_lines_desk_guard before insert or update or delete on public.job_lines
  for each row execute function public.job_lines_desk_guard();

-- คำขอ: Sale ทำรายการ (เช่น ส่งลูกค้า) ได้เฉพาะคำขอฝั่งตัวเอง
create function public.invoice_requests_desk_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare d text := public.my_desk();
begin
  if d is not null and (old.desk <> d or new.desk <> d) then
    raise exception 'คำขอ % เป็นของ %', old.req_no, public.desk_label(old.desk) using errcode = '42501';
  end if;
  return new;
end $$;
create trigger invoice_requests_desk_guard before update on public.invoice_requests
  for each row execute function public.invoice_requests_desk_guard();

create or replace function public.request_invoice(p_job_ids uuid[], p_child_ids uuid[], p_credit_days int)
returns public.invoice_requests
language plpgsql security definer set search_path = '' as $$
declare
  v_jobs uuid[] := coalesce(p_job_ids, '{}');
  v_kids uuid[] := coalesce(p_child_ids, '{}');
  j record; c record; v_customers text[]; v_desks text[]; r public.invoice_requests;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์ขอรวมใบแจ้งหนี้' using errcode = '42501'; end if;
  if cardinality(v_jobs) + cardinality(v_kids) = 0 then raise exception 'ยังไม่ได้เลือกงานหรือใบแจ้งหนี้'; end if;

  select array_agg(distinct x) into v_desks from (
    select desk x from public.jobs where id = any(v_jobs)
    union all select desk from public.invoice_requests where id = any(v_kids)) s;
  if cardinality(v_desks) > 1 then raise exception 'รวมงานคนละฝั่งไม่ได้ (Sale KOLA / Sale งานทั่วไป)'; end if;
  if public.my_desk() is not null and v_desks[1] <> public.my_desk() then
    raise exception 'รายการที่เลือกเป็นของ %', public.desk_label(v_desks[1]) using errcode = '42501';
  end if;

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

  insert into public.invoice_requests (req_no, customer, credit_days, created_by, desk)
  values (public.next_doc_no('RQ', to_char(now() at time zone 'Asia/Bangkok', 'YYMMDD'), 3), v_customers[1],
          coalesce(p_credit_days, (select min(credit_days) from public.jobs where id = any(v_jobs)),
                   (select min(credit_days) from public.invoice_requests where id = any(v_kids))),
          auth.uid(), v_desks[1])
  returning * into r;
  insert into public.invoice_request_items (request_id, job_id) select r.id, unnest(v_jobs);
  insert into public.invoice_request_items (request_id, child_request_id) select r.id, unnest(v_kids);
  update public.jobs set status = 'sent', updated_at = now() where id = any(v_jobs);
  return r;
end $$;

create or replace function public.office_batch_create(p_request_ids uuid[]) returns public.office_batches
language plpgsql security definer set search_path = '' as $$
declare b public.office_batches; q record; v_desks text[];
begin
  if not public.is_role('account', 'admin') then raise exception 'ไม่มีสิทธิ์ทำรายการนี้' using errcode = '42501'; end if;
  if coalesce(cardinality(p_request_ids), 0) = 0 then raise exception 'ยังไม่ได้เลือกคำขอ'; end if;
  for q in select * from public.invoice_requests where id = any(p_request_ids) order by req_no for update loop
    if q.status <> 'approved' then raise exception 'คำขอ % ยังไม่ผ่านการตรวจ', q.req_no; end if;
  end loop;
  if (select count(*) from public.invoice_requests where id = any(p_request_ids)) <> cardinality(p_request_ids) then
    raise exception 'ไม่พบคำขอบางรายการ';
  end if;
  select array_agg(distinct desk) into v_desks from public.invoice_requests where id = any(p_request_ids);
  if cardinality(v_desks) > 1 then raise exception 'รวมคำขอคนละฝั่งในชุดเดียวกันไม่ได้ (Sale KOLA / Sale งานทั่วไป)'; end if;
  insert into public.office_batches (batch_no, created_by, desk)
  values (public.next_doc_no('SB', to_char(now() at time zone 'Asia/Bangkok', 'YYYYMMDD'), 4), auth.uid(), v_desks[1])
  returning * into b;
  update public.invoice_requests set status = 'at_office', office_batch_id = b.id where id = any(p_request_ids);
  return b;
end $$;
