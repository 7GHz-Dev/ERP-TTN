# Transport plan: Description, transport costs, and the disbursement text (ตั้งเบิก)

Requested by the user on 15 Dec 2026, with a screenshot of the LINE message they send to request payment.

## Why

The person asking for payment builds the "เบิกชำระค่าบริการลากตู้" message by hand for each partner truck of the day. The plan already has the BL, the container, the driver, the plates, and (in `partner_payees`) the bank account. Only the amount is missing. This is the first piece of part 2 (รายการตั้งเบิก for Fleet Manager).

## Decisions (user answers, 15 Dec 2026)

- A **Description** column is added to the plan table.
- **รถร่วม** (partner driver): the user types **ค่าขนส่ง** and **ค่าขนส่งเพิ่มเติม**, both before withholding tax.
  - The net amount is calculated as ยอดโอน = (ค่าขนส่ง + เพิ่มเติม) − WHT 1%, with no VAT.
  - The copied text shows the net amount.
- **รถบริษัท** (company driver): **เงินทดรองจ่าย** is 5,000 by default and can be changed. It has no WHT.
  - Company rows are not part of the copied text (company drivers have no bank account in the system).
- **Who types amounts:** Senior Fleet, Fleet Manager, and admin.
  - They can type amounts even after the plan is confirmed, the same as actual weight.
  - Fleet Officer and account can see the amounts but not change them.
- **The copy button "คัดลอกตั้งเบิก"** copies the partner-truck containers of the plan date that have ค่าขนส่ง filled in, in the order the plan shows them. The format follows the screenshot:

```
เบิกชำระค่าบริการลากตู้ วันที่ 09/12/2569
ดังนี้
1.
BL : <bl_no>
เลขตู้ : <container_no>
ชื่อพขร : <driver name>
ทะเบียน : <plates>
บัญชีธนาคาร : <bank>
เลขบัญชี : <account no>
ชื่อบัญชี : <account name>
ยอดโอน : 22,275 บาท

2.
...
```

## Approaches considered

1. **Chosen: a `job_costs` table (one row per container) with an RPC `plan_set_cost`.** Each box saves on its own, like `job_weights`. It is separate from the draft/confirm buttons, so Senior can enter costs after confirming. Manager's part 2 can read it later.
2. Put cost columns on `jobs`. Rejected: `jobs` belongs to Sale/KOLA flows, and RLS on jobs would expose amounts to every role that reads jobs.
3. Compute the text only, with nothing stored. Rejected: the amounts must stay for Manager's part 2 and for re-copying.

## Builder's calls

- **Storage:** `freight` / `extra` / `advance` are numeric(12,2), between 0 and 9,999,999.
  - An empty box clears the value. When all three are empty, the row is deleted.
- **WHT rounding:** 1% is rounded to satanga, using the same rounding as `lib/money.js` `lineAmounts`.
- **Advance default:** an empty `advance` means 5,000. The default is shown in the box; anything that reads it later uses `coalesce(advance, 5000)` for company rows.
- **Copy rules:**
  - The copy uses the saved driver of each row. The button is disabled while there are unsaved driver changes.
  - Partner rows with no ค่าขนส่ง are skipped, and the toast says how many.
  - Missing bank details print `-`, and the toast says how many.
- **Thai date:** the header uses the plan date in dd/mm/yyyy, Buddhist year.
