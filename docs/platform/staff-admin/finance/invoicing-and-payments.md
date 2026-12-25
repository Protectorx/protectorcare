---
title: Invoicing and payments
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [finance, timesheets, reporting]
routes: [/finance?tab=invoices, /finance?tab=billing, /finance?tab=shifts, /finance?tab=payments, /admin/billing-ops, /ops/costing, /finance/profitability]
sources:
  - src/pages/Finance.tsx
  - src/components/finance/ShiftInvoiceGenerator.tsx
  - src/lib/billing-week.ts
  - src/components/finance/WeeklyInvoiceRevisionDialogs.tsx
  - src/lib/weekly-invoice-revisions.ts
  - src/components/finance/PartialPaymentDialog.tsx
  - src/components/finance/InvoiceAdjustmentLog.tsx
  - src/lib/cross-module-automation.ts
  - src/components/finance/BillingOps.tsx
  - src/lib/billing-runs.ts
  - src/lib/unbilled-shifts.ts
  - src/pages/provider/Costing.tsx
  - src/lib/provider-workspace.ts
  - src/hooks/use-provider-workspace.ts
  - src/pages/ShiftProfitability.tsx
  - src/components/finance/ShiftProfitabilityPanel.tsx
  - src/lib/shift-profit-data.ts
  - src/lib/xero-export.ts
  - src/components/finance/AccountingIntegrationDialog.tsx
  - src/components/AppSidebar.tsx
  - src/components/provider/ProviderSidebarBody.tsx
  - src/lib/modules.ts
  - src/lib/approval-engine.ts
  - src/App.tsx
  - supabase/migrations/20260929040000_weekly_participant_invoices.sql
  - supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql
  - supabase/migrations/20260927150000_billing_runs.sql
  - supabase/migrations/20260308152931_a17bda05-ab3a-488a-a611-cb5f6f8e9371.sql
  - supabase/migrations/20260929000100_audit_money_write_security.sql
  - supabase/migrations/20260807100000_server_side_shift_billing.sql
  - supabase/migrations/20260405113214_c88f89fd-6017-46af-9aec-621f733d5f00.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/functions/send-transactional-email/index.ts
  - supabase/functions/accounting/sync.ts
  - supabase/functions/_shared/accounting/xero.ts
covers: [INV-01, INV-02, INV-03, INV-04, PAY-01]
gaps: [GAP-016, GAP-026, GAP-027, NEW-staff-admin-finance-21, NEW-staff-admin-finance-11, NEW-staff-admin-finance-12, NEW-staff-admin-finance-13, NEW-staff-admin-finance-14, NEW-staff-admin-finance-15, NEW-staff-admin-finance-16, NEW-staff-admin-finance-17, NEW-staff-admin-finance-18, NEW-staff-admin-finance-19, NEW-staff-admin-finance-110]
status: current
last_verified: 444becf
---

# Invoicing and payments

The Finance page is where completed shifts become invoices, where invoices are issued, sent, disputed,
corrected and paid, and where billing runs batch what is ready to bill. Each participant gets one invoice per
week (Monday to Sunday) for each funding arrangement: completed shifts are added to it as they are billed, and
it is numbered and issued after the week closes. The sidebar link is called Accounting, but the page it opens
is headed Finance (GAP-026). This page also covers two related screens, Costing & invoicing and Shift
profitability, and the Xero export and accounting sync on the Finance page. It does not cover New Invoice,
Catalog, Invoice Settings, or the Banking and Super tabs.

> Not available: nothing on these screens lodges a claim. Issuing a weekly invoice only drafts NDIS claims,
> there is no direct PRODA lodgement, and Support at Home claims are staged and sent nowhere (GAP-027).

## Get completed shifts onto invoices

### What it's for
Add completed shifts that automatic billing missed to their participant's weekly invoice, and see why a shift wasn't billed.

### Who can do this
- Company admins, managers and platform admins. The Finance page admits these three roles, and the server refuses anyone else.
- The Accounting module must be switched on for your organisation.

### Before you start
- The shift must be completed and dated today or earlier. Shifts already on an invoice are not listed.
- The shift needs a price: a support item and rate. A shift showing **No price** can't be invoiced.
- A care plan must cover the shift date and be ready to bill. For NDIS, that means its plan management type is set.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Accounting**, then the **From Shifts** tab |
| Manager | Sidebar → **Finance insights** → **Accounting**, then the **From Shifts** tab |

Page: `/finance?tab=shifts` · Tab: **From Shifts** (`?tab=shifts`)

### Steps
1. Open the **From Shifts** tab. `→ /finance?tab=shifts`
2. Under **Completed Shifts Ready to Invoice**, tick each shift you want to bill, or tick the box in the header row to select every shift.
3. Check the **Rate** column and untick any shift that shows **No price**.
4. Click **Add to weekly invoices**. The button shows how many shifts are ticked.
5. Check the **Invoice Preview**: one card per participant and week, with an estimated total.
6. Click **Add to invoices**.

