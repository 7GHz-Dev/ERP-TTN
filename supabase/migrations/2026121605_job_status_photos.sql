-- photo_path remains the first photo for clients that predate multiple attachments.
alter table public.job_status_logs add column photo_paths text[];

create function public.job_status_check_photos(p_job uuid, p_paths text[]) returns void
language plpgsql set search_path = '' as $$
begin
  if coalesce(cardinality(p_paths), 0) = 0 or exists (
    select 1 from unnest(p_paths) as p(path)
    where p.path is null or left(p.path, length(p_job::text) + 1) <> p_job::text || '/'
       or not exists (
         select 1 from storage.objects o where o.bucket_id = 'site-photos' and o.name = p.path
       )
  ) then
    raise exception 'ต้องแนบรูปหน้างานของตู้นี้อย่างน้อย 1 รูป';
  end if;
  if cardinality(p_paths) <> (select count(distinct path) from unnest(p_paths) as p(path)) then
    raise exception 'มีรูปหน้างานซ้ำกัน';
  end if;
end $$;

create function public.job_status_add_photos(p_job uuid, p_status text, p_photos text[], p_note text)
returns public.job_status_logs language plpgsql security definer set search_path = '' as $$
declare r public.job_status_logs;
begin
  if not public.is_role('readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์อัปเดตสถานะตู้' using errcode = '42501';
  end if;
  perform public.job_status_check_photos(p_job, p_photos);
  r := public.job_status_add(p_job, p_status, p_photos[1], p_note);
  update public.job_status_logs set photo_paths = p_photos where id = r.id returning * into r;
  return r;
end $$;

create function public.job_status_edit_photos(p_log uuid, p_previous text[], p_photos text[])
returns public.job_status_logs language plpgsql security definer set search_path = '' as $$
declare r public.job_status_logs;
begin
  if not public.is_role('readiness', 'admin') then
    raise exception 'ไม่มีสิทธิ์แก้รูปหน้างาน' using errcode = '42501';
  end if;
  select log.* into r from public.job_status_logs log where id = p_log for update;
  if not found then raise exception 'ไม่พบสถานะตู้'; end if;
  if coalesce(r.photo_paths, array[r.photo_path]) is distinct from p_previous then
    raise exception 'มีผู้แก้รูปของขั้นนี้แล้ว กรุณาเปิดประวัติใหม่';
  end if;
  perform public.job_status_check_photos(r.job_id, p_photos);
  update public.job_status_logs set photo_path = p_photos[1], photo_paths = p_photos
    where id = p_log returning * into r;
  return r;
end $$;

revoke all on function public.job_status_check_photos(uuid, text[]),
  public.job_status_add_photos(uuid, text, text[], text),
  public.job_status_edit_photos(uuid, text[], text[]) from public, anon, authenticated;
grant execute on function public.job_status_add_photos(uuid, text, text[], text),
  public.job_status_edit_photos(uuid, text[], text[]) to authenticated;
