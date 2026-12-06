-- รอบการส่งแพลนลากตู้จาก ERP KOLA ที่รอ Sale KOLA กด "รับทราบ" (ผู้ใช้กำหนด 7 ธ.ค. 69)
--
-- KOLA เป็นหลัก: KOLA กดส่ง 1 ครั้ง = 1 รอบ (เพิ่ม · แก้ · ย้ายวัน · ลด) เก็บไว้ที่ KOLA แล้วส่งมา "รอ" ที่นี่
-- งานที่ TTN ยังไม่เปลี่ยน จนกว่า Sale KOLA / admin กด "รับทราบและปรับแพลน" ที่หน้า Sale KOLA
-- แล้วระบบปรับงานจาก KOLA ตามรายการของทุกรอบที่ค้าง เรียงตามเวลาที่ KOLA ส่ง (เก่าก่อน):
--   เพิ่ม / แก้ / ย้ายวัน → ตู้ละแถวแบบเดียวกับ kola_receive_plan (กติกาเดิมทุกข้อ: ไม่ทับที่ Sale กรอก · วันที่ยืนยันแพลนแล้วไม่เปลี่ยนวัน)
--                           ตู้ของ BL นั้นที่ KOLA ไม่ได้ส่งมาแล้ว (เอาตู้ออกจาก BL) = ยกเลิกงาน
--   ลด                    → ยกเลิกงานจาก KOLA ทุกตู้ของ BL นั้น
--   งานที่ส่งบัญชีแล้ว (sent) ยกเลิกไม่ได้เหมือน job_cancel — คงไว้และรายงานกลับ
--   งานที่ถูกยกเลิกโดยรอบของ KOLA แล้ว KOLA ส่งกลับมาใหม่ = เปิดงานกลับ (งานที่ Sale ยกเลิกเองไม่เปิดกลับ ตามเดิม)
-- รายการของรอบ (op): { action: add|edit|move|remove, bl, prevBl?, test, transportDate, fromDate, customer, boxes, fields, rows[] }
--   test = งานทดสอบ (source_ref ขึ้นต้น KTEST-) — รอบของงานทดสอบไม่แตะงานจากการสั่งลากจริง และกลับกัน
-- KOLA เรียก kola_receive_round / kola_round_status ด้วย publishable key + คีย์ลับ (p_key) แบบเดียวกับ kola_receive_plan
-- kola_receive_plan (ส่งตรง มีผลทันที) ยังใช้ได้เหมือนเดิม — ย้ายตัวทำงานไปไว้ใน kola_apply_rows ให้ใช้ร่วมกัน

create table public.kola_plan_rounds (
  id text primary key,                          -- batchId ของ KOLA (TRB-…)
  sent_at timestamptz not null,                 -- เวลาที่ KOLA กดส่ง = ลำดับการปรับ
  sent_by text not null default '',
  ops jsonb not null default '[]',
  status text not null default 'pending' check (status in ('pending', 'acked')),
  received_at timestamptz not null default now(),
  acked_at timestamptz,
  acked_by uuid references auth.users on delete set null,
  acked_by_name text,
  result jsonb
);
create index kola_plan_rounds_status_idx on public.kola_plan_rounds (status, sent_at);
alter table public.kola_plan_rounds enable row level security;
create policy kola_plan_rounds_select on public.kola_plan_rounds for select to authenticated using (public.my_role() is not null);
revoke insert, update, delete on public.kola_plan_rounds from anon, authenticated;
revoke all on public.kola_plan_rounds from anon;

-- รอบของ KOLA ที่ยกเลิกงานนี้ (null = ไม่ได้ถูกยกเลิกโดย KOLA) — ใช้ตัดสินว่าเปิดงานกลับได้เมื่อ KOLA ส่งมาใหม่
alter table public.jobs add column kola_cancelled_round text;

-- เลข BL / เลขตู้ในรูปที่ใช้จับคู่: ตัวใหญ่ เหลือแค่ A-Z0-9 (แบบเดียวกับ keyOf ฝั่ง KOLA)
create function public.kola_key(p text) returns text
language sql immutable set search_path = '' as $$
  select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'))
$$;

