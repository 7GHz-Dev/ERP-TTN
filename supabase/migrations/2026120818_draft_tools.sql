-- แท็บ 2 Draft ใบแจ้งหนี้ + Transport plan (ผู้ใช้กำหนด 8 ธ.ค. 69)
--   1) หน่วยของรายการราคา (Unit) เลือกจากตัวเลือก — ตู้ / BL / งาน / เพิ่มเองได้ที่ ตั้งค่า → หน่วย (ค่าเริ่มต้น: งาน TR = ตู้ · งาน SV = งาน)
--   2) คัดลอกรายการราคาของงานหนึ่งไปใช้กับงานอื่นที่เลือก (job_lines_copy)
--   3) งานที่ Sale กด "ตรวจแล้ว" ในแท็บ 2 ขึ้น Transport plan ทันที (เดิมต้องส่งบัญชีก่อน) — plan_save รับงานสถานะ ตรวจแล้ว / ส่งแล้ว
--   4) ERP KOLA ขอยกเลิกแพลนของงานที่ขึ้น Transport plan แล้ว = 2 จังหวะ:
--        รับทราบรอบ → งานติด plan_cancel = 'requested' (ยังไม่ยกเลิก)
--        Fleet กด "ยกเลิกแพลน" ที่ Transport plan (plan_cancel_fleet) → งานกลับไปแท็บ 2 สถานะ Draft · plan_cancel = 'fleet_done'
--        Sale กด "ยืนยันยกเลิกแพลน" ที่แท็บ 2 (plan_cancel_confirm) → งานเป็น ยกเลิก (นับเป็นงานที่ KOLA ยกเลิก — KOLA ส่งกลับมาใหม่เปิดงานกลับได้)
--      งานที่ยังไม่ขึ้น Transport plan (รอข้อมูล / Draft) ยกเลิกทันทีตามเดิม · งานที่ส่งบัญชีแล้วยกเลิกไม่ได้ตามเดิม

-- ---------- 1) หน่วย ----------
alter table public.lookups drop constraint lookups_kind_check;
alter table public.lookups add constraint lookups_kind_check
  check (kind in ('service_type', 'description', 'place', 'customer', 'shipping_line', 'revenue_type', 'unit'));
insert into public.lookups (kind, label, sort) values ('unit', 'ตู้', 1), ('unit', 'BL', 2), ('unit', 'งาน', 3) on conflict (kind, label) do nothing;
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'job_lines' and column_name = 'unit_label') then
    alter table public.job_lines add column unit_label text not null default 'ตู้';
    update public.job_lines l set unit_label = 'งาน' from public.jobs j where j.id = l.job_id and j.kind = 'SV';
  end if;
end $$;

