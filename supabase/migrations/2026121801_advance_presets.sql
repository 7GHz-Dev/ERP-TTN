-- รายการค่าใช้จ่ายประจำของใบเคลียร์เงินทดรอง: เลือกแล้วกรอก รายการ ยอดสุทธิ (ไม่บังคับ) VAT และประเภทเอกสารให้
-- ตั้งค่า/ใช้ได้เฉพาะบัญชีและผู้ดูแลระบบ
create table public.advance_presets (
  id uuid primary key default gen_random_uuid(),
  label text not null unique check (length(btrim(label)) between 1 and 120),
  item text not null check (length(btrim(item)) between 1 and 120),
  gross numeric(12,2) check (gross is null or gross > 0),
  vat_rate smallint not null default 0 check (vat_rate in (0,7)),
  receipt_type text not null default '' check (length(receipt_type) <= 120),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.advance_presets enable row level security;
revoke all on public.advance_presets from anon, authenticated;
grant select, insert, update, delete on public.advance_presets to authenticated;
create policy advance_presets_account on public.advance_presets for all to authenticated
  using ((select public.is_role('account','admin'))) with check ((select public.is_role('account','admin')));
