-- แพลนรายวัน (ร่าง → ยืนยัน → แก้ไข) + รอบเช็คความพร้อมรถบริษัท

create function public.plan_save(p_date date, p_rows jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r jsonb; j public.jobs; v_status text;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์จัดแพลน' using errcode = '42501'; end if;
  insert into public.plan_days (plan_date, status) values (p_date, 'draft') on conflict (plan_date) do nothing;
  select status into v_status from public.plan_days where plan_date = p_date for update;
  if v_status = 'confirmed' then raise exception 'แพลนวันนี้ยืนยันแล้ว'; end if;

  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    select * into j from public.jobs where id = (r ->> 'job_id')::uuid for update;
    if not found then raise exception 'ไม่พบงาน'; end if;
    if j.kind <> 'TR' or j.status <> 'sent' or j.effective_date is distinct from p_date then
      raise exception 'งาน % ไม่อยู่ในแพลนวันนี้', j.job_no;
    end if;
    update public.jobs set
      driver_id = nullif(r ->> 'driver_id', '')::uuid,
      plan_service_type = case when r ? 'plan_service_type' then nullif(r ->> 'plan_service_type', '') else plan_service_type end,
      updated_at = now()
    where id = j.id;
  end loop;

  if exists (select 1 from public.jobs where effective_date = p_date and status = 'sent' and kind = 'TR' and driver_id is not null
              group by driver_id having count(*) > 1) then
    raise exception 'คนขับนี้ถูกจัดให้ตู้อื่นในวันเดียวกันแล้ว';
  end if;
  update public.plan_days set saved_at = now(), saved_by = auth.uid() where plan_date = p_date;
end $$;

create function public.plan_confirm(p_date date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์ยืนยันแพลน' using errcode = '42501'; end if;
  insert into public.plan_days (plan_date, status) values (p_date, 'draft') on conflict (plan_date) do nothing;
  update public.plan_days set status = 'confirmed', confirmed_at = now(), confirmed_by = auth.uid() where plan_date = p_date;
end $$;

create function public.plan_reopen(p_date date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์แก้ไขแพลน' using errcode = '42501'; end if;
  update public.plan_days set status = 'draft', saved_at = now(), saved_by = auth.uid()
   where plan_date = p_date and status = 'confirmed';
  if not found then raise exception 'แพลนวันนี้ยังไม่ได้ยืนยัน'; end if;
end $$;

create function public.readiness_send(p_date date, p_driver_ids uuid[]) returns public.readiness_rounds
language plpgsql security definer set search_path = '' as $$
declare r public.readiness_rounds;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์ส่งรอบเช็คความพร้อม' using errcode = '42501'; end if;
  if coalesce(cardinality(p_driver_ids), 0) = 0 then raise exception 'ยังไม่ได้เลือกคนขับ'; end if;
  if (select count(*) from public.drivers where id = any(p_driver_ids) and kind = 'company') <> cardinality(p_driver_ids) then
    raise exception 'เช็คความพร้อมได้เฉพาะรถบริษัท';
  end if;
  insert into public.readiness_rounds (plan_date, sent_by) values (p_date, auth.uid()) returning * into r;
  insert into public.readiness_items (round_id, driver_id) select r.id, unnest(p_driver_ids);
  return r;
end $$;

create function public.readiness_answer(p_round uuid, p_answers jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare a jsonb;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ตอบรอบเช็คความพร้อม' using errcode = '42501'; end if;
  perform 1 from public.readiness_rounds where id = p_round for update;
  if not found then raise exception 'ไม่พบรอบเช็คความพร้อม'; end if;
  for a in select * from jsonb_array_elements(coalesce(p_answers, '[]')) loop
    if coalesce(a ->> 'result', '') not in ('ready', 'not_ready') then raise exception 'คำตอบต้องเป็น พร้อม หรือ ไม่พร้อม'; end if;
    update public.readiness_items set result = a ->> 'result', note = nullif(btrim(a ->> 'note'), ''),
      available_from = nullif(a ->> 'available_from', '')::date
     where round_id = p_round and driver_id = (a ->> 'driver_id')::uuid;
    if not found then raise exception 'คนขับนี้ไม่อยู่ในรอบเช็คนี้'; end if;
  end loop;
  update public.readiness_rounds set replied_at = now(), replied_by = auth.uid() where id = p_round;
end $$;

revoke execute on function public.plan_save(date, jsonb), public.plan_confirm(date), public.plan_reopen(date),
  public.readiness_send(date, uuid[]), public.readiness_answer(uuid, jsonb) from public, anon;
grant execute on function public.plan_save(date, jsonb), public.plan_confirm(date), public.plan_reopen(date),
  public.readiness_send(date, uuid[]), public.readiness_answer(uuid, jsonb) to authenticated;

alter publication supabase_realtime add table public.jobs, public.plan_days, public.readiness_rounds, public.readiness_items;
