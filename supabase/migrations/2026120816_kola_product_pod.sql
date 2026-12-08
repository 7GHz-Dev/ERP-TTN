-- ชนิดสินค้า / PORT OF DISCHARGE จาก ERP KOLA (หน้ากลางแพลนลากตู้ · 8 ธ.ค. 69)
-- แถวจาก KOLA มีช่องเสริม product (ชนิดสินค้าของงาน KOLA) และ pod (PORT OF DISCHARGE) — เดิม TTN ใส่ค่าคงที่ Used car / LCH ให้ทุกงาน
--   งานใหม่: Description = product · Origin = pod เมื่อตรงกับตัวเลือกของ TTN (เทียบ label / code ไม่สนตัวพิมพ์ — แบบเดียวกับปลายทาง)
--            ไม่ส่งมา / ไม่ตรงตัวเลือก = ค่าคงที่เดิม และเก็บค่าที่ KOLA ส่งไว้ที่ source_data.product_raw / pod_raw ให้ Sale เห็น
--   งานเดิม: เติมเฉพาะช่องที่ยังว่าง — สิ่งที่ Sale เลือกไว้แล้วไม่ถูกทับ (กติกาเดียวกับช่องอื่น)
-- เนื้อฟังก์ชันคัดจาก 2026120715_kola_rounds.sql แก้เฉพาะ 2 ช่องนี้ · ลายเซ็นและสิทธิ์เดิม (เรียกได้จากฟังก์ชันภายในเท่านั้น)

create or replace function public.kola_apply_rows(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c_service constant text := 'Import Cons';
  c_description constant text := 'Used car';
  c_customer constant text := 'KOLA SHIPPING';
  c_origin constant text := 'LCH';
  r jsonb; j public.jobs;
  v_dest text; v_data jsonb; v_plan date; v_locked_day boolean; v_pic text; v_weight numeric;
  v_product text; v_pod text;
  v_new int := 0; v_upd int := 0; v_locked int := 0;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    return jsonb_build_object('inserted', 0, 'updated', 0, 'locked', 0);
  end if;
  if jsonb_array_length(p_rows) > 500 then raise exception 'too many rows'; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce(r ->> 'source_ref', '') = '' or coalesce(r ->> 'container_no', '') = '' or coalesce(r ->> 'plan_date', '') = '' then
      raise exception 'row missing source_ref/container_no/plan_date';
    end if;
    v_plan := (r ->> 'plan_date')::date;
    v_pic := nullif(btrim(r ->> 'pic'), '');
    v_weight := nullif(replace(btrim(r ->> 'weight_doc_kg'), ',', ''), '')::numeric;

    select coalesce(l.code, l.label) into v_dest from public.lookups l
     where l.kind = 'place' and l.active and nullif(btrim(r ->> 'destination'), '') is not null
       and (lower(l.label) = lower(btrim(r ->> 'destination')) or lower(l.code) = lower(btrim(r ->> 'destination')))
     order by l.sort limit 1;
    -- ชนิดสินค้า / PORT OF DISCHARGE ของ KOLA → ตัวเลือกของ TTN (Description / Origin เป็นตัวเลือกที่ใช้จับคู่รูปแบบรายได้ จึงรับเฉพาะค่าที่ตรงกับตัวเลือก)
    select l.label into v_product from public.lookups l
     where l.kind = 'description' and l.active and nullif(btrim(r ->> 'product'), '') is not null
       and (lower(l.label) = lower(btrim(r ->> 'product')) or lower(l.code) = lower(btrim(r ->> 'product')))
     order by l.sort limit 1;
    select coalesce(l.code, l.label) into v_pod from public.lookups l
     where l.kind = 'place' and l.active and nullif(btrim(r ->> 'pod'), '') is not null
       and (lower(l.label) = lower(btrim(r ->> 'pod')) or lower(l.code) = lower(btrim(r ->> 'pod')))
     order by l.sort limit 1;
    v_data := r
      || case when nullif(btrim(r ->> 'customer'), '') is not null and lower(btrim(r ->> 'customer')) <> lower(c_customer)
              then jsonb_build_object('customer_raw', r ->> 'customer') else '{}' end
      || case when v_dest is null and nullif(r ->> 'destination', '') is not null
              then jsonb_build_object('destination_raw', r ->> 'destination') else '{}' end
      || case when v_product is null and nullif(btrim(r ->> 'product'), '') is not null
              then jsonb_build_object('product_raw', btrim(r ->> 'product')) else '{}' end
      || case when v_pod is null and nullif(btrim(r ->> 'pod'), '') is not null
              then jsonb_build_object('pod_raw', btrim(r ->> 'pod')) else '{}' end;

    select * into j from public.jobs where source = 'KOLA' and source_ref = r ->> 'source_ref' for update;

    if not found then
      insert into public.jobs (job_no, kind, status, service_type, description, customer, origin, pic, bl_no, effective_date, eta,
        shipping_line, destination, pod, container_no, cargo_weight_kg, shipping_agent, source, source_ref, source_job_no,
        source_data, source_sent_at)
      values (public.next_job_no('TR'), 'TR', 'wait_info', c_service, coalesce(v_product, c_description), c_customer, coalesce(v_pod, c_origin), v_pic,
        nullif(r ->> 'bl_no', ''), v_plan, nullif(r ->> 'eta', '')::date, nullif(r ->> 'shipline', ''), v_dest,
        nullif(r ->> 'port', ''), r ->> 'container_no', v_weight, nullif(r ->> 'shipping', ''),
        'KOLA', r ->> 'source_ref', r ->> 'source_job_no', v_data, now());
      v_new := v_new + 1;
    else
      v_locked_day := j.status = 'cancelled' or exists (
        select 1 from public.plan_days d where d.plan_date = j.effective_date and d.status = 'confirmed');
      update public.jobs t set
        source_data = v_data,
        bl_no = coalesce(nullif(r ->> 'bl_no', ''), t.bl_no),
        cargo_weight_kg = coalesce(v_weight, t.cargo_weight_kg),
        pic = coalesce(v_pic, t.pic),
        pod = coalesce(nullif(r ->> 'port', ''), t.pod),
        shipping_agent = coalesce(nullif(r ->> 'shipping', ''), t.shipping_agent),
        eta = coalesce(nullif(r ->> 'eta', '')::date, t.eta),
        shipping_line = coalesce(t.shipping_line, nullif(r ->> 'shipline', '')),
        source_job_no = r ->> 'source_job_no',
        source_sent_at = now(),
        service_type = coalesce(nullif(btrim(t.service_type), ''), c_service),
        description = coalesce(nullif(btrim(t.description), ''), v_product, c_description),
        customer = coalesce(nullif(btrim(t.customer), ''), c_customer),
        origin = coalesce(nullif(btrim(t.origin), ''), v_pod, c_origin),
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

revoke all on function public.kola_apply_rows(jsonb) from public, anon, authenticated;
