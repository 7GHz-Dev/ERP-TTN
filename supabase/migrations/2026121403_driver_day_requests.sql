-- จัดการ พขร. (ผู้ใช้กำหนด 14 ธ.ค. 69)
-- 1) ตั้ง "รอยืนยัน" ได้ = คนนี้ยังไม่พร้อม เก็บเป็นแถว (ไม่มีแถว = ว่างอัตโนมัติ: เป็นพร้อมรับงานเมื่อยืนยันวันนั้น)
-- 2) วันที่ Fleet Officer ยืนยันสถานะให้ Senior แล้ว (driver_rosters) แก้ตรงไม่ได้ ต้องขอแก้ไข → Senior Fleet / Fleet Manager / admin อนุมัติ
--    อนุมัติแล้วสถานะเปลี่ยนทันที (ตรวจซ้ำตอนอนุมัติ เช่น มีงานในแพลนแล้ว = อนุมัติไม่ได้ คำขอยังรออยู่) · ไม่อนุมัติ = ไม่เปลี่ยน
--    คำขอเก็บสถานะเดิม (ตามที่เห็นตอนขอ) → สถานะใหม่ · 1 คน 1 วันมีคำขอรออนุมัติได้ครั้งละ 1 รายการ · Officer ยกเลิกคำขอได้
alter table public.driver_day_status drop constraint driver_day_status_status_check;
alter table public.driver_day_status add constraint driver_day_status_status_check
  check (status in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ'));

create table public.driver_day_requests (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers(id),
  day date not null,
  from_status text not null,
  to_status text not null check (to_status in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ')),
  note text,
  state text not null default 'pending' check (state in ('pending', 'approved', 'rejected', 'cancelled')),
  by_name text,
  at timestamptz not null default now(),
  created_by uuid,
  decided_name text,
  decided_at timestamptz,
  decided_by uuid
);
create unique index driver_day_requests_one_pending on public.driver_day_requests (driver_id, day) where state = 'pending';
create index driver_day_requests_day on public.driver_day_requests (day);
alter table public.driver_day_requests enable row level security;
create policy driver_day_requests_select on public.driver_day_requests for select to authenticated using (public.my_role() is not null);
grant select on public.driver_day_requests to authenticated;
grant all on public.driver_day_requests to service_role;
alter publication supabase_realtime add table public.driver_day_requests;

-- ตั้งสถานะจริง (ใช้ร่วม: Officer ตั้งเองในวันที่ยังไม่ยืนยัน · อนุมัติคำขอ) — ไม่เปิดให้เรียกตรง
create function public.driver_day_apply(p_driver uuid, p_day date, p_status text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_status, '') not in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ') then raise exception 'สถานะไม่ถูกต้อง'; end if;
  if p_day < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ตั้งสถานะย้อนหลังไม่ได้'; end if;
  perform 1 from public.drivers d where d.id = p_driver and d.kind = 'company';
  if not found then raise exception 'ตั้งสถานะได้เฉพาะ พขร. รถบริษัท'; end if;
  if p_status in ('ลางาน', 'ซ่อมรถ') then
    perform 1 from public.jobs j where j.driver_id = p_driver and j.effective_date = p_day and j.kind = 'TR' and j.status in ('checked', 'sent');
    if found then raise exception 'คนขับมีงานในแพลนวันนี้แล้ว'; end if;
  end if;
  insert into public.driver_day_status as s (driver_id, day, status, note, by_name, at, created_by)
  values (p_driver, p_day, p_status, case when p_status in ('ลางาน', 'ซ่อมรถ') then nullif(btrim(p_note), '') end,
    public.fleet_by_name(), now(), auth.uid())
  on conflict (driver_id, day) do update set status = excluded.status, note = excluded.note, by_name = excluded.by_name,
    at = excluded.at, created_by = excluded.created_by;
end $$;

create or replace function public.driver_day_set(p_driver uuid, p_day date, p_status text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ตั้งสถานะ พขร.' using errcode = '42501'; end if;
  perform 1 from public.driver_rosters r where r.day = p_day;
  if found then raise exception 'วันนี้ยืนยันสถานะแล้ว ต้องขอแก้ไข'; end if;
  perform public.driver_day_apply(p_driver, p_day, p_status, p_note);
end $$;

-- สถานะที่คนเห็นในวันที่ยืนยันแล้ว: ไม่มีแถว / ว่างงาน = พร้อมรับงาน
create function public.driver_day_shown(p_status text) returns text language sql immutable set search_path = '' as $$
  select case when p_status is null or p_status = 'ว่างงาน' then 'พร้อมรับงาน' else p_status end
$$;

create function public.driver_day_request(p_driver uuid, p_day date, p_status text, p_note text) returns public.driver_day_requests
language plpgsql security definer set search_path = '' as $$
declare v_from text; r public.driver_day_requests;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ขอแก้ไขสถานะ พขร.' using errcode = '42501'; end if;
  if coalesce(p_status, '') not in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ') then raise exception 'สถานะไม่ถูกต้อง'; end if;
  if p_day < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ตั้งสถานะย้อนหลังไม่ได้'; end if;
  perform 1 from public.drivers d where d.id = p_driver and d.kind = 'company';
  if not found then raise exception 'ตั้งสถานะได้เฉพาะ พขร. รถบริษัท'; end if;
  perform 1 from public.driver_rosters x where x.day = p_day;
  if not found then raise exception 'วันนี้ยังไม่ยืนยันสถานะ บันทึกได้เลย'; end if;
  perform 1 from public.jobs j where j.driver_id = p_driver and j.effective_date = p_day and j.kind = 'TR' and j.status in ('checked', 'sent');
  if found then raise exception 'คนขับมีงานในแพลนวันนี้แล้ว'; end if;
  select public.driver_day_shown(s.status) into v_from from public.driver_day_status s where s.driver_id = p_driver and s.day = p_day;
  v_from := coalesce(v_from, 'พร้อมรับงาน');
  if v_from = public.driver_day_shown(p_status) then raise exception 'สถานะเดิมอยู่แล้ว'; end if;
  perform 1 from public.driver_day_requests q where q.driver_id = p_driver and q.day = p_day and q.state = 'pending';
  if found then raise exception 'มีคำขอรออนุมัติอยู่แล้ว'; end if;
  insert into public.driver_day_requests (driver_id, day, from_status, to_status, note, by_name, created_by)
  values (p_driver, p_day, v_from, p_status, case when p_status in ('ลางาน', 'ซ่อมรถ') then nullif(btrim(p_note), '') end,
    public.fleet_by_name(), auth.uid())
  returning * into r;
  return r;
end $$;

create function public.driver_day_request_cancel(p_id uuid) returns public.driver_day_requests
language plpgsql security definer set search_path = '' as $$
declare r public.driver_day_requests;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ยกเลิกคำขอ' using errcode = '42501'; end if;
  update public.driver_day_requests q set state = 'cancelled', decided_name = public.fleet_by_name(), decided_at = now(), decided_by = auth.uid()
   where q.id = p_id and q.state = 'pending' returning q.* into r;
  if r.id is null then raise exception 'คำขอนี้ไม่ได้รออนุมัติแล้ว'; end if;
  return r;
end $$;

create function public.driver_day_request_decide(p_id uuid, p_approve boolean) returns public.driver_day_requests
language plpgsql security definer set search_path = '' as $$
declare q public.driver_day_requests; r public.driver_day_requests;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์อนุมัติคำขอ' using errcode = '42501'; end if;
  select * into q from public.driver_day_requests x where x.id = p_id and x.state = 'pending' for update;
  if q.id is null then raise exception 'คำขอนี้ไม่ได้รออนุมัติแล้ว'; end if;
  if p_approve then perform public.driver_day_apply(q.driver_id, q.day, q.to_status, q.note); end if;
  update public.driver_day_requests x set state = case when p_approve then 'approved' else 'rejected' end,
    decided_name = public.fleet_by_name(), decided_at = now(), decided_by = auth.uid()
   where x.id = p_id returning x.* into r;
  return r;
end $$;

revoke all on function public.driver_day_apply(uuid, date, text, text) from public, anon, authenticated;
revoke all on function public.driver_day_shown(text), public.driver_day_request(uuid, date, text, text),
  public.driver_day_request_cancel(uuid), public.driver_day_request_decide(uuid, boolean) from public, anon;
grant execute on function public.driver_day_shown(text), public.driver_day_request(uuid, date, text, text),
  public.driver_day_request_cancel(uuid), public.driver_day_request_decide(uuid, boolean) to authenticated;
