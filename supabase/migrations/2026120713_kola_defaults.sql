-- งานจาก ERP KOLA ใช้ค่าเดียวกันเสมอ ไม่ต้องให้ Sale KOLA เลือกเองทุกงาน:
--   Service Type = Import Cons · Description = Used car · Customer Name = KOLA SHIPPING · Origin = LCH (ท่าเรือแหลมฉบัง)
-- ส่งซ้ำ: เติมเฉพาะช่องที่ยังว่าง ไม่ทับค่าที่ Sale แก้เอง
-- งานที่ครบทุกช่องที่ต้องมี (job_required_missing) เป็น Draft ทันที ไม่ค้างที่ "รอข้อมูล"
-- ชื่อลูกค้าที่ KOLA ส่งมา (ถ้าไม่ใช่ KOLA SHIPPING) เก็บไว้ใน source_data.customer_raw ให้ดูประกอบ
-- สัญญากับ KOLA (ชื่อฟังก์ชัน พารามิเตอร์ ค่าที่คืน) ไม่เปลี่ยน

create or replace function public.kola_receive_plan(p_key text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c_service constant text := 'Import Cons';
  c_description constant text := 'Used car';
  c_customer constant text := 'KOLA SHIPPING';
  c_origin constant text := 'LCH';
  r jsonb; j public.jobs;
  v_dest text; v_data jsonb; v_plan date; v_locked_day boolean;
  v_new int := 0; v_upd int := 0; v_locked int := 0;
begin
  if p_key is null or not exists (
    select 1 from public.integration_keys k
     where k.name = 'KOLA' and k.key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex')
  ) then
    raise exception 'invalid key' using errcode = '28000';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    return jsonb_build_object('inserted', 0, 'updated', 0, 'locked', 0);
  end if;
  if jsonb_array_length(p_rows) > 500 then raise exception 'too many rows'; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce(r ->> 'source_ref', '') = '' or coalesce(r ->> 'container_no', '') = '' or coalesce(r ->> 'plan_date', '') = '' then
      raise exception 'row missing source_ref/container_no/plan_date';
    end if;
    v_plan := (r ->> 'plan_date')::date;

    select coalesce(l.code, l.label) into v_dest from public.lookups l
     where l.kind = 'place' and l.active and nullif(btrim(r ->> 'destination'), '') is not null
       and (lower(l.label) = lower(btrim(r ->> 'destination')) or lower(l.code) = lower(btrim(r ->> 'destination')))
     order by l.sort limit 1;
    v_data := r
      || case when nullif(btrim(r ->> 'customer'), '') is not null and lower(btrim(r ->> 'customer')) <> lower(c_customer)
              then jsonb_build_object('customer_raw', r ->> 'customer') else '{}' end
      || case when v_dest is null and nullif(r ->> 'destination', '') is not null
              then jsonb_build_object('destination_raw', r ->> 'destination') else '{}' end;

    select * into j from public.jobs where source = 'KOLA' and source_ref = r ->> 'source_ref' for update;

    if not found then
      insert into public.jobs (job_no, kind, status, service_type, description, customer, origin, bl_no, effective_date, eta,
        shipping_line, destination, pod, container_no, cargo_weight_kg, shipping_agent, source, source_ref, source_job_no,
        source_data, source_sent_at)
      values (public.next_job_no('TR'), 'TR', 'wait_info', c_service, c_description, c_customer, c_origin,
        nullif(r ->> 'bl_no', ''), v_plan, nullif(r ->> 'eta', '')::date, nullif(r ->> 'shipline', ''), v_dest,
        nullif(r ->> 'port', ''), r ->> 'container_no', nullif(r ->> 'weight_doc_kg', '')::numeric, nullif(r ->> 'shipping', ''),
        'KOLA', r ->> 'source_ref', r ->> 'source_job_no', v_data, now());
      v_new := v_new + 1;
    else
      v_locked_day := j.status = 'cancelled' or exists (
        select 1 from public.plan_days d where d.plan_date = j.effective_date and d.status = 'confirmed');
      update public.jobs t set
        source_data = v_data,
        bl_no = coalesce(nullif(r ->> 'bl_no', ''), t.bl_no),
        cargo_weight_kg = coalesce(nullif(r ->> 'weight_doc_kg', '')::numeric, t.cargo_weight_kg),
        pod = coalesce(nullif(r ->> 'port', ''), t.pod),
        shipping_agent = coalesce(nullif(r ->> 'shipping', ''), t.shipping_agent),
        eta = coalesce(nullif(r ->> 'eta', '')::date, t.eta),
        shipping_line = coalesce(t.shipping_line, nullif(r ->> 'shipline', '')),
        source_job_no = r ->> 'source_job_no',
        source_sent_at = now(),
        service_type = coalesce(nullif(btrim(t.service_type), ''), c_service),
        description = coalesce(nullif(btrim(t.description), ''), c_description),
        customer = coalesce(nullif(btrim(t.customer), ''), c_customer),
        origin = coalesce(nullif(btrim(t.origin), ''), c_origin),
        destination = coalesce(t.destination, v_dest),
        effective_date = case when v_locked_day then t.effective_date else v_plan end,
        kola_resent_after_cancel = t.kola_resent_after_cancel or t.status = 'cancelled',
        updated_at = now()
      where t.id = j.id;
      if v_locked_day then v_locked := v_locked + 1; else v_upd := v_upd + 1; end if;
    end if;

    -- ครบแล้ว → Draft (เฉพาะงานที่ยัง "รอข้อมูล" · งานที่ตรวจแล้ว ส่งแล้ว หรือยกเลิก ไม่แตะสถานะ)
    update public.jobs t set status = 'draft'
     where t.source = 'KOLA' and t.source_ref = r ->> 'source_ref' and t.status = 'wait_info'
       and cardinality(public.job_required_missing(t)) = 0;
  end loop;

  return jsonb_build_object('inserted', v_new, 'updated', v_upd, 'locked', v_locked);
end $$;

revoke all on function public.kola_receive_plan(text, jsonb) from public;
grant execute on function public.kola_receive_plan(text, jsonb) to anon, authenticated, service_role;

-- งาน KOLA ที่รับมาก่อนหน้านี้และยังแก้ได้: เติมช่องที่ว่างด้วยค่าเดียวกัน
update public.jobs set
  service_type = coalesce(nullif(btrim(service_type), ''), 'Import Cons'),
  description = coalesce(nullif(btrim(description), ''), 'Used car'),
  customer = coalesce(nullif(btrim(customer), ''), 'KOLA SHIPPING'),
  origin = coalesce(nullif(btrim(origin), ''), 'LCH'),
  updated_at = now()
where source = 'KOLA' and status in ('wait_info', 'draft')
  and (coalesce(btrim(service_type), '') = '' or coalesce(btrim(description), '') = ''
    or coalesce(btrim(customer), '') = '' or coalesce(btrim(origin), '') = '');

update public.jobs t set status = 'draft', updated_at = now()
where t.source = 'KOLA' and t.status = 'wait_info' and cardinality(public.job_required_missing(t)) = 0;
