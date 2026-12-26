-- หน้า งานทั้งหมด (/all-jobs): ทุกตู้ของวันที่ยืนยันแพลนแล้วในตารางเดียว + ตั้งเบิกรอบ 2 ขึ้นไปของรถร่วม
-- (ผู้ใช้กำหนด 26 ธ.ค. 69 · docs/superpowers/specs/2026-12-26-confirmed-jobs-extra-rounds-design.md)
--   · รอบ 1 = ยอดในแพลน (job_costs + plan_payment_terms) ไม่เก็บซ้ำที่นี่ · รอบ 2, 3, … เก็บแถวละรอบ เลขรอบไม่ใช้ซ้ำแม้ยกเลิก
--   · รอบเก็บชื่อ / ทะเบียนคนขับและบัญชีของตอนที่ตั้งเบิก เปลี่ยนคนขับในแพลนทีหลังไม่กระทบ
--   · ตั้ง / แก้ / ยกเลิก: Senior Fleet / Fleet Manager / admin ผ่านฟังก์ชันเท่านั้น · อ่าน: + Fleet Officer, บัญชี · Sale ไม่เห็น
create table public.job_extra_rounds (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs on delete cascade,
  round_no int not null check (round_no >= 2),
  driver_id uuid references public.drivers on delete set null,
  driver_name text not null,
  plate_text text,
  item text not null check (btrim(item) <> '' and length(item) <= 200),
  amount numeric(12,2) not null check (amount > 0 and amount <= 9999999),   -- ก่อนหัก ณ ที่จ่าย ไม่มี VAT
  wht_rate numeric(5,2) not null check (wht_rate in (0, 1, 3)),
  account_id uuid not null references public.payment_accounts,
  requested_on date not null default (now() at time zone 'Asia/Bangkok')::date,
  by_name text,
  at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by text,
  unique (job_id, round_no)
);
alter table public.job_extra_rounds enable row level security;
create policy job_extra_rounds_select on public.job_extra_rounds for select to authenticated
  using ((select public.is_role('planner', 'readiness', 'account', 'admin')));
revoke all on public.job_extra_rounds from public, anon, authenticated;
grant select on public.job_extra_rounds to authenticated;
grant all on public.job_extra_rounds to service_role;
alter publication supabase_realtime add table public.job_extra_rounds;

