-- 1) เลขประจำตัวประชาชน + สำเนาบัตรของ พขร. (ข้อมูลส่วนบุคคล) แยกจากตาราง drivers ที่ทุกบทบาทอ่านได้
--    อ่าน/แก้ได้เฉพาะ admin · บัญชี · Senior Fleet · Fleet Officer (Fleet Manager ผ่าน is_role)
create table public.driver_identity (
  driver_id uuid primary key references public.drivers(id) on delete cascade,
  national_id text check (national_id ~ '^[0-9]{13}$'),
  id_card jsonb check (id_card is null or (jsonb_typeof(id_card) = 'object' and coalesce(id_card->>'path','') <> ''
    and split_part(id_card->>'path','/',1) = driver_id::text and coalesce(id_card->>'name','') <> '')),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.driver_identity enable row level security;
revoke all on public.driver_identity from anon, authenticated;
grant select, insert, update, delete on public.driver_identity to authenticated;
create policy driver_identity_staff on public.driver_identity for all to authenticated
  using ((select public.is_role('admin','account','planner','readiness')))
  with check ((select public.is_role('admin','account','planner','readiness')));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('driver-documents','driver-documents',false,10485760,array['image/jpeg','image/png','image/webp','application/pdf']);
create policy driver_documents_read on storage.objects for select to authenticated
  using (bucket_id = 'driver-documents' and (select public.is_role('admin','account','planner','readiness')));
create policy driver_documents_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'driver-documents' and (select public.is_role('admin','account','planner','readiness')));
create policy driver_documents_delete on storage.objects for delete to authenticated
  using (bucket_id = 'driver-documents' and (select public.is_role('admin','account','planner','readiness')));

-- 2) ใบเบิกเงินทดรองที่ระบบสร้าง: เก็บเป็นไฟล์ของรายการเงินทดรอง · สร้างใหม่ทับไฟล์เดิม (ชื่อขึ้นต้น "ใบเบิกเงินทดรอง-")
--    ใบเบิกอยู่ลำดับแรก (ก่อนสลิป) · ไม่เปลี่ยนสถานะ "บันทึกโอนแล้ว" (ต่างจาก advance_issue_voucher ที่แนบสลิป) · คืนไฟล์เดิมที่ถูกแทน ให้หน้าเว็บลบออกจาก storage
create function public.advance_set_voucher_file(p_line uuid, p_file jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.company_advance_lines; removed jsonb;
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์สร้างใบเบิก' using errcode = '42501'; end if;
  select * into l from public.company_advance_lines where id = p_line and kind = 'advance' for update;
  if not found then raise exception 'ไม่พบยอดเงินทดรอง'; end if;
  if l.office_status <> 'pending' then raise exception 'ส่งสำนักงานบัญชีแล้ว'; end if;
  if not exists (select 1 from public.advance_vouchers where line_id = p_line) then raise exception 'กรุณาออกเลขที่ใบเบิกก่อน'; end if;
  if jsonb_typeof(p_file) is distinct from 'object' or coalesce(p_file->>'name','') not like 'ใบเบิกเงินทดรอง-%'
    or split_part(coalesce(p_file->>'path',''),'/',1) <> l.job_id::text
    or not exists (select 1 from storage.objects where bucket_id = 'advance-documents' and name = p_file->>'path')
  then raise exception 'ไม่พบไฟล์ใบเบิกของงานนี้'; end if;
  select coalesce(jsonb_agg(f),'[]') into removed from jsonb_array_elements(l.attachments) f where f->>'name' like 'ใบเบิกเงินทดรอง-%';
  update public.company_advance_lines
    set attachments = jsonb_build_array(jsonb_build_object('path',p_file->>'path','name',p_file->>'name'))
      || (select coalesce(jsonb_agg(f),'[]') from jsonb_array_elements(l.attachments) f where f->>'name' not like 'ใบเบิกเงินทดรอง-%'),
      updated_by = auth.uid(), updated_at = clock_timestamp()
    where id = p_line;
  return removed;
end $$;
revoke all on function public.advance_set_voucher_file(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.advance_set_voucher_file(uuid,jsonb) to authenticated;
