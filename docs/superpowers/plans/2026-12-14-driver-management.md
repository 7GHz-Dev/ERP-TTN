# จัดการ พขร. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** เมนู "ข้อมูลรถ" → "จัดการ พขร.": Fleet Officer ตั้งสถานะ พขร. บริษัทรายวัน (ว่างงาน / ลางาน / ซ่อมรถ) แล้วส่งยืนยันให้ Senior (แพลนเลือกรถบริษัทได้เฉพาะคนพร้อมรับงาน) และอัปเดตสถานะตู้วันนี้พร้อมรูปหน้างาน

**Architecture:** สถานะที่มาจากแพลน (มีงาน / ต่อเที่ยว) คำนวณสดฝั่งหน้าเว็บจากตาราง `jobs` · เก็บเฉพาะสิ่งที่ Officer ตั้ง (`driver_day_status`), การส่งยืนยันต่อวัน (`driver_rosters`) และประวัติสถานะตู้ (`job_status_logs` + bucket `site-photos`) · เขียนผ่านฟังก์ชัน security definer เท่านั้น · หน้าแท็บ 1 เป็นโมดูลใหม่ `pages/driver-schedule.js` ที่ `fleet-data.js` เรียก

**Tech Stack:** HTML + ES modules (ไม่มี build) · Supabase (Postgres RLS / RPC / Realtime / Storage) · vitest (unit + db) · Playwright (e2e บนฐานข้อมูลจริง)

**Spec:** `docs/superpowers/specs/2026-12-14-driver-management-design.md`

## Global Constraints

- ข้อความสถานะตรงตามผู้ใช้: `ว่างงาน` `ลางาน` `ซ่อมรถ` `พร้อมรับงาน` · ตู้: `รับตู้สินค้าแล้ว` `รับตู้เปล่า` `ลงสินค้าเรียบร้อย` `บรรจุสินค้าแล้ว` `คืนตู้เปล่าแล้ว` `คืนตู้หนักแล้ว`
- ชื่อเมนู `จัดการ พขร.` · แท็บ `ตารางงาน พขร. บริษัท` / `ข้อมูล พขร. บริษัท` / `ข้อมูลรถร่วม`
- สิทธิ์เขียนทุกอย่างของเมนูนี้ = `is_role('readiness','admin')` (Fleet Manager ผ่านเอง) · ฝั่งเว็บ `hasRole(role,'readiness','admin')`
- "วันนี้" = เวลาไทย: DB `(now() at time zone 'Asia/Bangkok')::date` · เว็บ `todayBkk()`
- งานในแพลน = `kind = 'TR'` และ `status in ('checked','sent')` และ `driver_id` ไม่ว่าง
- ตารางใหม่ทุกตาราง: RLS · `grant select … to authenticated` · `grant all … to service_role` · revoke จาก anon · เพิ่มใน `supabase_realtime`
- repo เป็น public: ห้ามใส่ชื่อ / เบอร์ / BL / เลขตู้จริงในโค้ดหรือเทสต์ (ข้อมูลทดสอบขึ้นต้น TEST)
- migration มีผลกับ production ทันทีที่ apply

## Review Focus

- Officer ตั้งลาให้คนที่ Senior จัดแล้ว (แข่งกันกด) → ฐานข้อมูลต้องปฏิเสธ ไม่ใช่แค่ซ่อนปุ่ม (Task 1 test `driver_day_set rejects leave for an assigned driver`)
- อัปโหลดรูปสำเร็จแต่บันทึกสถานะไม่ผ่าน หรือส่ง path ปลอม → ต้องไม่มีสถานะที่ไม่มีรูป (Task 1 test `job_status_add requires an uploaded photo under the job folder`)
- เปลี่ยนวันที่ในมุมมองตั้งค่าเป็นวันที่ผ่านมาแล้ว → แสดงอ่านอย่างเดียว ไม่มีปุ่ม (Task 4 e2e ตรวจปุ่มหาย)
- KOLA ยกเลิกแพลน → คนขับกลับเป็นพร้อมรับงานโดยไม่ต้องมีใครกดอะไรเพิ่ม (Task 4 e2e `cancelled plan frees the driver`)
- แพลนวันที่ยังไม่ส่งยืนยัน → Senior ต้องเห็นข้อความรอ ไม่ใช่รายการว่างเปล่าแบบงง ๆ (Task 3 e2e)

