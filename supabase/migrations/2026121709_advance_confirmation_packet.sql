alter table public.company_advance_lines add column planned_only boolean not null default false;
-- The original money-line constraint requires a bank reference for actual transfers.
do $$ declare c name;
begin
  select conname into strict c from pg_constraint where conrelid='public.company_advance_lines'::regclass
    and contype='c' and pg_get_constraintdef(oid) like '%before_tax >%' and pg_get_constraintdef(oid) like '%ref <>%';
  execute format('alter table public.company_advance_lines drop constraint %I',c);
end $$;
alter table public.company_advance_lines add check (kind='expense' or (vat=0 and disallowed=0 and before_tax>0 and (ref<>'' or planned_only)));
alter table public.company_advance_lines add check (not planned_only or kind='advance');

create function public.advance_from_confirmed_plan(p_day date) returns void
language sql security definer set search_path='' as $$
  insert into public.company_advance_lines(job_id,kind,doc_date,before_tax,driver_id,driver_name,original,receipt_type,planned_only)
  select j.id,'advance',p_day,c.advance,d.id,d.name,'not_required','ใบเบิกเงินทดรอง',true
  from public.jobs j join public.job_costs c on c.job_id=j.id join public.drivers d on d.id=j.driver_id
  where j.effective_date=p_day and j.kind='TR' and j.status in ('checked','sent') and d.kind='company' and c.advance>0
  on conflict (job_id) where kind='advance' do update set before_tax=excluded.before_tax,
    driver_id=excluded.driver_id,driver_name=excluded.driver_name,updated_at=clock_timestamp()
    where company_advance_lines.planned_only and not exists
      (select 1 from public.company_advance_lines x where x.job_id=excluded.job_id and x.kind<>'advance');
$$;
create function public.advance_confirmed_day() returns trigger language plpgsql security definer set search_path='' as $$
begin perform public.advance_from_confirmed_plan(new.plan_date); return new; end $$;
create trigger advance_confirmed_day after insert or update of status on public.plan_days
for each row when(new.status='confirmed') execute function public.advance_confirmed_day();
revoke all on function public.advance_from_confirmed_plan(date),public.advance_confirmed_day() from public,anon,authenticated;
do $$ declare d date; begin for d in select plan_date from public.plan_days where status='confirmed' loop
  perform public.advance_from_confirmed_plan(d);
end loop; end $$;

-- ON CONFLICT in the existing save RPC first constructs an INSERT candidate for an edit.
-- Validate the final row after conflict resolution, including historical cases.
create function public.advance_check_line() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' and new.kind='advance' and not exists(select 1 from public.jobs j join public.plan_days p
      on p.plan_date=j.effective_date where j.id=new.job_id and p.status='confirmed') then
    raise exception 'รอ Senior Fleet ยืนยันส่งงาน'; end if;
  if new.planned_only and new.office_status<>'pending' then raise exception 'กรุณาบันทึกการโอนจริง'; end if;
  if not new.planned_only and jsonb_array_length(new.attachments)=0 then raise exception 'กรุณาแนบหลักฐานของรายการ'; end if;
  return new;
end $$;
create trigger advance_check_line after insert or update on public.company_advance_lines for each row execute function public.advance_check_line();
create function public.advance_mark_transferred() returns trigger language plpgsql set search_path='' as $$
begin new.planned_only:=false; return new; end $$;
create trigger advance_mark_transferred before update of ref on public.company_advance_lines
for each row when(old.planned_only and new.ref<>'') execute function public.advance_mark_transferred();

create table public.advance_choices (
  category text not null check(category in ('item','receipt')), label text not null check(length(trim(label)) between 1 and 120),
  primary key(category,label)
);
alter table public.advance_choices enable row level security;
revoke all on public.advance_choices from anon,authenticated;
grant select,insert,delete on public.advance_choices to authenticated;
create policy advance_choices_account on public.advance_choices for all to authenticated
  using ((select public.is_role('account','admin'))) with check ((select public.is_role('account','admin')));
insert into public.advance_choices select 'item',unnest(array['ค่าเที่ยว','ค่าเข้าท่า','ค่าทางด่วน','ค่าคืนตู้เปล่า','ค่าคืนตู้หนัก','ค่ายกตู้','ค่าจอดรถ','ค่าน้ำมัน','อื่น ๆ'])
union all select 'receipt',unnest(array['ใบเสร็จ/ใบกำกับภาษี','ใบเสร็จรับเงิน','ใบรับรองแทนใบเสร็จ','ใบเบิกเงินทดรอง','สลิปโอนเงิน','อื่น ๆ']);

do $$ declare def text:=pg_get_functiondef('public.company_advance_queue(text,text,integer)'::regprocedure);
begin
  if position('c.advance, a.gross,' in def)=0 then raise exception 'unexpected queue definition'; end if;
  execute replace(def,'c.advance, a.gross,','coalesce(a.gross,c.advance), case when a.planned_only then null else a.gross end,');
end $$;