-- p = { item, amount, wht_rate, account: { tax_name, account_name, bank, account_no } } · p_round ว่าง = รอบใหม่
create function public.job_round_save(p_job uuid, p_round uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_item text := btrim(coalesce(p ->> 'item', ''));
  v_amt numeric := round((p ->> 'amount')::numeric, 2);
  v_rate numeric := (p ->> 'wht_rate')::numeric;
  v_acc jsonb := p -> 'account';
  v_account uuid; j public.jobs; d public.drivers; r public.job_extra_rounds;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์ตั้งเบิกเพิ่ม' using errcode = '42501'; end if;
  select * into j from public.jobs t where t.id = p_job for update;   -- ล็อกตู้: ตั้งพร้อมกันได้เลขรอบไม่ซ้ำ
  if p_round is null then
    if j.id is null or j.kind <> 'TR' or j.status not in ('checked', 'sent')
       or not exists (select 1 from public.plan_days pd where pd.plan_date = j.effective_date and pd.status = 'confirmed') then
      raise exception 'ตั้งเบิกเพิ่มได้เมื่อยืนยันแพลนของวันนั้นแล้ว';
    end if;
    select * into d from public.drivers t where t.id = j.driver_id;
    if d.kind is distinct from 'partner' then raise exception 'ตั้งเบิกเพิ่มได้เฉพาะรถร่วม'; end if;
  else
    select * into r from public.job_extra_rounds t where t.id = p_round and t.job_id = p_job for update;
    if r.id is null then raise exception 'ไม่พบรอบตั้งเบิกนี้'; end if;
    if r.cancelled_at is not null then raise exception 'รอบนี้ยกเลิกแล้ว'; end if;
  end if;
  if v_item = '' then raise exception 'กรุณาใส่รายการที่เบิก'; end if;
  if length(v_item) > 200 then raise exception 'รายการยาวเกิน 200 ตัวอักษร'; end if;
  if v_amt is null or v_amt <= 0 or v_amt > 9999999 then raise exception 'ยอดเงินต้องมากกว่า 0 และไม่เกิน 9,999,999 บาท'; end if;
  if v_rate is null or v_rate not in (0, 1, 3) then
    raise exception using message = 'เลือกอัตราหัก ณ ที่จ่าย 0%, 1% หรือ 3%';
  end if;
  if btrim(coalesce(v_acc ->> 'bank', '')) = '' or btrim(coalesce(v_acc ->> 'account_no', '')) = '' then
    raise exception 'กรุณาเลือกบัญชีรับเงิน';
  end if;
  insert into public.payment_accounts as a (tax_name, account_name, bank, account_no)
    values (btrim(coalesce(v_acc ->> 'tax_name', '')), btrim(coalesce(v_acc ->> 'account_name', '')), btrim(v_acc ->> 'bank'), btrim(v_acc ->> 'account_no'))
    on conflict (bank, account_no, account_name, tax_name) do update set account_name = excluded.account_name
    returning a.id into v_account;

  if p_round is null then
    insert into public.job_extra_rounds (job_id, round_no, driver_id, driver_name, plate_text, item, amount, wht_rate, account_id, by_name)
      select p_job, coalesce(max(t.round_no), 1) + 1, d.id, btrim(d.name), nullif(btrim(d.plate_text), ''), v_item, v_amt, v_rate, v_account, public.fleet_by_name()
        from public.job_extra_rounds t where t.job_id = p_job
      returning * into r;
  else
    update public.job_extra_rounds t set item = v_item, amount = v_amt, wht_rate = v_rate, account_id = v_account,
      by_name = public.fleet_by_name(), at = now() where t.id = p_round returning * into r;
  end if;
  return jsonb_build_object('id', r.id, 'job_id', r.job_id, 'no', r.round_no);
end $$;

create function public.job_round_cancel(p_round uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.job_extra_rounds;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์ยกเลิกรอบตั้งเบิก' using errcode = '42501'; end if;
  update public.job_extra_rounds t set cancelled_at = now(), cancelled_by = public.fleet_by_name()
   where t.id = p_round and t.cancelled_at is null returning * into r;
  if r.id is null then raise exception 'รอบนี้ยกเลิกแล้ว'; end if;
  return jsonb_build_object('id', r.id, 'job_id', r.job_id, 'no', r.round_no);
end $$;

-- รายการของหน้า งานทั้งหมด: กรอง + ยอดรวมทั้งตัวกรอง + แถวเฉพาะช่วงที่ขอ (ทำในฐานข้อมูล เพราะรายการเกิน 1,000 แถวได้)
-- p = { month 'YYYY-MM', q, kind 'partner'|'company', extra true, limit, offset }
-- แถว = ตู้ TR ในแพลนของวันที่ยืนยันแล้ว หรือตู้ที่มีรอบเพิ่มค้างอยู่ (แพลนถูกเปิดแก้ = reopened · งานยกเลิก = cancelled → ไม่นับรอบ 1)
create function public.all_jobs(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := lower(btrim(coalesce(p ->> 'q', '')));
  v_from date := to_date(nullif(p ->> 'month', '') || '-01', 'YYYY-MM-DD');
  v_kind text := nullif(p ->> 'kind', '');
  v_extra boolean := coalesce((p ->> 'extra')::boolean, false);
  v_limit int := least(greatest(coalesce((p ->> 'limit')::int, 100), 1), 5000);
  v_offset int := greatest(coalesce((p ->> 'offset')::int, 0), 0);
  v_default numeric; v_out jsonb;
begin
  if not public.is_role('planner', 'readiness', 'account', 'admin') then
    raise exception 'ไม่มีสิทธิ์ดูหน้านี้' using errcode = '42501';
  end if;
  select amount into v_default from public.company_freight_settings;

  with rounds as (
    select r.job_id,
      sum(r.amount - round(r.amount * r.wht_rate / 100, 2)) filter (where r.cancelled_at is null) as net,
      string_agg(lower(r.driver_name), ' ') as names
    from public.job_extra_rounds r group by r.job_id
  ), base as (
    select j.id, j.job_no, j.bl_no, j.container_no, j.customer, j.effective_date, j.destination, j.driver_id,
      coalesce(nullif(j.plan_service_type, ''), j.service_type) as service, d.kind as driver_kind, x.net as extra_net,
      case when j.status = 'cancelled' then 'cancelled'
           when j.status in ('checked', 'sent') and pd.status = 'confirmed' then 'confirmed'
           else 'reopened' end as state,
      case d.kind when 'company' then coalesce(c.advance, v_default)
                  when 'partner' then case when c.freight is null and c.extra is null then null else coalesce(c.freight, 0) + coalesce(c.extra, 0) end
      end as amount,
      coalesce(t.wht_rate, case when d.kind = 'company' then 0 else 1 end) as rate, t.account_id
    from public.jobs j
      left join public.plan_days pd on pd.plan_date = j.effective_date
      left join public.drivers d on d.id = j.driver_id
      left join public.job_costs c on c.job_id = j.id
      left join public.plan_payment_terms t on t.job_id = j.id and t.driver_id = j.driver_id
      left join rounds x on x.job_id = j.id
    where j.kind = 'TR'
      and ((j.status in ('checked', 'sent') and pd.status = 'confirmed') or x.net is not null)
      and (v_from is null or (j.effective_date >= v_from and j.effective_date < (v_from + interval '1 month')::date))
      and (v_kind is null or d.kind = v_kind)
      and (not v_extra or x.net is not null)
      and (v_q = '' or strpos(lower(concat_ws(' ', j.bl_no, j.container_no, j.job_no, j.customer, d.code, d.name, x.names)), v_q) > 0)
  ), money as (
    select b.*, case when b.state = 'confirmed' then b.amount - round(b.amount * b.rate / 100, 2) end as first_net from base b
  ), page as (
    select m.*, row_number() over (order by m.effective_date desc, m.bl_no, m.job_no, m.id) as n
    from money m order by n limit v_limit offset v_offset
  )
  select jsonb_build_object(
    'count', (select count(*) from money),
    'first_total', (select coalesce(sum(first_net), 0) from money),
    'extra_total', (select coalesce(sum(extra_net), 0) from money),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
      'id', g.id, 'job_no', g.job_no, 'date', g.effective_date, 'state', g.state, 'bl_no', g.bl_no, 'container_no', g.container_no,
      'customer', g.customer, 'service', g.service, 'destination', g.destination,
      'driver', (select jsonb_build_object('id', d.id, 'code', d.code, 'name', btrim(d.name), 'kind', d.kind, 'phone', d.phone, 'plate_text', d.plate_text,
          'heads', (select jsonb_build_object('plate', h.plate, 'province', h.province,
             'trailers', (select jsonb_agg(jsonb_build_object('plate', tr.plate, 'province', tr.province)) from public.trailers tr where tr.head_id = h.id))
             from public.heads h where h.id = d.head_id))
        from public.drivers d where d.id = g.driver_id),
      'box_status', (select s.status from public.job_status_logs s where s.job_id = g.id and s.reverted_at is null order by s.at desc, s.id desc limit 1),
      'first', case when g.first_net is not null then jsonb_build_object('amount', g.amount, 'rate', g.rate, 'net', g.first_net) end,
      'account', case when g.driver_kind = 'partner' then coalesce(
         (select jsonb_build_object('tax_name', a.tax_name, 'account_name', a.account_name, 'bank', a.bank, 'account_no', a.account_no) from public.payment_accounts a where a.id = g.account_id),
         (select jsonb_build_object('tax_name', y.tax_name, 'account_name', y.account_name, 'bank', y.bank, 'account_no', y.account_no) from public.partner_payees y where y.driver_id = g.driver_id)) end,
      'rounds', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'no', r.round_no, 'item', r.item, 'amount', r.amount, 'rate', r.wht_rate,
          'net', r.amount - round(r.amount * r.wht_rate / 100, 2), 'driver_name', r.driver_name, 'plate_text', r.plate_text,
          'account', jsonb_build_object('tax_name', a.tax_name, 'account_name', a.account_name, 'bank', a.bank, 'account_no', a.account_no),
          'requested_on', r.requested_on, 'by_name', r.by_name, 'at', r.at, 'cancelled_at', r.cancelled_at, 'cancelled_by', r.cancelled_by) order by r.round_no)
         from public.job_extra_rounds r join public.payment_accounts a on a.id = r.account_id where r.job_id = g.id), '[]'::jsonb)
    ) order by g.n) from page g), '[]'::jsonb)) into v_out;
  return v_out;
end $$;

revoke all on function public.job_round_save(uuid, uuid, jsonb), public.job_round_cancel(uuid), public.all_jobs(jsonb) from public, anon;
grant execute on function public.job_round_save(uuid, uuid, jsonb), public.job_round_cancel(uuid), public.all_jobs(jsonb) to authenticated;
