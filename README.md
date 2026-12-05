# TTN Fleet v2

ระบบงาน Sale → บัญชี → Fleet ของ TTN: เปิดงานลากตู้/งานบริการ ทำร่างใบแจ้งหนี้ตามรูปแบบรายได้ ขอรวมใบแจ้งหนี้ส่งบัญชีและ Fleet พร้อมกัน
บัญชีส่ง Excel ให้สำนักงานบัญชีแล้วใส่เลขใบแจ้งหนี้ + PDF กลับมา และ Fleet จัดคนขับตามวันรับตู้ (รถบริษัทก่อน แล้วจึงรถร่วม)

- หน้าเว็บเป็น HTML + JavaScript (ES modules) ในโฟลเดอร์ [`public/`](public/) ไม่มีขั้นตอน build
- **Supabase** (Postgres + Auth + Realtime + Storage) ทุกขั้นตอนสำคัญเป็นฟังก์ชันในฐานข้อมูล สิทธิ์คุมด้วย RLS ตามบทบาท
- **Vercel** ให้บริการไฟล์ใน `public/` และฟังก์ชันเดียว [`api/users.js`](api/users.js) (จัดการผู้ใช้ ใช้ secret key ฝั่งเซิร์ฟเวอร์)
- Production: https://erp-ttn.vercel.app/ (deploy อัตโนมัติจาก branch `main`)

## หน้าจอและบทบาท

ทุกบทบาทเปิดดูได้ทุกหน้า (ยกเว้น ตั้งค่า ที่เป็นของ admin) แต่ปุ่มที่แก้ข้อมูลแสดงเฉพาะบทบาทที่มีสิทธิ์ ฐานข้อมูลตรวจสิทธิ์ซ้ำทุกครั้ง

| หน้า | ทำอะไร | ใครแก้ได้ |
|---|---|---|
| สร้างรูปแบบรายได้ `/revenue` | ราคาตามเงื่อนไข ลูกค้า + ต้นทาง + ปลายทาง + Service Type + Description, รายการรายได้ (VAT/WHT), Credit Term, แนบใบเสนอราคา PDF · ใช้งานได้ 1 รูปแบบต่อเงื่อนไข | sale, admin |
| 0 · Sale แท็บ 1 ใส่ข้อมูลงาน | เปิดงาน TR (ลากตู้ 1 ตู้ = 1 Job) / SV (งานบริการ), วางเลขตู้หลายตู้, งานที่ KOLA ส่งมา (ป้าย KOLA) | sale, admin |
| แท็บ 2 สร้าง Draft ใบแจ้งหนี้ | ดึงราคาจากรูปแบบรายได้ แก้รายการได้ แสดง ก่อน VAT · VAT · รวม VAT · WHT · สุทธิ → "ตรวจแล้ว" | sale, admin |
| แท็บ 3 รวมชุดส่งบัญชี | เลือก Job ที่ตรวจแล้ว (และ/หรือใบแจ้งหนี้ที่ยืนยันแล้วเพื่อรวมใหม่) → ขอรวมเป็น 1 ใบ ส่งบัญชี + Fleet พร้อมกัน | sale, admin |
| แท็บ 4 ชุดส่งบัญชี · ใบแจ้งหนี้ | บัญชี: ตรวจผ่าน / ส่งคืน Sale → Export Excel ส่งสำนักงานบัญชี → ใส่เลขใบแจ้งหนี้ + PDF ข้างลิงก์ Excel → ยืนยัน · Sale: ส่งลูกค้า · บัญชี: รับเงินแล้ว | account / sale ตามขั้น |
| แท็บ 5 ค้นหา | ค้นด้วย BL, เลขตู้, Job No., เลขใบแจ้งหนี้ → กลุ่มต่อ BL พร้อมยอดสุทธิและยอดยังไม่ได้รับเงิน (ใบที่ถูกรวมแสดงจางและไม่นับซ้ำ) | ดูอย่างเดียว |
| 1 · Transport plan `/plan` | งาน TR ที่ส่งแล้วของวันรับตู้ จัดกลุ่มตาม BL, ชิป "รถว่าง N คัน" 3 วัน, เลือกคนขับ (รถบริษัทที่ว่างก่อน แล้วรถร่วม), บันทึกร่าง / ยืนยันส่งงาน / แก้ไข | planner, admin |
| เช็คความพร้อม `/plan?view=check` | ไลอ้อน (planner) ติ๊กคนว่างส่งเช็ค → สตางค์ (readiness) ตอบ พร้อม/ไม่พร้อม + หมายเหตุ + ว่างตั้งแต่ · ผลขึ้นหน้าแพลนทันที | planner / readiness |
| ข้อมูลรถบริษัท `/fleet-data` | พขร. หัวลาก หางกึ่งพ่วง (ผูก/สลับกัน), รถร่วม, วันไม่ว่าง (ลา / ซ่อมรถ / อื่นๆ) | planner, admin (วันไม่ว่าง: readiness ด้วย) |
| ตั้งค่า `/settings` | ผู้ใช้ (สร้าง / เปลี่ยนบทบาท / รีเซ็ตรหัส / ปิดใช้งาน) และรายการตั้งต้น (ลูกค้า, สถานที่, Service Type ฯลฯ) | admin |

บทบาท: `admin` · `sale` · `account` · `manager` (ดูอย่างเดียว) · `planner` (Senior Fleet) · `readiness` (Fleet office)

