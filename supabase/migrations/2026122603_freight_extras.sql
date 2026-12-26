-- ค่าขนส่งเพิ่มเติมของรถร่วมแยกหัวข้อ (น้ำหนักเกิน / ค่าค้างคืน) = ส่วนหนึ่งของการเบิกครั้งที่ 1 + ข้อมูลเพิ่มของหน้า งานทั้งหมด
-- (ผู้ใช้กำหนด 26 ธ.ค. 69 · docs/superpowers/specs/2026-12-26-all-jobs-layout-freight-extras-design.md)
--   · extra = overweight + overnight เสมอ → ทุกที่ที่อ่าน freight + extra ได้ยอดรวมของครั้งที่ 1 เหมือนเดิม
alter table public.job_costs
  add column overweight numeric(12,2) check (overweight between 0 and 9999999),
  add column overnight numeric(12,2) check (overnight between 0 and 9999999),
  add constraint job_costs_extra_is_sum check (extra is not distinct from
    case when overweight is null and overnight is null then null else coalesce(overweight, 0) + coalesce(overnight, 0) end);

-- p_field: freight · overweight · overnight · advance · freight_total (= ตั้งค่าขนส่งใหม่ทั้งยอด ล้างรายการเพิ่มเติม · หน้าเว็บที่เปิดค้างไว้ก่อนรุ่นนี้)
create or replace function public.plan_set_cost(p_job uuid, p_field text, p_amount numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_amt numeric := round(p_amount, 2); c public.job_costs;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์กรอกค่าขนส่ง' using errcode = '42501'; end if;
  if coalesce(p_field, '') not in ('freight', 'freight_total', 'overweight', 'overnight', 'advance') then raise exception 'ช่องค่าใช้จ่ายไม่ถูกต้อง'; end if;
  perform 1 from public.jobs j where j.id = p_job and j.kind = 'TR' and j.status in ('checked', 'sent') for no key update; -- แก้ตู้เดียวกันพร้อมกัน = ทีละคน
  if not found then raise exception 'ตู้นี้ไม่อยู่ใน Transport plan'; end if;
  if v_amt < 0 or v_amt > 9999999 then raise exception 'จำนวนเงินต้องไม่ติดลบ และไม่เกิน 9,999,999 บาท'; end if;
  select * into c from public.job_costs t where t.job_id = p_job;
  c.job_id := p_job;
  case p_field
    when 'freight' then c.freight := v_amt;
    when 'freight_total' then c.freight := v_amt; c.overweight := null; c.overnight := null;
    when 'overweight' then c.overweight := nullif(v_amt, 0);
    when 'overnight' then c.overnight := nullif(v_amt, 0);
    when 'advance' then c.advance := v_amt;
  end case;
  c.extra := case when c.overweight is null and c.overnight is null then null else coalesce(c.overweight, 0) + coalesce(c.overnight, 0) end;
  if c.extra is not null and c.freight is null then
    raise exception using message = case when p_field = 'freight' then 'ลบค่าขนส่งเพิ่มเติมของตู้นี้ก่อน แล้วจึงลบค่าขนส่ง' else 'ใส่ค่าขนส่งก่อน แล้วจึงใส่ค่าขนส่งเพิ่มเติม' end;
  end if;
  if coalesce(c.freight, 0) + coalesce(c.extra, 0) > 9999999 then raise exception 'ค่าขนส่งรวมต้องไม่เกิน 9,999,999 บาท'; end if;
  c.by_name := public.fleet_by_name(); c.at := now();
  if c.freight is null and c.advance is null then
    delete from public.job_costs t where t.job_id = p_job;
  else
    insert into public.job_costs as t (job_id, freight, extra, advance, by_name, at, overweight, overnight)
      values (c.job_id, c.freight, c.extra, c.advance, c.by_name, c.at, c.overweight, c.overnight)
    on conflict (job_id) do update set freight = excluded.freight, extra = excluded.extra, advance = excluded.advance,
      overweight = excluded.overweight, overnight = excluded.overnight, by_name = excluded.by_name, at = excluded.at;
  end if;
  return jsonb_build_object('job_id', c.job_id, 'freight', c.freight, 'extra', c.extra, 'overweight', c.overweight, 'overnight', c.overnight,
    'advance', c.advance, 'by_name', c.by_name, 'at', c.at);
end $$;

-- หน้า งานทั้งหมด: เพิ่ม Shipper, Description, รายละเอียดที่แสดงตอนชี้ และค่าขนส่งแยกหัวข้อของครั้งที่ 1 · ค้นหา Shipper ได้
create or replace function public.all_jobs(p jsonb) returns jsonb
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
      j.description, j.eta, j.cargo_weight_kg, j.source, j.shipping_line, j.origin, j.pod,
      coalesce(nullif(btrim(j.source_data ->> 'shipper'), ''), nullif(btrim(j.source_data ->> 'customer_raw'), '')) as shipper, -- = shipperOf (lib/jobs.js)
      c.freight, c.overweight, c.overnight,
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
      and (v_q = '' or strpos(lower(concat_ws(' ', j.bl_no, j.container_no, j.job_no, j.customer, j.source_data ->> 'shipper', j.source_data ->> 'customer_raw', d.code, d.name, x.names)), v_q) > 0)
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
      'customer', g.customer, 'shipper', g.shipper, 'service', g.service, 'description', g.description, 'destination', g.destination,
      'eta', g.eta, 'shipping_line', g.shipping_line, 'origin', g.origin, 'pod', g.pod, 'source', g.source, 'cargo_weight_kg', g.cargo_weight_kg,
      -- น้ำหนักของทุกตู้ใน BL (งาน KOLA ส่งน้ำหนักรวม BL มาซ้ำทุกตู้ → หน้าเว็บหารด้วย docWeight แบบเดียวกับ Transport plan)
      'bl_weights', case when g.source = 'KOLA' and g.bl_no is not null then (select jsonb_agg(s.cargo_weight_kg) from public.jobs s
         where s.bl_no = g.bl_no and s.kind = 'TR' and s.source = 'KOLA' and s.status <> 'cancelled') end,
      'actual_kg', (select w.kg from public.job_weights w where w.job_id = g.id),
      'driver', (select jsonb_build_object('id', d.id, 'code', d.code, 'name', btrim(d.name), 'kind', d.kind, 'phone', d.phone, 'plate_text', d.plate_text,
          'heads', (select jsonb_build_object('plate', h.plate, 'province', h.province,
             'trailers', (select jsonb_agg(jsonb_build_object('plate', tr.plate, 'province', tr.province)) from public.trailers tr where tr.head_id = h.id))
             from public.heads h where h.id = d.head_id))
        from public.drivers d where d.id = g.driver_id),
      'box_status', (select s.status from public.job_status_logs s where s.job_id = g.id and s.reverted_at is null order by s.at desc, s.id desc limit 1),
      'first', case when g.first_net is not null then jsonb_build_object('amount', g.amount, 'rate', g.rate, 'net', g.first_net,
         'freight', g.freight, 'overweight', g.overweight, 'overnight', g.overnight) end,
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