-- ราคาตั้งต้น / ราคาจากรูปแบบรายได้: หน่วยตามประเภทงาน (เนื้อเดิมจาก 2026120505_revenue.sql เพิ่มเฉพาะ unit_label)
create or replace function public.job_apply_profile(p_job uuid, p_profile uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.jobs; p public.revenue_profiles;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์' using errcode = '42501'; end if;
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'ไม่พบงาน'; end if;
  if j.status <> 'draft' then raise exception 'งาน % ต้องเป็น Draft ก่อนใส่ราคา', j.job_no; end if;
  delete from public.job_lines where job_id = p_job;
  if p_profile is null then
    insert into public.job_lines (job_id, sort, revenue_type, unit, unit_label, unit_price, vat_rate, wht_rate)
    values (p_job, 1, case when j.kind = 'SV' then 'ค่าบริการ' else 'ค่าขนส่ง' end, 1, case when j.kind = 'SV' then 'งาน' else 'ตู้' end, 0,
            case when j.kind = 'SV' then 7 else 0 end, case when j.kind = 'SV' then 3 else 1 end);
    update public.jobs set credit_days = 30, profile_id = null, updated_at = now() where id = p_job;
  else
    select * into p from public.revenue_profiles where id = p_profile;
    if not found then raise exception 'ไม่พบรูปแบบรายได้'; end if;
    if p.status <> 'active' then raise exception 'รูปแบบรายได้นี้ยังไม่เปิดใช้งาน'; end if;
    insert into public.job_lines (job_id, sort, revenue_type, unit, unit_label, unit_price, vat_rate, wht_rate)
    select p_job, l.sort, l.revenue_type, l.unit, case when j.kind = 'SV' then 'งาน' else 'ตู้' end, l.unit_price, l.vat_rate, l.wht_rate
      from public.revenue_profile_lines l where l.profile_id = p_profile order by l.sort;
    update public.jobs set credit_days = p.credit_days, invoice_note = p.notes, profile_id = p.id, updated_at = now()
     where id = p_job;
  end if;
end $$;

-- ---------- 2) คัดลอกรายการราคา ----------
-- แทนรายการราคา + Credit Term + หมายเหตุ ของงานปลายทางทุกงานด้วยของงานต้นทาง · ปลายทางต้องเป็น Draft · คืนจำนวนงานที่คัดลอกไป
create or replace function public.job_lines_copy(p_from uuid, p_to uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare s public.jobs; j record; v_to uuid[]; n int := 0;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์' using errcode = '42501'; end if;
  select * into s from public.jobs where id = p_from;
  if not found then raise exception 'ไม่พบงานต้นทาง'; end if;
  if not exists (select 1 from public.job_lines where job_id = p_from) then raise exception 'งาน % ยังไม่มีรายการราคาให้คัดลอก', s.job_no; end if;
  select coalesce(array_agg(distinct x), '{}') into v_to from unnest(coalesce(p_to, '{}')) x where x <> p_from;
  if cardinality(v_to) = 0 then raise exception 'ยังไม่ได้เลือกงานปลายทาง'; end if;
  for j in select id, job_no, status, plan_cancel from public.jobs where id = any(v_to) order by job_no for update loop
    if j.status <> 'draft' then raise exception 'งาน % ไม่ใช่ Draft', j.job_no; end if;
    if j.plan_cancel is not null then raise exception 'งาน % รอยืนยันยกเลิกแพลน', j.job_no; end if;
    delete from public.job_lines where job_id = j.id;
    insert into public.job_lines (job_id, sort, revenue_type, unit, unit_label, unit_price, vat_rate, wht_rate)
    select j.id, l.sort, l.revenue_type, l.unit, l.unit_label, l.unit_price, l.vat_rate, l.wht_rate
      from public.job_lines l where l.job_id = p_from order by l.sort;
    update public.jobs set credit_days = s.credit_days, invoice_note = s.invoice_note, updated_at = now() where id = j.id;
    n := n + 1;
  end loop;
  if n <> cardinality(v_to) then raise exception 'ไม่พบงานบางรายการ'; end if;
  return n;
end $$;
revoke execute on function public.job_lines_copy(uuid, uuid[]) from public, anon;
grant execute on function public.job_lines_copy(uuid, uuid[]) to authenticated;

-- ---------- 3) งานตรวจแล้วขึ้น Transport plan ----------
create or replace function public.plan_save(p_date date, p_rows jsonb) returns void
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
    if j.kind <> 'TR' or j.status not in ('checked', 'sent') or j.effective_date is distinct from p_date then
      raise exception 'งาน % ไม่อยู่ในแพลนวันนี้', j.job_no;
    end if;
    update public.jobs set
      driver_id = nullif(r ->> 'driver_id', '')::uuid,
      plan_service_type = case when r ? 'plan_service_type' then nullif(r ->> 'plan_service_type', '') else plan_service_type end,
      updated_at = now()
    where id = j.id;
  end loop;

  if exists (select 1 from public.jobs where effective_date = p_date and status in ('checked', 'sent') and kind = 'TR' and driver_id is not null
              group by driver_id having count(*) > 1) then
    raise exception 'คนขับนี้ถูกจัดให้ตู้อื่นในวันเดียวกันแล้ว';
  end if;
  update public.plan_days set saved_at = now(), saved_by = auth.uid() where plan_date = p_date;
end $$;

-- ---------- 4) ยกเลิกแพลนตามคำขอของ ERP KOLA ----------
alter table public.jobs add column if not exists plan_cancel text check (plan_cancel in ('requested', 'fleet_done'));
alter table public.jobs add column if not exists plan_cancel_round text;   -- รอบของ KOLA ที่ขอยกเลิก
create index if not exists jobs_plan_cancel_idx on public.jobs (plan_cancel) where plan_cancel is not null;