### What you see after
- "{n} shift(s) added to {m} weekly invoice(s)" — each shift is now a line on its participant's draft invoice for that week, listed under **Weekly invoices in draft**.
- "They are issued automatically after each week closes." — shown when every week is still open. When a week has already closed, the message tells you to use **Issue now**, "or they are issued automatically by the hourly run from 6am on the Monday after the week."
- "{n} shift(s) were already invoiced — no duplicate created." — those shifts were already on an invoice, so nothing changed for them.
- "{n} shift(s) were NOT invoiced" — the refused shifts stay in the list, and a **Not invoiced** panel above it says what to fix for each one. The panel stays until you click **Dismiss** or add shifts again.
- "Every completed shift is on an invoice" — shown when nothing is left to bill.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{n} selected shift(s) have no price and can't be invoiced:" | At least one ticked shift has no rate, so **Add to weekly invoices** stays greyed out. | Set the support item and price on each shift, or untick them. |
| "Not invoiced — {n} shift(s)" | The server refused some shifts. Each line gives the participant, the date and the reason. | Fix each reason, then tick the shifts and add them again. |
| "{participant} has no {programme} care plan covering {date}." | No care plan for that participant covers the shift date. The message goes on to say how to fix it. | Add or extend the care plan, or link the shift to the plan it was delivered under, then add it again. |
| "Set the NDIS plan management type (NDIA-managed, plan-managed or self-managed) on {care plan} in {where} → Plan management." | The care plan doesn't say who manages the funding, so billing can't tell who pays. | Set the plan management type on the care plan, then add the shift again. |
| "its subcontractor claim still needs both sign-offs (Subcontractor claims)" | The shift was delivered by a subcontractor and needs two sign-offs before it is billed. | The sign-offs are given in Subcontractor Claims. The shift is billed when both are given. |
| "Couldn't invoice {visit} — billing failed; nothing was charged for this visit. The team has been alerted." | A database error stopped that one shift. The other shifts were billed. The shift is marked **Billing failed — not invoiced** and a shift alert was raised. | Try again later. If it keeps failing, contact ProtectorCare support with the shift's date and participant. |
| "Only managers and admins can invoice shifts. Nothing was invoiced." | Your login has no manager or admin role. | Ask a company admin to do it. |
| "Some selected shifts no longer exist in your organisation, so nothing was invoiced. Reload the list and try again." | A ticked shift was deleted or moved since the list loaded. | Reload the page and select again. |
| "The server didn't confirm what was invoiced — reload the list to check before invoicing again." | The answer from the server was incomplete, so the page can't say what was billed. | Reload the page and check the list before adding the shifts again. |

### Rules behind it
- Each participant gets one invoice per week (Monday to Sunday of the service date) for each payer, and a shift is on at most one live invoice. — *Source:* `src/lib/billing-week.ts` · `"Each participant gets ONE invoice per billing week (Monday–Sunday of the service date) per payer."` ; `src/lib/billing-week.ts` · `"A shift is on at most one live invoice"`
- If any ticked shift has no price, the server refuses the whole batch and bills nothing. A shift is never billed at an invented rate. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Never bill at an invented rate: refuse the whole batch while any selected shift has no price."`
- Shifts added here go through the same server billing as automatic billing, one shift at a time: a shift whose billing fails is rolled back alone and the rest are billed. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"one visit's failure rolls back that visit only"`
- Only managers, company admins and platform admins can add shifts to invoices. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Only managers and admins can invoice shifts"`
- Most shifts never need this tab: every hour the server bills completed NDIS and aged-care shifts from the last 60 days that are not on an invoice. — *Source:* `supabase/migrations/20260807100000_server_side_shift_billing.sql` · `"cron.schedule('bill-unbilled-shifts', '20 * * * *',"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"interval '60 days'"`
- The list never offers future-dated shifts, and it checks the 5,000 most recent completed shifts. When older ones weren't checked, it says so instead of claiming everything is invoiced. — *Source:* `src/lib/unbilled-shifts.ts` · `"F-022: never invoice future-dated shifts"` ; `src/lib/unbilled-shifts.ts` · `"export const UNBILLED_MAX_SCAN = 5000;"`
- The preview total is an estimate from rostered times. Each invoice line uses the delivered (attendance) hours where they were recorded. — *Source:* `src/components/finance/ShiftInvoiceGenerator.tsx` · `"From rostered times; each invoice uses the delivered (attendance) hours where recorded."`

