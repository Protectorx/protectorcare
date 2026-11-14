---
title: Payroll
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [payroll]
routes: [/payroll, /payroll?tab=payroll-runs, /payroll?tab=shift-pay, /payroll?tab=super, /payroll?tab=payslips, /payroll?tab=bank-payments, /payroll?tab=schads-rates, /payroll?tab=award-cutover]
sources:
  - src/pages/Payroll.tsx
  - src/components/client-management/SchadsCutoverTab.tsx
  - src/components/client-management/SchadsRatesManager.tsx
  - src/lib/schads-cutover.ts
  - src/lib/schads-engine.ts
  - src/lib/payroll-engine.ts
  - src/components/payroll/PayrollCorrections.tsx
  - src/components/payroll/PayslipEmailCell.tsx
  - src/lib/email-delivery.ts
  - src/components/payroll/PayrollBankPayments.tsx
  - src/components/finance/SuperBatchManager.tsx
  - src/lib/super-provider-adapter.ts
  - src/components/ConfirmActionDialog.tsx
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/lib/module-tiers.ts
  - src/lib/payg-tax.ts
  - src/components/ProtectedRoute.tsx
  - src/App.tsx
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20261019101000_schads_mapping_for_new_workers_and_award_rates.sql
  - supabase/migrations/20260929050000_payroll_lock_server_pay.sql
  - supabase/migrations/20260929000100_audit_money_write_security.sql
  - supabase/migrations/20260926160000_payslip_complete.sql
  - supabase/functions/deliver-payslips/index.ts
  - supabase/functions/submit-super-batch/index.ts
covers: [schads-rates, award-cutover, payroll-run]
gaps: [NEW-staff-admin-people-32, NEW-staff-admin-people-33, NEW-staff-admin-people-51, NEW-staff-admin-people-52, NEW-staff-admin-people-53, NEW-staff-admin-people-54, NEW-staff-admin-people-55]
status: current
last_verified: 444becf
---

# Payroll

The Payroll page works out your workers' pay from SCHADS Award rates. A pay run is generated from
attendance for the dates you pick, previewed, created as a draft, approved and locked, and then marked
as paid once you have paid the workers from your bank. PAYG tax and super are worked out for each
worker. Before the first run, each worker's award classification is confirmed on the Award Cutover tab,
and an organisation that still prices pay on provisional rates is cut over to the award rates there.
Payroll is part of the Enterprise plan.

> Not available: ProtectorCare doesn't move money or lodge super. You pay the net pay from your own bank
> and lodge super with your clearing house or fund yourself. The Bank Payments and Super tabs only keep
> a record (NEW-staff-admin-people-53).

## Classify workers and cut over to SCHADS award rates

### What it's for
Confirm each worker's SCHADS award classification, and move your organisation from provisional rates onto the award rates if it still uses them.
Payroll prices a worker on their confirmed classification.

### Who can do this
- Company admins, managers and platform admins. The Payroll page admits only these roles, and the Payroll module must be switched on for your organisation. Payroll is an Enterprise add-on.
- The server lets only a manager, company admin or platform admin of your organisation confirm a classification or cut over. Auditor logins can't load award rates or add missing workers.

### Before you start
- Know each worker's award stream, level, pay point, and whether they're full-time, part-time or casual. Levels are never filled in for you.
- Workers in a PRTCAS subcontractor space don't need a classification: their subcontractor pays them, never your payroll.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** → **Award Cutover** tab |
| Manager | Sidebar → **Human Resources** → **Payroll** → **Award Cutover** tab |

Page: `/payroll?tab=award-cutover` · Tab: **Award Cutover** (`?tab=award-cutover`)

### Steps
1. Open **Payroll** from the sidebar (under **Finance** for company admins, under **Human Resources** for managers). `→ /payroll`
2. Open the **Award Cutover** tab. `→ /payroll?tab=award-cutover`
3. If the tab says **No SCHADS award rates loaded**, click **Load award rates**.
4. If the tab says some active workers have no classification yet, click **Add missing workers**.
5. In a worker's row, choose their stream in **Set stream**, for example **SACS (community services)**, **Home care — disability**, **Home care — aged** or **Crisis accommodation**.
6. Type their level (1 to 8) in the **Level** box and their pay point in the **Pay point** box.
7. Choose **FT / PT** or **Casual** in **Set type**.
8. Click **Save** in the row.
9. Check the hourly rate in the **Award rate** column, then click **Confirm**.
10. Repeat for each worker until the count next to **Worker classifications** shows every worker confirmed.
11. If **Cut over to award rates** is shown, click it once every worker is confirmed.
12. Click **Confirm cutover**.

