-- ต้นทางปล่อยตู้ "2853 (SiamCSP)" จาก KOLA → ข้อความคัดลอก Transport plan ใช้ชื่อ SIAM COMERCIAL (ตั้งค่า → สถานที่ แก้ชื่อได้)
insert into public.lookups (kind, code, label, sort)
values ('place', 'SiamCSP', 'SIAM COMERCIAL', 6)
on conflict (kind, label) do nothing;
