-- Senior Fleet (planner) กรอก / แก้น้ำหนักจริงในหน้า Transport plan ได้ด้วย (ผู้ใช้กำหนด 14 ธ.ค. 69)
-- เดิม: Fleet Officer (readiness) + admin (Fleet Manager ผ่าน is_role อยู่แล้ว) — ตัวฟังก์ชันอื่นเหมือนเดิม (2026121302_fleet_roles_weight.sql)
create or replace function public.plan_set_weight(p_job uuid, p_kg numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text; w public.job_weights;
begin
  if not public.is_role('planner', 'readiness', 'admin') then raise exception 'ไม่มีสิทธิ์กรอกน้ำหนักจริง' using errcode = '42501'; end if;
  perform 1 from public.jobs j where j.id = p_job and j.kind = 'TR' and j.status in ('checked', 'sent');
  if not found then raise exception 'ตู้นี้ไม่อยู่ใน Transport plan'; end if;
  if p_kg is null then
    delete from public.job_weights t where t.job_id = p_job;
    return jsonb_build_object('job_id', p_job, 'kg', null, 'by_name', null, 'at', null);
  end if;
  if p_kg <= 0 or p_kg > 99999 then raise exception 'น้ำหนักจริงต้องมากกว่า 0 และไม่เกิน 99,999 กก.'; end if;
  select coalesce(nullif(btrim(p.display_name), ''), p.username) into v_name from public.profiles p where p.id = auth.uid();
  insert into public.job_weights as t (job_id, kg, by_name, at) values (p_job, p_kg, v_name, now())
  on conflict (job_id) do update set kg = excluded.kg, by_name = excluded.by_name, at = excluded.at
  returning t.* into w;
  return jsonb_build_object('job_id', w.job_id, 'kg', w.kg, 'by_name', w.by_name, 'at', w.at);
end $$;
