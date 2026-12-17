create table public.company_advance_lines (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete restrict,
  kind text not null check (kind in ('advance','expense','return','top_up')),
  doc_date date not null,
  ref text not null default '',
  item text not null default '',
  before_tax numeric(12,2) not null check (before_tax between 0 and 9999999),
  vat numeric(12,2) not null default 0 check (vat between 0 and 9999999),
  gross numeric(12,2) generated always as (before_tax + vat) stored,
  disallowed numeric(12,2) not null default 0 check (disallowed between 0 and before_tax + vat),
  note text not null default '',
  receipt_type text not null default '',
  original text not null default 'waiting' check (original in ('waiting','received','verified','not_required')),
  attachments jsonb not null default '[]' check (jsonb_typeof(attachments) = 'array'),
  office_status text not null default 'pending' check (office_status in ('pending','sent','posted')),
  office_date date,
  office_ref text not null default '',
  vat_month date,
  driver_id uuid,
  driver_name text,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default clock_timestamp(),
  check ((kind = 'advance') = (driver_id is not null and driver_name is not null)),
  check (before_tax + vat > 0),
  check (kind <> 'expense' or (item <> '' and receipt_type <> '')),
  check (kind = 'expense' or (vat = 0 and disallowed = 0 and before_tax > 0 and ref <> ''))
);
create unique index company_advance_one_transfer on public.company_advance_lines(job_id) where kind = 'advance';
create index company_advance_lines_job on public.company_advance_lines(job_id);
create index job_status_active_container_return on public.job_status_logs(job_id)
  where reverted_at is null and status in ('คืนตู้เปล่าแล้ว','คืนตู้หนักแล้ว');

alter table public.company_advance_lines enable row level security;
revoke all on public.company_advance_lines from anon, authenticated;
grant select on public.company_advance_lines to authenticated;
grant all on public.company_advance_lines to service_role;
create policy company_advance_read on public.company_advance_lines for select to authenticated
  using ((select public.is_role('account','admin')));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('advance-documents','advance-documents',false,10485760,array['image/jpeg','image/png','image/webp','application/pdf']);
create policy advance_documents_read on storage.objects for select to authenticated
  using (bucket_id = 'advance-documents' and (select public.is_role('account','admin')));
create policy advance_documents_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'advance-documents' and (select public.is_role('account','admin')));
create policy advance_documents_delete_unlinked on storage.objects for delete to authenticated
  using (bucket_id = 'advance-documents' and (select public.is_role('account','admin')) and not exists (
    select 1 from public.company_advance_lines l where l.job_id::text = split_part(name, '/', 1)
      and l.attachments @> jsonb_build_array(jsonb_build_object('path', name))
  ));

