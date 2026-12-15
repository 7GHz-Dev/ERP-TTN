-- จัดการ พขร. (ผู้ใช้กำหนด 15 ธ.ค. 69): คนขับที่มีตู้ในแพลนแล้ว (แม้ Senior ยืนยันแพลนแล้ว) Fleet Officer ขอแก้ได้
-- · ขอได้เฉพาะ ลางาน / ซ่อมรถ · ไม่ต้องรอยืนยันสถานะวันนั้นก่อน (ตั้งตรงไม่ได้อยู่แล้วเพราะมีงาน) · คำขอเก็บสถานะเดิมเป็น "มีงาน"
-- · Senior Fleet / Fleet Manager / admin อนุมัติ → เอาคนขับออกจากตู้วันนั้นทันที + แพลนวันนั้นที่ยืนยันแล้วกลับเป็นร่าง ให้ Senior จัดใหม่
-- · แก้ได้ช้าสุดวันปัจจุบัน (driver_day_apply ไม่รับวันย้อนหลัง → อนุมัติวันที่ผ่านแล้วไม่ได้ ทั้งคำสั่งย้อนกลับ)
-- คำขอที่ขอตอนคนขับยังว่าง แล้ว Senior จัดตู้ให้ภายหลัง: อนุมัติไม่ได้เหมือนเดิม (คนอนุมัติต้องรู้ว่ากำลังดึงคนออกจากตู้)
create or replace function public.driver_day_request(p_driver uuid, p_day date, p_status text, p_note text) returns public.driver_day_requests
language plpgsql security definer set search_path = '' as $$
declare v_from text; r public.driver_day_requests;
begin
  if not public.is_role('readiness', 'admin') then raise exception 'ไม่มีสิทธิ์ขอแก้ไขสถานะ พขร.' using errcode = '42501'; end if;
  if coalesce(p_status, '') not in ('รอยืนยัน', 'ว่างงาน', 'ลางาน', 'ซ่อมรถ') then raise exception 'สถานะไม่ถูกต้อง'; end if;
  if p_day < (now() at time zone 'Asia/Bangkok')::date then raise exception 'ตั้งสถานะย้อนหลังไม่ได้'; end if;
  perform 1 from public.drivers d where d.id = p_driver and d.kind = 'company';
  if not found then raise exception 'ตั้งสถานะได้เฉพาะ พขร. รถบริษัท'; end if;
  perform 1 from public.jobs j where j.driver_id = p_driver and j.effective_date = p_day and j.kind = 'TR' and j.status in ('checked', 'sent');
  if found then
    if p_status not in ('ลางาน', 'ซ่อมรถ') then raise exception 'คนขับมีงานในแพลนวันนี้ ขอได้เฉพาะ ลางาน / ซ่อมรถ'; end if;
    v_from := 'มีงาน';
  else
    perform 1 from public.driver_rosters x where x.day = p_day;
    if not found then raise exception 'วันนี้ยังไม่ยืนยันสถานะ บันทึกได้เลย'; end if;
    select public.driver_day_shown(s.status) into v_from from public.driver_day_status s where s.driver_id = p_driver and s.day = p_day;
    v_from := coalesce(v_from, 'พร้อมรับงาน');
    if v_from = public.driver_day_shown(p_status) then raise exception 'สถานะเดิมอยู่แล้ว'; end if;
  end if;
  perform 1 from public.driver_day_requests q where q.driver_id = p_driver and q.day = p_day and q.state = 'pending';
  if found then raise exception 'มีคำขอรออนุมัติอยู่แล้ว'; end if;
  insert into public.driver_day_requests (driver_id, day, from_status, to_status, note, by_name, created_by)
  values (p_driver, p_day, v_from, p_status, case when p_status in ('ลางาน', 'ซ่อมรถ') then nullif(btrim(p_note), '') end,
    public.fleet_by_name(), auth.uid())
  returning * into r;
  return r;
end $$;

create or replace function public.driver_day_request_decide(p_id uuid, p_approve boolean) returns public.driver_day_requests
language plpgsql security definer set search_path = '' as $$
declare q public.driver_day_requests; r public.driver_day_requests;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์อนุมัติคำขอ' using errcode = '42501'; end if;
  select * into q from public.driver_day_requests x where x.id = p_id and x.state = 'pending' for update;
  if q.id is null then raise exception 'คำขอนี้ไม่ได้รออนุมัติแล้ว'; end if;
  if p_approve then
    if q.from_status = 'มีงาน' then
      update public.jobs j set driver_id = null, updated_at = now()
       where j.driver_id = q.driver_id and j.effective_date = q.day and j.kind = 'TR' and j.status in ('checked', 'sent');
      if found then
        update public.plan_days d set status = 'draft', saved_at = now(), saved_by = auth.uid()
         where d.plan_date = q.day and d.status = 'confirmed';
      end if;
    end if;
    perform public.driver_day_apply(q.driver_id, q.day, q.to_status, q.note);
  end if;
  update public.driver_day_requests x set state = case when p_approve then 'approved' else 'rejected' end,
    decided_name = public.fleet_by_name(), decided_at = now(), decided_by = auth.uid()
   where x.id = p_id returning x.* into r;
  return r;
end $$;
