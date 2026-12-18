-- ใบเคลียร์: เลิกแนบหลักฐานทีละรายการ → อัปไฟล์สแกนหลักฐานรวมที่เดียวต่องาน + ลำดับหน้าในไฟล์รวม (ใบปะหน้า 3 ใบ + ไฟล์สแกน)
-- และแก้วันที่เบิกของใบเบิกได้ (ตั้งต้น = วันที่ลากตู้ effective_date)

-- ไฟล์สแกนหลักฐานรวมอาจใหญ่กว่าไฟล์รายการเดียว: เพิ่มขนาดสูงสุดต่อไฟล์เป็น 25 MB
update storage.buckets set file_size_limit = 26214400 where id = 'advance-documents';

-- 1) หลักฐานรวมของงาน · เขียนผ่าน advance_clearance_save เท่านั้น
create table public.advance_clearance (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  evidence jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) <= 20),
  page_order jsonb not null default '[]' check (jsonb_typeof(page_order) = 'array' and jsonb_array_length(page_order) <= 40),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.advance_clearance enable row level security;
revoke all on public.advance_clearance from anon, authenticated;
grant select on public.advance_clearance to authenticated;
create policy advance_clearance_account on public.advance_clearance for select to authenticated
  using ((select public.is_role('account','admin')));

