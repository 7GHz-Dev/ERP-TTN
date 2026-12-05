-- ข้อมูลตั้งต้น: ตัวเลือก + รถบริษัท (ชีต Data - รถบริษัท) + รถร่วม · รันซ้ำได้

insert into public.lookups (kind, code, label, detail, sort) values
  ('service_type', null, 'Import Cons', null, 1),
  ('service_type', null, 'Export Cons', null, 2),
  ('service_type', null, 'Transit ตู้เปิด', null, 3),
  ('service_type', null, 'Transit ตู้บรรจุ', null, 4),
  ('service_type', null, 'Import Reefer', null, 5),
  ('service_type', null, 'Export Reefer', null, 6),
  ('service_type', null, 'Import Open top', null, 7),
  ('service_type', null, 'Export Open top', null, 8),
  ('place', 'LCH', 'ท่าเรือแหลมฉบัง', null, 1),
  ('place', 'BKK', 'ท่าเรือกรุงเทพ', null, 2),
  ('place', 'MSFZ', 'แม่สอดฟรีโซน', null, 3),
  ('customer', null, 'KOLA SHIPPING', 'บริษัท โก่หล้าชิปปิ้ง จำกัด', 1),
  ('description', null, 'Used car', null, 1),
  ('description', null, 'Household goods', null, 2),
  ('description', null, 'Live plants', null, 3),
  ('description', null, 'Empty Container', null, 4),
  ('revenue_type', null, 'ค่าขนส่ง', null, 1),
  ('revenue_type', null, 'ค่าขนส่งเพิ่มเติม', null, 2),
  ('revenue_type', null, 'ค่าบริการ', null, 3),
  ('revenue_type', null, 'สำรองจ่ายแทน - Gate fee', null, 4),
  ('revenue_type', null, 'สำรองจ่ายแทน - รับตู้ (Lift-on)', null, 5),
  ('revenue_type', null, 'สำรองจ่ายแทน - คืนตู้ (Lift-off)', null, 6)
on conflict (kind, label) do update set code = excluded.code, detail = excluded.detail, sort = excluded.sort, active = true;

-- รถบริษัท: code, ชื่อ, โทร, หัวลาก, จังหวัดหัว, หาง, จังหวัดหาง
create temp table seed_company (code text, name text, phone text, head text, head_prov text, trail text, trail_prov text) on commit drop;
insert into seed_company values
  ('C01', 'บุญส่ง เคนดา', '097-974-5790', '70-6588', 'ตาก', '70-6589', 'ตาก'),
  ('C02', 'โสภณ อู่สุวรรณ์', '062-531-1804', '70-6590', 'ตาก', '70-6591', 'ตาก'),
  ('C03', 'พงศ์ธร สิงห์ลอ', '061-234-7464', '70-6592', 'ตาก', '70-6593', 'ตาก'),
  ('C04', 'ธเนษฐ ผันฉิมพลี', '081-124-1044', '70-6594', 'ตาก', '70-6595', 'ตาก'),
  ('C05', 'ทองพูล ผลทวี', '081-517-9478', '70-6596', 'ตาก', '70-6597', 'ตาก'),
  ('C06', 'ยศ อุ่นเรือง', '080-047-9252', '71-3792', 'นนทบุรี', '71-3797', 'นนทบุรี'),
  ('C07', 'อรรถพจน์ คำมะวงศ์', '086-583-8979', '71-3793', 'นนทบุรี', '71-3799', 'นนทบุรี'),
  ('C08', 'สมคิด กิจเจริญ', '080-126-0843', '71-3794', 'นนทบุรี', '71-3798', 'นนทบุรี'),
  ('C09', 'พีรพันธ์ ศรีบุญเรือง', '062-975-5414', '71-3795', 'นนทบุรี', '71-3800', 'นนทบุรี'),
  ('C10', 'ถนอง ไชยยัน', '099-758-8272', '71-3796', 'นนทบุรี', '71-3801', 'นนทบุรี');

insert into public.heads (plate, province) select head, head_prov from seed_company on conflict (plate) do nothing;
insert into public.drivers (code, kind, name, phone, head_id)
  select s.code, 'company', s.name, s.phone, h.id from seed_company s join public.heads h on h.plate = s.head
  on conflict (code) do nothing;
insert into public.trailers (plate, province, head_id)
  select s.trail, s.trail_prov, h.id from seed_company s join public.heads h on h.plate = s.head
  on conflict (plate) do nothing;

-- รถร่วม (P14 = คุณกำพล แสงทิม ไม่นับเป็นรถบริษัท)
insert into public.drivers (code, kind, name, phone, plate_text) values
  ('P01', 'partner', 'ชาญชัย ไชยศรี', '063-187-9877', '70-6861 กำแพงเพชร - 70-5419'),
  ('P02', 'partner', 'อภิวัฒน์ นาทุ่ง', '081-057-9571', '72-4027 สมุทรปราการ - 74-3917 ชลบุรี'),
  ('P03', 'partner', 'บุญฤทธิ์ ศรีบุญเรือง', '093-143-8926', '71-1270 ฉะเชิงเทรา - 71-1271'),
  ('P04', 'partner', 'วิชาญ มากหลาย', '065-359-0689', '72-4185 สมุทรปราการ - 72-3212'),
  ('P05', 'partner', 'สมบัติ ผดากาล', '081-183-1458', '72-4185 สมุทรปราการ - 72-3212'),
  ('P06', 'partner', 'ปรีชา หอมหวล', '092-767-1161', '74-3916 ชลบุรี - 74-8860'),
  ('P07', 'partner', 'ญาณวิทย์ สร้อยเสนา', null, '74-0710 สมุทรปราการ - 69-9115 กรุงเทพฯ'),
  ('P08', 'partner', 'สมยศ อ่อนคำ', '083-047-1147', '69-1302 กรุงเทพฯ - 69-1794'),
  ('P09', 'partner', 'สมเกียรติ วริทธิ์นันท์ญาดา', '085-821-1826', '71-2689 ฉะเชิงเทรา - 71-2690'),
  ('P10', 'partner', 'เสมอ เชื้อรอด', '063-680-9412', '65-9385 กรุงเทพฯ - 67-0819'),
  ('P11', 'partner', 'บุญเลิศ ปานหลุมเข้า', '087-844-5577', '72-8763 นครปฐม - 72-9390'),
  ('P12', 'partner', 'ชัยวัฒน์ สารจิตตาภาพ', '089-545-1168', '72-1283 นครปฐม - 74-9103'),
  ('P13', 'partner', 'ธงชัย อุ่มมี', '098-260-6167', '76-4353 กรุงเทพฯ - 68-5875'),
  ('P14', 'partner', 'กำพล แสงทิม', '063-606-7797', '73-3947 สมุทรปราการ - 73-3948')
on conflict (code) do nothing;
