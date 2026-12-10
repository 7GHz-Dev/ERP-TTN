-- รูปแบบรายได้: กำหนด SHIPPER / PIC และช่วงวันที่มีผลได้ (ผู้ใช้กำหนด 10 ธ.ค. 69)
--   shipper / pic ว่าง = ทุก Shipper / ทุก PIC (เทียบแบบไม่สนตัวพิมพ์ · Shipper ของงาน = source_data.shipper หรือชื่อลูกค้าดิบ)
--   valid_from / valid_to ว่าง = ไม่จำกัด · เทียบกับวัน Effective ของงาน (รวมวันแรกและวันสุดท้าย)
--   จับคู่ที่หน้าจอ (public/js/lib/profileMatch.js) · ตรงหลายรูปแบบ = ใช้อันที่เจาะจงกว่า (ลูกค้า > Shipper > PIC > มีช่วงวันที่)
--   กันซ้ำ: เดิม unique index (เงื่อนไขเดียวกันใช้งานได้ 1 รูปแบบ) → ตอนนี้ห้ามใช้งานพร้อมกันเมื่อเงื่อนไขเดียวกันทั้งหมด และช่วงวันที่ทับกัน
alter table public.revenue_profiles
  add column if not exists shipper text,
  add column if not exists pic text,
  add column if not exists valid_from date,
  add column if not exists valid_to date;
alter table public.revenue_profiles drop constraint if exists revenue_profiles_valid_range;
alter table public.revenue_profiles add constraint revenue_profiles_valid_range check (valid_from is null or valid_to is null or valid_from <= valid_to);

drop index if exists public.revenue_profiles_active_uq;

create or replace function public.revenue_profiles_overlap_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.shipper := nullif(btrim(new.shipper), '');
  new.pic := nullif(btrim(new.pic), '');
  if new.status = 'active' and exists (
    select 1 from public.revenue_profiles o
     where o.status = 'active' and o.id <> new.id
       and coalesce(o.customer, '') = coalesce(new.customer, '')
       and o.origin = new.origin and o.destination = new.destination
       and o.service_type = new.service_type and o.description = new.description
       and lower(coalesce(o.shipper, '')) = lower(coalesce(new.shipper, ''))
       and lower(coalesce(o.pic, '')) = lower(coalesce(new.pic, ''))
       and daterange(o.valid_from, o.valid_to, '[]') && daterange(new.valid_from, new.valid_to, '[]')
  ) then
    raise exception 'มีรูปแบบรายได้ที่ใช้งานอยู่แล้วสำหรับเงื่อนไขนี้ (ช่วงวันที่มีผลทับกัน)';
  end if;
  return new;
end $$;
revoke all on function public.revenue_profiles_overlap_guard() from public, anon, authenticated;
drop trigger if exists revenue_profiles_overlap_guard on public.revenue_profiles;
create trigger revenue_profiles_overlap_guard before insert or update on public.revenue_profiles
  for each row execute function public.revenue_profiles_overlap_guard();
