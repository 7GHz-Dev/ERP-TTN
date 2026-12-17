create table public.advance_voucher_counter (
  singleton boolean primary key default true check(singleton),
  next_no integer not null check(next_no between 1 and 999999999)
);
insert into public.advance_voucher_counter(next_no) values(1);
create table public.advance_vouchers (
  line_id uuid primary key references public.company_advance_lines(id),
  number integer unique not null check(number between 1 and 999999999),
  issue_date date not null,
  author_id uuid not null,
  author text not null,
  plates text not null,
  revision integer not null default 1
);
alter table public.advance_voucher_counter enable row level security;
alter table public.advance_vouchers enable row level security;
create policy voucher_counter_read on public.advance_voucher_counter for select to authenticated using ((select public.is_role('account','admin')));
create policy voucher_read on public.advance_vouchers for select to authenticated using ((select public.is_role('account','admin')));
revoke all on public.advance_vouchers, public.advance_voucher_counter from anon, authenticated;
grant select on public.advance_vouchers, public.advance_voucher_counter to authenticated;

create view public.advance_voucher_queue with (security_invoker=true) as
select l.id,l.job_id,j.job_no,j.container_no,j.bl_no,l.driver_name,l.gross,l.attachments,l.planned_only,l.office_status,
  coalesce(v.issue_date,j.effective_date,l.doc_date) as issue_date,v.number,v.author,v.revision,
  coalesce(v.plates,nullif(concat_ws(' - ',nullif(trim(concat_ws(' ',h.plate,h.province)),''),nullif(trim(concat_ws(' ',t.plate,t.province)),'')),''),d.plate_text,'') as plates
from public.company_advance_lines l join public.jobs j on j.id=l.job_id
left join public.advance_vouchers v on v.line_id=l.id
left join public.drivers d on d.id=l.driver_id
left join public.heads h on h.id=d.head_id
left join public.trailers t on t.head_id=h.id
where l.kind='advance';
revoke all on public.advance_voucher_queue from anon,authenticated;
grant select on public.advance_voucher_queue to authenticated;

create function public.advance_set_next_number(p_next integer) returns void language plpgsql security definer set search_path='' as $$
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์ตั้งเลขที่ใบเบิก'; end if;
  perform 1 from public.advance_voucher_counter for update;
  if exists(select 1 from public.advance_vouchers where number=p_next) then raise exception 'เลขนี้ถูกใช้แล้ว'; end if;
  update public.advance_voucher_counter set next_no=p_next;
end $$;

-- A slip recorded in the voucher workspace can confirm the transfer without retyping a bank reference.
do $$ declare c name;
begin
  select conname into strict c from pg_constraint where conrelid='public.company_advance_lines'::regclass
    and contype='c' and pg_get_constraintdef(oid) like '%planned_only%' and pg_get_constraintdef(oid) like '%before_tax%';
  execute format('alter table public.company_advance_lines drop constraint %I',c);
end $$;
alter table public.company_advance_lines add check(kind='expense' or (vat=0 and disallowed=0 and before_tax>0 and
  (ref<>'' or planned_only or (kind='advance' and jsonb_array_length(attachments)>0))));

create function public.advance_issue_voucher(p_line uuid,p_number integer,p_revision integer,p_file jsonb)
returns public.advance_vouchers language plpgsql security definer set search_path='' as $$
declare
  l public.company_advance_lines; v public.advance_vouchers; candidate integer; counter integer; who text;
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์ออกใบเบิก'; end if;
  select * into l from public.company_advance_lines where id=p_line and kind='advance' for update;
  if not found then raise exception 'ไม่พบยอดเงินทดรอง'; end if;
  select next_no into counter from public.advance_voucher_counter for update;
  select * into v from public.advance_vouchers where line_id=p_line;
  if v.revision is distinct from p_revision then raise exception 'รายการเปลี่ยนแล้ว กรุณาเปิดใหม่'; end if;
  candidate:=coalesce(p_number,v.number,counter);
  if exists(select 1 from public.advance_vouchers where number=candidate and line_id<>p_line) then raise exception 'เลขที่ใบเบิกนี้ถูกใช้แล้ว'; end if;
  if v.line_id is null then
    select coalesce(nullif(display_name,''),username) into strict who from public.profiles where id=auth.uid();
    insert into public.advance_vouchers(line_id,number,issue_date,author_id,author,plates)
      select p_line,candidate,q.issue_date,auth.uid(),who,q.plates from public.advance_voucher_queue q where q.id=p_line returning * into v;
  else
    if l.office_status<>'pending' and candidate<>v.number then raise exception 'ส่งสำนักงานบัญชีแล้ว'; end if;
    update public.advance_vouchers set number=candidate,revision=revision+1 where line_id=p_line returning * into v;
  end if;
  if candidate=counter then
    while exists(select 1 from public.advance_vouchers where number=counter) loop counter:=counter+1; end loop;
    update public.advance_voucher_counter set next_no=counter;
  end if;
  if p_file is not null then
    if nullif(trim(p_file->>'name'),'') is null or split_part(p_file->>'path','/',1) is distinct from l.job_id::text
      or not exists(select 1 from storage.objects where bucket_id='advance-documents' and name=p_file->>'path') then raise exception 'ไม่พบไฟล์สลิปของงานนี้'; end if;
    if jsonb_array_length(l.attachments)>=20 then raise exception 'แนบไฟล์ได้สูงสุด 20 ไฟล์'; end if;
    update public.company_advance_lines set attachments=attachments||jsonb_build_array(p_file),planned_only=false,
      updated_by=auth.uid(),updated_at=clock_timestamp() where id=p_line;
  end if;
  return v;
end $$;
revoke all on function public.advance_issue_voucher(uuid,integer,integer,jsonb),public.advance_set_next_number(integer) from public,anon,authenticated;
grant execute on function public.advance_issue_voucher(uuid,integer,integer,jsonb),public.advance_set_next_number(integer) to authenticated;