### What you see after
- "Classification confirmed." — the row shows **Confirmed** and its boxes are greyed out. Payroll uses this classification from the next run you generate. To change it, click **Reopen**, which makes it provisional again.
- "Cut over to award rates — {n} rates activated, {m} provisional rates retired. Payroll now prices on the award." — the tab now shows **On SCHADS award rates**, and pay runs can be generated. The provisional rates are kept for the record.
- "SCHADS award rates loaded ({n} rates) and active — payroll can price on the award." — shown after **Load award rates**.
- "{n} worker classification(s) added — set each one's stream and level, then confirm." — shown after **Add missing workers**.
- If your organisation is already on the award rates, there is no cutover button: you only confirm each worker.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load the award classifications." | The tab couldn't read your workers' classifications or award rates. The reason follows the message. | Reload the page. If it keeps happening, contact ProtectorCare support. |
| "No award rates could be loaded — contact support." | No award rate schedule was available to load for your organisation. | Contact ProtectorCare support. |
| "Couldn't load award rates: {reason}" | The server refused or failed to load the rates. An auditor login is refused. | Sign in as a manager or admin and try again, or contact ProtectorCare support. |
| "Couldn't add the missing classifications: {reason}" | The server couldn't create the missing rows. | Try again, or contact ProtectorCare support. |
| "Set the {fields} first" | The hover text on a greyed-out **Confirm**: the row is missing a stream, level, pay point or employment type. | Fill in what's missing, click **Save**, then **Confirm**. |
| "Save first" | The hover text on a greyed-out **Confirm**: you changed the row but haven't saved it. | Click **Save**, then **Confirm**. |
| "no rate" | There's no award rate for that stream, level, pay point and employment type, so the row can't be confirmed. | Check the classification. If it's right, contact ProtectorCare support. |
| "{n} active worker(s) have no confirmed classification — confirm all before cutover" | The server found active worker records without a confirmed classification. | Confirm every worker on the tab and try again. If every listed worker is confirmed, see Not available below. |
| "a confirmed classification has no matching award rate — re-check before cutover" | A confirmed worker's classification no longer matches an award rate. | Click **Reopen** on that worker, correct the classification, **Save** and **Confirm** again. |
| "award rates for stream(s) [{streams}] are not verified against the current Fair Work pay guide — verify before cutover" | The award rates for those streams haven't been checked against the current pay guide. There's no screen to do this. | Contact ProtectorCare support. |
| "no dormant award rates to activate for this organisation — is it already cut over?" | There are no switched-off award rates waiting to be switched on. | Reload the page. If it shows **On SCHADS award rates**, no cutover is needed. Otherwise contact ProtectorCare support. |

### Rules behind it
- A classification can be confirmed only when the stream, level, pay point and employment type are all set and an award rate exists for that combination. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"RAISE EXCEPTION 'Set the worker''s % before confirming the classification'"` ; `src/components/client-management/SchadsCutoverTab.tsx` · `"disabled={busy || dirty || missing.length > 0 || resolvedRate == null}"`
- Saving a row always leaves it provisional, so it has to be confirmed after every change. — *Source:* `src/components/client-management/SchadsCutoverTab.tsx` · `"employment_type: m.employment_type, status: "provisional""`
- A pay run prices each worker on their confirmed classification. Without one, it uses the level on the worker's employee record. — *Source:* `src/lib/payroll-engine.ts` · `"schadsLevel: map?.classification_level ?? emp?.schads_level ?? 0,"`
- A confirmed worker is priced only on their own award stream's rate, never on another stream's. — *Source:* `src/lib/schads-engine.ts` · `"if (opts?.stream) return lookup(opts.stream);"`
- The cutover button can be used only when every listed worker is confirmed and no active worker is missing from the list. — *Source:* `src/lib/schads-cutover.ts` · `"const allConfirmed = rows > 0 && confirmed === rows && missingRows === 0;"`
- Cutting over switches the award rates on and retires the provisional rates. The provisional rates are kept, not deleted. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"UPDATE public.schads_pay_rates SET is_active = false, superseded_at = now(), updated_at = now()"`
- Every confirmed worker's award rate must have been verified against the Fair Work pay guide before the cutover is allowed. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"AND r.verified_at IS NOT NULL);"`
- Award rates are loaded switched off only for an organisation that still prices on provisional rates, and the cutover switches them on. Otherwise they are switched on as soon as they're loaded. — *Source:* `supabase/migrations/20261019101000_schads_mapping_for_new_workers_and_award_rates.sql` · `"A tenant still pricing on active legacy rates goes through the cutover flow: dormant."`
- **Add missing workers** creates rows only for active workers who haven't been removed and aren't in a PRTCAS subcontractor space. — *Source:* `supabase/migrations/20261019101000_schads_mapping_for_new_workers_and_award_rates.sql` · `"where e.tenant_id = v_tenant and e.is_active and e.deleted_at is null and e.subcontractor_entity_id is null"`
- Auditor logins can't load award rates. — *Source:* `supabase/migrations/20261019101000_schads_mapping_for_new_workers_and_award_rates.sql` · `"raise exception 'Only managers and admins can load award rates'"`

### Not available
> The cutover counts every worker record still marked active that has no confirmed classification, including workers you have removed and workers in a PRTCAS subcontractor space. The tab's worker count leaves those workers out, so it can show every worker confirmed while the cutover is refused with "active worker(s) have no confirmed classification". If that happens, contact ProtectorCare support (NEW-staff-admin-people-54).

