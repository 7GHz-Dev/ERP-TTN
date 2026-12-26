# งานทั้งหมด + ตั้งเบิกรอบ 2 ขึ้นไป — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A page that lists every confirmed container in one continuous table and lets Senior / Manager add ตั้งเบิก rounds 2+ to partner containers.

**Architecture:** One table `job_extra_rounds` written only through two security-definer RPCs, and one read RPC `all_jobs` that filters, totals and pages in the database. The page is one ES module that reuses the plan's account picker and copy text.

**Tech Stack:** Supabase Postgres, static HTML + ES modules, Vitest, Playwright.

**Spec:** docs/superpowers/specs/2026-12-26-confirmed-jobs-extra-rounds-design.md

## Global Constraints

- Extra rounds: partner trucks only. Writers: planner, manager (through `is_role('planner')`), admin. Readers: also readiness and account. Sale has no access.
- WHT 0 / 1 / 3 %. Amount above 0 and at most 9,999,999, two decimals. รายการ is required, at most 200 characters.
- Tests use 2099 dates and TEST data. Never touch real rows. No deploy.

## Review Focus

- Double submit or two people adding at once: numbers stay unique (row lock, unique key).
- Driver changed after a round: the round keeps its driver, plate and account.
- Day reopened, or job cancelled: a container with an active round stays with a badge, and its round 1 is not counted.
- Search text with `%` or `_` is matched literally.
- Rows changing while scrolling: no container appears twice.

### Task 1: Database

**Files:** Create `supabase/migrations/2026122601_job_extra_rounds.sql`; Test `tests/db/extraRounds.test.js`

**Interfaces — Produces:**
- `job_round_save(p_job uuid, p_round uuid, p jsonb) returns jsonb` · `p = { item, amount, wht_rate, account: { tax_name, account_name, bank, account_no } }` · `p_round` null = add
- `job_round_cancel(p_round uuid) returns jsonb`
- `all_jobs(p jsonb) returns jsonb` · `p = { month: 'YYYY-MM', q, kind: 'partner'|'company', extra: bool, limit, offset }` → `{ count, first_total, extra_total, rows }`
- row = `{ id, job_no, date, state: 'confirmed'|'reopened'|'cancelled', bl_no, container_no, customer, service, destination, driver, box_status, first: { amount, rate, net, account }, rounds: [{ id, no, item, amount, rate, net, driver_name, plate_text, account, requested_on, by_name, at, cancelled_at, cancelled_by }] }`

- [ ] Write the DB tests, run them, see them fail on the missing functions
- [ ] Write the migration, apply it, run the tests green, commit

### Task 2: Copy text and page access

**Files:** Modify `public/js/lib/planText.js`, `public/js/lib/roles.js`, `public/js/shell.js`, `public/js/plan-account-picker.js`; Test `tests/unit/planText.test.js`, `tests/unit/roles.test.js`

**Interfaces — Produces:**
- `extraDisburseText({ no, requested_on, bl, container_no, date, driver, item, payee, net })`
- `PAGE_ROLES['all-jobs']`; menu entry after plan
- `openAccountPicker(anchor, { …, host = document.body })`, so it works inside a modal dialog

- [ ] Tests fail, implement, tests pass, commit

### Task 3: The page

**Files:** Create `public/all-jobs.html`, `public/js/pages/all-jobs.js`; Test `tests/e2e/all-jobs.spec.js`

- [ ] E2e: list with two days, add round 2, copy, edit, cancel, filter, read-only for Officer, no access for Sale — see them fail
- [ ] Implement, see them pass, look at screenshots, commit

### Task 4: Wrap-up

- [ ] README row, full unit / DB / e2e runs, `node scripts/reset-test-data.mjs --yes`, self-review, commit
