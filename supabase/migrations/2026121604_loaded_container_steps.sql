-- A photographed 1.1 pickup requires 2.1 unloading and 3.1 empty return.
create or replace function public.job_status_add(p_job uuid, p_status text, p_photo text, p_note text) returns public.job_status_logs
language plpgsql security definer set search_path = '' as $$
declare
  v_driver uuid;
  requested_step int;
  last_step int;
  statuses text[] := array['รับตู้สินค้าแล้ว', 'รับตู้เปล่า', 'ลงสินค้าเรียบร้อย', 'บรรจุสินค้าแล้ว', 'คืนตู้เปล่าแล้ว', 'คืนตู้หนักแล้ว'];
  r public.job_status_logs;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์อัปเดตสถานะตู้' using errcode = '42501'; end if;
  requested_step := (array_position(statuses, p_status) + 1) / 2;
  if requested_step is null then raise exception 'สถานะไม่ถูกต้อง'; end if;
  select j.driver_id into v_driver from public.jobs j join public.drivers d on d.id = j.driver_id
   where j.id = p_job and j.kind = 'TR' and j.status in ('checked', 'sent') and d.kind = 'company' for update of j;
  if v_driver is null then raise exception 'ตู้นี้ไม่อยู่ในงานของ พขร. บริษัท'; end if;
  if p_photo is null or left(p_photo, length(p_job::text) + 1) <> p_job::text || '/'
     or not exists (select 1 from storage.objects o where o.bucket_id = 'site-photos' and o.name = p_photo) then
    raise exception 'ต้องแนบรูปหน้างาน';
  end if;
  select coalesce(max((array_position(statuses, log.status) + 1) / 2), 0)
    into last_step from public.job_status_logs log
    where log.job_id = p_job and log.photo_path <> '';
  if requested_step <> last_step + 1 then
    raise exception 'กรุณาอัปเดตตามลำดับ รับตู้ → ลงหรือบรรจุสินค้า → คืนตู้';
  end if;
  if p_status in (statuses[4], statuses[6]) and exists (
    select 1 from public.job_status_logs log
    where log.job_id = p_job and log.status = statuses[1] and log.photo_path <> ''
  ) then
    raise exception 'ตู้ที่รับมาพร้อมสินค้าต้องเลือกลงสินค้าเรียบร้อยและคืนตู้เปล่าแล้ว';
  end if;
  insert into public.job_status_logs (job_id, driver_id, status, photo_path, note, by_name)
  values (p_job, v_driver, p_status, p_photo, nullif(btrim(p_note), ''), public.fleet_by_name())
  returning * into r;
  return r;
end $$;
