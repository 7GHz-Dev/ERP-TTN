-- ส่งชุดงานจากแท็บ 1 (ใส่ข้อมูลงาน) ไปหน้า Draft ใบแจ้งหนี้ (8 ธ.ค. 69)
-- เดิม: งานที่ข้อมูลครบ (สถานะ Draft) ขึ้นแท็บ 2 ทันที
-- ใหม่: Sale ติ๊กชุดงาน (BL) ในแท็บ 1 แล้วกดส่ง → to_draft_at = เวลาที่ส่ง · แท็บ 2 แสดงเฉพาะงานที่ส่งมาแล้ว
--       ข้อยกเว้น (ตอนนี้): งานจาก ERP KOLA ที่ Description = Used car ลัดไปแท็บ 2 เอง
--       กติกาข้อยกเว้นอยู่ฝั่งหน้าเว็บ (inDraftStage ใน public/js/lib/jobs.js) — ฐานข้อมูลเก็บเฉพาะเวลาที่ Sale กดส่ง

alter table public.jobs add column if not exists to_draft_at timestamptz;

-- งานที่ทำร่างไปแล้ว (มีรายการราคา หรือเลยขั้น Draft) ถือว่าส่งมาแล้ว — ไม่หายจากแท็บ 2
update public.jobs j set to_draft_at = coalesce(j.updated_at, now())
 where j.to_draft_at is null
   and (j.status in ('checked', 'sent') or exists (select 1 from public.job_lines l where l.job_id = j.id));

-- ส่งงานไปหน้า Draft ใบแจ้งหนี้ · คืนจำนวนงานที่เพิ่งส่ง (งานที่ส่งแล้วไม่นับซ้ำ) · Sale ส่งได้เฉพาะงานฝั่งตัวเอง
create or replace function public.jobs_to_draft(p_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare j record; n int := 0;
begin
  if not public.is_role('sale', 'admin') then raise exception 'ไม่มีสิทธิ์ส่งงานไปหน้า Draft ใบแจ้งหนี้' using errcode = '42501'; end if;
  if coalesce(cardinality(p_ids), 0) = 0 then raise exception 'ยังไม่ได้เลือกงาน'; end if;
  -- ล็อกตามลำดับเลขเสมอ กันสองคนกดพร้อมกัน
  for j in select id, job_no, status, desk, to_draft_at from public.jobs where id = any(p_ids) order by job_no for update loop
    if public.my_desk() is not null and j.desk <> public.my_desk() then
      raise exception 'งาน % เป็นของ %', j.job_no, public.desk_label(j.desk) using errcode = '42501';
    end if;
    if j.status <> 'draft' then
      raise exception 'งาน % ยังส่งไปหน้า Draft ใบแจ้งหนี้ไม่ได้ (ต้องเป็นงานสถานะ Draft)', j.job_no;
    end if;
    if j.to_draft_at is null then
      update public.jobs set to_draft_at = now(), updated_at = now() where id = j.id;
      n := n + 1;
    end if;
  end loop;
  if (select count(*) from public.jobs where id = any(p_ids)) <> cardinality(p_ids) then raise exception 'ไม่พบงานบางรายการ'; end if;
  return n;
end $$;

revoke execute on function public.jobs_to_draft(uuid[]) from public, anon;
grant execute on function public.jobs_to_draft(uuid[]) to authenticated;
