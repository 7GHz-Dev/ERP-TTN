-- แก้การสะกดชื่อสถานที่ SiamCSP: SIAM COMERCIAL → SIAM COMMERCIAL (ข้อความคัดลอก Transport plan)
update public.lookups set label = 'SIAM COMMERCIAL'
 where kind = 'place' and code = 'SiamCSP' and label = 'SIAM COMERCIAL';