-- บันทึกไฟล์หลักฐานรวม + ลำดับหน้า · คืนไฟล์เดิมที่ถูกนำออก ให้หน้าเว็บลบจาก storage
create function public.advance_clearance_save(p_job uuid, p_evidence jsonb, p_order jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare prev jsonb; removed jsonb;
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์บันทึกใบเคลียร์' using errcode = '42501'; end if;
  if not exists (select 1 from public.company_advance_lines where job_id = p_job and kind = 'advance') then
    raise exception 'ไม่พบยอดเงินทดรองของงานนี้'; end if;
  if exists (select 1 from public.company_advance_lines where job_id = p_job and office_status <> 'pending') then
    raise exception 'ส่งสำนักงานบัญชีแล้ว'; end if;
  if jsonb_typeof(p_evidence) is distinct from 'array' or jsonb_array_length(p_evidence) > 20 or exists (
    select 1 from jsonb_array_elements(p_evidence) f
    where jsonb_typeof(f) <> 'object' or coalesce(f->>'name','') = '' or length(f->>'name') > 255
      or split_part(coalesce(f->>'path',''),'/',1) <> p_job::text
      or not exists (select 1 from storage.objects o where o.bucket_id = 'advance-documents' and o.name = f->>'path')
  ) then raise exception 'ไฟล์หลักฐานต้องเป็นของงานนี้ และไม่เกิน 20 ไฟล์'; end if;
  if jsonb_typeof(p_order) is distinct from 'array' or jsonb_array_length(p_order) > 40
    or exists (select 1 from jsonb_array_elements(p_order) k where jsonb_typeof(k) <> 'string') then
    raise exception 'ลำดับหน้าไม่ถูกต้อง'; end if;
  select evidence into prev from public.advance_clearance where job_id = p_job for update;
  insert into public.advance_clearance as c (job_id, evidence, page_order)
    values (p_job, (select coalesce(jsonb_agg(jsonb_build_object('path',f->>'path','name',f->>'name')),'[]') from jsonb_array_elements(p_evidence) f), p_order)
  on conflict (job_id) do update set evidence = excluded.evidence, page_order = excluded.page_order,
    updated_by = auth.uid(), updated_at = clock_timestamp();
  select coalesce(jsonb_agg(f),'[]') into removed from jsonb_array_elements(coalesce(prev,'[]')) f
    where not p_evidence @> jsonb_build_array(jsonb_build_object('path', f->>'path'));
  return removed;
end $$;
revoke all on function public.advance_clearance_save(uuid,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.advance_clearance_save(uuid,jsonb,jsonb) to authenticated;

-- ไฟล์ที่ยังผูกกับหลักฐานรวมห้ามลบ (เหมือนไฟล์ของรายการ)
drop policy advance_documents_delete_unlinked on storage.objects;
create policy advance_documents_delete_unlinked on storage.objects for delete to authenticated
  using (bucket_id = 'advance-documents' and (select public.is_role('account','admin'))
    and not exists (select 1 from public.company_advance_lines l
      where l.job_id::text = split_part(objects.name,'/',1) and l.attachments @> jsonb_build_array(jsonb_build_object('path', objects.name)))
    and not exists (select 1 from public.advance_clearance c
      where c.job_id::text = split_part(objects.name,'/',1) and c.evidence @> jsonb_build_array(jsonb_build_object('path', objects.name))));

-- 2) รายการค่าใช้จ่ายไม่ต้องแนบไฟล์ทีละรายการแล้ว (เงินทดรอง / คืนเงิน / โอนเพิ่ม ยังต้องมีสลิป)
create or replace function public.advance_check_line() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op='INSERT' and new.kind='advance' and not exists(select 1 from public.jobs j join public.plan_days p
      on p.plan_date=j.effective_date where j.id=new.job_id and p.status='confirmed') then
    raise exception 'รอ Senior Fleet ยืนยันส่งงาน'; end if;
  if new.planned_only and new.office_status<>'pending' then raise exception 'กรุณาบันทึกการโอนจริง'; end if;
  if not new.planned_only and new.kind<>'expense' and jsonb_array_length(new.attachments)=0 then raise exception 'กรุณาแนบหลักฐานของรายการ'; end if;
  return new;
end $$;

-- คิวเคลียร์ยอด: รายการที่ไม่มีไฟล์ของตัวเอง แต่งานมีหลักฐานรวมแล้ว = ไม่นับว่ารอหลักฐาน
do $$ declare def text := pg_get_functiondef('public.company_advance_queue(text,text,integer)'::regprocedure);
  pat text := 'jsonb_array_length(l.attachments) = 0';
begin
  if (length(def) - length(replace(def, pat, ''))) / length(pat) <> 1 then raise exception 'unexpected queue definition'; end if;
  execute replace(def, pat, pat || ' and not exists (select 1 from public.advance_clearance c where c.job_id = l.job_id and jsonb_array_length(c.evidence) > 0)');
end $$;

-- ส่งสำนักงานบัญชี: รายการค่าใช้จ่ายที่ไม่มีไฟล์ของตัวเอง ผ่านได้ถ้างานมีหลักฐานรวมแล้ว
do $$ declare def text := pg_get_functiondef('public.company_advance_send(uuid[])'::regprocedure);
  pat text := 'and jsonb_array_length(attachments) = 0 and original not in (''received'',''verified''))';
begin
  if (length(def) - length(replace(def, pat, ''))) / length(pat) <> 1 then raise exception 'unexpected send definition'; end if;
  execute replace(def, pat, 'and jsonb_array_length(attachments) = 0 and original not in (''received'',''verified'')'
    || ' and not (kind = ''expense'' and exists (select 1 from public.advance_clearance c where c.job_id = job and jsonb_array_length(c.evidence) > 0)))');
end $$;

-- 3) แก้วันที่เบิกของใบเบิก (ตั้งต้นจากวันที่ลากตู้) · เฉพาะใบที่ยังไม่ส่งสำนักงานบัญชี
create function public.advance_set_voucher_date(p_line uuid, p_date date)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์แก้ใบเบิก' using errcode = '42501'; end if;
  if p_date is null then raise exception 'กรุณาระบุวันที่เบิก'; end if;
  if not exists (select 1 from public.advance_vouchers where line_id = p_line) then raise exception 'ไม่พบใบเบิก'; end if;
  if exists (select 1 from public.company_advance_lines where id = p_line and office_status <> 'pending') then
    raise exception 'ส่งสำนักงานบัญชีแล้ว'; end if;
  update public.advance_vouchers set issue_date = p_date where line_id = p_line;
end $$;
revoke all on function public.advance_set_voucher_date(uuid,date) from public, anon, authenticated;
grant execute on function public.advance_set_voucher_date(uuid,date) to authenticated;