-- กติกาที่ต้องถือทุกทางที่แก้งาน (job_check · job_cancel · job_uncheck · request_invoice · KOLA)
create or replace function public.jobs_plan_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    -- งานที่มีคำขอยกเลิกแพลนค้าง: ตรวจ / ส่งบัญชีต่อไม่ได้ · ยกเลิกเองข้าม Fleet ไม่ได้
    if old.plan_cancel is not null and new.plan_cancel is not null and new.status in ('checked', 'sent') then
      raise exception 'งาน % มีคำขอยกเลิกแพลนจาก ERP KOLA ค้างอยู่', old.job_no;
    end if;
    if old.plan_cancel = 'requested' and new.plan_cancel = 'requested' and new.status in ('draft', 'cancelled') then
      raise exception 'งาน % อยู่ใน Transport plan · ให้ Fleet กด "ยกเลิกแพลน" ก่อน', old.job_no;
    end if;
    -- งานออกจาก Transport plan (กลับเป็น Draft / ยกเลิก) = ไม่มีคนขับแล้ว
    if new.status not in ('checked', 'sent') then new.driver_id := null; end if;
    -- ยกเลิกสำเร็จ: ปิดคำขอ และนับเป็นงานที่ KOLA ยกเลิก (KOLA ส่งกลับมาใหม่ = เปิดงานกลับ)
    if new.status = 'cancelled' and old.plan_cancel is not null then
      new.kola_cancelled_round := coalesce(new.kola_cancelled_round, old.plan_cancel_round);
      new.plan_cancel := null;
      new.plan_cancel_round := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists jobs_plan_guard on public.jobs;
create trigger jobs_plan_guard before update on public.jobs for each row execute function public.jobs_plan_guard();

