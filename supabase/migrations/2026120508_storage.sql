-- ที่เก็บไฟล์ (private): ใบเสนอราคา PDF, ใบแจ้งหนี้ PDF, Excel ส่งสำนักงานบัญชี
-- อ่าน: ผู้ใช้ที่เปิดใช้งานทุกบทบาท · เขียน: quotes = sale/account/admin, invoices/exports = account/admin

insert into storage.buckets (id, name, public) values
  ('quotes', 'quotes', false), ('invoices', 'invoices', false), ('exports', 'exports', false)
on conflict (id) do update set public = false;

create function public.storage_can_write(p_bucket text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case p_bucket
    when 'quotes' then public.is_role('sale', 'account', 'admin')
    when 'invoices' then public.is_role('account', 'admin')
    when 'exports' then public.is_role('account', 'admin')
    else false end
$$;
revoke execute on function public.storage_can_write(text) from public, anon;
grant execute on function public.storage_can_write(text) to authenticated;

create policy ttn_files_read on storage.objects for select to authenticated
  using (bucket_id in ('quotes', 'invoices', 'exports') and public.my_role() is not null);
create policy ttn_files_insert on storage.objects for insert to authenticated
  with check (public.storage_can_write(bucket_id));
create policy ttn_files_update on storage.objects for update to authenticated
  using (public.storage_can_write(bucket_id)) with check (public.storage_can_write(bucket_id));
create policy ttn_files_delete on storage.objects for delete to authenticated
  using (public.storage_can_write(bucket_id));