### Related
- [Issue weekly invoices](#issue-weekly-invoices)
- [Send, dispute, correct or re-issue an invoice](#send-dispute-correct-or-re-issue-an-invoice)

### Help guide
```help-guide
id: invoice-completed-shifts
version: 1
keywords: [invoice shifts, not invoiced, billing, weekly invoice, from shifts, unbilled shifts, no price, bill shifts]
roles: [platform_admin, company_admin, manager]
modules: [finance]
surface: desktop
route: /finance?tab=shifts
```

## Issue weekly invoices

### What it's for
Number and issue a participant's weekly invoice as soon as its week has closed, instead of waiting for the automatic issue from 6am on Monday.

### Who can do this
- Company admins, managers and platform admins. The server refuses anyone else.
- The Accounting module must be switched on.

### Before you start
- The week (Monday to Sunday) must have ended in your organisation's time zone. A week that is still open shows **Open — issues** and the time it will be issued.
- Shifts reach a weekly draft when they are billed, automatically or with **Add to weekly invoices**.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Accounting**, then the **From Shifts** tab |
| Manager | Sidebar → **Finance insights** → **Accounting**, then the **From Shifts** tab |

Page: `/finance?tab=shifts` · Tab: **From Shifts** (`?tab=shifts`)

### Steps
1. Open the **From Shifts** tab. `→ /finance?tab=shifts`
2. Scroll to **Weekly invoices in draft**. Weeks that have closed are listed first.
3. Click **Issue now** on the row, or click **Issue all closed** to issue every closed week at once. **Issue all closed** appears when more than one week has closed.

### What you see after
- "{n} weekly invoice(s) issued" — with the new invoice numbers. The invoice is now approved, dated today, due in 14 days and locked, and it leaves **Weekly invoices in draft**.
- For NDIA-managed participants, issuing drafts one NDIS claim for each line. For participants whose route collects through a plan manager, it queues the invoice for the plan manager's review.
- "Issued, but some follow-up steps need attention" — the invoice was issued, but a claim or the plan-manager review couldn't be created. The message names each invoice and the problem.
- If you do nothing, every closed week is issued by the hourly run from 6am on the Monday after the week.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{n} invoice(s) were NOT issued" | Some invoices were refused. The message gives the reason for each one. | Read the reason in the rows below. |
| "the week hasn't closed yet" | The week has not ended in your organisation's time zone. | Wait until Monday. It is issued automatically from 6am. |
| "no billable lines left — the empty draft was withdrawn" | Every line had been removed, so the draft was deleted instead of being issued for $0. | Nothing to do. |
| "it is a disputed invoice under correction — use Re-issue in the invoice list" | The invoice was disputed and reverted to draft. | Correct it and use **Re-issue as** on the **Invoices** tab. |
| "failed: {error}" | A database error stopped this invoice. It stays a draft. | Try again. If it keeps failing, contact ProtectorCare support with the error. |
| "{number}: {n} NDIS claim(s) refused (see shift alerts)" | The invoice was issued, but some draft NDIS claims couldn't be created. | Open the shift alerts for those shifts and fix what they name. |
| "Weekly invoice could not be issued" | A notification to managers: the automatic issue failed for one invoice. It stays a draft and is retried the next hour. | Read the error in the notification, fix it, or use **Issue now**. |
| "Couldn't load weekly invoices" | The drafts list didn't load. | Click **Try again**. |

### Rules behind it
- A week closes at midnight at the start of Monday in your organisation's time zone. **Issue now** works from then. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"select (now() at time zone public.tenant_tz(_tenant))::date >= _week_start + 7"`
- The automatic issue waits 6 hours after the week closes, so late check-outs land on the right invoice. The job runs every hour. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"Automatic issue waits this long after the week closes so late check-outs land on the right invoice."` ; `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"'50 * * * *'"`
- Issuing gives the invoice its number, sets it to approved, dates it today and makes it due 14 days later. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"issued_date = v_today, due_date = v_today + 14"`
- A draft with no billable lines is withdrawn instead of being issued for $0. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"Every line was removed: withdraw the empty draft rather than issue a $0 invoice."`
- Issuing drafts one NDIS claim per billed line only for the NDIA-managed route, and queues a plan-manager review only for the plan-manager route. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"one draft claim per billed line"` ; `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"Plan-manager review queue only where the route collects via a plan manager."`
- While a weekly invoice is still collecting shifts, nobody can mark it sent or paid by hand. — *Source:* `supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql` · `"WEEKLY_INVOICE_OPEN: this weekly invoice is still collecting shifts"`
- Only managers, company admins and platform admins can issue invoices. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"Only managers and admins can issue invoices"`

### Not available
> Issuing an invoice doesn't send it and doesn't lodge anything. Its NDIS claims are only drafted: there is no direct PRODA lodgement, so claims would go to the NDIA through the bulk claim file (GAP-027), and that file can't be exported at the moment (NEW-staff-admin-finance-21). Use **Send** on the **Invoices** tab to send the invoice to its contact.

### Related
- [Get completed shifts onto invoices](#get-completed-shifts-onto-invoices)
- [Send, dispute, correct or re-issue an invoice](#send-dispute-correct-or-re-issue-an-invoice)
- [Check a week's shift costs and issue its invoices](#check-a-weeks-shift-costs-and-issue-its-invoices)

### Help guide
```help-guide
id: issue-weekly-invoices
version: 1
keywords: [issue invoices, weekly, draft invoice, issue now, week closed, monday, invoice number]
roles: [platform_admin, company_admin, manager]
modules: [finance]
surface: desktop
route: /finance?tab=shifts
```

## Send, dispute, correct or re-issue an invoice

### What it's for
Send an invoice to its contact, or put a weekly invoice in dispute, correct its lines and re-issue it under a revision number.

### Who can do this
- Company admins, managers and platform admins. The server refuses anyone else when they dispute, revert, correct or re-issue.
- The Accounting module must be switched on.

### Before you start
- **Send** uses the email address and phone number of the contact in the invoice's **Customer** column. On a weekly invoice that is the plan manager or support coordinator named on the care plan. A contact ProtectorCare creates for them has a name only, so add an email or phone to it first.
- Only an issued weekly invoice that is approved, sent, overdue or rejected can be disputed.
- **Send** isn't shown on a weekly invoice that is still collecting shifts or back in draft after a dispute. Issue or re-issue it first.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Accounting**. The **Invoices** tab opens first. |
| Manager | Sidebar → **Finance insights** → **Accounting**. The **Invoices** tab opens first. |

Page: `/finance?tab=invoices` · Tab: **Invoices** (`?tab=invoices`)

### Steps
1. Open the **Invoices** tab. `→ /finance?tab=invoices`
2. Find the invoice: type in **Search invoices...** or choose a **Status**.
3. To send it to its contact by email and text message, click **Send** on its row.
4. If the payer disputes a weekly invoice, click **Dispute**.
5. Describe the problem in **What is disputed?** and click **Mark disputed**.
6. To correct it, click **Revert to draft**, say why in **Why is it being corrected?** and click **Revert to draft** in the box.
7. Click **Correct lines** and type a **Reason for these corrections**.
8. Change a line's **Qty** or **Rate** and click **Save**, or click the bin icon (**Remove line**) to take the line off.
9. When the dispute is resolved, click **Re-issue as**. The button shows the new number: the original number with -01 added (-02 for a second re-issue).
10. Describe the outcome in **How was the dispute resolved?** and click **Re-issue**.
11. Click **History** to see every dispute, reversion, correction and re-issue of the invoice.

### What you see after
- "Invoice sent via {channels}" — the invoice was handed to the email and SMS services for its contact, and its status becomes sent.
- "{number} marked disputed" — the invoice is on hold with status disputed. It keeps its number.
- "{number} is back in draft. Correct it, then re-issue it as {next}." — it keeps its number and shifts and shows **In correction**. It doesn't collect new shifts: shifts from the same week completed now go on a separate invoice.
- "Line corrected: {before} → {after}. Invoice total {total}." — the line and the invoice total are updated, and the reason is recorded.
- "Line removed. Invoice total {total}. The shift will not be billed again automatically."
- "Re-issued as {number} (was {old number}): {old total} → {new total}." — the invoice is approved again under the new number, dated today and due 14 days later. Draft NDIS claims and the plan-manager review follow the corrected lines.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No email or phone on client record — add contact details first" | The invoice's contact has no email address or phone number. Nothing was sent and the status didn't change. | Add an email address or phone number to that contact, then click **Send** again. |
| "Failed to send invoice" | Sending failed. | Try again. If it keeps failing, contact ProtectorCare support. |
| "Only an issued, unpaid weekly invoice can be disputed (this one is {status})" | The invoice is paid, cancelled or still a draft. | Nothing to dispute. Record a credit note under **Adjustments** if needed. |
| "{n} NDIS claim(s) on {number} have already been submitted or paid. They will NOT be changed by this correction; adjust or cancel them with the NDIA separately." | A warning after **Revert to draft**: some claims for this invoice have left draft. Managers are notified too. | Correct the invoice here, and adjust or cancel those claims with the NDIA yourself. |
| "Quantity and rate must be numbers above zero" | A corrected line has an empty, zero or negative quantity or rate. | Enter numbers above zero. To take the shift off the invoice, remove the line. |
| "This invoice has no billable lines left. Cancel or delete it instead of re-issuing it." | Every line was removed during the correction. | Delete the invoice instead of re-issuing it. |
| "This invoice was already sent to {provider} as {number}. The accounting system still holds that version; update or credit it there." | A warning after re-issue: the earlier version was pushed to your accounting software and is not pushed again. | Update or credit the invoice in your accounting software. |
| "Only managers and admins can change issued invoices" | Your login has no manager or admin role. | Ask a company admin to do it. |

### Rules behind it
- **Send** emails the contact's email address and texts the contact's phone, then sets the invoice to sent. — *Source:* `src/lib/cross-module-automation.ts` · `"partners(name, email, phone)"` ; `src/lib/cross-module-automation.ts` · `"Update invoice status to 'sent'"`
- A weekly invoice's contact is the plan manager, or failing that the support coordinator, named on the care plan. If no contact of that name exists, one is created with the name only. When the plan names neither, the invoice has no contact and **Send** can't send it. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"coalesce(nullif(trim(cp.plan_manager), ''), nullif(trim(cp.support_coordinator), ''))"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Auto-created from care plan billing contact (server-side billing)"`
- The email for an invoice is sent once. Clicking **Send** again, also after a re-issue (which keeps the same invoice), doesn't send a second email. — *Source:* `src/lib/cross-module-automation.ts` · `"invoice-${invoiceId}"` ; `supabase/functions/send-transactional-email/index.ts` · `"if this idempotency key has already been sent (or suppressed), return without"`
- The sent message confirms that the email and SMS were requested, not that they arrived: the channel is counted once the request is made. — *Source:* `src/lib/cross-module-automation.ts` · `"results.push("email");"`
- A dispute needs a reason of at least 5 characters, and only an approved, sent, overdue or rejected weekly invoice can be disputed. — *Source:* `supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql` · `"if inv.status::text not in ('approved', 'sent', 'overdue', 'rejected') then"`
- Only a disputed weekly invoice can go back to draft. It keeps its number and shifts and stops collecting new shifts. — *Source:* `supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql` · `"which keeps its number and shifts and stops it collecting new shifts"`
- A re-issue takes the original number with a two-digit revision, never a new number. — *Source:* `supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql` · `"A re-issue never takes a fresh next_invoice_number."`
- NDIS claims that were submitted, paid or rejected are never changed by a correction. — *Source:* `supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql` · `"paid or rejected claim is NEVER changed."`
- A shift you remove from an invoice is not billed again by the hourly run. You can still bill it with **Add to weekly invoices**. — *Source:* `supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql` · `"sweeper does NOT bill that shift again."`
- The history can't be edited: every dispute, reversion, correction and re-issue is kept with who, when and why. — *Source:* `supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql` · `"public.invoice_revisions is append-only."`

### Not available
> "Invoice sent via {channels}" appears even when the email or text message service fails, because the page doesn't check their answer. An invoice is also emailed only once: clicking **Send** again, including after a re-issue, sends no second email, although the message still says it was sent. (NEW-staff-admin-finance-14)

> A weekly invoice's contact is the plan manager or, failing that, the support coordinator named on the care plan, even though a support coordinator doesn't pay the invoice. A contact ProtectorCare creates for them has a name only, and a care plan that names neither (for example for a self-managed participant) leaves the invoice with no contact, so **Send** can't send it. (NEW-staff-admin-finance-15)

> The **Correct lines** box says to bill a removed shift again from "Shift invoices". That tab is labelled **From Shifts**. (NEW-staff-admin-finance-110)

### Related
- [Change an invoice's status, add an adjustment or delete it](#change-an-invoices-status-add-an-adjustment-or-delete-it)
- [Record a payment or partial payment](#record-a-payment-or-partial-payment)

### Help guide
```help-guide
id: manage-invoice
version: 1
keywords: [invoice, send invoice, email invoice, dispute, re-issue, reissue, revert to draft, correct lines, invoice history]
roles: [platform_admin, company_admin, manager]
modules: [finance]
surface: desktop
route: /finance?tab=invoices
```

## Change an invoice's status, add an adjustment or delete it

### What it's for
Route a draft through approval, mark an invoice sent or rejected, record a credit note or write-off, print a copy, or delete an invoice.

### Who can do this
- Company admins, managers and platform admins. Only these roles can change invoices and payments on the server.
- The Accounting module must be switched on.

### Before you start
- Weekly invoices that are still collecting shifts, or back in draft after a dispute, show no status buttons. Issue or re-issue them first.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Accounting**. The **Invoices** tab opens first. |
| Manager | Sidebar → **Finance insights** → **Accounting**. The **Invoices** tab opens first. |

Page: `/finance?tab=invoices` · Tab: **Invoices** (`?tab=invoices`)

### Steps
1. Open the **Invoices** tab. `→ /finance?tab=invoices`
2. To send a draft through your invoice approval workflow, click **For approval** on its row. This button is on drafts that are not weekly invoices.
3. When you have sent a draft or an issued invoice yourself, click **Mark sent**.
4. When a sent invoice is paid in full, click **Mark paid**, check the amount and click **Record Payment**.
5. If the payer refuses a sent or overdue invoice, click **Reject**. On an invoice that is not weekly, **Dispute** marks it disputed and **Revert to Draft** takes a rejected or disputed one back to draft.
6. To record a credit note, debit note, discount or write-off, click **Adjustments**, then **Add**.
7. Choose the **Type**, enter the **Amount ($)**, explain it in **Reason (min 10 chars)** and click **Save**.
8. To print a signed copy, click **Print**.
9. To delete the invoice, click the bin icon on its row, then click **Delete** in **Delete invoice?**.

### What you see after
- "Sent for approval — track in Approvals → My approvals" — the approvers in your workflow see the request. Approving it doesn't change the invoice: it stays a draft until you mark it sent or send it.
- "Status updated" — the invoice shows its new status.
- "Adjustment recorded" — the adjustment is listed under **Invoice Adjustments**. It doesn't change the invoice total or what is owed.
- "Invoice deleted" — the invoice is soft-deleted and its shifts are freed for billing again: the hourly run picks up completed shifts from the last 60 days. Only a company admin or platform admin can restore it, from Data Recycle.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No invoice approval workflow configured — set one in Approvals → Workflows" | No active invoice approval workflow has a step for this amount, or the request couldn't be started. | Ask whoever manages approvals to set up an invoice workflow in Approvals → Workflows, or mark the invoice sent without approval. |
| "Reason must be at least 10 characters" | The adjustment reason is too short. | Explain the adjustment in at least 10 characters. |
| "Invalid amount" | The adjustment amount is empty or zero. | Enter the amount of the adjustment. |

### Rules behind it
- **Mark sent** moves a draft or approved invoice to sent, and **Mark paid** is offered only on a sent invoice. An overdue invoice is paid with **Partial Pay**. — *Source:* `src/pages/Finance.tsx` · `"approved: "sent","` ; `src/pages/Finance.tsx` · `"sent: "paid","`
- **Mark paid** records a real payment for the outstanding balance. The invoice becomes paid only when its payments cover the total. — *Source:* `src/pages/Finance.tsx` · `"records a real payment for the outstanding balance"` ; `supabase/migrations/20260308152931_a17bda05-ab3a-488a-a611-cb5f6f8e9371.sql` · `"IF total_paid >= inv_total AND inv_total > 0 THEN"`
- Approving an approval request only updates the request; nothing changes the invoice's status. — *Source:* `src/lib/approval-engine.ts` · `"start_approval_workflow"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"UPDATE public.approval_instances SET"`
- Only managers, company admins and platform admins can change invoices, payments and adjustments. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"Money-table writes are restricted to staff."`
- An adjustment is a separate record against the invoice. It doesn't change the invoice's total. — *Source:* `supabase/migrations/20260405113214_c88f89fd-6017-46af-9aec-621f733d5f00.sql` · `"CREATE TABLE IF NOT EXISTS public.invoice_adjustments ("` ; `src/components/finance/InvoiceAdjustmentLog.tsx` · `"insertMutation("invoice_adjustments", {"`
- Deleting an invoice frees its shifts for billing again. Restoring it puts them back, and is refused if a shift has been billed on another invoice since. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"Soft-deleting an invoice frees its shifts for re-billing"` ; `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"This invoice can''t be restored: one of its shifts has been billed on another invoice since it was deleted"`
- The **Invoices** tab lists the 50 most recently created invoices that are not deleted. — *Source:* `src/pages/Finance.tsx` · `".order("created_at", { ascending: false })"`

### Not available
> **For approval** starts an approval request, but approving it never changes the invoice: it stays a draft until you mark it sent or send it. If the request can't be started for any reason, you see the same "No invoice approval workflow configured" message. (NEW-staff-admin-finance-13)

> An adjustment doesn't change the invoice's total or the balance owing. It is kept as a separate record against the invoice. (NEW-staff-admin-finance-16)

> The **Invoices** tab shows only the 50 most recently created invoices, with no sign that older ones are left out. Use **Search invoices...** or **Status** to find an invoice among them. (NEW-staff-admin-finance-11)

### Related
- [Send, dispute, correct or re-issue an invoice](#send-dispute-correct-or-re-issue-an-invoice)
- [Record a payment or partial payment](#record-a-payment-or-partial-payment)

## Record a payment or partial payment

### What it's for
Record money received against an invoice, in full or in part. The invoice turns paid once its payments add up to its total.

### Who can do this
- Company admins, managers and platform admins. Only these roles can record payments on the server.
- The Accounting module must be switched on.

### Before you start
- A weekly invoice must be issued first: one still collecting shifts, or back in draft after a dispute, can't take a payment.
- Paid, cancelled and rejected invoices have no **Partial Pay** button.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Accounting**, then **Partial Pay** on the invoice's row in the **Invoices** tab |
| Manager | Sidebar → **Finance insights** → **Accounting**, then **Partial Pay** on the invoice's row in the **Invoices** tab |

Page: `/finance?tab=invoices` · Tab: **Invoices** (`?tab=invoices`). Payments are listed on `/finance?tab=payments` · Tab: **Payments** (`?tab=payments`). You can also click **Record Payment** at the top of the page and choose the **Invoice**, but that form doesn't show what has already been paid.

### Steps
1. Open the **Invoices** tab. `→ /finance?tab=invoices`
2. Find the invoice and click **Partial Pay** on its row. On a sent invoice you can click **Mark paid** instead, which fills in the whole remaining balance.
3. Check **Already paid** and **Remaining** at the top of the box.
4. Type the **Payment Amount ($)**.
5. Choose the **Method** and type a **Reference** if you have one.
6. Click **Record Payment**.
7. Open the **Payments** tab to see the payment listed. `→ /finance?tab=payments`

### What you see after
- "Payment recorded — invoice paid in full" — the payments now cover the total, and the server marks the invoice paid.
- "Partial payment recorded" — the invoice keeps its status until its payments cover the total.
- "Payment recorded" — shown when you use **Record Payment** at the top of the page.
- The payment is listed on the **Payments** tab with its amount, method, reference and date.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Amount exceeds remaining balance of ${amount}" | The amount is more than what is still owed on the invoice. | Enter the remaining balance or less. |
| "Invalid amount" | The amount is empty, zero or negative. | Type an amount above zero. |
| "Couldn't confirm what has already been paid on this invoice — try again." | The payments already made couldn't be read, so nothing was recorded. | Close the box and try again. |
| "Couldn't load payments already made: {error}" | The box couldn't read the earlier payments, so **Record Payment** stays greyed out. | Close the box and open it again. |

### Rules behind it
- When an invoice's payments add up to its total, the server marks it paid. — *Source:* `supabase/migrations/20260308152931_a17bda05-ab3a-488a-a611-cb5f6f8e9371.sql` · `"IF total_paid >= inv_total AND inv_total > 0 THEN"`
- A weekly invoice still collecting shifts can't take a payment until it is issued, so it isn't offered. — *Source:* `src/pages/Finance.tsx` · `"An open weekly draft is still collecting shifts — it can't take a payment until it is issued."`
- **Partial Pay** reads what has already been paid from the database and refuses an amount above the remaining balance. — *Source:* `src/components/finance/PartialPaymentDialog.tsx` · `"if (numAmount > remaining) throw new Error"`
- **Record Payment** at the top of the page only checks that the amount is at least $0.01. It doesn't stop you recording more than is owed, and the server doesn't either. — *Source:* `src/pages/Finance.tsx` · `"amount: z.coerce.number().min(0.01),"` ; `supabase/migrations/20260308152931_a17bda05-ab3a-488a-a611-cb5f6f8e9371.sql` · `"SELECT COALESCE(SUM(amount), 0) INTO total_paid"`
- The methods are Bank Transfer, Credit Card, Cash, Check and Other. — *Source:* `src/pages/Finance.tsx` · `"method: z.enum(["bank_transfer", "credit_card", "cash", "check", "other"]),"`
- Only managers, company admins and platform admins can record payments. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"RESTRICTIVE policies now"`
- The **Payments** tab lists the 50 most recent payments. — *Source:* `src/pages/Finance.tsx` · `".order("paid_at", { ascending: false }).limit(50)"`

### Not available
> **Record Payment** at the top of the page accepts any amount, even more than is owed, and the server doesn't check either, so an invoice can be overpaid. Use **Partial Pay** on the invoice's row, which refuses more than the balance. (NEW-staff-admin-finance-12)

> The **Payments** tab shows only the 50 most recent payments, and the **Invoice** list in the **Record Payment** form only the 50 most recently created invoices. (NEW-staff-admin-finance-11)

### Related
- [Change an invoice's status, add an adjustment or delete it](#change-an-invoices-status-add-an-adjustment-or-delete-it)

### Help guide
```help-guide
id: record-payment
version: 1
keywords: [payment, paid, partial payment, receipt, record payment, mark paid, balance owing]
roles: [platform_admin, company_admin, manager]
modules: [finance]
surface: desktop
route: /finance?tab=invoices
```

## Create and track a billing run

### What it's for
Batch everything ready to bill for one funding route and period into a run, and track it from Queued to Sent to Completed.

### Who can do this
- Company admins, managers and platform admins. The server refuses anyone else.
- The Accounting module must be switched on for the Finance page.

### Before you start
- The run type's card must show items ready. **New run** is greyed out when there are none.
- The period can't end in the future.
- A run records the batch and its status. You still submit claims and send invoices on their own screens.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Accounting**, then the **Billing runs** tab. Sidebar → **Finance** → **Billing Ops** shows the same runs. |
| Manager | Sidebar → **Finance insights** → **Accounting**, then the **Billing runs** tab |

Page: `/finance?tab=billing` · Tab: **Billing runs** (`?tab=billing`). The same runs are also on `/admin/billing-ops`.

### Steps
1. Open the **Billing runs** tab. `→ /finance?tab=billing`
2. On the card for the run type (**NDIA bulk claim**, **Plan-managed invoices**, **Self-managed invoices** or **Aged-care statements**), click **New run**.
3. Check **From** and **To**. They start at the last full week, or the last full month for aged-care statements.
4. Click **Queue run**.
5. Do the work from the card's link: **Claims**, **From Shifts** or **SaH claims**.
6. Under **Runs**, click **Mark sent** once the batch has gone out.
7. Click **Mark completed** when it is settled, or **Exceptions** if some items came back.

### What you see after
- A message gives the run type, how many items it holds and their value. The run is listed under **Runs** as **Queued**.
- "Run marked {status}." — the run shows its new status. A queued run can also be cancelled with **Cancel**.
- Completed and cancelled runs are closed and show no buttons.
- **Delivered, not yet billed** lists completed shifts from the last 90 days with no claim or invoice, and **Exceptions** counts rejected claims and disputed or held invoices.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing ready to bill for that period." | No ready items for that route fall in the period, or they are already in another run. | Widen the period, or raise the invoices or claims first. |
| "The period can't end in the future." | **To** is after today. | Set **To** to today or earlier. |
| "Check the period dates." | A date is missing, or **To** is before **From**. | Correct the dates. |
| "Only a queued run can be cancelled." | The run has already been marked sent. | Mark it completed, or exceptions, instead. |
| "This run is closed." | The run is completed or cancelled. | Create a new run if you need one. |
| "Only managers can run billing." | Your login has no manager or admin role. | Ask a company admin. |
| "Only managers can see billing runs." | The tab can't show runs to your login. | Ask a company admin. |

### Rules behind it
- **NDIA bulk claim** collects NDIS claims in draft, pending or validated for NDIA-managed participants. **Aged-care statements** collects aged-care claims in the same states. — *Source:* `supabase/migrations/20260927150000_billing_runs.sql` · `"coalesce(c.status, 'draft') in ('draft','pending','validated')"`
- **Plan-managed invoices** and **Self-managed invoices** collect draft or approved invoices for participants on that route, never a weekly invoice that is still collecting shifts. — *Source:* `supabase/migrations/20260927150000_billing_runs.sql` · `"inv.status in ('draft','approved')"` ; `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"Billing runs must never pick up an OPEN weekly draft"`
- An item is in only one run at a time. Cancelling a run frees its items. — *Source:* `supabase/migrations/20260927150000_billing_runs.sql` · `"where r.tenant_id = _tenant and r.status <> 'cancelled'"`
- A run sends nothing. The claim and invoice screens still do the submitting; the run is the batch, the audit trail and the status. — *Source:* `supabase/migrations/20260927150000_billing_runs.sql` · `"screens still do the submitting; the run is the batch, the audit trail and the status."`
- A queued run can be marked sent or cancelled, a sent run completed or exceptions, and an exceptions run sent again or completed. — *Source:* `supabase/migrations/20260927150000_billing_runs.sql` · `"(r.status = 'queued' and _status in ('sent','cancelled'))"`
- The cards count what is ready from the last 90 days. — *Source:* `supabase/migrations/20260927150000_billing_runs.sql` · `"v_from date := current_date - 90"`
- One run is created at a time per organisation, so two people can't batch the same items. — *Source:* `supabase/migrations/20260927150000_billing_runs.sql` · `"one run per tenant at a time, so two people can't batch the same items"`

### Not available
> **Mark sent** on a run doesn't send or lodge anything. NDIS claims would go to the NDIA through the bulk claim file you upload in myplace, because there is no direct PRODA lodgement, and Support at Home claims are staged and sent nowhere (GAP-027). The bulk claim file can't be exported at the moment (NEW-staff-admin-finance-21).

### Related
- [Get completed shifts onto invoices](#get-completed-shifts-onto-invoices)
- [Issue weekly invoices](#issue-weekly-invoices)

### Help guide
```help-guide
id: billing-run
version: 1
keywords: [billing run, batch, bulk claim run, queued, run status, billing ops]
roles: [platform_admin, company_admin, manager]
modules: [finance]
surface: desktop
route: /finance?tab=billing
lead: A billing run records a batch and its status. Marking it sent doesn't send anything.
```

## Check a week's shift costs and issue its invoices

### What it's for
See each completed shift's bill against its SCHADS staff cost for a week, and issue weekly invoices whose week has closed.

### Who can do this
- Managers, company admins and platform admins. The page admits all three roles, but only the manager sidebar links to it.
- The Timesheets module must be switched on.

### Before you start
- Costs use your organisation's SCHADS rates. Until verified rates are set up, the page shows **These costs are provisional**.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Care Operations** → **Costing & invoicing** |
| Company admin or platform admin | No sidebar link. Type `/ops/costing` after your ProtectorCare address. |

Page: `/ops/costing`

### Steps
1. Open **Costing & invoicing**. `→ /ops/costing`
2. Use the arrow buttons beside the week to move back or forward a week.
3. Read **Week revenue**, **Direct cost**, **Margin** and **Draft invoices**.
4. On a shift whose week has closed, click **Issue weekly invoice**. On an older draft invoice for a single shift, the button says **Approve** and the invoice number.

### What you see after
- A message ending "approved — ready for the next billing run" — the invoice was issued (or approved) and a billing run can pick it up.
- "still collecting shifts — issued after the week closes." — the week is still open, so nothing was issued.
- "Nothing left to approve." — the invoice had already been issued.
- Each shift shows where it stands: **On this week's invoice**, **Invoice drafted**, **Issued** and the number, or **Not invoiced — check shift alerts**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{count} could not be issued" | Issuing failed for some invoices. The message gives the reasons. | Fix what the reason names, then try again, or use **Issue now** on the Finance page. |
| "Couldn't load the invoices for these shifts: {error}" | The invoice status for the week didn't load. Each shift shows **Invoice status unavailable**. | Reload the page. |
| "Not invoiced — check shift alerts" | The shift is not on any invoice: billing refused it or hasn't run yet. | Bill it from the **From Shifts** tab on the Finance page, which shows why it was refused. |

### Rules behind it
- The page shows the week's delivered shifts: those that are completed or approved. — *Source:* `src/pages/provider/Costing.tsx` · `"["completed", "approved"].includes"`
- **Issue weekly invoice** issues a weekly draft only once its week has closed. An open week keeps collecting shifts. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"weekly drafts: issued (numbered, downstream fired) once their week has closed; an open week keeps collecting"`
- **Approve** sets an older single-shift draft invoice to approved. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"-- legacy per-shift drafts"`
- Cost and margin are not award-accurate until verified SCHADS rates are set up. — *Source:* `src/pages/provider/Costing.tsx` · `"Cost and margin are not award-accurate until verified SCHADS rates are set up in Settings."`

### Not available
> Company admins and platform admins have no sidebar link to **Costing & invoicing**, and it is not in the Ctrl/Cmd+K list. Type the address instead (GAP-016, NEW-staff-admin-finance-19).

### Related
- [Issue weekly invoices](#issue-weekly-invoices)
- [See shift profitability by worker, client or service](#see-shift-profitability-by-worker-client-or-service)

## See shift profitability by worker, client or service

### What it's for
See what shifts billed against their award staff cost over a date range, grouped by worker, client or service, and where margin is leaking.

### Who can do this
- Managers, company admins and platform admins. Only the manager sidebar links to it.
- The Reporting module must be switched on.

### Before you start
- Costs use your organisation's SCHADS rates. Until verified rates are set up, the page shows **These margins are provisional**.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Finance insights** → **Shift Profitability** |
| Company admin or platform admin | No sidebar link. Type `/finance/profitability` after your ProtectorCare address. |

Page: `/finance/profitability`

### Steps
1. Open **Shift profitability**. `→ /finance/profitability`
2. Set **From** and **To**. The page starts with the last 30 days.
3. Click **By worker**, **By client** or **By service**.
4. Read the totals, then **Margin leakage** and **Worst margin first**.

### What you see after
- Five totals: **Shifts**, **Hours**, **Revenue**, **Staff cost** and **Margin**.
- "These margins are provisional" — shown while your SCHADS rates are not verified. The margins are then not award-accurate.
- **Worst margin first** lists up to 12 workers, clients or services, lowest margin at the top.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load shift profitability." | The figures didn't load. | Reload the page. |
| "No shifts in this period." | No shifts fall between **From** and **To**. | Widen the dates. |

### Rules behind it
- The figures cover every shift dated in the range, whatever its status, up to 2,000 shifts. Unlike **Costing & invoicing**, shifts not yet worked and cancelled shifts are counted too. — *Source:* `src/lib/shift-profit-data.ts` · `".gte("shift_date", from).lte("shift_date", to)"` ; `src/lib/shift-profit-data.ts` · `".limit(2000),"`
- The page starts with the last 30 days. — *Source:* `src/components/finance/ShiftProfitabilityPanel.tsx` · `"useState(isoDaysAgo(30))"`
- The grouped table shows the 12 groups with the lowest margin. — *Source:* `src/components/finance/ShiftProfitabilityPanel.tsx` · `"groupBy(data.rows, dimFn).slice(0, 12)"`
- The page needs the Reporting module and admits managers, company admins and platform admins. — *Source:* `src/App.tsx` · `"<Route path="/finance/profitability" element={<ModuleRoute moduleId="reporting" roles={["platform_admin", "company_admin", "manager"]}>"`

### Not available
> Company admins and platform admins have no sidebar link to **Shift profitability**, and it is not in the Ctrl/Cmd+K list. Type the address instead (GAP-016, NEW-staff-admin-finance-19).

> The figures count every shift dated in the range, including shifts not yet worked and cancelled shifts, so **Revenue** and **Margin** can include work that never happened. **Costing & invoicing** counts only completed and approved shifts. (NEW-staff-admin-finance-18)

### Related
- [Check a week's shift costs and issue its invoices](#check-a-weeks-shift-costs-and-issue-its-invoices)

## Export invoices to Xero or sync your accounting software

### What it's for
Download the invoice list as a Xero import file, or connect Xero, QuickBooks Online or MYOB to push invoices as drafts and pull their status back.

### Who can do this
- Company admins, managers and platform admins.
- The Accounting module must be switched on.

### Before you start
- **Export to Xero** covers the invoices loaded on the **Invoices** tab: the 50 most recently created, whatever their status.
- **Connect** works only after ProtectorCare has registered its app with that provider.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Accounting**, then **Export to Xero** or **Accounting sync** at the top |
| Manager | Sidebar → **Finance insights** → **Accounting**, then **Export to Xero** or **Accounting sync** at the top |

Page: `/finance?tab=invoices`

### Steps
1. Open the Finance page. `→ /finance?tab=invoices`
2. Click **Export to Xero** to download the CSV file.
3. Import the file into Xero as sales invoices, and confirm the account code and the date format in Xero's import wizard.
4. To connect your accounting software instead, click **Accounting sync**.
5. Click **Connect** beside **Xero**, **QuickBooks Online** or **MYOB**, and sign in to the provider when it asks.
6. When you are back on the Finance page, click **Accounting sync** again and click the sync icon (**Push + pull now**).

### What you see after
- "Xero CSV: {n} invoice(s), {m} line(s)" — the file is downloaded. When invoices were skipped, the message adds how many, and a second message names the first one.
- "{provider} connected" — the provider shows its organisation name and **Two-way sync active**.
- "Synced — {n} pushed, {m} updated" — invoices were created as drafts in the provider, and statuses were brought back.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Invoice {number} skipped — missing {fields}." | That invoice lacks a contact, number, invoice date, due date or line, so it was left out of the file. | Fill in what is missing and export again. |
| "That provider isn't set up yet — an admin needs to register the app and set its client id/secret." | ProtectorCare hasn't registered its app with that provider. | Contact ProtectorCare support, or use **Export to Xero**. |
| "{provider} connection failed — please try again" | Signing in to the provider didn't finish. | Click **Connect** again. |
| "Connect this provider first." | The provider isn't connected. | Click **Connect** first. |
| "Sync failed." | The sync didn't finish, for example because the provider asked you to sign in again. | Try again. If the provider shows an error under its name, disconnect and connect again. |

### Rules behind it
- **Export to Xero** uses account code 200 and GST Free Income unless a line's GST treatment maps to another Xero tax type. — *Source:* `src/pages/Finance.tsx` · `"defaultAccountCode: "200", defaultTaxType: "GST Free Income""`
- An invoice missing a contact, number, date, due date or lines is skipped and reported, never guessed. — *Source:* `src/lib/xero-export.ts` · `"Fail-closed: invoices missing a required field"`
- Each sync pushes up to 25 invoices not pushed before (drafts, sent, approved and overdue, never a weekly invoice still collecting shifts) and checks the status of up to 50 pushed invoices. — *Source:* `supabase/functions/accounting/sync.ts` · `"const PUSH_CAP = 25, PULL_CAP = 50;"` ; `supabase/functions/accounting/sync.ts` · `".in("status", ["draft", "sent", "approved", "overdue"])"`
- An invoice already pushed is never pushed again, so a correction or re-issue must be made in the accounting software too. — *Source:* `supabase/functions/accounting/sync.ts` · `".is("external_id", null)"`
- A status brought back from Xero replaces the status here: paid there becomes paid here without a payment on the **Payments** tab, and voided or deleted becomes cancelled. — *Source:* `supabase/functions/_shared/accounting/xero.ts` · `"PAID: "paid", AUTHORISED: "sent", VOIDED: "cancelled", DELETED: "cancelled""`
- Nothing syncs on a schedule, even though a connected provider shows **Two-way sync active**. Invoices are pushed and statuses pulled when you click the sync icon. — *Source:* `src/components/finance/AccountingIntegrationDialog.tsx` · `"title="Push + pull now""`

### Not available
> A connected provider shows **Two-way sync active**, but nothing syncs on a schedule: invoices are pushed and statuses pulled back only when you click **Push + pull now**. An invoice marked paid in Xero becomes paid here with no payment on the **Payments** tab. (NEW-staff-admin-finance-17)

> **Export to Xero** covers only the 50 most recently created invoices, the ones loaded on the **Invoices** tab. (NEW-staff-admin-finance-11)

### Related
- [Send, dispute, correct or re-issue an invoice](#send-dispute-correct-or-re-issue-an-invoice)