### Related
- Guide `run-payroll` · [Generate, approve and pay a payroll run](#generate-approve-and-pay-a-payroll-run)
- Guide `set-schads-level` · [Set a worker's SCHADS level and employment type](employees.md#set-a-workers-schads-level-and-employment-type)
- [Check the rates on the SCHADS Rates tab](#check-the-rates-on-the-schads-rates-tab)

### Help guide
```help-guide
id: award-cutover
version: 1
keywords: [award cutover, classification, schads, stream, pay point, level, confirm classification, award rates, load award rates]
roles: [platform_admin, company_admin, manager]
modules: [payroll]
surface: desktop
route: /payroll?tab=award-cutover
```

## Generate, approve and pay a payroll run

### What it's for
Work out a pay period's wages, PAYG tax and super from SCHADS award rates, check them, lock them, then record that the workers were paid.
Nothing is saved until you create the run, and nobody is paid from a draft.

### Who can do this
- Company admins, managers and platform admins, with the Payroll module switched on (Enterprise plan).
- The server accepts pay run changes only from a manager, company admin or platform admin of your organisation.

### Before you start
- Your organisation must be on SCHADS award rates: the **Award Cutover** tab shows **On SCHADS award rates**.
- Confirm each worker's classification on **Award Cutover**. A worker without one is priced on the level on their employee record, and if there is no level their hours aren't paid.
- Pick the dates of one fortnight. Tax is worked out as if every run covers a fortnight.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** |
| Manager | Sidebar → **Human Resources** → **Payroll** |

Page: `/payroll` · Tab: **Payroll Runs** (`?tab=payroll-runs`)

### Steps
1. Open **Payroll** from the sidebar (under **Finance** for company admins, under **Human Resources** for managers). `→ /payroll`
2. Click **Generate Payroll Run** at the top of the page.
3. Choose the first day of the period in **Period Start** and the last day in **Period End**.
4. Click **Preview (dry run — nothing saved)** and check each worker's hours, leave, gross, tax, super and net.
5. Click **Create payroll run (draft — needs approval before pay)**.
6. On the **Payroll Runs** tab, read any warnings above the new run's entries and check the entries.
7. Click **Approve & Lock**.
8. Click **Yes, approve & lock**.
9. Pay each worker's net pay from your bank.
10. Click **Mark as Paid**.
11. Click **Yes, mark as paid**.

### What you see after
- "Payroll {run} created with {n} employees" — the run is saved as a draft and selected under **Payroll Runs**. Nobody has been paid.
- "Payroll approved — {n} accounting bill(s) booked in Finance" — the run is locked, and its wage, PAYG and super bills are booked in Finance. Only a manager or admin can change an entry now, with **Correct**, which records who, when, why and the values before and after.
- "Payroll marked as paid" — the run's status is paid, and ProtectorCare queues a payslip email to each worker who has an email address. The **Payslip email** column shows how each one went.
- Workers can see their payslip for the run in the phone app once the run is approved.
- The run's super is listed on the **Superannuation** tab as soon as the run is created.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{module} is not switched on" | The Payroll module isn't switched on for your organisation. It is part of the Enterprise plan. | Ask a company admin to switch Payroll on. |
| "Payroll can't run yet: {problem}. {next step}" | Your organisation isn't on SCHADS award rates yet. The message says why: no award rates are loaded, they are loaded but not switched on, or it still prices pay on provisional rates. | Open **Award Cutover**. Click **Load award rates** if none are loaded; otherwise confirm every worker and click **Cut over to award rates**. Then preview again. |
| "Nothing payable this period — no attendance, no paid leave, and no pending cancellation pay" | No worker has a completed check-in and check-out, approved paid leave or cancellation pay owed in those dates. | Check the dates in **Period Start** and **Period End**. |
| "Payroll {run} created (draft) — {n} worker(s) have hours with no SCHADS rate" | Some hours couldn't be priced. They aren't paid, and the run can't be approved. | Fix those workers' classifications, discard this draft, then generate the run again. |
| "Some hours could not be priced — fix them before approving" | The hover text on a greyed-out **Approve & Lock**: the run has hours with no SCHADS rate. | Fix the classifications, click **Discard draft**, then generate the run again. |
| "{n} worker(s) need their tax checked" | Those workers have no tax file number declaration on file, declined to quote a TFN, or applied for one too long ago. Each name shows the reason. | Ask them to complete the TFN declaration in the worker app, or [record their paper form](onboarding-and-profile-changes.md#record-a-workers-paper-tax-file-number-declaration) on **Onboarding Approvals** if they are listed there. Despite the message, the employee file has no place for it (NEW-staff-admin-people-32). |
| "Payroll approved, but the wage/tax/super bills were not found in Finance." | The run is approved and locked, but the bills weren't booked in Finance. | Check Finance → Invoices before you pay the workers. |
| "Payroll was not approved: the run is no longer a draft, or you don't have permission to approve payroll." | Someone else approved or discarded the run, or your login can't approve payroll. | Reload the page and check the run's status. |
| "Payroll was not marked paid: the run is not approved, or you don't have permission to pay payroll." | The run isn't approved, or your login can't change payroll. | Reload the page and check the run's status. |
| "Payslip emails were not sent: {reason}" | The run is marked paid, but the payslip emails couldn't be queued. | Click **Send** or **Resend** in the **Payslip email** column for each worker. |

### Rules behind it
- A run won't start until your organisation's active SCHADS rates are the award rates. — *Source:* `src/lib/payroll-engine.ts` · `"if (!readiness.cutOver) throw new Error(payrollBlockedMessage(readiness));"`
- The run can be created only after a preview that has at least one worker in it. Changing either date clears the preview. — *Source:* `src/pages/Payroll.tsx` · `"disabled={!dryRunResult || dryRunResult.entries.length === 0 || generateRun.isPending}"` ; `src/pages/Payroll.tsx` · `"setGenPeriodStart(e.target.value); setDryRunResult(null);"`
- No rate is ever guessed. Hours with no SCHADS rate are unpaid, and the server refuses to approve a run that has any. — *Source:* `src/pages/Payroll.tsx` · `"disabled={approveMutation.isPending || unpricedEntries.length > 0}"` ; `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"PAYROLL_NEEDS_REVIEW: run % has worked hours that could not be priced"`
- A run is always created as a draft and moves forward only: draft, then approved, then paid. Once approved, its totals and entries are locked. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"PAYROLL_LOCKED: a payroll run is created as a draft and approved afterwards"` ; `src/lib/payroll-engine.ts` · `".eq("status", "draft")"`
- Approving books the wage, PAYG and super bills in Finance. — *Source:* `src/pages/Payroll.tsx` · `"Approving locks the run and books the wage, PAYG and super bills in Finance."`
- Super is worked out at 12% of gross pay. — *Source:* `src/lib/payroll-engine.ts` · `"const DEFAULT_SUPER_RATE = 0.12;"`
- PAYG tax is worked out as if each run covers a fortnight, whatever dates you pick. — *Source:* `src/lib/payroll-engine.ts` · `"const periodsPerYear = config.periodsPerYear ?? 26; // fortnightly default"`
- Approved paid leave is valued at 8 hours a day. Annual leave gets a flat 17.5% loading, and casuals get no paid leave. — *Source:* `src/lib/payroll-engine.ts` · `"const hrs = days * 8;"` ; `src/lib/payroll-engine.ts` · `"const ANNUAL_LEAVE_LOADING = 0.175;"` ; `src/pages/Payroll.tsx` · `"casuals excluded"`
- Workers in a PRTCAS subcontractor space are never paid through your pay run: their subcontractor pays them. — *Source:* `src/lib/payroll-engine.ts` · `"which workers are paid by their subcontractor"`
- A worker with no tax file number declaration on file is taxed at resident rates with the tax-free threshold assumed. — *Source:* `src/lib/payg-tax.ts` · `"no TFN declaration on file — resident rates with the tax-free threshold assumed"`
- Each worker's super for the run is due on the run's last day. — *Source:* `src/lib/payroll-engine.ts` · `"const superDueDate = periodEnd;"`
- Workers see a run's payslip once the run is approved. — *Source:* `supabase/migrations/20260926160000_payslip_complete.sql` · `"and pr.approved_at is not null"`
- Payroll is a premium add-on, available only on the Enterprise plan. — *Source:* `src/lib/module-tiers.ts` · `""payroll", "auditor-portal", "field-service","` ; `src/lib/module-tiers.ts` · `"return plan === "enterprise";"`
- Only managers, company admins and platform admins can write pay runs, entries, payslips and super records. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"'payments', 'payroll_runs', 'payroll_entries', 'payslips', 'super_records', 'super_batches',"`

### Not available
> You can't choose a weekly or monthly pay frequency. Every run withholds PAYG as if it covers a fortnight, so a run for a week or a month withholds the wrong amount of tax (NEW-staff-admin-people-55).

> A worker with no TFN declaration on file is taxed at resident rates with the tax-free threshold, although the worker's TFN form says the law requires the top rate without a TFN. A domain reviewer has yet to check this, so record each worker's declaration before you run payroll (NEW-staff-admin-people-33).

### Related
- Guide `award-cutover` · [Classify workers and cut over to SCHADS award rates](#classify-workers-and-cut-over-to-schads-award-rates)
- [Discard a draft payroll run](#discard-a-draft-payroll-run)
- [Print or email a worker's payslip from a pay run](#print-or-email-a-workers-payslip-from-a-pay-run)
- [Record a worker's paper tax file number declaration](onboarding-and-profile-changes.md#record-a-workers-paper-tax-file-number-declaration)

### Help guide
```help-guide
id: run-payroll
version: 1
keywords: [payroll, pay run, payslips, super, approve and lock, mark as paid, generate payroll, dry run, wages]
roles: [platform_admin, company_admin, manager]
modules: [payroll]
surface: desktop
route: /payroll
```

## Discard a draft payroll run

### What it's for
Delete a draft pay run that is wrong so you can generate it again.
Use it after fixing hours that couldn't be priced. Nobody has been paid from a draft.

### Who can do this
- Company admins, managers and platform admins. **Discard draft** is shown only to these roles, and only on a draft run.

### Before you start
- The run must still be a draft. An approved or paid run can't be discarded: a manager or admin changes its entries with **Correct** instead.
- Have a reason ready. It must be at least 10 characters.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** → **Payroll Runs** tab |
| Manager | Sidebar → **Human Resources** → **Payroll** → **Payroll Runs** tab |

Page: `/payroll?tab=payroll-runs` · Tab: **Payroll Runs** (`?tab=payroll-runs`)

### Steps
1. Open **Payroll** and stay on the **Payroll Runs** tab. `→ /payroll?tab=payroll-runs`
2. Click the draft run in the list.
3. Click **Discard draft**.
4. Type why the draft is being discarded in the box.
5. Click **Discard draft** in the box.

### What you see after
- "Draft {run} discarded — its hours, reimbursements and adjustments are available to the next run" — the run, its entries and its super records are deleted. Corrections from paid runs, cancellation pay and travel reimbursements it held go back to waiting for the next run.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Draft not discarded: {reason}" | The server refused. For example, the run was approved in the meantime. | Reload the page. If the run is approved, its entries can only be changed with **Correct**. |

### Rules behind it
- Only a draft run can be discarded. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"PAYROLL_LOCKED: run % is % and cannot be discarded"`
- The reason must be at least 10 characters, in the browser and on the server. — *Source:* `src/components/payroll/PayrollCorrections.tsx` · `"disabled={mutation.isPending || reason.trim().length < MIN_REASON}"` ; `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"if length(v_reason) < 10 then raise exception 'reason_required"`
- Discarding hands back what the draft had picked up, such as travel reimbursements, so the next run includes them. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"update public.km_reimbursements set added_to_payroll = false, payroll_run_id = null"`
- Each discard is recorded in the audit log with its reason. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"'payroll_run_discarded'"`

### Related
- [Generate, approve and pay a payroll run](#generate-approve-and-pay-a-payroll-run)

## Print or email a worker's payslip from a pay run

### What it's for
Open a worker's payslip for a run to print or save it, or email it to them again.

### Who can do this
- Company admins, managers and platform admins, with the Payroll module switched on.

### Before you start
- **Send** and **Resend** appear only once the run is approved or paid.
- The worker needs an email address on their employee record. Otherwise the column shows **No email on file**.
- Allow pop-ups for ProtectorCare in your browser: the payslip opens in a new tab.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** → **Payroll Runs** tab |
| Manager | Sidebar → **Human Resources** → **Payroll** → **Payroll Runs** tab |

Page: `/payroll?tab=payroll-runs` · Tab: **Payroll Runs** (`?tab=payroll-runs`)

### Steps
1. Open **Payroll** and stay on the **Payroll Runs** tab. `→ /payroll?tab=payroll-runs`
2. Click the run in the list.
3. In the worker's row, click **Payslip**. It opens in a new tab with your browser's print dialog.
4. To email it, click **Send** in the **Payslip email** column, or **Resend** if it was sent before.

### What you see after
- "Payslip email: {outcome}" — for example "Email queued." The column shows the email's status.
- If ProtectorCare's outbound email isn't set up, the message adds "Outbound email is not configured yet, so it will not be delivered until it is."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pop-up blocked — allow pop-ups for this site to view the payslip." | Your browser blocked the new tab. | Allow pop-ups for ProtectorCare, then click **Payslip** again. |
| "Payslip not generated: {reason}" | The payslip couldn't be built. | Try again. If it keeps happening, contact ProtectorCare support. |
| "Not sent: this worker has no email address on file." | The worker's employee record has no email address. | Add their email address to their employee record, then click **Send**. |
| "Payslip email not queued: {reason}" | The email couldn't be queued. | Try again later. |
| "Payslips can only be sent for an approved or paid run." | The run isn't approved or paid. | Reload the page and check the run's status. Approve it first if it is still a draft. |

### Rules behind it
- Payslip emails are sent only for an approved or paid run. — *Source:* `supabase/functions/deliver-payslips/index.ts` · `"if (!["approved", "paid", "finalised"].includes(String(run.status)) || !run.approved_at) {"`
- The first send is matched with the automatic pay-day email, so a worker doesn't get it twice. **Resend** always sends a new email. — *Source:* `src/components/payroll/PayslipEmailCell.tsx` · `"Never sent before → the normal (deduplicated) send"` ; `src/components/payroll/PayslipEmailCell.tsx` · `"A re-send is a deliberate new"`

### Related
- [Generate, approve and pay a payroll run](#generate-approve-and-pay-a-payroll-run)
- [Create a manual payslip](#create-a-manual-payslip)

## Create a manual payslip

### What it's for
Record a payslip by hand, with a gross amount and deductions you type in.
No tax or super is worked out for it, and it isn't part of a pay run.

### Who can do this
- Company admins, managers and platform admins, with the Payroll module switched on.

### Before you start
- The employee must be active and not removed. Only those employees are in the list.
- Only one payslip can exist for an employee and a period.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** |
| Manager | Sidebar → **Human Resources** → **Payroll** |

Page: `/payroll` · Tab: **Payslips** (`?tab=payslips`)

### Steps
1. Open **Payroll** from the sidebar. `→ /payroll`
2. Click **Manual Payslip** at the top of the page.
3. Choose the employee in **Select employee**.
4. Choose the dates in **Period Start** and **Period End**.
5. Type the amounts in **Gross salary** and **Deductions**, and check the net amount shown below them.
6. Click **Create**.

### What you see after
- "Payslip created" — the payslip is listed on the **Payslips** tab. Its net is the gross less the deductions.
- The worker also sees it with their pay slips in the phone app.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "A payslip already exists for this employee and period." | There is already a payslip for that employee with the same dates. | Check the **Payslips** tab, or choose different dates. |
| "Enter the gross salary and deductions" | One of the amount boxes is empty or isn't a number. | Type a number in both boxes. |
| "Failed to create payslip" | The payslip couldn't be saved. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Only one payslip can exist per employee per period. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"create unique index if not exists uq_payslips_employee_period"` ; `src/pages/Payroll.tsx` · `"e?.code === "23505""`
- The net is the gross less the deductions. Nothing else is worked out. — *Source:* `src/pages/Payroll.tsx` · `"net_salary: gross - ded,"`
- Workers see manual payslips alongside their pay run payslips in the phone app. — *Source:* `supabase/migrations/20260926160000_payslip_complete.sql` · `"'manual'::text"`

### Not available
> The **Payslips** tab lists only manual payslips. Pay runs never add payslips there, although its empty message says marking a run paid does. To see or print a payslip from a run, open the run on **Payroll Runs** and click **Payslip** in the worker's row (NEW-staff-admin-people-52).

### Related
- [Print or email a worker's payslip from a pay run](#print-or-email-a-workers-payslip-from-a-pay-run)

## Check the rates on the SCHADS Rates tab

### What it's for
See the hourly rates and penalty loadings that are switched on for your organisation's payroll.
To load the SCHADS award rates, use **Load award rates** on the Award Cutover tab, not this tab.

### Who can do this
- Company admins, managers and platform admins, with the Payroll module switched on.

### Before you start
- Award rates are loaded and switched on from the **Award Cutover** tab.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** → **SCHADS Rates** tab |
| Manager | Sidebar → **Human Resources** → **Payroll** → **SCHADS Rates** tab |

Page: `/payroll?tab=schads-rates` · Tab: **SCHADS Rates** (`?tab=schads-rates`)

### Steps
1. Open **Payroll** from the sidebar. `→ /payroll`
2. Open the **SCHADS Rates** tab. `→ /payroll?tab=schads-rates`
3. Read each rate's **Level**, **Description** and **Base Rate**, and its **Sat**, **Sun**, **PH**, **Evening** and **Sleepover** columns.

### What you see after
- The table under **SCHADS Award Pay Rates** lists only the rates that are switched on. It has no stream or employment type column, so after the award cutover the same level can appear more than once.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No SCHADS rates configured." | No rates are switched on for your organisation. | Open **Award Cutover** and click **Load award rates**. Don't use **Load Default Rates** (see Not available). |

### Rules behind it
- The table shows only switched-on rates. — *Source:* `src/components/client-management/SchadsRatesManager.tsx` · `".eq("is_active", true)"`
- **Load Default Rates** is shown only when no rates are switched on, and it loads the provisional placeholder scale, not the award. — *Source:* `src/components/client-management/SchadsRatesManager.tsx` · `"{rates.length === 0 && ("` ; `src/components/client-management/SchadsRatesManager.tsx` · `"source: "legacy","`
- Payroll refuses to run while any provisional rate is switched on. — *Source:* `src/lib/schads-engine.ts` · `"still resolving provisional (non-award) legacy rates — complete the award cutover before running pay"`
- **Add Rate** adds a rate to the same placeholder scale, not to an award stream. — *Source:* `src/components/client-management/SchadsRatesManager.tsx` · `"source: "tenant_override","`
- **Load award rates** on the Award Cutover tab is offered only while no award rates and no provisional rates are loaded. — *Source:* `src/lib/schads-cutover.ts` · `"if (readiness.awardLoaded === 0 && readiness.legacyActive === 0) {"`

### Not available
> **Load Default Rates** loads a provisional placeholder scale, although its message says "SCHADS Award rates loaded (FY2025-26)". Payroll refuses to run on those rates. If no award rates were loaded before, the **Award Cutover** tab then stops offering **Load award rates**, so the award rates can't be loaded from the app. **Add Rate** adds to the same placeholder scale and doesn't change the pay of a worker whose classification is confirmed. If you have already used either, contact ProtectorCare support (NEW-staff-admin-people-51).

### Related
- [Classify workers and cut over to SCHADS award rates](#classify-workers-and-cut-over-to-schads-award-rates)

## Check shift pay on the Shift Pay (SCHADS) tab

### What it's for
See the pay worked out for each completed shift, and fix the shifts whose pay couldn't be worked out.
The number on the tab counts the shifts whose pay needs review.

### Who can do this
- Company admins, managers and platform admins, with the Payroll module switched on.
- The server accepts **Recalculate** only from a manager, company admin or platform admin of your organisation.

### Before you start
- Pay is worked out on the server when a shift is marked completed. A shift that isn't completed has no row here.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** → **Shift Pay (SCHADS)** tab |
| Manager | Sidebar → **Human Resources** → **Payroll** → **Shift Pay (SCHADS)** tab |
| Manager or company admin with a "Shift pay needs review" notification | The notification's link opens the tab. |

Page: `/payroll?tab=shift-pay` · Tab: **Shift Pay (SCHADS)** (`?tab=shift-pay`)

### Steps
1. Open **Payroll** from the sidebar. `→ /payroll`
2. Open the **Shift Pay (SCHADS)** tab. `→ /payroll?tab=shift-pay`
3. Read each shift's **Status**. A shift that shows **Needs review** also shows why, and its **Pay** reads "not priced".
4. Fix the cause it names (see If something goes wrong).
5. Click **Recalculate** on the shift's row.

### What you see after
- "Pay calculated: {amount}" — the shift's status changes to **Calculated** and its pay, billable amount and margin show.
- "Still needs review: {reason}" — the pay still can't be worked out. The message says why.
- The **Total Pay**, **Total Billable** and **Margin** cards at the top of the page add up the records listed here, leaving out those that need review.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{n} completed shift(s) have pay that needs review" | Those shifts have no pay yet: no rate could be found, so none was guessed. | Fix the cause each row names, then click **Recalculate** on it. |
| "worker has no SCHADS classification" | The worker has no confirmed classification, and no SCHADS level on their employee record or the shift. | Confirm the worker's classification on **Award Cutover**, or set the SCHADS level on their employee profile, then click **Recalculate**. |
| "no award rate for the worker's classification on the shift date" | No switched-on award rate matches the worker's classification on that day. | Check the worker's classification on **Award Cutover**, and that award rates are loaded and switched on there, then click **Recalculate**. |
| "only a provisional legacy rate matched" | Your organisation still prices pay on provisional rates. | Finish the move to award rates on **Award Cutover** with **Cut over to award rates**, then click **Recalculate**. |
| "no attendance and no rostered times" | The shift has no check-in record and no rostered times, so its hours can't be worked out. | Contact ProtectorCare support. |
| "the calculation failed" | Something went wrong while the pay was worked out. | Click **Recalculate**. If it fails again, contact ProtectorCare support. |
| "Recalculation failed: {message}" | The server refused. The shift may no longer be completed, or your login isn't a manager or admin of your organisation. | Reload the page and check the shift. |
| "No shift pay yet — it is calculated on the server when a shift is completed." | No shift has been completed yet. | Nothing to do. |
| "Shift pay could not be loaded: {message}" | The records didn't load. It is a loading error, not an empty list. | Reload the page. |

### Rules behind it
- Pay is worked out when a shift with a worker is marked completed. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"if new.status = 'completed' and new.employee_id is not null"`
- When no rate can be found, the shift is recorded with no pay and the reason, and managers and company admins get a "Shift pay needs review" notification that opens this tab. A recalculation that fails for the same reason doesn't notify again. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"'Shift pay needs review'"` ; `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"a recalculation that fails the same way does not re-notify"` ; `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"where p.tenant_id = _tenant and ur.role in ('manager'::public.app_role, 'company_admin'::public.app_role);"`
- **Recalculate** is accepted only from a manager, company admin or platform admin, and only for a shift that is completed or approved. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"forbidden: only a manager, company admin or platform admin can recalculate pay"` ; `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"if s.status not in ('completed', 'approved') then"`
- Each recalculation is written to the audit log. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"'shift_pay_recalculated'"`
- The tab lists the 100 most recent records, and the number on the tab counts those among them that need review. — *Source:* `src/pages/Payroll.tsx` · `".limit(100);"` ; `src/pages/Payroll.tsx` · `"const shiftPayNeedsReview = (shiftPayRecords as ShiftPayRow[]).filter((r) => r.pay_status === "needs_review").length;"`
- The cards at the top of the page leave out shifts that need review, so the margin isn't overstated. — *Source:* `src/pages/Payroll.tsx` · `"const pricedShiftPay = shiftPayRecords.filter((r: any) => r.pay_status !== "needs_review");"`
- A pay run doesn't add up these records: it works out pay from the check-in records in its dates when you generate it. — *Source:* `src/lib/payroll-engine.ts` · `".from("client_attendance")"`

### Related
- [Classify workers and cut over to SCHADS award rates](#classify-workers-and-cut-over-to-schads-award-rates)
- [Generate, approve and pay a payroll run](#generate-approve-and-pay-a-payroll-run)

## Check super and record a super batch

### What it's for
See the super each pay run owes each worker, and record a batch for your super clearing house.
ProtectorCare doesn't lodge or pay the super.

### Who can do this
- Company admins, managers and platform admins, with the Payroll module switched on.

### Before you start
- Super records appear once a pay run is created. Only approved or paid runs can be put in a batch.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** → **Superannuation** tab |
| Manager | Sidebar → **Human Resources** → **Payroll** → **Superannuation** tab |

Page: `/payroll?tab=super` · Tab: **Superannuation** (`?tab=super`)

### Steps
1. Open **Payroll** from the sidebar. `→ /payroll`
2. Open the **Superannuation** tab. `→ /payroll?tab=super`
3. Check each worker's **Amount**, **Due Date** and **Status** in the table.
4. Under **Submit Super Batch**, choose the run in **Select payroll run**.
5. Leave **Beam** selected or choose **Manual**: both record the batch the same way.
6. Click **Submit Batch**.

### What you see after
- "Batch prepared ({id}) — NOT yet lodged. The super clearing-house integration isn't live; lodge this batch manually." — the batch is listed under **Super Batch History**. Lodge the super with your clearing house or fund yourself.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No super records found for this payroll run" | The run you chose has no super records. | Choose another run. |
| "Failed to submit super batch" | The batch couldn't be recorded. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- A super record shows as overdue once its due date has passed and it isn't paid. — *Source:* `src/pages/Payroll.tsx` · `"const isOverdue = s.status !== "paid" && s.due_date && new Date(s.due_date) < new Date();"`
- Each worker's super for a run is due on the run's last day. — *Source:* `src/lib/payroll-engine.ts` · `"const superDueDate = periodEnd;"`
- Every batch is recorded as waiting for manual lodgement. Nothing is sent to a clearing house. — *Source:* `supabase/functions/submit-super-batch/index.ts` · `"const submittedToProvider = false;"` ; `supabase/functions/submit-super-batch/index.ts` · `"const batchStatus = submittedToProvider ? "submitted" : "manual_pending";"`
- Only approved or paid runs are offered for a batch. — *Source:* `src/components/finance/SuperBatchManager.tsx` · `".in("status", ["approved", "processed", "paid"])"`

### Not available
> **Submit Batch** never lodges super with a clearing house, whichever provider you choose. No screen marks a super record paid either, so every record shows as overdue once its due date passes, even after you have paid it (NEW-staff-admin-people-53).

### Related
- [Generate, approve and pay a payroll run](#generate-approve-and-pay-a-payroll-run)

## Record a payroll payment made in your bank

### What it's for
Open your bank's website from ProtectorCare and keep a record of the payments you make there.
Recording a payment here doesn't mark the pay run as paid.

### Who can do this
- Company admins, managers and platform admins, with the Payroll module switched on.

### Before you start
- Approve the pay run first. Only approved runs are listed under **Pending Payments**.
- ProtectorCare saves only your bank login name and bank choice, never your banking password.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Payroll** → **Bank Payments** tab |
| Manager | Sidebar → **Human Resources** → **Payroll** → **Bank Payments** tab |

Page: `/payroll?tab=bank-payments` · Tab: **Bank Payments** (`?tab=bank-payments`)

### Steps
1. Open **Payroll** from the sidebar. `→ /payroll`
2. Open the **Bank Payments** tab. `→ /payroll?tab=bank-payments`
3. The first time, click your bank under **Select Your Business Bank**, type your **Login Username / Customer ID**, and click **Save & Open Bank Portal**.
4. Make the payments on your bank's website.
5. Back in ProtectorCare, click your bank under **Your Saved Banks — Quick Access**.
6. In **Record Payment Completion**, click **Mark Payroll as Paid**.
7. On the **Payroll Runs** tab, open the run and click **Mark as Paid**.

### What you see after
- "Payment batch recorded" — the payment is listed under **Payment History**.
- The pay run is still approved until you click **Mark as Paid** on the **Payroll Runs** tab.

### If something goes wrong
This tab has no messages of its own: if saving your bank or recording a payment fails, the reason from the server is shown. If your bank's website doesn't open, allow pop-ups for ProtectorCare and click the bank under **Your Saved Banks — Quick Access** again. If **Mark Payroll as Paid** isn't shown, no run is approved and waiting for payment.

### Rules behind it
- Clicking a saved bank opens the bank's own website in a new tab. — *Source:* `src/components/payroll/PayrollBankPayments.tsx` · `"window.open(bank.url, "_blank", "noopener,noreferrer");"`
- **Mark Payroll as Paid** only adds a line to the payment history. — *Source:* `src/components/payroll/PayrollBankPayments.tsx` · `"await insertMutation("payroll_payment_batches", {"`
- **Pending Payments** lists approved runs. — *Source:* `src/components/payroll/PayrollBankPayments.tsx` · `".in("status", ["approved", "processed"])"`

### Not available
> **Mark Payroll as Paid** on this tab only records a payment batch. It doesn't change the run's status or send payslips, so you still click **Mark as Paid** on the run itself (NEW-staff-admin-people-53).

### Related
- [Generate, approve and pay a payroll run](#generate-approve-and-pay-a-payroll-run)
