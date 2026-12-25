---
title: Pay and expenses
personas: [worker]
roles: []
modules: []
routes: [/m/work, /m/work?tab=pay, /m/work?tab=expenses, /worker?tab=payslips, /worker?tab=expenses, /login]
sources:
  - src/pages/mobile/work/PaySlips.tsx
  - src/pages/mobile/work/Expenses.tsx
  - src/pages/mobile/Work.tsx
  - src/components/mobile/MobileLayout.tsx
  - src/components/mobile/ds.tsx
  - src/hooks/use-worker-work.ts
  - src/lib/worker-work.ts
  - src/lib/worker-queue.ts
  - src/lib/worker-mobile.ts
  - supabase/functions/_shared/payslip.ts
  - src/components/worker/WorkerPayslipsTab.tsx
  - src/components/payroll/PayrollCorrections.tsx
  - src/components/worker/WorkerExpensesTab.tsx
  - src/pages/WorkerPortal.tsx
  - src/components/worker/RequiresOnline.tsx
  - src/lib/form-feedback.ts
  - src/lib/query-errors.ts
  - src/lib/edge-function-error.ts
  - supabase/functions/generate-payslip/index.ts
  - supabase/functions/extract-receipt/index.ts
  - supabase/migrations/20260926160000_payslip_complete.sql
  - supabase/migrations/20260723150000_module4_worker_payslips_income.sql
  - supabase/migrations/20260929050000_payroll_lock_server_pay.sql
  - supabase/migrations/20260927190000_worker_mobile_design_b.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20261029152000_external_ids_and_audit_ties.sql
covers: [W27, W28]
gaps: [GAP-040, GAP-042, GAP-058, GAP-059, NEW-worker-27, NEW-worker-43, NEW-worker-50, NEW-worker-51, NEW-worker-52, NEW-worker-54, NEW-worker-55]
status: current
last_verified: 444becf
---

# Pay and expenses

Once a pay run is approved, your pay slip for it appears in two places: in the worker app on your phone
(**Work** → **Pay slips**) and on the **Payslips** tab of the web Worker Portal. Both can open the full pay
slip so you can save it as a PDF. The web tab also has a summary of the financial year to print, and a
way to tell your manager when a pay looks wrong.

You can claim back money you spent while working in both places too. The web claim can carry a receipt
photo, which is read to fill in the form. On your phone, the kilometres you travel for a shift are claimed
when you complete the shift, so don't claim them as an expense there.

> Not available: A phone expense claim can't carry a receipt and has no date: the claim is dated the day you
> send it, and the list shows it as needing a receipt. If you have a staff login, claim on the web
> **Expenses** tab, where you can attach one. Otherwise ask your manager how to hand in the receipt. (GAP-040)

## See and save your pay slips

### What it's for
Open each of your pay slips in the worker app on your phone, see how the pay is made up, and save the full
pay slip as a PDF.

### Who can do this
- Any worker signed in to the worker app on their phone who is paid through the organisation's payroll. Workers of a subcontractor that works under PRTCAS are paid by their own employer (see the error table).

### Before you start
- A pay slip appears only once the pay run it belongs to is approved.
- To save the PDF, your phone's browser must allow pop-ups for ProtectorCare.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Pay slips** |

Page: `/m/work?tab=pay` · Tab: **Pay slips** (`?tab=pay`)

### Steps
1. Tap **Work** in the bar at the bottom of the screen. `→ /m/work`
2. Tap the **Pay slips** tab. If you can't see it, swipe the row of tabs sideways. `→ /m/work?tab=pay`
3. Tap a pay. Each row shows the pay date and your net pay.
4. Read the lines of the pay slip.
5. Tap **Download pay slip (PDF)**.
6. The pay slip opens in a new window, followed by your phone's print sheet. Choose to save it as a PDF.
7. Tap **← All pay slips** to go back to the list.

