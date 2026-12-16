-- Keep the original update and attachments for the trip history.
alter table public.job_status_logs
  add column reverted_at timestamptz,
  add column reverted_by text;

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
    where log.job_id = p_job and log.reverted_at is null and log.photo_path <> '';
  if requested_step <> last_step + 1 then
    raise exception 'กรุณาอัปเดตตามลำดับ รับตู้ → ลงหรือบรรจุสินค้า → คืนตู้';
  end if;
  if p_status in (statuses[4], statuses[6]) and exists (
    select 1 from public.job_status_logs log
    where log.job_id = p_job and log.reverted_at is null and log.status = statuses[1] and log.photo_path <> ''
  ) then
    raise exception 'ตู้ที่รับมาพร้อมสินค้าต้องเลือกลงสินค้าเรียบร้อยและคืนตู้เปล่าแล้ว';
  end if;
  insert into public.job_status_logs (job_id, driver_id, status, photo_path, note, by_name)
  values (p_job, v_driver, p_status, p_photo, nullif(btrim(p_note), ''), public.fleet_by_name())
  returning * into r;
  return r;
end $$;

create or replace function public.job_status_edit_photos(p_log uuid, p_previous text[], p_photos text[])
returns public.job_status_logs language plpgsql security definer set search_path = '' as $$
declare r public.job_status_logs;
begin
  if not public.is_role('readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้รูปหน้างาน' using errcode = '42501';
  end if;
  select log.* into r from public.job_status_logs log where id = p_log for update;
  if not found then raise exception 'ไม่พบสถานะตู้'; end if;
  if r.reverted_at is not null then raise exception 'สถานะนี้ถูกย้อนแล้ว'; end if;
  if coalesce(r.photo_paths, array[r.photo_path]) is distinct from p_previous then
    raise exception 'มีผู้แก้รูปของขั้นนี้แล้ว กรุณาเปิดประวัติใหม่';
  end if;
  perform public.job_status_check_photos(r.job_id, p_photos);
  update public.job_status_logs set photo_path = p_photos[1], photo_paths = p_photos
    where id = p_log returning * into r;
  return r;
end $$;

create function public.job_status_undo(p_job uuid, p_log uuid)
returns public.job_status_logs language plpgsql security definer set search_path = '' as $$
declare
  latest uuid;
  reverted public.job_status_logs;
begin
  if not public.is_role('readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์ย้อนสถานะตู้' using errcode = '42501';
  end if;
  perform 1 from public.jobs j join public.drivers d on d.id = j.driver_id
    where j.id = p_job and j.kind = 'TR' and j.status in ('checked', 'sent')
      and d.kind = 'company' for update of j;
  if not found then raise exception 'ตู้นี้ไม่อยู่ในงานของ พขร. บริษัท'; end if;

  select log.id into latest from public.job_status_logs log
    where log.job_id = p_job and log.reverted_at is null
    order by log.at desc, log.id desc limit 1;
  if latest is null or latest is distinct from p_log then
    raise exception 'สถานะล่าสุดเปลี่ยนแล้ว กรุณาเปิดประวัติใหม่';
  end if;
  update public.job_status_logs set reverted_at = now(), reverted_by = public.fleet_by_name()
    where id = latest returning * into reverted;
  return reverted;
end $$;

revoke all on function public.job_status_undo(uuid, uuid) from public, anon, authenticated;
grant execute on function public.job_status_undo(uuid, uuid) to authenticated;
