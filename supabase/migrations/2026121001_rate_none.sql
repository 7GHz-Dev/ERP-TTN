-- VAT / WHT เลือก "ไม่มี" ได้ทั้งระบบ (ผู้ใช้กำหนด 10 ธ.ค. 69)
--   ไม่มี = null · คิดภาษีเป็น 0 เหมือน 0% แต่แสดงว่า "ไม่มี" (ร่างใบแจ้งหนี้แยกบรรทัดจาก 0%)
--   ค่าที่เป็นตัวเลขยังต้องอยู่ในชุดเดิม (VAT 0 / 7 · WHT 0 / 1 / 3 / 5) — check ยอมให้ null ผ่านเอง
alter table public.job_lines alter column vat_rate drop not null, alter column wht_rate drop not null;
alter table public.revenue_profile_lines alter column vat_rate drop not null, alter column wht_rate drop not null;