### What you see after
- The pay slip starts with **Gross earnings**, then the hours by kind of day (ordinary hours with your SCHADS level, Saturday, Sunday, public holiday), any allowances or leave, any correction made by your manager, the travel allowance, **Tax withheld**, super, any extra super you chose, and **Net pay**.
- **Tax worked out as** says how your tax was calculated. When there is something you can do about it, advice follows, for example "Complete your tax file number declaration so your tax is worked out on your own details."
- "No pay slips yet. They appear here after each pay run." — you have no pay slips yet.
- An older pay slip entered by hand shows only **Gross earnings**, **Deductions** and **Net pay**, and has no download button.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Allow pop-ups to save your pay slip." | Your browser blocked the window the pay slip opens in. | Allow pop-ups for ProtectorCare in your browser settings, then tap **Download pay slip (PDF)** again. |
| "Couldn’t open that pay slip — try again." | The pay slip couldn't be made, often because there is no signal. | Try again when you have signal. If it keeps happening, tell your manager. |
| "Couldn’t load {your pay slips}" | The list couldn't be loaded, usually because you have no signal. | Tap **Try again** when you have signal. |
| "Couldn’t load {this pay slip}" | The lines of one pay slip couldn't be loaded. | Tap **Try again** when you have signal. |
| `not_available_in_subcontractor_space` | Shown in a pop-up with "Couldn't load some data on this page". You work for a subcontractor that works under PRTCAS, which pays you itself (GAP-059). | Ask your employer for your pay slips. |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. | Sign in again. |

### Rules behind it
- The list shows your 24 latest pay slips: those from approved pay runs, and any entered by hand. — *Source:* `supabase/migrations/20260926160000_payslip_complete.sql` · `"and pr.approved_at is not null"` ; `supabase/migrations/20260926160000_payslip_complete.sql` · `"limit 24;"`
- The lines come from the pay run's own breakdown, so they add up to the gross, including any correction. — *Source:* `src/lib/worker-work.ts` · `"Without these rows the lines would not add up to the gross after a correction."`
- The PDF is the same full pay slip the web Worker Portal opens, and the phone's print sheet opens by itself after it. It is made only for your own pay, and only once the pay run is approved, paid or finalised. — *Source:* `src/pages/mobile/work/PaySlips.tsx` · `"The same full pay slip the web portal prints"` ; `src/pages/mobile/work/PaySlips.tsx` · `"try { w.focus(); w.print(); }"` ; `supabase/functions/generate-payslip/index.ts` · `"if (!row?.employee_id || row.tenant_id !== entry.tenant_id || row.employee_id !== entry.employee_id) {"` ; `supabase/functions/generate-payslip/index.ts` · `"return json(409, { error: "payroll_run_not_finalised" });"`
- The tax advice follows the basis recorded on the pay run. With no tax file number quoted, tax is withheld at the flat no-TFN rate. — *Source:* `supabase/functions/_shared/payslip.ts` · `"No tax file number was quoted, so tax was withheld at the flat no-TFN rate."`
- Workers of a subcontractor working under PRTCAS are refused before any pay is read. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_get_payslips', 'worker_mobile_get_payslip_detail', 'worker_mobile_get_payment_summaries',"`

### Not available
> A subcontractor's worker sees "Couldn’t load {your pay slips}" with "Check your connection and try again." even when they have signal, because the screen doesn't say pay slips aren't kept here for them. (NEW-worker-52)

