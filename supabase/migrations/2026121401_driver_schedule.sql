-- จัดการ พขร. (ผู้ใช้อนุมัติ 14 ธ.ค. 69 · docs/superpowers/specs/2026-12-14-driver-management-design.md)
--   Fleet Officer ตั้งสถานะ พขร. บริษัทรายวัน (ว่างงาน / ลางาน / ซ่อมรถ) แล้วส่งยืนยันให้ Senior Fleet
--   แพลนวันนั้นเลือกรถบริษัทได้เฉพาะคนพร้อมรับงาน (ตรวจฝั่งหน้าเว็บ เหมือนกติการถว่างเดิม)
--   สถานะที่มาจากแพลน (มีงาน / ต่อเที่ยว) คำนวณสดจาก jobs ไม่เก็บซ้ำ: ยกเลิกแพลนแล้วคนขับกลับเป็นว่างงานเอง
--   Fleet Officer อัปเดตสถานะตู้ 6 แบบ ต้องมีรูปหน้างานทุกครั้ง (bucket site-photos)
--   สิทธิ์แก้ข้อมูลรถ (พขร. / หัว / หาง / รถร่วม / นำเข้าชีต) ย้ายจาก Senior Fleet ไป Fleet Officer · Senior ดูอย่างเดียว
--   ตารางเดิม driver_unavailability / readiness_* เลิกใช้จากหน้าเว็บ (ไม่ลบ)

-- 1) สถานะรายวันที่ Officer ตั้ง · ไม่มีแถว = ว่างงาน (ค่าเริ่มต้นของทุกวัน)
create table public.driver_day_status (
  driver_id uuid not null references public.drivers on delete cascade,
  day date not null,
  status text not null check (status in ('ลางาน', 'ซ่อมรถ')),
  note text,
  by_name text,
  at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users on delete set null,
  primary key (driver_id, day)
);
create index driver_day_status_day_idx on public.driver_day_status (day);

-- 2) ส่งยืนยันรายชื่อพร้อมรับงานของวันนั้นให้ Senior แล้ว
create table public.driver_rosters (
  day date primary key,
  sent_at timestamptz not null default now(),
  by_name text,
  sent_by uuid default auth.uid() references auth.users on delete set null
);

-- 3) ประวัติสถานะตู้ + รูปหน้างาน
create table public.job_status_logs (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs on delete cascade,
  driver_id uuid references public.drivers on delete set null,
  status text not null check (status in ('รับตู้สินค้าแล้ว', 'รับตู้เปล่า', 'ลงสินค้าเรียบร้อย', 'บรรจุสินค้าแล้ว', 'คืนตู้เปล่าแล้ว', 'คืนตู้หนักแล้ว')),
  photo_path text not null,
  note text,
  by_name text,
  at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users on delete set null
);
create index job_status_logs_job_idx on public.job_status_logs (job_id, at desc);