---

### Task 1: ฐานข้อมูล — ตาราง สถานะรายวัน / ส่งยืนยัน / สถานะตู้ + รูป + ย้ายสิทธิ์แก้ข้อมูลรถไป Officer

**Files:**
- Create: `supabase/migrations/2026121401_driver_schedule.sql`
- Create: `tests/db/driverSchedule.test.js`
- Modify: `tests/db/helpers.js` (CLEANUP), `tests/db/fleet.test.js`, `tests/db/fleetSync.test.js`, `tests/db/fleetRoles.test.js` (บทบาทที่แก้ข้อมูลรถ planner → readiness)

**Interfaces — Produces:**
- `driver_day_status(driver_id uuid, day date, status text check in ('ลางาน','ซ่อมรถ'), note text, by_name text, at timestamptz default now(), created_by uuid default auth.uid(), primary key (driver_id, day))`
- `driver_rosters(day date primary key, sent_at timestamptz, by_name text, sent_by uuid)`
- `job_status_logs(id uuid pk, job_id uuid → jobs on delete cascade, driver_id uuid → drivers on delete set null, status text check (6 ค่า), photo_path text not null, note text, by_name text, at timestamptz default now(), created_by uuid default auth.uid())`
- RPC `driver_day_set(p_driver uuid, p_day date, p_status text, p_note text) returns void` — `ว่างงาน` ลบแถว · ข้อผิดพลาด: ไม่มีสิทธิ์ (42501) · `ตั้งสถานะได้เฉพาะ พขร. รถบริษัท` · `ตั้งสถานะย้อนหลังไม่ได้` · `คนขับมีงานในแพลนวันนี้แล้ว`
- RPC `driver_roster_send(p_day date) returns driver_rosters` — ข้อผิดพลาด: ไม่มีสิทธิ์ · `ส่งย้อนหลังไม่ได้`
- RPC `job_status_add(p_job uuid, p_status text, p_photo text, p_note text) returns job_status_logs` — ข้อผิดพลาด: ไม่มีสิทธิ์ · `สถานะไม่ถูกต้อง` · `ตู้นี้ไม่อยู่ในงานของ พขร. บริษัทช่วงนี้` (วันรับตู้นอกช่วง วันนี้−3..วันนี้ / ไม่ใช่รถบริษัท / ไม่อยู่ในแพลน) · `ต้องแนบรูปหน้างาน` (ไม่มี object ใน `site-photos` ชื่อ `p_photo` หรือไม่ขึ้นต้น `<p_job>/`)
- bucket `site-photos` (private, `file_size_limit` 5242880, `allowed_mime_types` `{image/jpeg}`) · policy อ่าน: `my_role() is not null` · เพิ่ม: `is_role('readiness','admin')` · ไม่มี update/delete
- นโยบาย `heads_write` `trailers_write` `drivers_write` `partner_payees_write` → `is_role('readiness','admin')` · `partner_payees_select` → `is_role('admin','planner','readiness','account')` · ฟังก์ชัน `fleet_set_head` `fleet_set_trailer` `fleet_sync`: แทน `is_role('planner', 'admin')` ด้วย `is_role('readiness', 'admin')` ในนิยามที่อ่านจาก `pg_get_functiondef` (DO block; raise ถ้าไม่พบข้อความ)

- [ ] **Step 1: เขียนเทสต์ฐานข้อมูลที่ล้มก่อน** `tests/db/driverSchedule.test.js` (วันทดสอบ 2099-08-xx, คนขับ `C01` `C02`, งาน TR ที่ sent ผ่าน `job_create` → `job_check` → `request_invoice` แบบ `tests/e2e/readiness.spec.js`):
  - `officer sets leave and back to free; planner and sale cannot` — readiness ตั้ง `ลางาน` → มีแถว · ตั้ง `ว่างงาน` → ไม่มีแถว · planner / sale ได้ error
  - `driver_day_set rejects past days and partner drivers`
  - `driver_day_set rejects leave for an assigned driver` — planner `plan_save` จัด C02 ให้ตู้วัน D → readiness ตั้งลา C02 วัน D ได้ error `คนขับมีงานในแพลนวันนี้แล้ว`
  - `roster send: officer only, upsert keeps one row per day`
  - `job_status_add requires an uploaded photo under the job folder` — ไม่อัปโหลด → `ต้องแนบรูปหน้างาน` · อัปโหลด `<job>/x.jpg` ด้วย client ของ readiness แล้วเรียก → คืนแถว status/by_name · path ของงานอื่น → error · planner อัปโหลดเข้า bucket ไม่ได้
  - `job_status_add rejects jobs outside today−3..today` — งาน effective_date 2099 → error (ต้องใช้งานวันนี้สำหรับเคสผ่าน: สร้างงาน effective_date = วันนี้ในเทสต์นี้)
  - `fleet data writes moved from planner to officer` — readiness update `drivers.note` ได้ · planner ได้ 0 แถว / error · readiness อ่าน `partner_payees` ได้
