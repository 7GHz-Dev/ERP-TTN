-- รับข้อมูลจาก ERP KOLA (ปุ่ม "ส่ง Transport Request → SHIPME") · สัญญาเดิมทุกอย่าง
-- KOLA เรียก RPC ด้วย publishable key + คีย์ลับ (p_key) ซึ่งเทียบ sha256 กับ integration_keys ชื่อ KOLA
-- 1 แถว = 1 ตู้ ผูกด้วย source_ref

create table public.integration_keys (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  key_hash text not null,
  note text,
  created_at timestamptz not null default now()
);
alter table public.integration_keys enable row level security;
revoke all on public.integration_keys from anon, authenticated, service_role;

create function public.kola_receive_plan(p_key text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb; j public.jobs;
  v_customer text; v_dest text; v_data jsonb; v_plan date; v_locked_day boolean;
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

    select l.label into v_customer from public.lookups l
     where l.kind = 'customer' and l.active and nullif(btrim(r ->> 'customer'), '') is not null
       and (lower(l.label) = lower(btrim(r ->> 'customer')) or lower(l.code) = lower(btrim(r ->> 'customer')))
     order by l.sort limit 1;
    select coalesce(l.code, l.label) into v_dest from public.lookups l
     where l.kind = 'place' and l.active and nullif(btrim(r ->> 'destination'), '') is not null
       and (lower(l.label) = lower(btrim(r ->> 'destination')) or lower(l.code) = lower(btrim(r ->> 'destination')))
     order by l.sort limit 1;
    v_data := r
      || case when v_customer is null and nullif(r ->> 'customer', '') is not null
              then jsonb_build_object('customer_raw', r ->> 'customer') else '{}' end
      || case when v_dest is null and nullif(r ->> 'destination', '') is not null
              then jsonb_build_object('destination_raw', r ->> 'destination') else '{}' end;

    select * into j from public.jobs where source = 'KOLA' and source_ref = r ->> 'source_ref' for update;

    if not found then
      insert into public.jobs (job_no, kind, status, customer, bl_no, effective_date, eta, shipping_line, destination,
        pod, container_no, cargo_weight_kg, shipping_agent, source, source_ref, source_job_no, source_data, source_sent_at)
      values (public.next_job_no('TR'), 'TR', 'wait_info', v_customer, nullif(r ->> 'bl_no', ''), v_plan,
        nullif(r ->> 'eta', '')::date, nullif(r ->> 'shipline', ''), v_dest, nullif(r ->> 'port', ''), r ->> 'container_no',
        nullif(r ->> 'weight_doc_kg', '')::numeric, nullif(r ->> 'shipping', ''),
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
        customer = coalesce(t.customer, v_customer),
        destination = coalesce(t.destination, v_dest),
        effective_date = case when v_locked_day then t.effective_date else v_plan end,
        kola_resent_after_cancel = t.kola_resent_after_cancel or t.status = 'cancelled',
        updated_at = now()
      where t.id = j.id;
      if v_locked_day then v_locked := v_locked + 1; else v_upd := v_upd + 1; end if;
    end if;
  end loop;

  return jsonb_build_object('inserted', v_new, 'updated', v_upd, 'locked', v_locked);
end $$;

revoke all on function public.kola_receive_plan(text, jsonb) from public;
grant execute on function public.kola_receive_plan(text, jsonb) to anon, authenticated, service_role;