create function public.company_advance_returned(p_job uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists(select 1 from public.job_status_logs l where l.job_id = p_job and l.reverted_at is null
    and l.status in ('คืนตู้เปล่าแล้ว','คืนตู้หนักแล้ว'));
$$;
revoke all on function public.company_advance_returned(uuid) from public, anon, authenticated;

create function public.company_advance_queue(p_stage text, p_search text, p_after integer)
returns table (job_id uuid, job_no text, bl_no text, container_no text, pickup_date date, driver_id uuid, driver_name text,
  planned numeric, transferred numeric, expenses numeric, returned_amount numeric, top_up numeric, balance numeric,
  returned boolean, documents_pending bigint, originals_pending bigint, office_status text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์ดูเงินทดรองจ่าย' using errcode = '42501'; end if;
  return query
  with totals as (
    select l.job_id, sum(l.gross - l.disallowed) filter (where l.kind = 'expense') as expenses,
      sum(l.gross) filter (where l.kind = 'return') as returned_amount,
      sum(l.gross) filter (where l.kind = 'top_up') as top_up,
      count(*) filter (where l.kind <> 'advance' and jsonb_array_length(l.attachments) = 0
        and l.original not in ('received','verified')) as documents_pending,
      count(*) filter (where l.original in ('waiting','received')) as originals_pending,
      case when bool_and(l.office_status = 'posted') then 'posted'
           when bool_or(l.office_status <> 'pending') then 'sent' else 'pending' end as office_status
    from public.company_advance_lines l group by l.job_id
  )
  select j.id, j.job_no, j.bl_no, j.container_no, j.effective_date, coalesce(a.driver_id,d.id), coalesce(a.driver_name,d.name),
    c.advance, a.gross, coalesce(t.expenses,0), coalesce(t.returned_amount,0), coalesce(t.top_up,0),
    a.gross - coalesce(t.expenses,0) - coalesce(t.returned_amount,0) + coalesce(t.top_up,0),
    public.company_advance_returned(j.id), coalesce(t.documents_pending,0), coalesce(t.originals_pending,0), t.office_status
  from public.jobs j
  left join public.company_advance_lines a on a.job_id = j.id and a.kind = 'advance'
  left join totals t on t.job_id = j.id
  left join public.drivers d on d.id = j.driver_id
  left join public.job_costs c on c.job_id = j.id
  where j.kind = 'TR' and (
    (p_stage = 'transfer' and a.id is null and d.kind = 'company' and j.status in ('checked','sent') and c.advance > 0)
    or (a.id is not null and (
      p_stage = 'all'
      or (p_stage = 'follow' and t.office_status = 'pending')
      or (p_stage = 'office' and t.office_status = 'sent')
      or (p_stage = 'posted' and t.office_status = 'posted')
      or (p_stage = 'originals' and t.originals_pending > 0)
    ))
  ) and (coalesce(p_search,'') = '' or concat_ws(' ',j.job_no,j.bl_no,j.container_no,coalesce(a.driver_name,d.name))
    ilike '%' || left(p_search,100) || '%')
  order by j.effective_date desc nulls last, j.job_no desc
  limit 41 offset greatest(0,p_after);
end $$;

create function public.company_advance_save(p_job uuid, p_line jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := nullif(p_line->>'id','')::uuid;
  v_kind text := p_line->>'kind';
  previous public.company_advance_lines;
  j public.jobs;
  d public.drivers;
  files jsonb := coalesce(p_line->'attachments','[]'::jsonb);
  v_office text := coalesce(p_line->>'office_status','pending');
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์บันทึกเงินทดรองจ่าย' using errcode = '42501'; end if;
  select * into j from public.jobs where id = p_job and kind = 'TR' for update;
  if not found then raise exception 'ไม่พบงานลากตู้'; end if;

  if v_id is not null then
    select * into previous from public.company_advance_lines where id = v_id and job_id = p_job for update;
    if not found or previous.kind is distinct from v_kind then raise exception 'ไม่พบรายการ'; end if;
    if previous.updated_at is distinct from (p_line->>'updated_at')::timestamptz then
      raise exception 'รายการนี้ถูกแก้ไขแล้ว กรุณาเปิดใหม่';
    end if;
  end if;

  if jsonb_typeof(files) <> 'array' then raise exception 'ข้อมูลเอกสารไม่ถูกต้อง'; end if;
  if jsonb_array_length(files) > 20 or exists (
    select 1 from jsonb_array_elements(files) f
    where coalesce(f->>'name','') = '' or length(f->>'name') > 255
      or split_part(coalesce(f->>'path',''),'/',1) <> p_job::text
      or not exists (select 1 from storage.objects o where o.bucket_id = 'advance-documents' and o.name = f->>'path')
  ) then raise exception 'แนบได้สูงสุด 20 ไฟล์ต่อรายการ และไฟล์ต้องเป็นของงานนี้'; end if;

  if previous.office_status in ('sent','posted') then
    if v_office not in ('sent','posted') or
      (v_office = 'posted' and (nullif(btrim(p_line->>'office_ref'),'') is null or nullif(p_line->>'office_date','') is null))
    then raise exception 'กรุณากรอกวันที่บันทึกและเลขอ้างอิงจากสำนักงานบัญชี'; end if;
    update public.company_advance_lines set attachments = files, original = p_line->>'original',
      office_status = v_office, office_date = nullif(p_line->>'office_date','')::date,
      office_ref = coalesce(btrim(p_line->>'office_ref'),''), vat_month = nullif(p_line->>'vat_month','')::date,
      updated_by = auth.uid(), updated_at = clock_timestamp()
      where id = v_id;
    return v_id;
  end if;

  if v_kind = 'advance' and v_id is null then
    select * into d from public.drivers where id = j.driver_id and kind = 'company';
    if not found or d.id is distinct from (p_line->>'driver_id')::uuid or j.status not in ('checked','sent') then
      raise exception 'คนขับในแพลนเปลี่ยนแล้ว กรุณาเปิดรายการใหม่';
    end if;
    if exists (select 1 from public.company_advance_lines where job_id = p_job and kind = 'advance') then
      raise exception 'บันทึกการโอนงานนี้แล้ว กรุณาเปิดรายการเดิม';
    end if;
  elsif not exists (select 1 from public.company_advance_lines where job_id = p_job and kind = 'advance' and office_status = 'pending') then
    raise exception 'กรุณาบันทึกโอนเงินทดรองก่อน หรือเปิดรายการที่ยังไม่ได้ส่งสำนักงานบัญชี';
  end if;

  insert into public.company_advance_lines as l
    (id,job_id,kind,doc_date,ref,item,before_tax,vat,disallowed,note,receipt_type,original,attachments,driver_id,driver_name)
  values
    (coalesce(v_id,gen_random_uuid()),p_job,v_kind,(p_line->>'doc_date')::date,coalesce(btrim(p_line->>'ref'),''),
     coalesce(btrim(p_line->>'item'),''),(p_line->>'before_tax')::numeric,
     coalesce((p_line->>'vat')::numeric,0),coalesce((p_line->>'disallowed')::numeric,0),coalesce(btrim(p_line->>'note'),''),
     coalesce(p_line->>'receipt_type',''),p_line->>'original',files,coalesce(previous.driver_id,d.id),coalesce(previous.driver_name,d.name))
  on conflict (id) do update set
    doc_date = excluded.doc_date, ref = excluded.ref, item = excluded.item, before_tax = excluded.before_tax, vat = excluded.vat,
    disallowed = excluded.disallowed, note = excluded.note, receipt_type = excluded.receipt_type, original = excluded.original,
    attachments = excluded.attachments, updated_by = auth.uid(), updated_at = clock_timestamp()
  returning l.id into v_id;
  return v_id;
end $$;

create function public.company_advance_remove(p_job uuid, p_line uuid, p_updated_at timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์แก้ไขรายการ' using errcode = '42501'; end if;
  perform 1 from public.jobs where id = p_job for update;
  delete from public.company_advance_lines where id = p_line and job_id = p_job and kind <> 'advance'
    and office_status = 'pending' and updated_at = p_updated_at;
  if not found then raise exception 'รายการเปลี่ยนแล้ว หรือส่งสำนักงานบัญชีแล้ว'; end if;
end $$;

create function public.company_advance_send(p_jobs uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  job uuid;
  balance numeric;
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์ส่งข้อมูลบัญชี' using errcode = '42501'; end if;
  if coalesce(cardinality(p_jobs),0) not between 1 and 40 then raise exception 'เลือกส่งได้ครั้งละ 1–40 งาน'; end if;
  for job in select distinct unnest(p_jobs) order by 1 loop
    perform 1 from public.jobs where id = job for update;
    if not public.company_advance_returned(job) then raise exception 'ต้องคืนตู้ก่อนส่งสำนักงานบัญชี'; end if;
    if not exists (select 1 from public.company_advance_lines where job_id = job and kind = 'advance' and office_status = 'pending') then
      raise exception 'ไม่พบการโอนเงินทดรองที่รอส่ง';
    end if;
    if exists (select 1 from public.company_advance_lines where job_id = job and kind <> 'advance'
      and jsonb_array_length(attachments) = 0 and original not in ('received','verified'))
    then raise exception 'กรุณาแนบหลักฐานหรือรับเอกสารจริงของทุกรายการก่อนส่ง'; end if;
    select sum(case kind when 'advance' then gross when 'top_up' then gross
      when 'expense' then -(gross-disallowed) else -gross end) into balance
      from public.company_advance_lines where job_id = job;
    if balance <> 0 then raise exception 'ยอดเงินทดรองยังเคลียร์ไม่ครบ (ผลต่าง % บาท)', balance; end if;
    update public.company_advance_lines
      set office_status = 'sent', updated_by = auth.uid(), updated_at = clock_timestamp()
      where job_id = job;
  end loop;
end $$;

create function public.company_advance_reopen(p_job uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์แก้ไขรายการ' using errcode = '42501'; end if;
  perform 1 from public.jobs where id = p_job for update;
  if exists (select 1 from public.company_advance_lines where job_id = p_job and office_status = 'posted') then
    raise exception 'สำนักงานบัญชีบันทึกบางรายการแล้ว กรุณาตรวจเลขอ้างอิงและแก้สถานะการบันทึกก่อน';
  end if;
  update public.company_advance_lines
    set office_status = 'pending', office_date = null, office_ref = '', vat_month = null,
        updated_by = auth.uid(), updated_at = clock_timestamp()
    where job_id = p_job and office_status = 'sent';
  if not found then raise exception 'ไม่พบรายการที่ส่งสำนักงานบัญชีแล้ว'; end if;
end $$;

create function public.company_advance_post(p_job uuid, p_lines uuid[], p_date date, p_ref text, p_vat_month date)
returns void language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์บันทึกบัญชี' using errcode = '42501'; end if;
  if coalesce(cardinality(p_lines),0) = 0 or p_date is null or nullif(btrim(p_ref),'') is null then
    raise exception 'กรุณาเลือกรายการและระบุวันที่กับเลขอ้างอิง';
  end if;
  perform 1 from public.jobs where id = p_job for update;
  update public.company_advance_lines
    set office_status = 'posted', office_date = p_date, office_ref = btrim(p_ref),
        vat_month = case when vat > 0 then coalesce(p_vat_month, vat_month) else vat_month end,
        updated_by = auth.uid(), updated_at = clock_timestamp()
    where job_id = p_job and id = any(p_lines) and office_status = 'sent';
  get diagnostics changed = row_count;
  if changed <> cardinality(p_lines) then raise exception 'บางรายการถูกบันทึกแล้ว กรุณาเปิดข้อมูลล่าสุด'; end if;
end $$;

revoke all on function public.company_advance_queue(text,text,integer), public.company_advance_save(uuid,jsonb),
  public.company_advance_remove(uuid,uuid,timestamptz), public.company_advance_send(uuid[]), public.company_advance_reopen(uuid),
  public.company_advance_post(uuid,uuid[],date,text,date)
  from public, anon, authenticated;
grant execute on function public.company_advance_queue(text,text,integer), public.company_advance_save(uuid,jsonb),
  public.company_advance_remove(uuid,uuid,timestamptz), public.company_advance_send(uuid[]), public.company_advance_reopen(uuid),
  public.company_advance_post(uuid,uuid[],date,text,date)
  to authenticated;

alter publication supabase_realtime add table public.company_advance_lines;