- [ ] **Step 2: รัน `npx vitest run tests/db/driverSchedule.test.js`** — คาดว่า FAIL (ไม่มีตาราง / ฟังก์ชัน)
- [ ] **Step 3: เขียน migration** ตาม Interfaces · `by_name` แบบ `plan_set_weight` (`coalesce(nullif(btrim(display_name),''), username)`) · เพิ่ม CLEANUP ใน helpers (ก่อนแถว `delete from public.jobs`): `driver_day_status where created_by = any($1)`, `driver_rosters where sent_by = any($1)`, `job_status_logs where created_by = any($1)`
- [ ] **Step 4: apply `node scripts/db-apply.mjs supabase/migrations/2026121401_driver_schedule.sql`** — คาด `applied …`
- [ ] **Step 5: แก้เทสต์เดิมที่ใช้ planner แก้ข้อมูลรถ แล้วรัน `npm run test:db`** — คาด PASS ทั้งหมด

### Task 2: กติกาสถานะรายวัน (lib)

**Files:**
- Modify: `public/js/lib/freeTrucks.js`, `tests/unit/freeTrucks.test.js`
- Create: `public/js/lib/driverDay.js`, `tests/unit/driverDay.test.js`

**Interfaces — Produces:**
- `busyReason(driverId, day, { pickups, off }) -> 'pickup' | 'off' | null` — `off: [{driver_id, day, status}]` แทน `unavailability` · ตัด `notReady`
- `freeCompanyDrivers(day, { drivers, pickups, off })` (เดิม)
- `readyCompanyDrivers(day, { drivers, pickups, off, rosters: Set<string> }) -> driver[]` — `[]` ถ้า `!rosters.has(day)`
- `driverDay.js`: `DAY_STATUS`, `JOB_STATUS` (array 6 ค่าตามลำดับใน Global Constraints), `isFinal(status) -> boolean` (ขึ้นต้น `คืนตู้`), `dayState(driverId, day, { jobs, pickups, off, rosters }) -> { kind: 'job', jobs } | { kind: 'trip', date } | { kind: 'off', status, note } | { kind: 'free', ready }` — `jobs` = งานในแพลน `{driver_id, effective_date, bl_no, job_no}` ทุกสถานะแพลน · ลำดับตาม spec (job → trip → off → free) · `trip.date` = วันรับตู้ที่ทำให้ไม่ว่าง (D−1 หรือ D+1)
- `fitSize(w, h, max = 1600) -> { w, h }` ใน `public/js/lib/photo.js` + `shrinkPhoto(file, max = 1600, quality = 0.8) -> Promise<Blob>` (createImageBitmap + canvas → `image/jpeg`)

- [ ] **Step 1: เขียน unit test ที่ล้มก่อน** — freeTrucks: เปลี่ยน `unavailability` → `off` ในเทสต์เดิม, ลบเทสต์ notReady, เพิ่ม `readyCompanyDrivers is empty before the roster is sent` และ `after sending, leave and trips are excluded` · driverDay: `job beats leave`, `confirmed pickup yesterday → trip with that date`, `leave only on its own day`, `free is ready only when roster sent`, `isFinal('คืนตู้หนักแล้ว') true / 'รับตู้เปล่า' false` · photo: `fitSize(4000, 3000) → {w:1600,h:1200}`, `fitSize(800, 600) → {w:800,h:600}`, `fitSize(1000, 3000) → {w:533,h:1600}`
- [ ] **Step 2: `npm test`** — คาด FAIL
- [ ] **Step 3: เขียนโค้ดตาม Interfaces**
- [ ] **Step 4: `npm test`** — คาด PASS

