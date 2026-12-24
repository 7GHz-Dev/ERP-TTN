-- ตู้ตกค้าง: พขร. ค่าขนส่ง และข้อมูลบัญชี ตามไปวันใหม่ ไม่ต้องเลือกใหม่ (ผู้ใช้กำหนด 24 ธ.ค. 69 — แทนกติกาเดิมที่เอาคนขับออก)
--
--   · ค่าขนส่งผูกกับตู้ · หัก ณ ที่จ่าย / บัญชีรับเงินผูกกับตู้คู่กับคนขับ → คงคนขับไว้ = มาครบเอง · ตารางงาน พขร. คำนวณจากแพลน จึงย้ายตาม
--   · เอาคนขับออกเฉพาะที่วันใหม่ใช้ไม่ได้จริง: มีตู้อื่นวันเดียวกันแล้ว / ลางาน ซ่อมรถ อื่นๆ / พักงาน ลาออก → บอกชื่อและเหตุผลในผลรับทราบ
--   · มีงานวันก่อนหน้า / วันถัดไป (หนึ่งเที่ยวใช้รถ 2 วัน) = คงคนขับไว้ แต่แจ้งให้ Fleet ตรวจ
--   · ยอดรอโอนที่ตั้งจากแพลน ย้ายวันที่ตาม · ที่โอนแล้วไม่แตะ
-- เนื้อเดิมจาก 2026122302_kola_carryover.sql — แก้ kola_round_ack_apply ครั้งหน้าให้แก้จากไฟล์นี้

