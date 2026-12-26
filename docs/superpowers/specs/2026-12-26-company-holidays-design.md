# ตั้งค่าวันหยุดที่ จัดการ พขร.

Requested by the user on 26 Dec 2026 ("สามารถตั้งค่าวันหยุดที่ส่วน จัดการ พขร. ได้").

## Why

Sunday is the only holiday, and it is fixed in the code. Public holidays such as New Year behave like working days: the grid asks for confirmation, and confirming a plan sets drivers to ว่างงาน on a day nobody works.

## Behaviour

- A button **ตั้งค่าวันหยุด** on the ตารางสถานะ view opens a window with the list of coming holidays and a form: from, to, name.
- A day set as a holiday behaves exactly as Sunday does today:
  - the grid shows วันหยุด (the name on hover), and its status cannot be set or confirmed;
  - confirming a plan skips it when it looks for the next working day (`plan_free_next`), and Transport plan opens on the next working day after it;
  - company trucks are not offered for it, and the plan chip says วันหยุด. Partner trucks can still be used.
- A Sunday can be opened as a working day, one date at a time.
- Containers and drivers already in the plan of that day stay. The page asks for confirmation and says how many containers there are.
- If the day's driver list was already confirmed, setting a holiday withdraws that confirmation, so the plan does not offer drivers on a holiday.
- Past days cannot be changed. At most 31 days per entry.

## Who

Senior Fleet, Fleet Officer, Fleet Manager and admin, the same people who edit the schedule. Others see the list only.

## Approaches

1. **Chosen: a `company_holidays` table** (one row per day that differs from the default), read by the pages and by `plan_free_next` through `is_holiday(date)`.
2. Set วันหยุด per driver with the existing day status. Rejected: about ten entries for every holiday, and the next-working-day rule would not know about it.
3. A fixed list of public holidays in the code. Rejected: the company's own days differ and change every year.

## Not included

Importing the official holiday calendar, half days, and holidays for one driver (ลางาน covers that).

## Tasks

1. DB tests, then `supabase/migrations/2026122602_company_holidays.sql`: `company_holidays`, `is_holiday`, `holiday_save(p_from, p_to, p_name, p_off)`, `holiday_remove(p_from, p_to)`, `plan_free_next`.
2. Unit tests, then `lib/dates.js`: `isHoliday(iso, holidays)`, `nextWorkDay(iso, holidays)`, `holidayRanges(rows)`.
3. Browser test, then `js/holidays.js` (load + window), `driver-schedule.js`, `plan.js`.
4. README, full test run, clear test data.