### Task 3: หน้าแพลน — รายชื่อรถบริษัท = พร้อมรับงาน · เอาเช็คความพร้อมเดิมออก

**Files:**
- Modify: `public/js/pages/plan.js`, `public/plan.html` (ถ้ามีส่วนของหน้าต่างเช็ค), `tests/e2e/plan.spec.js`, `tests/e2e/fixtures.js`
- Delete: `public/js/pages/readiness.js`, `tests/e2e/readiness.spec.js`

**Interfaces:**
- Consumes: `readyCompanyDrivers` (Task 2) · ตาราง `driver_rosters` `driver_day_status` (Task 1)
- Produces: `sendRoster(day)` ใน `tests/e2e/fixtures.js` (เรียก `driver_roster_send` ด้วย `asRole('readiness')`)

- [ ] **Step 1: แก้ e2e ให้ล้มก่อน** — `plan.spec.js`: ลบเทสต์หน้าต่าง "เช็คพขร." (บรรทัด ~145–170) · `beforeAll` เรียก `sendRoster(DAY)` และ `sendRoster(NEXT)` · เพิ่ม `before the officer sends, the plan has no company drivers and says so`: วัน `2099-06-20` (ไม่ส่ง) มีตู้ 1 ตู้ → ชิปมีคำว่า `รอ Officer` · เปิดช่องคนขับเห็น `รอ Fleet Officer ส่งรายชื่อพร้อมรับงาน` และไม่มีตัวเลือกของ C01 · เพิ่ม `leave set by the officer removes the driver from the list` (`driver_day_set` C03 ลางาน วัน DAY → ไม่มีตัวเลือก C03)
- [ ] **Step 2: `npx playwright test tests/e2e/plan.spec.js`** — คาด FAIL
- [ ] **Step 3: แก้ `plan.js`** — โหลด `driver_rosters` (day..day+2) และ `driver_day_status` (day−1..day+2) แทน `driver_unavailability` / `readiness_rounds` · `freeOn(d) = readyCompanyDrivers(d, …)` · ชิป: ส่งแล้ว `รถว่าง <b>N</b> คัน` · ยังไม่ส่ง `รอ Officer` · ในรายการคนขับ หัวกลุ่ม `รถบริษัทพร้อมรับงาน` · ถ้ายังไม่ส่ง แสดง `<li class="sep">รถบริษัท · รอ Fleet Officer ส่งรายชื่อพร้อมรับงาน</li>` ก่อนกลุ่มรถร่วม · ลบปุ่ม `#to-check`, `openCheck`, `?view=check`, import readiness · Realtime ฟัง `driver_rosters` และ `driver_day_status` แทน `readiness_items`
- [ ] **Step 4: `npx playwright test tests/e2e/plan.spec.js tests/e2e/plan-cancel.spec.js`** — คาด PASS

### Task 4: เมนู จัดการ พขร. — ชื่อ / แท็บ / สิทธิ์ / มุมมองตั้งค่าวันถัดไป + ตาราง 14 วัน

**Files:**
- Create: `public/js/pages/driver-schedule.js`, `tests/e2e/driver-schedule.spec.js`
- Modify: `public/fleet-data.html`, `public/js/pages/fleet-data.js`, `public/js/shell.js` (NAV label `จัดการ พขร.`, `rail: ['จัดการ', 'พขร.']`), `public/js/lib/roles.js` (`homeFor('readiness') = '/fleet-data'` · manager ยัง `/plan`), `tests/unit/roles.test.js`, `tests/e2e/fleet-data.spec.js`, `tests/e2e/desks.spec.js`

**Interfaces:**
- Consumes: `dayState`, `DAY_STATUS` (Task 2) · RPC `driver_day_set`, `driver_roster_send` (Task 1)
- Produces: `mount(root, { user, view, date }) -> { destroy() }` ใน `driver-schedule.js` · view `'next' | 'today'` · URL `?topic=schedule&view=today&date=YYYY-MM-DD` (`fleet-data.js` เป็นเจ้าของ `topic`; โมดูลเป็นเจ้าของ `view`/`date` ด้วย `history.replaceState`)

