# งานทั้งหมด: all confirmed containers in one table, with extra ตั้งเบิก rounds

Requested by the user on 26 Dec 2026.

## Why

Transport plan shows one pick-up date at a time, so nobody can look across all confirmed work.
Some partner containers also need money requested again after the plan (round 2, 3, …), and the system stores only one amount per container.

## Decisions by the user

- A new page after Transport plan collects every job whose plan is confirmed (ยืนยันส่งงาน), as one long table that keeps running down.
- Round 2 and later are entered on this page, per container, only for the containers that need it.
- Extra rounds are for **รถร่วม only** (26 Dec 2026). Company trucks keep using "โอนเพิ่ม" in the clearance page.

## The page

- Menu name **งานทั้งหมด**, address `/all-jobs`, placed right after Transport plan.
- Open to Senior Fleet, Fleet Manager, Fleet Officer, account and admin. Sale does not see it, because it shows costs.
- Newest pick-up date first. The table starts with the latest containers and loads older ones while scrolling.
- Columns: วันรับตู้, BL, เลขตู้, ลูกค้า, Service Type, ปลายทาง, คนขับ / ทะเบียน, สถานะตู้, รอบ 1, เบิกเพิ่ม, รวม. Amounts are ยอดโอน (after WHT).
- Filters: month (default ทั้งหมด), search on BL / container / driver / customer, รถร่วม / รถบริษัท, and "เฉพาะที่เบิกเพิ่ม".
- The top line shows the number of containers, the round 1 total and the extra total for the whole filter, not only the rows loaded so far.
- Round 1 is read from the plan and is not editable here. For company trucks it is the planned เงินทดรองจ่าย.

## Extra rounds

- "+ เบิกเพิ่ม" appears on partner containers for Senior Fleet, Fleet Manager and admin. Others can only read.
- A round has: รายการ (required text, suggesting earlier entries), amount before WHT (above 0), WHT 0 / 1 / 3 % (default from round 1), and a bank account (default from round 1).
- Numbers run 2, 3, 4, … per container. A number is never reused.
- A round can be edited, or cancelled after a confirmation. A cancelled round stays visible, struck through, with who and when, and is not counted.
- A round keeps the driver and the account it was requested for, even if the plan's driver changes later.
- Each round has its own copy button:

```
เบิกชำระค่าบริการลากตู้เพิ่มเติม รอบที่ 2 วันที่ 26/12/2569
ดังนี้
BL : <bl_no>
เลขตู้ : <container_no>
วันที่รับตู้ : 25/12/2569
ชื่อพขร : <driver name>
ทะเบียน : <plates>
รายการ : <รายการ>
บัญชีธนาคาร : <bank>
เลขบัญชี : <account no>
ชื่อบัญชี : <account name>
ยอดโอน : 1,485 บาท
```

The heading date is the day the round was requested.

## Reopened or cancelled work

A day that Senior reopens (แก้ไข) leaves the page until it is confirmed again.
A container that has an extra round stays listed even then, with the badge แพลนกำลังแก้ไข or ยกเลิก, so requested money never disappears from view.

## Approaches

1. **Chosen: a new table with one row per round**, written only through database functions that check the role, the confirmed day and the partner driver. Plan page and round 1 stay untouched.
2. More columns on `job_costs` (round 2, round 3). Rejected: it caps the number of rounds and has no history.
3. Reuse `company_advance_lines`. Rejected: it is the company-truck ledger with vouchers and clearance, which partner trucks do not use.

## Not included

- Recording that a round has been transferred, or attaching its slip.
- Round 2 for company trucks, Excel export, and changes to accounting pages.

## Left to the builder

- Totals and search run in the database, because the list will pass the 1,000-row reply limit.
- Rounds update live on other open screens, like the plan's costs.
- Tests use 2099 dates and TEST data only.