-- Fleet: ยกเลิกแพลนของงานที่ KOLA ขอยกเลิก (ทำได้แม้แพลนวันนั้นยืนยันแล้ว) → งานกลับไปแท็บ 2 รอ Sale ยืนยัน
create or replace function public.plan_cancel_fleet(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.jobs;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์ยกเลิกแพลน' using errcode = '42501'; end if;
  select * into j from public.jobs where id = p_id for update;
  if not found then raise exception 'ไม่พบงาน'; end if;
  if j.plan_cancel is distinct from 'requested' or j.status <> 'checked' then
    raise exception 'งาน % ไม่มีคำขอยกเลิกแพลนจาก ERP KOLA', j.job_no;
  end if;
  update public.jobs set status = 'draft', plan_cancel = 'fleet_done', driver_id = null, updated_at = now() where id = p_id;
end $$;

-- Sale: ยืนยันยกเลิกแพลนที่แท็บ 2 → งานเป็น ยกเลิก (trigger ปิดคำขอและบันทึกรอบของ KOLA)
create or replace function public.plan_cancel_confirm(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.jobs;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์ยืนยันยกเลิกแพลน' using errcode = '42501'; end if;
  select * into j from public.jobs where id = p_id for update;
  if not found then raise exception 'ไม่พบงาน'; end if;
  if j.plan_cancel is distinct from 'fleet_done' then
    raise exception 'งาน % ยังไม่ถึงขั้นยืนยัน (Fleet ต้องกดยกเลิกแพลนก่อน)', j.job_no;
  end if;
  update public.jobs set status = 'cancelled', updated_at = now() where id = p_id;
end $$;

revoke execute on function public.plan_cancel_fleet(uuid), public.plan_cancel_confirm(uuid) from public, anon;
grant execute on function public.plan_cancel_fleet(uuid), public.plan_cancel_confirm(uuid) to authenticated;
revoke all on function public.jobs_plan_guard() from public, anon, authenticated;

-- รับทราบรอบจาก KOLA: เนื้อเดิมจาก 2026120715_kola_rounds.sql · เพิ่มเฉพาะ (ก) งานตรวจแล้ว = ติดคำขอยกเลิกแทนการยกเลิกทันที
-- (ข) ตู้ที่ KOLA ส่งกลับมา = ถอนคำขอยกเลิก (ค) สรุปผล "รอ Fleet ยกเลิกแพลน"
create or replace function public.kola_round_ack(p_ids text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  rd public.kola_plan_rounds; op jsonb; r jsonb; v_rows jsonb; v_res jsonb;
  v_test boolean; v_keys text[]; v_refs text[]; v_one text[]; v_n int;
  v_ins int; v_upd int; v_lock int; v_cancel int; v_reopen int; v_kept text[]; v_wait text[];
  v_name text; v_summary text; v_done jsonb := '[]'::jsonb;
begin
  if coalesce(public.my_role(), '') not in ('sale_kola', 'admin') then
    raise exception 'เฉพาะ Sale KOLA / ผู้ดูแลระบบ รับทราบแพลนจาก ERP KOLA ได้' using errcode = '42501';
  end if;
  select nullif(btrim(p.display_name), '') into v_name from public.profiles p where p.id = auth.uid();

  for rd in select * from public.kola_plan_rounds q where q.status = 'pending' and (p_ids is null or q.id = any(p_ids))
             order by q.sent_at, q.received_at, q.id for update loop
    v_ins := 0; v_upd := 0; v_lock := 0; v_cancel := 0; v_reopen := 0; v_kept := '{}'; v_wait := '{}';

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

        -- ตู้ที่เคยขอยกเลิกแพลนไว้ แล้ว KOLA ส่งกลับมา = ถอนคำขอยกเลิก
        update public.jobs t set plan_cancel = null, plan_cancel_round = null, updated_at = now()
         where t.source = 'KOLA' and t.source_ref = any(v_refs) and t.plan_cancel is not null;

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
      -- งานที่ขึ้น Transport plan แล้ว (ตรวจแล้ว ยังไม่ส่งบัญชี): ยังไม่ยกเลิก — ติดคำขอไว้ให้ Fleet กดยกเลิกแพลนก่อน แล้ว Sale ยืนยันที่แท็บ 2
      with w as (
        update public.jobs t set plan_cancel = 'requested', plan_cancel_round = rd.id, updated_at = now()
         where t.source = 'KOLA' and (t.source_ref like 'KTEST-%') = v_test and public.kola_key(t.bl_no) = any(v_keys)
           and t.source_ref <> all(v_refs) and t.status = 'checked'
        returning t.job_no)
      select coalesce(array_agg(w.job_no order by w.job_no), '{}') into v_one from w;
      v_wait := v_wait || v_one;
      update public.jobs t set status = 'cancelled', kola_cancelled_round = rd.id, updated_at = now()
       where t.source = 'KOLA' and (t.source_ref like 'KTEST-%') = v_test and public.kola_key(t.bl_no) = any(v_keys)
         and t.source_ref <> all(v_refs) and t.status not in ('checked', 'sent', 'cancelled');
      get diagnostics v_n = row_count;
      v_cancel := v_cancel + v_n;
    end loop;

    v_summary := coalesce(nullif(concat_ws(' · ',
      case when v_ins > 0 then 'งานใหม่ ' || v_ins end,
      case when v_upd > 0 then 'อัปเดต ' || v_upd end,
      case when v_reopen > 0 then 'เปิดงานกลับ ' || v_reopen end,
      case when v_cancel > 0 then 'ยกเลิก ' || v_cancel end,
      case when cardinality(v_wait) > 0 then 'รอ Fleet ยกเลิกแพลน ' || cardinality(v_wait) || ' (' || array_to_string(v_wait[1:5], ', ') || ')' end,
      case when v_lock > 0 then 'ไม่เปลี่ยนวัน ' || v_lock || ' (ยืนยันแพลนวันนั้นแล้ว / งานที่ Sale ยกเลิก)' end,
      case when cardinality(v_kept) > 0 then 'ยกเลิกไม่ได้ ' || cardinality(v_kept) || ' (ส่งบัญชีแล้ว: ' || array_to_string(v_kept[1:5], ', ') || ')' end
    ), ''), 'ไม่มีอะไรต้องปรับ');

    update public.kola_plan_rounds q set status = 'acked', acked_at = now(), acked_by = auth.uid(), acked_by_name = coalesce(v_name, 'Sale KOLA'),
      result = jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'locked', v_lock, 'cancelled', v_cancel, 'reopened', v_reopen,
        'kept_sent', to_jsonb(v_kept), 'wait_fleet', to_jsonb(v_wait), 'summary', v_summary)
     where q.id = rd.id;
    v_done := v_done || jsonb_build_array(jsonb_build_object('id', rd.id, 'summary', v_summary));
  end loop;

  return jsonb_build_object('done', v_done);
end $$;

revoke all on function public.kola_round_ack(text[]) from public, anon;
grant execute on function public.kola_round_ack(text[]) to authenticated;
