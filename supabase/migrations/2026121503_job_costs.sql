-- Transport plan: ค่าขนส่งต่อตู้ (ผู้ใช้กำหนด 15 ธ.ค. 69 · docs/superpowers/specs/2026-12-15-plan-costs-disburse-design.md)
--   รถร่วม: freight = ค่าขนส่ง · extra = ค่าขนส่งเพิ่มเติม (ทั้งคู่เป็นยอดก่อนหัก ณ ที่จ่าย 1% ไม่มี VAT · ยอดโอนคำนวณที่หน้าเว็บ)
--   รถบริษัท: advance = เงินทดรองจ่าย ไม่มี WHT (ว่าง = 5,000 · ผู้อ่านใช้ coalesce(advance, 5000))
-- กรอกผ่าน plan_set_cost เท่านั้น: Senior Fleet / Fleet Manager / admin (แม้ยืนยันแพลนแล้ว)
-- อ่าน: Senior / Manager / Fleet Officer / บัญชี / admin · Sale ไม่เห็น
create table public.job_costs (
  job_id uuid primary key references public.jobs on delete cascade,
  freight numeric(12,2) check (freight between 0 and 9999999),
  extra numeric(12,2) check (extra between 0 and 9999999),
  advance numeric(12,2) check (advance between 0 and 9999999),
  by_name text,
  at timestamptz not null default now()
);
alter table public.job_costs enable row level security;
create policy job_costs_select on public.job_costs for select to authenticated
  using ((select public.is_role('planner', 'readiness', 'account', 'admin')));
revoke all on public.job_costs from anon;
revoke insert, update, delete on public.job_costs from authenticated;
grant select on public.job_costs to authenticated;
grant all on public.job_costs to service_role;
alter publication supabase_realtime add table public.job_costs;

create function public.plan_set_cost(p_job uuid, p_field text, p_amount numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_amt numeric := round(p_amount, 2); c public.job_costs;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์กรอกค่าขนส่ง' using errcode = '42501'; end if;
  if coalesce(p_field, '') not in ('freight', 'extra', 'advance') then raise exception 'ช่องค่าใช้จ่ายไม่ถูกต้อง'; end if;
  perform 1 from public.jobs j where j.id = p_job and j.kind = 'TR' and j.status in ('checked', 'sent');
  if not found then raise exception 'ตู้นี้ไม่อยู่ใน Transport plan'; end if;
  if v_amt < 0 or v_amt > 9999999 then raise exception 'จำนวนเงินต้องไม่ติดลบ และไม่เกิน 9,999,999 บาท'; end if;
  insert into public.job_costs as t (job_id, freight, extra, advance, by_name, at)
  values (p_job, case when p_field = 'freight' then v_amt end, case when p_field = 'extra' then v_amt end,
    case when p_field = 'advance' then v_amt end, public.fleet_by_name(), now())
  on conflict (job_id) do update set
    freight = case when p_field = 'freight' then v_amt else t.freight end,
    extra = case when p_field = 'extra' then v_amt else t.extra end,
    advance = case when p_field = 'advance' then v_amt else t.advance end,
    by_name = excluded.by_name, at = excluded.at
  returning t.* into c;
  if c.freight is null and c.extra is null and c.advance is null then
    delete from public.job_costs t where t.job_id = p_job;
  end if;
  return jsonb_build_object('job_id', c.job_id, 'freight', c.freight, 'extra', c.extra, 'advance', c.advance, 'by_name', c.by_name, 'at', c.at);
end $$;
revoke all on function public.plan_set_cost(uuid, text, numeric) from public, anon;
grant execute on function public.plan_set_cost(uuid, text, numeric) to authenticated;