### Related
- [Download a payslip](#download-a-payslip) (on the web)
- [See your income summary for a financial year](#see-your-income-summary-for-a-financial-year)
- [Your details, bank and super](your-details-bank-and-super.md) (payment summaries and extra super)

### Help guide
```help-guide
id: mobile-pay-slips
version: 1
keywords: [pay slip, payslip, pay slips, pay, net pay, gross, tax, super, download pay slip, pdf]
roles: [employee]
modules: []
surface: mobile
route: /m/work?tab=pay
checks:
  - file: src/components/mobile/MobileLayout.tsx
    text: 'label="Work"'
  - file: src/pages/mobile/Work.tsx
    text: '["pay", "Pay slips"]'
  - file: src/pages/mobile/work/PaySlips.tsx
    text: '"Download pay slip (PDF)"'
```

## Download a payslip

### What it's for
Open a pay slip from the web Worker Portal so you can print it or save it as a PDF.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login linked to their worker record. You can open only your own pay slips.

### Before you start
- You need a connection. The **Payslips** tab doesn't open while you are offline.
- Your browser must allow pop-ups for ProtectorCare, because the pay slip opens in a new window.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Payslips** tab. |

Page: `/worker?tab=payslips` · Tab: **Payslips** (`?tab=payslips`)

### Steps
1. In the Worker Portal, open the **Payslips** tab. `→ /worker?tab=payslips`
2. Find the pay in the **Payslips** table. Each row shows the **Period**, **Hours**, **Gross**, **Tax**, **Super** and **Net**.
3. In the **PDF** column, click the download icon for that pay.
4. In the window that opens, use your browser's print command to print the pay slip or save it as a PDF.

### What you see after
- The full pay slip opens in a new browser window.
- "No payslips yet — they appear once your pay run is finalised." — you have no pay slips yet.
- Older pay slips that were entered by hand aren't listed here. They show only in the phone app.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pop-up blocked — allow pop-ups to download your payslip." | Your browser blocked the new window. | Allow pop-ups for ProtectorCare, then click the download icon again. |
| "Edge Function returned a non-2xx status code" | The pay slip couldn't be made. This message doesn't give the reason. | Try again later. If it keeps happening, tell your manager which pay it is. |
| "Failed to send a request to the Edge Function" | The pay slip service couldn't be reached, usually because the connection dropped. | Check your connection, then click the download icon again. |
| "Your payslips could not be loaded: {message}" | The list couldn't be read. | Refresh the page. If it keeps happening, raise a support request. |
| "You're offline. This will be available again once you're back online" | You have no connection, so the tab can't open. | Reconnect, then open the tab again. |

### Rules behind it
- The list holds pay from approved pay runs only, newest first. Pay slips entered by hand are read only by the phone app. — *Source:* `supabase/migrations/20260723150000_module4_worker_payslips_income.sql` · `"WHERE pe.employee_id = v_emp AND pr.approved_at IS NOT NULL"` ; `supabase/migrations/20260926160000_payslip_complete.sql` · `"from public.payslips p"`
- When the pay slip can't be made, the tab shows the error text it gets back. For a refusal from the server that is always the same generic sentence, not the reason. — *Source:* `src/components/worker/WorkerPayslipsTab.tsx` · `"toast.error(e?.message || "Could not generate payslip");"` ; `src/lib/edge-function-error.ts` · `"supabase-js turns every non-2xx into a FunctionsHttpError"` ; `supabase/functions/generate-payslip/index.ts` · `"return json(409, { error: "payroll_run_not_finalised" });"`
- A pay slip is made only for your own pay (or for a manager or admin of your organisation), and only once the pay run is approved, paid or finalised. Each one made is written to the audit log. — *Source:* `supabase/functions/generate-payslip/index.ts` · `"if (!isPayrollAdmin && !isOwnPayslip) return json(403, { error: "Access denied" });"` ; `supabase/functions/generate-payslip/index.ts` · `"action: "payslip_generated","`
- The tab is replaced by an offline notice when you have no connection. — *Source:* `src/pages/WorkerPortal.tsx` · `"<RequiresOnline label="Payslips">"`

### Not available
> If the help panel's Take me there link doesn't switch tabs, click the **Payslips** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)
>
> When a pay slip can't be made, the portal shows "Edge Function returned a non-2xx status code" instead of the reason, for example that the pay run isn't finalised yet. (NEW-worker-54)

### Related
- [See and save your pay slips](#see-and-save-your-pay-slips) (on your phone)
- [Report a pay problem](#report-a-pay-problem)
- [See your income summary for a financial year](#see-your-income-summary-for-a-financial-year)

### Help guide
```help-guide
id: worker-payslip-download
version: 1
keywords: [payslip, pay slip, payslips, download payslip, pdf, print payslip, pay, net pay]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=payslips
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<Wallet className="h-3.5 w-3.5" /> Payslips'
  - file: src/components/worker/WorkerPayslipsTab.tsx
    text: '<TableHead className="text-right">PDF</TableHead>'
```

## See your income summary for a financial year

### What it's for
See your total gross pay, tax withheld, super and net pay for a financial year on the web, and print it.
It is a summary for your own records, not your official income statement.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login linked to their worker record.

### Before you start
- You need a connection. The **Payslips** tab doesn't open while you are offline.
- To print, your browser must allow pop-ups for ProtectorCare.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Payslips** tab. The summary is at the top. |

Page: `/worker?tab=payslips` · Tab: **Payslips** (`?tab=payslips`)

### Steps
1. In the Worker Portal, open the **Payslips** tab. `→ /worker?tab=payslips`
2. In **Income summary**, choose the financial year in the list beside **Print**.
3. Read **Gross**, **PAYG withheld**, **Super** and **Net paid**.
4. To print the summary, click **Print**.

### What you see after
- The four totals for the year you chose. If you put extra super in that year, a line under them gives the amount and your taxable gross.
- **Print** opens the summary in a new window with your browser's print box. The printed summary also lists the number of pay runs and, when you had any, your travel reimbursements.
- The card ends with "Summary only — this is not your official ATO Income Statement." and says where your official income statement is.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pop-up blocked — allow pop-ups to print." | Your browser blocked the print window. | Allow pop-ups for ProtectorCare, then click **Print** again. |
| "You're offline. This will be available again once you're back online" | You have no connection, so the tab can't open. | Reconnect, then open the tab again. |

### Rules behind it
- A financial year runs from 1 July to 30 June. The totals add up your pay from approved pay runs whose period ends in that year. — *Source:* `supabase/migrations/20260926160000_payslip_complete.sql` · `"v_from date := make_date(_fy_year, 7, 1); v_to date := make_date(_fy_year + 1, 6, 30);"` ; `supabase/migrations/20260926160000_payslip_complete.sql` · `"and pr.period_end between v_from and v_to;"`
- You can choose the current financial year or either of the two before it. — *Source:* `src/components/worker/WorkerPayslipsTab.tsx` · `"return [c, c - 1, c - 2];"`
- **Print** stays greyed out until the summary has loaded. — *Source:* `src/components/worker/WorkerPayslipsTab.tsx` · `"onClick={printIncome} disabled={!income}"`
- The summary is for your information only. Your official income statement comes through Single Touch Payroll and is in myGov / ATO online. — *Source:* `src/components/worker/WorkerPayslipsTab.tsx` · `"is finalised via Single Touch Payroll and available in myGov / ATO online"`

### Related
- [Download a payslip](#download-a-payslip)
- [Your details, bank and super](your-details-bank-and-super.md) (payment summaries in the phone app)

## Report a pay problem

### What it's for
Tell your manager when a pay looks wrong, for example a missing shift, from the web Worker Portal. A
manager reviews it and either corrects the pay or explains why it is right.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login linked to their worker record. You can report a problem only with your own pay.

### Before you start
- You need a connection. The **Payslips** tab doesn't open while you are offline.
- Describe the problem in at least 10 characters, for example which shift and which day.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Payslips** tab. |

Page: `/worker?tab=payslips` · Tab: **Payslips** (`?tab=payslips`)

### Steps
1. In the Worker Portal, open the **Payslips** tab. `→ /worker?tab=payslips`
2. In the **Payslips** table, find the pay that looks wrong.
3. Click the flag icon in that row, after the download icon. Its name for screen readers is **Report a pay problem**.
4. In **Report a pay mismatch**, describe what looks wrong.
5. Click **Send to manager**.

### What you see after
- "Mismatch flagged — a manager has been notified" — the report is saved and the window closes. The managers and company admins in your organisation get a notification.
- Under the box, a count shows how many characters you have typed against the 10 needed. **Send to manager** stays greyed out until you reach 10.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Flag not saved: {message}" | The report wasn't saved. The message gives the reason, for example `forbidden` when the pay isn't yours. | Check the pay is yours, then try again. If it keeps happening, raise a support request. |
| "You're offline. This will be available again once you're back online" | You have no connection, so the tab can't open. | Reconnect, then open the tab again. |

### Rules behind it
- The server needs at least 10 characters, and lets a worker report only their own pay. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"if length(v_note) < 10 then raise exception 'note_required: describe the mismatch (at least 10 characters)'; end if;"` ; `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"elsif v_entry.tenant_id = public.get_user_tenant_id(v_uid) and v_entry.employee_id = public.my_employee_id() then v_source := 'worker';"`
- Each report notifies the managers and company admins in your organisation, and is written to the audit log. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"perform public._notify_payroll_managers(v_entry.tenant_id, 'Pay mismatch flagged',"` ; `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"where p.tenant_id = _tenant and ur.role in ('manager'::public.app_role, 'company_admin'::public.app_role);"`
- **Send to manager** stays greyed out until the description has 10 characters. — *Source:* `src/components/payroll/PayrollCorrections.tsx` · `"disabled={mutation.isPending || note.trim().length < MIN_REASON || !entryId}"`

### Not available
> Reporting a pay problem is on the web Worker Portal only. If you use only the phone app, message the office or tell your manager. (GAP-058)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Payslips** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Download a payslip](#download-a-payslip)
- [Message your care team or the office](messages-chat-and-knowledge.md#message-your-care-team-or-the-office)

### Help guide
```help-guide
id: worker-report-pay-problem
version: 1
keywords: [pay wrong, pay problem, missing shift pay, mismatch, underpaid, wrong pay, report pay, flag pay]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=payslips
checks:
  - file: src/components/worker/WorkerPayslipsTab.tsx
    text: '<span className="sr-only">Report a pay problem</span>'
  - file: src/components/payroll/PayrollCorrections.tsx
    text: '}Send to manager'
```

## Claim an expense on your phone

### What it's for
Claim back money you spent on a client activity, consumables or parking, from the worker app on your
phone.

### Who can do this
- Any worker signed in to the worker app on their phone, except workers of a subcontractor that works under PRTCAS.
- A manager or admin in your organisation approves or declines the claim.

### Before you start
- A claim can be up to $5,000.
- The claim is dated the day you send it.
- You don't need signal. A claim saved with no signal waits on your phone and is sent when you are back online.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Expenses** → **+ Claim** |

Page: `/m/work?tab=expenses` · Tab: **Expenses** (`?tab=expenses`)

### Steps
1. Tap **Work** in the bar at the bottom of the screen. `→ /m/work`
2. Tap the **Expenses** tab. If you can't see it, swipe the row of tabs sideways. `→ /m/work?tab=expenses`
3. Tap **+ Claim**.
4. Under **Category**, tap **Client activity**, **Consumables** or **Parking**.
5. Type the amount in **Amount ($)**.
6. Type what it was for in **Note**.
7. Tap **Submit claim**.

### What you see after
- "Expense claim submitted" — the claim shows in the list with the category, the amount and your note, and a **Pending** tag. The managers and admins in your organisation get a notification.
- "Saved — will sync when online" — you have no signal. The claim waits on your phone with the tag **Waiting to sync**, and is sent when you are back online.
- When the claim is decided, its tag changes to **Approved** or **Declined**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Choose a category." | No category is chosen. | Tap a category, then tap **Submit claim**. |
| "Enter the amount." | **Amount ($)** is empty, zero or not a number. | Type the amount, for example 12.50. |
| `invalid_amount` | The amount is more than $5,000. | Check the amount. For a larger claim, ask your manager. |
| `not_available_in_subcontractor_space` | Shown in a pop-up when the **Expenses** tab opens, which then can't load. You work for a subcontractor that works under PRTCAS, and expenses aren't claimed in this app for its workers (GAP-059). | Ask your employer how to claim. |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. | Sign in again, then send the claim again. |

### Rules behind it
- The phone's three categories are saved as participant activity, supplies and travel. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"('parking', 'travel', 'Parking')) m(k, c, l)"`
- A claim must be more than $0 and no more than $5,000, and is dated today in your organisation's time zone. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"if _amount is null or _amount <= 0 or _amount > 5000 then raise exception 'invalid_amount'; end if;"` ; `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"'submitted', (now() at time zone public.tenant_tz(_session.tenant_id))::date, v_uid, 'Submitted from the worker app')"`
- Sending a claim notifies the managers and admins in your organisation. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"perform public._notify_tenant_managers(_session.tenant_id, 'Expense claim',"`
- Workers of a subcontractor working under PRTCAS are refused before anything is saved. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_add_expense', 'worker_mobile_add_manual_timesheet', 'worker_mobile_request_leave', 'worker_mobile_set_voluntary_super',"`
- Claims saved with no signal are sent in order when the phone is back online. One the server refuses is dropped, and you are told why. — *Source:* `src/lib/worker-queue.ts` · `"a server refusal drops that item and"`

### Not available
> The phone can't attach a receipt to a claim, yet the list marks each phone claim as needing one. If you have a staff login, claim on the web **Expenses** tab instead, where a receipt can be added. When the server refuses a claim, the app shows its code instead of a sentence. (GAP-040, GAP-042)

### Related
- Guide `mobile-expense-claim` (the hand-written in-app guide for this task)
- [Claim an expense with a receipt](#claim-an-expense-with-a-receipt) (on the web)
- [Complete a shift and check out](completing-a-shift.md#complete-a-shift-and-check-out) (where travel kilometres are claimed)

## Claim an expense with a receipt

### What it's for
Claim back money you spent while working, from the web Worker Portal, with a photo or PDF of the receipt
attached. The receipt is read to fill in the form for you to check.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login linked to their worker record.
- A manager or admin in your organisation decides the claim. You can never approve your own.

### Before you start
- You need a connection. The **Expenses** tab doesn't open while you are offline.
- Have the receipt to hand: a clear photo works best. A receipt is optional, so you can still claim without one.
- The date can't be in the future.

> Not available: Before about 10 am (11 am in daylight saving time), the **Date** box starts at yesterday's date and its calendar may not offer today, because the portal takes today's date from UTC. If you can't choose today, send the claim later in the day. (NEW-worker-27)

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Expenses** tab. |

Page: `/worker?tab=expenses` · Tab: **Expenses** (`?tab=expenses`)

### Steps
1. In the Worker Portal, open the **Expenses** tab. `→ /worker?tab=expenses`
2. Under **New expense claim**, click **Add receipt** and take a photo or choose the file. If you have no receipt, go to step 4.
3. Wait while the receipt is scanned, then check what it filled in.
4. Check or choose the **Category**.
5. Check or type the **Amount (AUD)**.
6. Check or choose the **Date**.
7. Check or type the **Description**.
8. Click **Submit claim**.

### What you see after
- "Pre-filled from receipt{confidence} — please check." — the receipt was read and the amount, date, description and category were filled in where it could read them. Check each one before you submit.
- A message confirms the claim is submitted, with "Awaiting approval." under it. The claim shows under **My expenses** with the amount, category, date and description, and the **Awaiting approval** badge.
- When the claim is decided, the badge shows **Approved** or **Rejected**, and later **Paid**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Receipt scan isn't enabled here — fill the fields manually (receipt still attaches)." | Your organisation hasn't set up receipt reading. The receipt is still attached when you submit. | Fill in the boxes yourself. |
| "Couldn't read the receipt — fill the fields in manually." | The receipt couldn't be read, for example because the photo is blurry or the receipt is a PDF. | Fill in the boxes yourself, or try a clearer photo. The receipt still attaches. |
| "Receipt scan failed — fill the fields in manually." | Something went wrong while reading the receipt. | Fill in the boxes yourself. |
| "Couldn't upload the receipt — try again." | The receipt couldn't be stored, so the claim wasn't sent. | Click **Submit claim** again. If it keeps failing, raise a support request. |
| "{field} is required" | **Amount (AUD)** or **Date** is empty. | Fill in the box named in the message. |
| "{field} must be at least {min}" | The amount is zero or less. | Type the amount you spent. |
| "Please fix the {n} highlighted fields" | More than one box needs fixing. | Read the message under each box, and fix it. |
| "{field} cannot be in the future" | The date is after today. | Choose the day you spent the money. |
| "You're offline. This will be available again once you're back online" | You have no connection, so the tab can't open. | Reconnect, then open the tab again. |

### Rules behind it
- The receipt is stored with your organisation's files and linked to the claim. — *Source:* `src/components/worker/WorkerExpensesTab.tsx` · `"const { error: upErr } = await supabase.storage.from("files").upload(path, receiptFile);"`
- The claim is labelled with a tier: coordinator for $250 or less, finance for more. The label is only recorded with the claim. — *Source:* `src/components/worker/WorkerExpensesTab.tsx` · `"const tier = amt <= 250 ? "coordinator" : "finance";"`
- The claim starts your organisation's approval flow for expenses, if one is set up. The flow's own amount limits decide which steps apply. — *Source:* `src/components/worker/WorkerExpensesTab.tsx` · `"try { await startApproval("expense", (data as any).id,"` ; `supabase/migrations/20261029152000_external_ids_and_audit_ties.sql` · `"IF v_wf.id IS NULL THEN RETURN NULL; END IF;"` ; `supabase/migrations/20261029152000_external_ids_and_audit_ties.sql` · `"AND (NULLIF(s->>'max_amount','') IS NULL OR _amount <= (s->>'max_amount')::numeric));"`
- The **Date** box starts at, and its calendar stops at, today's date in UTC. — *Source:* `src/components/worker/WorkerExpensesTab.tsx` · `"const today = () => new Date().toISOString().split("T")[0];"` ; `src/components/worker/WorkerExpensesTab.tsx` · `"max={today()}"`
- You can save a claim only for yourself, and only as submitted. You can't approve it. — *Source:* `supabase/migrations/20260723160000_module5_expenses_worker_access.sql` · `"AND status IN ('draft','submitted')"`
- A receipt PDF is sent to the scan as if it were a photo, so it is usually not read. — *Source:* `src/components/worker/WorkerExpensesTab.tsx` · `"{ body: { image_base64: b64, mime: file.type || "image/jpeg" } }"` ; `supabase/functions/extract-receipt/index.ts` · `"prompt, b64: imageBase64, mediaType: mime, maxTokens: 512,"`
- When you change what the receipt scan filled in, the change is recorded so the scan can learn from it. — *Source:* `src/components/worker/WorkerExpensesTab.tsx` · `"// AI learning loop: record whether the receipt-scan pre-fill was accepted as-is or corrected."`
- The tab is replaced by an offline notice when you have no connection. — *Source:* `src/pages/WorkerPortal.tsx` · `"<RequiresOnline label="Expenses">"`

### Not available
> If your organisation hasn't set up an approval flow for expenses, a web claim notifies nobody. Tell your manager you have sent it. (NEW-worker-50)
>
> A PDF receipt is attached but usually not read, so fill in the boxes yourself. A photo of the receipt is read. (NEW-worker-55)
>
> If your claims can't be loaded, the list shows "No expense claims yet." instead of an error. Reload the page before you claim again. (NEW-worker-43)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Expenses** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Claim an expense on your phone](#claim-an-expense-on-your-phone)
- [Report a pay problem](#report-a-pay-problem)

### Help guide
```help-guide
id: worker-claim-expense-web
version: 1
keywords: [expense, expenses, claim, receipt, reimbursement, claim money back, money back, out of pocket]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=expenses
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<Receipt className="h-3.5 w-3.5" /> Expenses'
  - file: src/components/worker/WorkerExpensesTab.tsx
    text: '{receiptFile ? "Change receipt" : "Add receipt"}'
  - file: src/components/worker/WorkerExpensesTab.tsx
    text: '<Send className="h-4 w-4 mr-1" />} Submit claim'
```
