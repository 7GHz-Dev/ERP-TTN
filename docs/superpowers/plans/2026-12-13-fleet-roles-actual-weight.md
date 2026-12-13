# Fleet roles + actual weight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transport plan มี 3 ตำแหน่ง (Senior Fleet / Fleet Officer / Fleet Manager) และช่องน้ำหนักจริงที่ Officer กรอกพร้อมกับที่ Senior จัดแพลน

**Architecture:** DB: `is_role` ให้ `manager` ผ่านการตรวจ `planner`/`readiness` · ตารางใหม่ `job_weights` (1 แถวต่องาน) เขียนผ่าน RPC `plan_set_weight` เท่านั้น และอยู่ใน realtime · JS: `lib/roles.js` กฎเดียวกันฝั่งหน้าเว็บ · `plan.js` ช่องน้ำหนักบันทึกทีละช่อง อัปเดตช่องเดียวเมื่อมีคนอื่นกรอก

**Tech Stack:** static HTML + ES modules + supabase-js · Postgres/Supabase (RLS, security definer, `search_path = ''`) · vitest (unit, DB) · Playwright

**Spec:** `docs/superpowers/specs/2026-12-13-fleet-roles-actual-weight-design.md`

## Global Constraints

- ชื่อที่แสดง: `planner` = `Senior Fleet` · `readiness` = `Fleet Officer` · `manager` = `Fleet Manager`
- น้ำหนัก: > 0 และ ≤ 99,999 · ข้อความผิด: `น้ำหนักจริงต้องมากกว่า 0 และไม่เกิน 99,999 กก.` · ไม่อยู่ในแพลน: `ตู้นี้ไม่อยู่ใน Transport plan` · ไม่มีสิทธิ์: `ไม่มีสิทธิ์กรอกน้ำหนักจริง` (errcode 42501)
- "อยู่ในแพลน" = `jobs.kind = 'TR'` และ `status in ('checked', 'sent')`
- เทสต์รันบนฐานข้อมูลจริง: ข้อมูล TEST / `t_*` · วันที่ 2099 · รัน `node scripts/reset-test-data.mjs --yes` หลังเทสต์
- ไฟล์เป็น CRLF · migration ใหม่ `supabase/migrations/2026121302_fleet_roles_weight.sql` รันด้วย `node scripts/db-apply.mjs <file>`
- session อื่นทำงานในโฟลเดอร์เดียวกัน: `git status` ก่อน commit และ add เฉพาะไฟล์ของงานนี้

## Review Focus

1. Officer พิมพ์ `12,345.5` (มีจุลภาค) → บันทึก 12345.5 ไม่ใช่ error — Task 2 `parseKg`
2. Officer กำลังพิมพ์ในช่องน้ำหนักตอน Senior บันทึกแพลน → ตัวเลขที่พิมพ์ไม่หาย บันทึกได้เมื่อกด Enter — Task 3 e2e
3. Senior เลือกคนขับค้าง (ยังไม่บันทึก) ตอน Officer บันทึกน้ำหนัก → การเลือกยังอยู่ ไม่มีแถบเตือน และเห็นน้ำหนักใหม่ — Task 3 e2e
4. พิมพ์ค่าผิด (`abc`, `0`, `-5`, `100000`) → ข้อความเตือน และช่องกลับเป็นค่าที่บันทึกไว้ล่าสุด — Task 2 unit (`parseKg`) + Task 1 DB (ขอบเขตฝั่งฐานข้อมูล)
5. ตู้ที่ออกจากแพลนแล้ว (ยกเลิก / ยังไม่ตรวจ) → RPC ปฏิเสธ — Task 1 DB

---

### Task 1: DB — Fleet Manager hierarchy + `job_weights` + `plan_set_weight`

**Files:**
- Create: `supabase/migrations/2026121302_fleet_roles_weight.sql`
- Create: `tests/db/fleetRoles.test.js`
- Modify: `tests/db/fleetSync.test.js` (manager now sees partner payees)