create or replace function public.kola_round_ack_apply(p_ids text[], p_uid uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  rd public.kola_plan_rounds; op jsonb; r jsonb; v_rows jsonb; v_res jsonb;
  v_test boolean; v_keys text[]; v_refs text[]; v_one text[]; v_n int;
  v_ins int; v_upd int; v_lock int; v_cancel int; v_reopen int; v_kept text[]; v_wait text[];
  v_carry jsonb; v_picked text[]; v_off int; v_moved int; v_back int; v_paid int; v_stay int; v_stay_bl text[];
  v_ids uuid[]; v_one_ids uuid[]; v_gone uuid[]; v_lost text[]; v_near text[]; v_why text; m record;
  v_summary text; v_done jsonb := '[]'::jsonb;
begin

  for rd in select * from public.kola_plan_rounds q where q.status = 'pending' and (p_ids is null or q.id = any(p_ids))
             order by q.sent_at, q.received_at, q.id for update loop
    v_ins := 0; v_upd := 0; v_lock := 0; v_cancel := 0; v_reopen := 0; v_kept := '{}'; v_wait := '{}';
    v_moved := 0; v_back := 0; v_paid := 0; v_stay := 0; v_stay_bl := '{}';
    v_ids := '{}'; v_gone := '{}'; v_lost := '{}'; v_near := '{}';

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

        -- BL ที่เพิ่มเข้ามาใหม่ (รวมที่เคยยกเลิกไปแล้ว) = เริ่มนับตกค้างใหม่
        if op ->> 'action' = 'add' then
          update public.jobs t set kola_carry = null where t.source = 'KOLA' and t.source_ref = any(v_refs) and t.kola_carry is not null;
        end if;

        -- ตู้ตกค้าง (op.carry): ย้ายวันก่อนส่งให้ kola_apply_rows ซึ่งไม่เปลี่ยนวันของแพลนที่ยืนยันแล้ว
        v_carry := case when op ->> 'action' = 'move' and jsonb_typeof(op -> 'carry') = 'object' then op -> 'carry' end;
        v_off := 0;
        if v_carry is not null then
          -- ตู้ที่คนขับรับไปแล้ว (สถานะไม่ถูกย้อน) = ลากไปแล้ว ไม่ย้าย คงวันและคนขับเดิม
          select coalesce(array_agg(t.source_ref), '{}') into v_picked from public.jobs t
           where t.source = 'KOLA' and t.source_ref = any(v_refs) and t.status <> 'cancelled'
             and exists (select 1 from public.job_status_logs s where s.job_id = t.id and s.reverted_at is null);
          if cardinality(v_picked) > 0 then
            select jsonb_agg(case when x ->> 'source_ref' = any(v_picked)
                then x || jsonb_build_object('plan_date', (select coalesce(t.effective_date::text, x ->> 'plan_date') from public.jobs t
                       where t.source = 'KOLA' and t.source_ref = x ->> 'source_ref'))
                else x end) into v_rows from jsonb_array_elements(v_rows) x;
            v_stay := v_stay + cardinality(v_picked);
            v_stay_bl := v_stay_bl || (op ->> 'bl');
          end if;

          select coalesce(array_agg(t.id), '{}') into v_one_ids from public.jobs t join jsonb_array_elements(v_rows) x on t.source_ref = x ->> 'source_ref'
           where t.source = 'KOLA' and t.status <> 'cancelled' and t.source_ref <> all(v_picked)
             and t.effective_date is distinct from (x ->> 'plan_date')::date;
          v_n := cardinality(v_one_ids);
          v_ids := v_ids || v_one_ids;
          -- คนขับตามไปด้วย (ตรวจว่าวันใหม่ใช้ได้ไหมหลังย้ายครบทั้งรอบ) · แพลนวันเดิมคงสถานะยืนยันของตู้ที่เหลือ
          update public.jobs t set
            effective_date = (x ->> 'plan_date')::date,
            kola_carry = case when coalesce((v_carry ->> 'count')::int, 0) > 0 then v_carry end,
            updated_at = now()
          from jsonb_array_elements(v_rows) x
           where t.source = 'KOLA' and t.source_ref = x ->> 'source_ref' and t.status <> 'cancelled' and t.source_ref <> all(v_picked);
          get diagnostics v_off = row_count;
          if coalesce((v_carry ->> 'count')::int, 0) > 0 then v_moved := v_moved + v_n; else v_back := v_back + v_n; end if;
          v_off := v_off + cardinality(v_picked);   -- ตู้ที่ถูกวันแล้ว ไม่นับเป็น "ไม่เปลี่ยนวัน"
        end if;

        v_res := public.kola_apply_rows(v_rows);
        v_ins := v_ins + coalesce((v_res ->> 'inserted')::int, 0);
        if v_carry is null then
          v_upd := v_upd + coalesce((v_res ->> 'updated')::int, 0);
          v_lock := v_lock + coalesce((v_res ->> 'locked')::int, 0);
        else
          v_upd := v_upd + v_off;
          v_lock := v_lock + coalesce((v_res ->> 'updated')::int, 0) + coalesce((v_res ->> 'locked')::int, 0) - v_off;
        end if;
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

    -- คนขับของตู้ที่ย้ายวันในรอบนี้: วันใหม่ใช้ได้ไหม (ทำหลังย้ายครบ — BL อื่นของคนเดียวกันอาจย้ายออกจากวันนั้นในรอบเดียวกัน)
    for m in select j.id, j.driver_id, j.effective_date d, w.name, w.kind, w.employment
               from public.jobs j join public.drivers w on w.id = j.driver_id
              where j.id = any(v_ids) and j.kind = 'TR' and j.status in ('checked', 'sent') order by j.job_no, j.id loop
      v_why := null;
      if exists (select 1 from public.jobs o where o.driver_id = m.driver_id and o.effective_date = m.d and o.id <> m.id
                  and o.kind = 'TR' and o.status in ('checked', 'sent')) then
        v_why := 'มีงานอื่นวันนั้น';
      elsif m.kind = 'company' then
        select s.status into v_why from public.driver_day_status s
         where s.driver_id = m.driver_id and s.day = m.d and s.status in ('ลางาน', 'ซ่อมรถ', 'อื่นๆ');
        if v_why is null and m.employment not in ('employed', 'temporary') then v_why := 'พักงาน / ลาออก'; end if;
      end if;
      if v_why is not null then
        update public.jobs t set driver_id = null, updated_at = now() where t.id = m.id;
        v_gone := v_gone || m.id;
        v_lost := v_lost || (btrim(m.name) || ' ' || v_why);
      elsif m.kind = 'company' and exists (select 1 from public.jobs o where o.driver_id = m.driver_id
          and o.effective_date in (m.d - 1, m.d + 1) and o.kind = 'TR' and o.status in ('checked', 'sent')) then
        v_near := v_near || btrim(m.name);
      end if;
    end loop;

    -- ยอดรอโอนที่ตั้งจากแพลน: วันที่ตามวันใหม่ · วันใหม่ยืนยันแล้วแต่ยังไม่มียอด = ตั้งให้เหมือนตอนยืนยันแพลน · ที่โอนแล้วไม่แตะ
    update public.company_advance_lines l set doc_date = j.effective_date, updated_at = clock_timestamp()
      from public.jobs j
     where j.id = l.job_id and j.id = any(v_ids) and l.kind = 'advance' and l.planned_only
       and j.driver_id is not null and l.doc_date is distinct from j.effective_date;
    for m in select distinct j.effective_date d from public.jobs j join public.plan_days p on p.plan_date = j.effective_date and p.status = 'confirmed'
              where j.id = any(v_ids) and j.driver_id is not null
                and not exists (select 1 from public.company_advance_lines l where l.job_id = j.id and l.kind = 'advance') loop
      perform public.advance_from_confirmed_plan(m.d);
    end loop;
    -- คนขับเปลี่ยนทั้งที่โอนเงินทดรองให้คนเดิมไปแล้ว: แจ้งให้ Fleet ตรวจ
    select count(*) into v_paid from unnest(v_gone) g
     where exists (select 1 from public.company_advance_lines l where l.job_id = g and l.kind = 'advance' and not l.planned_only);

    v_summary := coalesce(nullif(concat_ws(' · ',
      case when v_ins > 0 then 'งานใหม่ ' || v_ins end,
      case when v_upd > 0 then 'อัปเดต ' || v_upd end,
      case when v_moved > 0 then 'ตกค้างย้ายวัน ' || v_moved end,
      case when v_back > 0 then 'ยกเลิกตกค้าง ' || v_back end,
      case when v_reopen > 0 then 'เปิดงานกลับ ' || v_reopen end,
      case when v_cancel > 0 then 'ยกเลิก ' || v_cancel end,
      case when cardinality(v_wait) > 0 then 'รอ Fleet ยกเลิกแพลน ' || cardinality(v_wait) || ' (' || array_to_string(v_wait[1:5], ', ') || ')' end,
      case when v_lock > 0 then 'ไม่เปลี่ยนวัน ' || v_lock || ' (ยืนยันแพลนวันนั้นแล้ว / งานที่ Sale ยกเลิก)' end,
      case when v_stay > 0 then 'รับตู้แล้วไม่ย้าย ' || v_stay || ' (' || array_to_string(v_stay_bl, ', ') || ')' end,
      case when cardinality(v_lost) > 0 then 'ต้องเลือก พขร. ใหม่ ' || cardinality(v_lost) || ' ตู้ (' || array_to_string(v_lost, ', ') || ')' end,
      case when cardinality(v_near) > 0 then 'พขร. มีงานวันติดกัน ' || cardinality(v_near) || ' ตู้ ให้ Fleet ตรวจ (' || array_to_string(v_near, ', ') || ')' end,
      case when v_paid > 0 then 'โอนเงินทดรองแล้ว ' || v_paid || ' ตู้ ให้ Fleet ตรวจคนขับ' end,
      case when cardinality(v_kept) > 0 then 'ยกเลิกไม่ได้ ' || cardinality(v_kept) || ' (ส่งบัญชีแล้ว: ' || array_to_string(v_kept[1:5], ', ') || ')' end
    ), ''), 'ไม่มีอะไรต้องปรับ');

    update public.kola_plan_rounds q set status = 'acked', acked_at = now(), acked_by = p_uid, acked_by_name = p_name,
      result = jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'locked', v_lock, 'cancelled', v_cancel, 'reopened', v_reopen,
        'kept_sent', to_jsonb(v_kept), 'wait_fleet', to_jsonb(v_wait), 'carried', v_moved, 'picked_up', v_stay, 'summary', v_summary)
     where q.id = rd.id;
    v_done := v_done || jsonb_build_array(jsonb_build_object('id', rd.id, 'summary', v_summary));
  end loop;

  return jsonb_build_object('done', v_done);
end $$;

revoke all on function public.kola_round_ack_apply(text[], uuid, text) from public, anon, authenticated;