do $$
declare t text;
begin
  foreach t in array array['driver_day_status', 'driver_rosters', 'job_status_logs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.my_role() is not null)', t || '_select', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('revoke insert, update, delete on public.%I from authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
alter publication supabase_realtime add table public.driver_day_status, public.driver_rosters, public.job_status_logs;

create function public.fleet_by_name() returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(btrim(p.display_name), ''), p.username) from public.profiles p where p.id = auth.uid()
$$;
revoke all on function public.fleet_by_name() from public, anon;

-- ตั้งสถานะ พขร. บริษัทของวัน p_day · ว่างงาน = ลบแถว · ห้ามลา / ซ่อมคนที่ Senior จัดลงแพลนวันนั้นแล้ว
create function public.driver_day_set(p_driver uuid, p_day date, p_status text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ตั้งสถานะ พขร.' using errcode = '42501'; end if;
  if coalesce(p_status, '') not in ('ว่างงาน', 'ลางาน', 'ซ่อมรถ') then raise exception 'สถานะไม่ถูกต้อง'; end if;
  if p_day < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ตั้งสถานะย้อนหลังไม่ได้'; end if;
  perform 1 from public.drivers d where d.id = p_driver and d.kind = 'company';
  if not found then raise exception 'ตั้งสถานะได้เฉพาะ พขร. รถบริษัท'; end if;
  if p_status = 'ว่างงาน' then
    delete from public.driver_day_status s where s.driver_id = p_driver and s.day = p_day;
    return;
  end if;
  perform 1 from public.jobs j where j.driver_id = p_driver and j.effective_date = p_day and j.kind = 'TR' and j.status in ('checked', 'sent');
  if found then raise exception 'คนขับมีงานในแพลนวันนี้แล้ว'; end if;
  insert into public.driver_day_status as s (driver_id, day, status, note, by_name, at, created_by)
  values (p_driver, p_day, p_status, nullif(btrim(p_note), ''), public.fleet_by_name(), now(), auth.uid())
  on conflict (driver_id, day) do update set status = excluded.status, note = excluded.note, by_name = excluded.by_name,
    at = excluded.at, created_by = excluded.created_by;
end $$;

-- ส่งยืนยันรายชื่อพร้อมรับงานของวัน p_day ให้ Senior · ส่งซ้ำ = อัปเดตเวลา
create function public.driver_roster_send(p_day date) returns public.driver_rosters
language plpgsql security definer set search_path = '' as $$
declare r public.driver_rosters;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ส่งรายชื่อพร้อมรับงาน' using errcode = '42501'; end if;
  if p_day < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ส่งย้อนหลังไม่ได้'; end if;
  insert into public.driver_rosters as t (day, sent_at, by_name, sent_by) values (p_day, now(), public.fleet_by_name(), auth.uid())
  on conflict (day) do update set sent_at = excluded.sent_at, by_name = excluded.by_name, sent_by = excluded.sent_by
  returning t.* into r;
  return r;
end $$;

-- บันทึกสถานะตู้ (ตู้ในแพลนที่จัด พขร. รถบริษัท) · รูปต้องอัปโหลดแล้วที่ site-photos/<job_id>/…
create function public.job_status_add(p_job uuid, p_status text, p_photo text, p_note text) returns public.job_status_logs
language plpgsql security definer set search_path = '' as $$
declare v_driver uuid; r public.job_status_logs;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์อัปเดตสถานะตู้' using errcode = '42501'; end if;
  if coalesce(p_status, '') not in ('รับตู้สินค้าแล้ว', 'รับตู้เปล่า', 'ลงสินค้าเรียบร้อย', 'บรรจุสินค้าแล้ว', 'คืนตู้เปล่าแล้ว', 'คืนตู้หนักแล้ว') then
    raise exception 'สถานะไม่ถูกต้อง';
  end if;
  select j.driver_id into v_driver from public.jobs j join public.drivers d on d.id = j.driver_id
   where j.id = p_job and j.kind = 'TR' and j.status in ('checked', 'sent') and d.kind = 'company';
  if v_driver is null then raise exception 'ตู้นี้ไม่อยู่ในงานของ พขร. บริษัท'; end if;
  if p_photo is null or left(p_photo, length(p_job::text) + 1) <> p_job::text || '/'
     or not exists (select 1 from storage.objects o where o.bucket_id = 'site-photos' and o.name = p_photo) then
    raise exception 'ต้องแนบรูปหน้างาน';
  end if;
  insert into public.job_status_logs (job_id, driver_id, status, photo_path, note, by_name)
  values (p_job, v_driver, p_status, p_photo, nullif(btrim(p_note), ''), public.fleet_by_name())
  returning * into r;
  return r;
end $$;

revoke all on function public.driver_day_set(uuid, date, text, text), public.driver_roster_send(date),
  public.job_status_add(uuid, text, text, text) from public, anon;
grant execute on function public.driver_day_set(uuid, date, text, text), public.driver_roster_send(date),
  public.job_status_add(uuid, text, text, text) to authenticated;

-- 4) รูปหน้างาน: private · อ่านได้ทุกบทบาทที่ล็อกอิน · เพิ่มได้เฉพาะ Officer / Manager / admin · แก้ / ลบไม่ได้ (เก็บเป็นหลักฐาน)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('site-photos', 'site-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
create policy ttn_site_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'site-photos' and public.my_role() is not null);
create policy ttn_site_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'site-photos' and public.is_role('readiness', 'admin'));

-- 5) ข้อมูลรถ: Senior Fleet ดูอย่างเดียว · Fleet Officer (+ Fleet Manager) แก้
do $$
declare t text;
begin
  foreach t in array array['heads', 'trailers', 'drivers'] loop
    execute format('drop policy %I on public.%I', t || '_write', t);
    execute format($p$create policy %I on public.%I for all to authenticated
      using (public.is_role('readiness', 'admin')) with check (public.is_role('readiness', 'admin'))$p$, t || '_write', t);
  end loop;
end $$;
drop policy partner_payees_write on public.partner_payees;
create policy partner_payees_write on public.partner_payees for all to authenticated
  using (public.is_role('admin', 'readiness')) with check (public.is_role('admin', 'readiness'));
drop policy partner_payees_select on public.partner_payees;
create policy partner_payees_select on public.partner_payees for select to authenticated
  using (public.is_role('admin', 'planner', 'readiness', 'account'));

-- ฟังก์ชันข้อมูลรถ: แทนเฉพาะข้อความตรวจสิทธิ์ในนิยามปัจจุบันของฐานข้อมูล (ไม่คัดลอกเนื้อฟังก์ชันเก่ามาทับ)
do $$
declare f record; def text; n int := 0; old text := $q$is_role('planner', 'admin')$q$;
begin
  for f in select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('fleet_set_head', 'fleet_set_trailer', 'fleet_sync') loop
    def := pg_get_functiondef(f.oid);
    if position(old in def) = 0 then raise exception 'ไม่พบการตรวจสิทธิ์เดิมใน %', f.proname; end if;
    execute replace(def, old, $q$is_role('readiness', 'admin')$q$);
    n := n + 1;
  end loop;
  if n <> 3 then raise exception 'ฟังก์ชันข้อมูลรถไม่ครบ 3 ตัว (พบ %)', n; end if;
end $$;