**Interfaces:**
- Produces: table `public.job_weights(job_id uuid pk references jobs on delete cascade, kg numeric not null, by_name text, at timestamptz not null default now())` · select for `authenticated` (all rows) · no direct insert/update/delete · in publication `supabase_realtime`
- Produces: `public.plan_set_weight(p_job uuid, p_kg numeric) returns jsonb` → `{"job_id", "kg", "by_name", "at"}` (kg null = cleared, row deleted)
- Produces: `is_role(variadic roles text[])` true for `manager` when `roles && array['planner','readiness']` (keeps the `sale_kola`→`sale` rule)

- [ ] **Step 1: Write failing DB tests** in `tests/db/fleetRoles.test.js` (setup like `tests/db/plan.test.js`: 2 TR jobs → `job_check` → `request_invoice`, plus 1 job left at `wait_info`):
  - `manager can do Senior work: plan_save works` → `asRole('manager').rpc('plan_save', …)` no error
  - `readiness saves actual weight; who and when are kept` → `plan_set_weight(job0, 12345.5)` → row kg 12345.5, `by_name` not null
  - `manager and admin can set weight; planner and sale cannot` → planner/sale error message `ไม่มีสิทธิ์กรอกน้ำหนักจริง`
  - `weight must be > 0 and ≤ 99,999` → 0, -5, 100000 → `น้ำหนักจริงต้องมากกว่า 0 และไม่เกิน 99,999 กก.`; 99999 ok
  - `null clears the weight` → row gone, returns kg null
  - `a job not in the plan is refused` → the wait_info job → `ตู้นี้ไม่อยู่ใน Transport plan`
  - `job_weights cannot be written directly` → readiness `from('job_weights').insert(...)` errors
  - fleetSync: drop `'manager'` from the "sees nothing" list; add `manager` sees the payee row
- [ ] **Step 2: Run** `npx vitest run tests/db/fleetRoles.test.js tests/db/fleetSync.test.js --no-file-parallelism` → Expected: FAIL (function `plan_set_weight` not found; manager plan_save refused)
- [ ] **Step 3: Write the migration** (security definer, `search_path = ''`, `revoke all … from public, anon` + `grant execute … to authenticated`; `by_name` = `coalesce(display_name, username)` of `auth.uid()`; upsert on `job_id`)
- [ ] **Step 4: Apply** `node scripts/db-apply.mjs supabase/migrations/2026121302_fleet_roles_weight.sql` → `applied …`
- [ ] **Step 5: Run** the Step 2 command → PASS; then `npm run test:db` → all pass
- [ ] **Step 6: Commit** migration + both test files

### Task 2: JS role rules, labels, parse helper, settings

**Files:**
- Create: `public/js/lib/roles.js`, `public/js/lib/weight.js`, `tests/unit/roles.test.js`, `tests/unit/weight.test.js`
- Modify: `public/js/shell.js` (import + re-export `ROLE_LABEL`, `ALL_ROLES`, `homeFor` from `lib/roles.js`), `public/js/pages/readiness.js`, `public/js/pages/fleet-data.js`, `public/js/pages/settings.js`, `tests/e2e/settings.spec.js`

**Interfaces:**
- Produces: `hasRole(role: string, ...roles: string[]) → boolean` (same rule as `is_role`) · `homeFor(role) → '/plan'` for planner, readiness, manager · `ROLE_LABEL` with the new names
- Produces: `parseKg(text: string) → { ok: true, kg: number|null } | { ok: false, error: string }` — `''` → kg null; strips `,` and spaces; error text = the Global Constraints message