- [ ] **Step 1: เขียน e2e ที่ล้มก่อน** `driver-schedule.spec.js` (วัน `2099-09-0x`):
  - `officer sets leave and repair, sends, and the plan shows only ready drivers` — readiness เปิด `/fleet-data?date=D` · แท็บแรก selected `ตารางงาน พขร. บริษัท` · แถว C01 กด `ลางาน` (aria-pressed) · C02 `ซ่อมรถ` · กด `ส่งยืนยันให้ Senior Fleet` → ป้าย `ส่งให้ Senior แล้ว` · แถวอื่นขึ้น `พร้อมรับงาน` · planner เปิด `/plan?date=D` ไม่เห็น C01/C02 ในตัวเลือก
  - `assigned driver shows มีงาน for the officer and is locked; next day shows ต่อเที่ยว after confirm` — planner `plan_save` + `plan_confirm` C03 วัน D → หน้า Officer แถว C03 มี `มีงาน` ไม่มีปุ่มสถานะ · วัน D+1 แถว C03 `ต่อเที่ยว`
  - `cancelled plan frees the driver` — ตั้ง `plan_cancel = 'requested'` ด้วย `sql` แล้ว planner `plan_cancel_fleet` → แถว C03 วัน D กลับเป็น `พร้อมรับงาน`
  - `senior sees the schedule read-only` — planner ไม่มีปุ่ม `ลางาน` / ปุ่มส่ง / `+ เพิ่ม พขร.` / `ดึงข้อมูลจากชีต`
  - `past date is read-only` — readiness `?date=2020-01-01` ไม่มีปุ่มสถานะ
  - `fleet-data.spec.js`: แท็บ regex เป็น `/^ตารางงาน พขร\. บริษัท/` `/^ข้อมูล พขร\. บริษัท/` `/^ข้อมูลรถร่วม/` · แก้ / เพิ่ม พขร. และรถร่วมด้วย readiness แทน planner · ลบเทสต์ฟอร์มวันไม่ว่าง · `desks.spec.js` เมนู `จัดการ พขร.`
- [ ] **Step 2: `npx playwright test tests/e2e/driver-schedule.spec.js tests/e2e/fleet-data.spec.js`** — คาด FAIL
- [ ] **Step 3: แก้ `fleet-data`** — h1 / `<title>` `จัดการ พขร.` · `TOPICS` = `schedule` (default) / `drivers` / `partners` · `?topic=unavail` → `schedule` · `canEdit = hasRole(role,'readiness','admin')` · `canSeePay = hasRole(role,'admin','planner','readiness','account')` · `#sync-open` `data-roles="admin,readiness"` · ลบโค้ดวันไม่ว่าง (ฟอร์ม, รายการ, `driver_unavailability`) · ย้าย `renderGrid` ไป `driver-schedule.js`
- [ ] **Step 4: เขียน `driver-schedule.js` มุมมอง `next`** — `.seg` `ตั้งค่าวันถัดไป | สถานะงานวันนี้` · วันที่เริ่มต้น = พรุ่งนี้ · ชิป พรุ่งนี้ / มะรืน + ช่องวันที่ · ตาราง No. / พขร. / ทะเบียน (หัว - หาง) / โทร / สถานะ / หมายเหตุ · ปุ่ม `.kind` 3 ปุ่มกดแล้วเรียก `driver_day_set` ทันที (Officer + วัน ≥ วันนี้ + `dayState` เป็น `off`/`free`) · หมายเหตุแก้ได้เฉพาะ ลา/ซ่อม (บันทึกตอน change) · สรุปจำนวน + ปุ่มส่ง (orange) / ป้ายส่งแล้ว `ส่งให้ Senior แล้ว HH:MM · by_name` · ตาราง 14 วันรถบริษัท (ลา `lv`, ซ่อม `rp`, มีงาน `jb`, ต่อเที่ยว `jb2`, หัวคอลัมน์วันที่ส่งแล้วมีจุดเขียว) กดช่อง = เปลี่ยนวันที่ด้านบน · Realtime: `driver_day_status` `driver_rosters` `jobs` `plan_days` → โหลดใหม่
- [ ] **Step 5: `npm test && npx playwright test tests/e2e/driver-schedule.spec.js tests/e2e/fleet-data.spec.js tests/e2e/desks.spec.js`** — คาด PASS

### Task 5: สถานะงานวันนี้ + รูปหน้างาน

