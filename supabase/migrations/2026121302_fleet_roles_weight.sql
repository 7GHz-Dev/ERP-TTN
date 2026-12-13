-- Transport plan 3 ตำแหน่ง + น้ำหนักจริง (ผู้ใช้อนุมัติ 13 ธ.ค. 69 · docs/superpowers/specs/2026-12-13-fleet-roles-actual-weight-design.md)
--   Senior Fleet (planner) คุม / ยืนยันแพลน · Fleet Officer (readiness) กรอกน้ำหนักจริง · Fleet Manager (manager) ทำได้ทั้งสองอย่าง

-- 1) Fleet Manager ผ่านทุกการตรวจที่ระบุ planner หรือ readiness (แบบเดียวกับ sale_kola ผ่าน sale)
--    ไม่แก้ฟังก์ชันทีละตัว · ฝั่งหน้าเว็บใช้กฎเดียวกันที่ public/js/lib/roles.js (hasRole)
create or replace function public.is_role(variadic roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() = any(roles)
    or (public.my_role() = 'sale_kola' and 'sale' = any(roles))
    or (public.my_role() = 'manager' and roles && array['planner', 'readiness']), false)
$$;

-- 2) น้ำหนักจริงต่อตู้ — แยกจาก jobs.cargo_weight_kg (น้ำหนักตามเอกสาร) จึงไม่ถูก KOLA ส่งซ้ำทับ
--    และการกรอกไม่แตะตาราง jobs: หน้าแพลนของ Senior ที่แก้ค้างอยู่ไม่ถูกรบกวน
create table public.job_weights (
  job_id uuid primary key references public.jobs on delete cascade,
  kg numeric not null check (kg > 0 and kg <= 99999),
  by_name text,
  at timestamptz not null default now()
);
alter table public.job_weights enable row level security;
create policy job_weights_select on public.job_weights for select to authenticated using (public.my_role() is not null);
revoke all on public.job_weights from anon;
revoke insert, update, delete on public.job_weights from authenticated;
alter publication supabase_realtime add table public.job_weights;

-- กรอก / แก้ / ลบ (p_kg null) น้ำหนักจริงของตู้ที่อยู่ใน Transport plan (งาน TR ที่ตรวจแล้ว / ส่งบัญชีแล้ว) · กรอกได้หลังยืนยันแพลนด้วย
create function public.plan_set_weight(p_job uuid, p_kg numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text; w public.job_weights;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์กรอกน้ำหนักจริง' using errcode = '42501'; end if;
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
revoke all on function public.plan_set_weight(uuid, numeric) from public, anon;
grant execute on function public.plan_set_weight(uuid, numeric) to authenticated;