- [ ] **Step 1: Unit tests** — `hasRole('manager','planner','admin')` true · `hasRole('manager','readiness')` true · `hasRole('manager','sale')` false · `hasRole('sale_kola','sale')` true · `hasRole('readiness','planner','admin')` false · `homeFor('manager') === '/plan'` · `ROLE_LABEL.readiness === 'Fleet Officer'`, `ROLE_LABEL.manager === 'Fleet Manager'` · `parseKg('12,345.5')` → 12345.5 · `parseKg(' ')` → null · `parseKg('abc'|'0'|'-5'|'100000')` → error · `parseKg('99999')` ok
- [ ] **Step 2: Run** `npx vitest run tests/unit/roles.test.js tests/unit/weight.test.js` → FAIL (modules missing)
- [ ] **Step 3: Implement** the two libs; shell.js re-exports; readiness.js `isSenior = hasRole(role,'planner','admin')`, `isFleet = hasRole(role,'readiness','admin')`; fleet-data.js three checks via `hasRole`; settings `PERMS.manager = ['ดู','ดู','แก้⁴','แก้','ดู','—']`, `PERMS.readiness = ['ดู','ดู','น้ำหนัก³','แก้³','ดู','—']`, note ³ `Fleet Officer กรอกน้ำหนักจริง ตอบผลเช็คความพร้อม พขร. และแก้ได้เฉพาะวันไม่ว่าง`, note ⁴ `Fleet Manager ทำได้ทุกอย่างของ Senior Fleet และ Fleet Officer`; settings.spec expects the new rows
- [ ] **Step 4: Run** `npm test` and `npx playwright test tests/e2e/settings.spec.js tests/e2e/fleet-data.spec.js` → PASS
- [ ] **Step 5: Commit**

### Task 3: Plan page — weight column by role, instant save, live updates

**Files:**
- Modify: `public/js/pages/plan.js`, `public/plan.html` (style `.wt` input: width 96px, right-aligned)
- Test: `tests/e2e/plan.spec.js` (new tests at the end; reuse its `jobs`, `DAY`, `tag`)

**Interfaces:**
- Consumes: Task 1 `job_weights`, `plan_set_weight` · Task 2 `hasRole`, `parseKg`
- Produces (DOM): officer/manager/admin cell `<input class="in wt" data-weight="<job id>" inputmode="decimal" aria-label="น้ำหนักจริง <job_no>">`; others a text cell `data-weight-text` showing `fmtNum(kg)`; both carry `title="กรอกโดย <by_name> · <เวลา>"` when set · toast `บันทึกน้ำหนักจริงแล้ว · <container_no>`

- [ ] **Step 1: E2E tests** (use `ensureUser('manager')` etc. via `loginAs`):
  - `Senior sees actual weight but cannot type it; Fleet Officer types it and cannot change drivers` — officer: combobox disabled, fill `12,345.5` + Enter → toast, DB `job_weights.kg = 12345.5`, focus moves to the next row's weight input; planner page shows `12,345.5` text, no `[data-weight]` input
  - `Officer's weight shows up live on Senior's screen without losing an unsaved driver choice` — two contexts; planner picks a driver (not saved); officer saves weight → planner cell shows it, combobox value kept, `#notice` empty
  - `a plan saved by Senior does not wipe what Officer is typing` — officer types `777` without leaving; `asRole('planner').rpc('plan_save', …)`; after 1.5 s input still `777`; Enter → saved 777
  - `a bad weight is refused and the box goes back to the saved value` — `0` → error toast, input back to previous value
  - `Fleet Manager lands on the plan and can both pick drivers and type weight`
- [ ] **Step 2: Run** `npx playwright test tests/e2e/plan.spec.js` → new tests FAIL
- [ ] **Step 3: Implement** in plan.js: `canEdit = hasRole(user.role,'planner','admin')`, `canWeigh = hasRole(user.role,'readiness','admin')`; jobs query embeds `job_weights(kg, by_name, at)`; save on `change` via `rpc('plan_set_weight')`, on error toast + restore; Enter on a weight input focuses the next `[data-weight]` (or blurs on the last); realtime channel adds `job_weights` → patch that one cell + the local job (never reload, never banner); `onChange` for other tables defers `load()` while a `[data-weight]` input has focus and runs it on that input's `focusout`
- [ ] **Step 4: Run** `npx playwright test tests/e2e/plan.spec.js` → PASS
- [ ] **Step 5: Commit**

### Task 4: Docs + whole suite

**Files:** Modify `README.md` (role table + Transport plan row: น้ำหนักจริง)

- [ ] **Step 1:** README: role names/duties per spec table; plan row mentions น้ำหนักจริง (Officer กรอก, บันทึกทันที)
- [ ] **Step 2: Run** `npm test`, `npm run test:db`, `npx playwright test` → all pass; `node scripts/reset-test-data.mjs --yes` → `งานทดสอบ 0`
- [ ] **Step 3: Commit** README + spec + plan
