-- กด "รับทราบและปรับแพลน" จากการแจ้งเตือน / หน้ากลางแพลนลากตู้ของ ERP KOLA (ผู้ใช้กำหนด 13 ธ.ค. 69)
--
-- เดิม Sale KOLA ต้องมากดรับทราบที่หน้า Sale KOLA อีกครั้ง — ตอนนี้กดที่การแจ้งเตือนของ KOLA ครั้งเดียว ปรับทั้ง SHIPME และ TTN
-- KOLA เรียก kola_round_ack_by_key ด้วยคีย์ลับ (p_key) แบบเดียวกับ kola_receive_round · ผู้รับทราบ = ชื่อที่ผู้กดตั้งไว้ในเครื่อง + "(หน้ากลาง KOLA)"
-- เนื้อการปรับย้ายไปไว้ที่ kola_round_ack_apply (ข้อความล่าสุดจาก 2026120818_draft_tools.sql — รวมคำขอยกเลิกแพลน 2 จังหวะของ Fleet · ไม่เปลี่ยนกติกา
--   ต่างแค่ผู้รับทราบมาจากพารามิเตอร์) — แก้ kola_round_ack ครั้งหน้าให้แก้ที่ kola_round_ack_apply
-- ปุ่มเดิมที่หน้า Sale KOLA (kola_round_ack) ยังใช้ได้ตามเดิม ตรวจบทบาทแล้วเรียกตัวเดียวกัน

create function public.kola_round_ack_apply(p_ids text[], p_uid uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  rd public.kola_plan_rounds; op jsonb; r jsonb; v_rows jsonb; v_res jsonb;
  v_test boolean; v_keys text[]; v_refs text[]; v_one text[]; v_n int;
  v_ins int; v_upd int; v_lock int; v_cancel int; v_reopen int; v_kept text[]; v_wait text[];
  v_summary text; v_done jsonb := '[]'::jsonb;
begin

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

    update public.kola_plan_rounds q set status = 'acked', acked_at = now(), acked_by = p_uid, acked_by_name = p_name,
      result = jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'locked', v_lock, 'cancelled', v_cancel, 'reopened', v_reopen,
        'kept_sent', to_jsonb(v_kept), 'wait_fleet', to_jsonb(v_wait), 'summary', v_summary)
     where q.id = rd.id;
    v_done := v_done || jsonb_build_array(jsonb_build_object('id', rd.id, 'summary', v_summary));
  end loop;

  return jsonb_build_object('done', v_done);
end $$;

create or replace function public.kola_round_ack(p_ids text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
begin
  if coalesce(public.my_role(), '') not in ('sale_kola', 'admin') then
    raise exception 'เฉพาะ Sale KOLA / ผู้ดูแลระบบ รับทราบแพลนจาก ERP KOLA ได้' using errcode = '42501';
  end if;
  select nullif(btrim(p.display_name), '') into v_name from public.profiles p where p.id = auth.uid();
  return public.kola_round_ack_apply(p_ids, auth.uid(), coalesce(v_name, 'Sale KOLA'));
end $$;

-- KOLA → รับทราบแทน Sale KOLA · p_ids = รอบที่ KOLA เห็นว่ารอรับทราบ (ต้องส่ง — ไม่ส่ง = ไม่ทำอะไร) · p_by = ชื่อผู้กด
create function public.kola_round_ack_by_key(p_key text, p_ids text[], p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.kola_check_key(p_key);
  if p_ids is null or cardinality(p_ids) = 0 then return jsonb_build_object('done', '[]'::jsonb); end if;
  if cardinality(p_ids) > 300 then raise exception 'too many rounds'; end if;
  return public.kola_round_ack_apply(p_ids, null,
    left(coalesce(nullif(btrim(p_by), ''), 'ไม่ระบุชื่อ'), 60) || ' (หน้ากลาง KOLA)');
end $$;

revoke all on function public.kola_round_ack_apply(text[], uuid, text) from public, anon, authenticated;
revoke all on function public.kola_round_ack_by_key(text, text[], text) from public;
grant execute on function public.kola_round_ack_by_key(text, text[], text) to anon, authenticated, service_role;