create function public.kola_check_key(p_key text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_key is null or not exists (
    select 1 from public.integration_keys k
     where k.name = 'KOLA' and k.key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex')
  ) then
    raise exception 'invalid key' using errcode = '28000';
  end if;
end $$;

-- ตัวทำงานของ kola_receive_plan (เนื้อหาเดิมจาก 2026120714_kola_pic_weight.sql ไม่เปลี่ยนกติกา) — ไม่ตรวจคีย์ เรียกได้จากฟังก์ชันภายในเท่านั้น
create function public.kola_apply_rows(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c_service constant text := 'Import Cons';
  c_description constant text := 'Used car';
  c_customer constant text := 'KOLA SHIPPING';
  c_origin constant text := 'LCH';
  r jsonb; j public.jobs;
  v_dest text; v_data jsonb; v_plan date; v_locked_day boolean; v_pic text; v_weight numeric;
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
    v_data := r
      || case when nullif(btrim(r ->> 'customer'), '') is not null and lower(btrim(r ->> 'customer')) <> lower(c_customer)
              then jsonb_build_object('customer_raw', r ->> 'customer') else '{}' end
      || case when v_dest is null and nullif(r ->> 'destination', '') is not null
              then jsonb_build_object('destination_raw', r ->> 'destination') else '{}' end;

    select * into j from public.jobs where source = 'KOLA' and source_ref = r ->> 'source_ref' for update;

    if not found then
      insert into public.jobs (job_no, kind, status, service_type, description, customer, origin, pic, bl_no, effective_date, eta,
        shipping_line, destination, pod, container_no, cargo_weight_kg, shipping_agent, source, source_ref, source_job_no,
        source_data, source_sent_at)
      values (public.next_job_no('TR'), 'TR', 'wait_info', c_service, c_description, c_customer, c_origin, v_pic,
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

create or replace function public.kola_receive_plan(p_key text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.kola_check_key(p_key);
  return public.kola_apply_rows(p_rows);
end $$;

-- KOLA → ส่งรอบมารอ · ส่งซ้ำ id เดิมได้ (ยังไม่รับทราบ = ใช้รายการล่าสุด · รับทราบแล้ว = ไม่แตะ)
-- ตรวจรูปแบบทุกแถวตั้งแต่ตอนรับ รอบที่ทำตามไม่ได้ถูกปฏิเสธที่นี่ (KOLA เห็นว่า "ส่งไม่ถึง") ไม่ไปค้างตอนรับทราบ
create function public.kola_receive_round(p_key text, p_round jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id text := p_round ->> 'id';
  v_ops jsonb := coalesce(p_round -> 'ops', '[]'::jsonb);
  v_sent timestamptz; v_status text; op jsonb; r jsonb; v_rows int := 0;
  v_d date; v_n numeric;
begin
  perform public.kola_check_key(p_key);
  if v_id is null or v_id !~ '^[A-Za-z0-9_-]{6,60}$' then raise exception 'bad round id'; end if;
  if jsonb_typeof(v_ops) is distinct from 'array' then raise exception 'ops must be an array'; end if;
  if jsonb_array_length(v_ops) > 400 then raise exception 'too many ops'; end if;
  v_sent := coalesce(nullif(p_round ->> 'sent_at', '')::timestamptz, now());

  for op in select * from jsonb_array_elements(v_ops) loop
    if coalesce(op ->> 'action', '') not in ('add', 'edit', 'move', 'remove') then raise exception 'bad action %', op ->> 'action'; end if;
    if public.kola_key(op ->> 'bl') = '' then raise exception 'op missing bl'; end if;
    if op ->> 'action' = 'remove' then continue; end if;
    if jsonb_typeof(op -> 'rows') is distinct from 'array' or jsonb_array_length(op -> 'rows') = 0 then
      raise exception 'op % has no rows', op ->> 'bl';
    end if;
    for r in select * from jsonb_array_elements(op -> 'rows') loop
      if coalesce(r ->> 'source_ref', '') = '' or coalesce(r ->> 'container_no', '') = '' or coalesce(r ->> 'plan_date', '') = '' then
        raise exception 'row missing source_ref/container_no/plan_date';
      end if;
      v_d := (r ->> 'plan_date')::date;
      v_d := nullif(r ->> 'eta', '')::date;
      v_n := nullif(replace(btrim(r ->> 'weight_doc_kg'), ',', ''), '')::numeric;
      v_rows := v_rows + 1;
    end loop;
  end loop;
  if v_rows > 5000 then raise exception 'too many rows'; end if;

  select status into v_status from public.kola_plan_rounds where id = v_id for update;
  if v_status = 'acked' then return jsonb_build_object('status', 'acked'); end if;

  if jsonb_array_length(v_ops) = 0 then
    -- ไม่มีรายการ = ไม่มีอะไรให้รับทราบ ปิดรอบเลย (KOLA จะไม่ค้าง "รอรับทราบ")
    insert into public.kola_plan_rounds (id, sent_at, sent_by, ops, status, acked_at, acked_by_name, result)
    values (v_id, v_sent, coalesce(p_round ->> 'sent_by', ''), v_ops, 'acked', now(), 'ระบบ', jsonb_build_object('summary', 'ไม่มีอะไรต้องปรับ'))
    on conflict (id) do update set status = 'acked', ops = excluded.ops, acked_at = now(), acked_by_name = 'ระบบ', result = excluded.result;
    return jsonb_build_object('status', 'acked');
  end if;

  insert into public.kola_plan_rounds (id, sent_at, sent_by, ops)
  values (v_id, v_sent, coalesce(p_round ->> 'sent_by', ''), v_ops)
  on conflict (id) do update set sent_at = excluded.sent_at, sent_by = excluded.sent_by, ops = excluded.ops;
  return jsonb_build_object('status', 'pending');
end $$;

-- KOLA → ถามว่ารอบไหนรับทราบแล้ว (ใคร · เมื่อไร · สรุปสิ่งที่ปรับ)
create function public.kola_round_status(p_key text, p_ids text[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.kola_check_key(p_key);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', q.id, 'status', q.status, 'acked_at', q.acked_at,
             'acked_by', q.acked_by_name, 'summary', q.result ->> 'summary') order by q.sent_at)
      from public.kola_plan_rounds q where q.id = any(coalesce(p_ids, '{}'))), '[]'::jsonb);
end $$;

-- หน้า Sale KOLA → "รับทราบและปรับแพลน": ปรับงานจาก KOLA ตามรอบที่ค้าง (เก่าก่อน) ใน transaction เดียว แล้วปิดรอบ
-- p_ids = รอบที่ผู้ใช้เห็นบนหน้าจอตอนกด (รอบที่เพิ่งมาถึงหลังจากนั้นยังค้างให้ดูก่อน) · null = ทุกรอบที่ค้าง
create function public.kola_round_ack(p_ids text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  rd public.kola_plan_rounds; op jsonb; r jsonb; v_rows jsonb; v_res jsonb;
  v_test boolean; v_keys text[]; v_refs text[]; v_one text[]; v_n int;
  v_ins int; v_upd int; v_lock int; v_cancel int; v_reopen int; v_kept text[];
  v_name text; v_summary text; v_done jsonb := '[]'::jsonb;
begin
  if coalesce(public.my_role(), '') not in ('sale_kola', 'admin') then
    raise exception 'เฉพาะ Sale KOLA / ผู้ดูแลระบบ รับทราบแพลนจาก ERP KOLA ได้' using errcode = '42501';
  end if;
  select nullif(btrim(p.display_name), '') into v_name from public.profiles p where p.id = auth.uid();

  for rd in select * from public.kola_plan_rounds q where q.status = 'pending' and (p_ids is null or q.id = any(p_ids))
             order by q.sent_at, q.received_at, q.id for update loop
    v_ins := 0; v_upd := 0; v_lock := 0; v_cancel := 0; v_reopen := 0; v_kept := '{}';

    for op in select * from jsonb_array_elements(rd.ops) loop
      v_test := coalesce((op ->> 'test')::boolean, false);
      v_keys := array_remove(array[public.kola_key(op ->> 'bl'), public.kola_key(op ->> 'prevBl')], '');
      if cardinality(v_keys) = 0 then continue; end if;
      v_rows := case when op ->> 'action' <> 'remove' and jsonb_typeof(op -> 'rows') = 'array' then op -> 'rows' else '[]'::jsonb end;
      select coalesce(array_agg(x ->> 'source_ref'), '{}') into v_refs from jsonb_array_elements(v_rows) x;

      if jsonb_array_length(v_rows) > 0 then
        -- ตู้เดิมที่รหัสอ้างอิงเปลี่ยน (งานในชีต → งาน KOLA · แก้เลข BL) = งานเดิม ไม่เปิดงานซ้ำ ราคา / ข้อมูลที่ Sale กรอกอยู่ครบ
        for r in select * from jsonb_array_elements(v_rows) loop
          update public.jobs t set source_ref = r ->> 'source_ref', updated_at = now()
           where t.id = (
                   select o.id from public.jobs o
                    where o.source = 'KOLA' and (o.source_ref like 'KTEST-%') = v_test
                      and public.kola_key(o.bl_no) = any(v_keys)
                      and public.kola_key(o.container_no) = public.kola_key(r ->> 'container_no')
                      and o.source_ref <> all(v_refs)
                    order by (o.status = 'cancelled'), o.created_at limit 1)
             and not exists (select 1 from public.jobs e where e.source = 'KOLA' and e.source_ref = r ->> 'source_ref');
        end loop;

        -- งานที่รอบของ KOLA เคยยกเลิก แล้ว KOLA ส่งกลับมา = เปิดงานกลับ (งานที่ Sale ยกเลิกเองไม่เปิดกลับ)
        update public.jobs t set status = 'wait_info', kola_cancelled_round = null, updated_at = now()
         where t.source = 'KOLA' and t.source_ref = any(v_refs) and t.status = 'cancelled' and t.kola_cancelled_round is not null;
        get diagnostics v_n = row_count;
        v_reopen := v_reopen + v_n;

        v_res := public.kola_apply_rows(v_rows);
        v_ins := v_ins + coalesce((v_res ->> 'inserted')::int, 0);
        v_upd := v_upd + coalesce((v_res ->> 'updated')::int, 0);
        v_lock := v_lock + coalesce((v_res ->> 'locked')::int, 0);
      end if;

      -- ลด BL / ตู้ที่ KOLA เอาออกจาก BL = ยกเลิกงาน · งานที่ส่งบัญชีแล้วยกเลิกไม่ได้ (เหมือน job_cancel) — คงไว้และรายงาน
      select coalesce(array_agg(t.job_no order by t.job_no), '{}') into v_one from public.jobs t
       where t.source = 'KOLA' and (t.source_ref like 'KTEST-%') = v_test and public.kola_key(t.bl_no) = any(v_keys)
         and t.source_ref <> all(v_refs) and t.status = 'sent';
      v_kept := v_kept || v_one;
      update public.jobs t set status = 'cancelled', kola_cancelled_round = rd.id, updated_at = now()
       where t.source = 'KOLA' and (t.source_ref like 'KTEST-%') = v_test and public.kola_key(t.bl_no) = any(v_keys)
         and t.source_ref <> all(v_refs) and t.status not in ('sent', 'cancelled');
      get diagnostics v_n = row_count;
      v_cancel := v_cancel + v_n;
    end loop;

    v_summary := coalesce(nullif(concat_ws(' · ',
      case when v_ins > 0 then 'งานใหม่ ' || v_ins end,
      case when v_upd > 0 then 'อัปเดต ' || v_upd end,
      case when v_reopen > 0 then 'เปิดงานกลับ ' || v_reopen end,
      case when v_cancel > 0 then 'ยกเลิก ' || v_cancel end,
      case when v_lock > 0 then 'ไม่เปลี่ยนวัน ' || v_lock || ' (ยืนยันแพลนวันนั้นแล้ว / งานที่ Sale ยกเลิก)' end,
      case when cardinality(v_kept) > 0 then 'ยกเลิกไม่ได้ ' || cardinality(v_kept) || ' (ส่งบัญชีแล้ว: ' || array_to_string(v_kept[1:5], ', ') || ')' end
    ), ''), 'ไม่มีอะไรต้องปรับ');

    update public.kola_plan_rounds q set status = 'acked', acked_at = now(), acked_by = auth.uid(), acked_by_name = coalesce(v_name, 'Sale KOLA'),
      result = jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'locked', v_lock, 'cancelled', v_cancel, 'reopened', v_reopen,
        'kept_sent', to_jsonb(v_kept), 'summary', v_summary)
     where q.id = rd.id;
    v_done := v_done || jsonb_build_array(jsonb_build_object('id', rd.id, 'summary', v_summary));
  end loop;

  return jsonb_build_object('done', v_done);
end $$;

revoke all on function public.kola_key(text), public.kola_check_key(text), public.kola_apply_rows(jsonb) from public, anon, authenticated;
grant execute on function public.kola_key(text) to authenticated, service_role;
revoke all on function public.kola_receive_plan(text, jsonb), public.kola_receive_round(text, jsonb), public.kola_round_status(text, text[]) from public;
grant execute on function public.kola_receive_plan(text, jsonb), public.kola_receive_round(text, jsonb), public.kola_round_status(text, text[])
  to anon, authenticated, service_role;
revoke all on function public.kola_round_ack(text[]) from public, anon;
grant execute on function public.kola_round_ack(text[]) to authenticated;