**รถว่างวัน D** = รถบริษัทที่เป็นพนักงานและเปิดใช้งาน ที่ไม่มีงานรับตู้ในแพลนที่ยืนยันแล้ววัน D−1, D, D+1 (งานหนึ่งเที่ยวใช้รถ 2 วัน) ไม่มีวันไม่ว่างครอบ D และไม่ถูกตอบ "ไม่พร้อม" ในรอบเช็คล่าสุดของวัน D — สูตรอยู่ที่ [`public/js/lib/freeTrucks.js`](public/js/lib/freeTrucks.js)

## ติดตั้ง

### ค่าที่ต้องมี (`.env.local` ที่ราก repo — ห้าม commit)

| ชื่อ | ใช้ที่ |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | ทุกที่ |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | หน้าเว็บ (ค่าสาธารณะ ขึ้นต้น `sb_publishable_`) |
| `SUPABASE_SECRET_KEY` | `api/users.js` และสคริปต์ฝั่งเครื่องเท่านั้น — ห้ามอยู่ใน `public/` |
| `SUPABASE_DB_URL` | สคริปต์ฐานข้อมูลและการทดสอบ |

บน Vercel ตั้ง `NEXT_PUBLIC_SUPABASE_URL` และ `SUPABASE_SECRET_KEY` ใน Environment Variables (ใช้โดย `api/users.js`)

### ขั้นตอน

```sh
npm install
node scripts/write-config.mjs        # เขียน public/js/config.js (URL + publishable key) แล้ว commit ไฟล์นี้
npm run db:apply -- supabase/migrations/*.sql supabase/seed.sql   # รันตามลำดับที่ให้ (ชื่อไฟล์เรียงตามลำดับอยู่แล้ว)
npm run create-user -- --username admin --role admin --name "ผู้ดูแลระบบ"   # ถามรหัสผ่านแบบซ่อน
```

ลำดับ migration: `core` → `jobs` → `kola` → `fleet` → `revenue` → `invoices` → `plan` → `storage` → `fleet_bind` (แต่ละไฟล์รันใน transaction)
ใน Supabase: **Authentication → ปิด "Allow new users to sign up"** ผู้ใช้อื่นสร้างจากหน้า ตั้งค่า (ล็อกอินด้วยชื่อผู้ใช้ ระบบแปลงเป็น `<username>@users.ttn.internal`)

ข้อมูลตั้งต้นใน [`supabase/seed.sql`](supabase/seed.sql): Service Type 8 แบบ, ลูกค้า/สถานที่ (MSFZ = แม่สอดฟรีโซน), รถบริษัท C01–C10, รถร่วม P01–P14 · รันซ้ำได้ (upsert)

## รับงานจาก KOLA

ERP KOLA เรียก RPC `kola_receive_plan(p_key text, p_rows jsonb)` ด้วย publishable key + คีย์ลับของการเชื่อม (เก็บเป็น sha256 ใน `integration_keys` ชื่อ `KOLA`) สัญญาเดิมไม่เปลี่ยน:

- 1 แถว = 1 ตู้ · ต้องมี `source_ref`, `container_no`, `plan_date` · สูงสุด 500 แถวต่อครั้ง
- คืนค่า `{inserted, updated, locked}` · คีย์ผิดได้ error code `28000`
- ส่งซ้ำ: อัปเดตข้อมูลประกอบ แต่ไม่ทับช่องที่ Sale แก้เอง · เปลี่ยนวันได้เฉพาะ Job ที่ยังไม่อยู่ในแพลนที่ยืนยันแล้ว (นับเป็น `locked`)
- ลูกค้า/ปลายทางที่ไม่ตรงกับรายการในตั้งค่า เก็บข้อความเดิมไว้ให้ Sale เลือก

## ไฟล์และการสำรองข้อมูล

- Storage (private ทั้งหมด): `quotes` (ใบเสนอราคา), `invoices` (PDF ใบแจ้งหนี้), `exports` (Excel ส่งสำนักงานบัญชี) เปิดผ่าน signed URL
- ข้อมูลระบบเดิมก่อนล้าง: `file/backup-2026-12-05/` (JSON + CSV ต่อตาราง) · โฟลเดอร์ `file/` ไม่อยู่ใน git เพราะมีข้อมูลบัญชีธนาคาร/คนขับ

## ทดสอบ

```sh
npm test                 # unit (Vitest) — สูตรเงิน, รถว่าง, จับคู่รูปแบบรายได้, วันที่, Excel ฯลฯ
npm run test:db          # ฟังก์ชันและสิทธิ์ในฐานข้อมูลจริง (ทีละไฟล์)
npx playwright install chromium   # ครั้งแรก
npm run e2e              # หน้าเว็บจริงผ่าน dev server พอร์ต 4173
npm run reset-test-data -- --yes  # ลบข้อมูลทดสอบที่ค้าง (ถ้าการทดสอบถูกหยุดกลางคัน)
```

การทดสอบรันบนฐานข้อมูลจริง จึงใช้เฉพาะข้อมูลทดสอบ: ผู้ใช้ `t_<role>` ที่สร้างใหม่ทุกรอบ, ข้อความ `TEST …`, วันที่ปี 2099, เลขใบแจ้งหนี้ `TEST-BL…` และ KOLA `source_ref` ขึ้นต้น `TEST-` แล้วลบทิ้งเมื่อจบ (`cleanup()` ใน [`tests/db/helpers.js`](tests/db/helpers.js)) ข้อมูลรถจริงที่การทดสอบแก้จะถูกคืนค่าเดิม
`reset-test-data` รีเซ็ตตัวนับเลขงาน/เลขเอกสารเฉพาะเมื่อยังไม่มีข้อมูลจริงเลย (เลขไม่ถูกใช้ซ้ำ)