**Files:**
- Modify: `public/js/pages/driver-schedule.js`, `tests/e2e/driver-schedule.spec.js`
- Create: `tests/e2e/assets/site.jpg` (รูปทดสอบเล็ก ๆ สร้างเอง ไม่ใช่รูปจริง)

**Interfaces:**
- Consumes: `JOB_STATUS`, `isFinal`, `shrinkPhoto` (Task 2) · RPC `job_status_add`, bucket `site-photos` (Task 1)

- [ ] **Step 1: เขียน e2e ที่ล้มก่อน** — `officer updates a container with a photo; senior sees it`: งาน TR effective_date = วันนี้ จัด C04 ด้วย `plan_save` (วันนี้ ไม่ต้องยืนยัน) · readiness เปิด `?view=today` → แถวงานนั้น → `อัปเดตสถานะ` → กด `รับตู้สินค้าแล้ว` → ปุ่มบันทึก disabled จนแนบรูป (`setInputFiles`) → บันทึก → แถวขึ้น `รับตู้สินค้าแล้ว` และลิงก์ `รูป` · planner เปิดหน้าเดียวกันเห็นสถานะ ไม่มีปุ่ม `อัปเดตสถานะ` · กด `รูป` แล้ว popup/รูปมี `src` ขึ้นต้น https · `yesterday's job stays until returned`: งานเมื่อวาน (effective_date = วันนี้−1) อยู่ในรายการ → อัปเดต `คืนตู้เปล่าแล้ว` → รีโหลดแล้วหายจากรายการ
- [ ] **Step 2: รัน spec** — คาด FAIL
- [ ] **Step 3: เขียนมุมมอง `today`** — รายการ: งานในแพลนของรถบริษัท effective_date ∈ [วันนี้−3, วันนี้] · ยกเว้นงานก่อนวันนี้ที่สถานะล่าสุด `isFinal` · คอลัมน์ พขร. / ทะเบียน / Job No. + ตู้ / BL · ลูกค้า / วันรับตู้ (วันนี้ / เมื่อวาน / วันที่) / สถานะล่าสุด (ป้าย + เวลา + by_name + ปุ่ม `รูป`) / ปุ่ม `อัปเดตสถานะ` (Officer) และ `ประวัติ N` · หน้าต่าง `<dialog>`: ปุ่มสถานะ 6 ปุ่ม (`.kind` 3 คอลัมน์) · `input[type=file][accept="image/*"]` label `รูปหน้างาน` + ตัวอย่าง · หมายเหตุ · `บันทึก` (orange, disabled จนเลือกสถานะและรูป) · บันทึก = `shrinkPhoto` → upload `site-photos/<job_id>/<crypto.randomUUID()>.jpg` (contentType `image/jpeg`) → `job_status_add` · ประวัติในหน้าต่างเดียวกัน (ใหม่สุดก่อน) · รูปเปิดด้วย signed URL 300 วินาทีในแท็บใหม่ · Realtime `job_status_logs`
- [ ] **Step 4: รัน spec** — คาด PASS

### Task 6: ตั้งค่า / README / ตรวจทั้งหมด

**Files:**
- Modify: `public/js/pages/settings.js` (PAGES `รถ` → `พขร.` · planner `ดู` · readiness `แก้` · เชิงอรรถ ³ `Fleet Officer กรอกน้ำหนักจริงในหน้าแพลน · แก้ได้ทั้งเมนูจัดการ พขร.`), `tests/e2e/settings.spec.js` (ถ้าตรวจข้อความเหล่านี้), `README.md` (ส่วน Fleet: เมนูใหม่ ขั้นตอน และสิทธิ์)

- [ ] **Step 1: แก้ตามรายการไฟล์**
- [ ] **Step 2: `npm test && npm run test:db && npx playwright test`** — คาด PASS ทั้งหมด (เทียบ 1 skipped เดิม)
- [ ] **Step 3: ถ่ายภาพหน้าจอมุมมองทั้งสองด้วย spec ชั่วคราว `tests/e2e/zz-shots.spec.js` แล้วลบทิ้ง** — ตรวจด้วยตา
- [ ] **Step 4: commit / push เมื่อผู้ใช้สั่ง** (สร้าง branch → commit → ff-merge main → push → ตรวจ deploy)
