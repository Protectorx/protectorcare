# Staff admin: people

These pages are for company admins, managers and platform admins looking after the people in their
organisation: employee records and the phone-app invite, qualifications and worker screening, onboarding
and bank or super changes, timesheets, leave, attendance and expenses, payroll, and the portals your
clients, families and workers use. Each task says who can do it, because managers and company admins
reach several of these pages by different sidebar links, and a few pages are for company admins only.

Help persona: staff_admin. The guides on these pages are generated into
`src/lib/help/generated/staff-admin-people.ts` by `npm run docs:guides -- staff-admin/people`.

## Pages

| Page | What it covers |
|---|---|
| [Employees](employees.md) | Adding an employee (no login is created), editing, exporting or removing one, inviting a worker to the phone app, and a worker's SCHADS level and employment type. |
| [Qualifications and screening](qualifications-and-screening.md) | Adding, renewing or removing a qualification, fixing "Cannot roster …", recording an NDIS Worker Screening result, Worker Docs, chasing or escalating on the Compliance register, and qualification expiry emails. |
| [Worker onboarding and profile changes](onboarding-and-profile-changes.md) | Approving a worker's onboarding or asking for changes, recording a paper tax file number declaration, approving or rejecting bank, super or emergency-contact changes, and cancelling a change during its cooling-off. |
| [Timesheets, leave and attendance](timesheets-leave-and-attendance.md) | Weekly timesheets, manual hours entries, automatic approval (rule TS-01) and timesheet variances in the Ops Inbox, leave requests and the Time Off page, the Attendances page, and expense claims. |
| [Payroll](payroll.md) | Award classifications and the cutover to SCHADS award rates, generating, approving and paying a pay run, discarding a draft, payslips, manual payslips, the SCHADS Rates tab, shift pay on the Shift Pay (SCHADS) tab, super batches and bank payments. |
| [Portals and access requests](portals-and-access-requests.md) | Acting on portal requests (including worker portal access and document requests), and inviting, suspending, reactivating or removing worker-app, client-portal and family-portal access. |

## Guides

The pages carry 14 of the 15 guides planned for this folder. `load-schads-rates` ("Load or add SCHADS award
pay rates") is left out on purpose: **Load Default Rates** on the SCHADS Rates tab loads a provisional
placeholder scale that payroll refuses to run on, and it can leave an organisation with no in-app way onto
the award rates (NEW-staff-admin-people-51). The SCHADS Rates tab is documented as a reading task on the
[Payroll](payroll.md#check-the-rates-on-the-schads-rates-tab) page instead. `add-employee`,
`approve-timesheets` and `approve-leave` are hand-written guides in `src/lib/help/guides.ts`, so their
tasks carry no `help-guide` block and name them under Related.

## For a domain reviewer (owner decision D8)

These pages quote statutory content from the code. A domain reviewer should check it before the pages
are relied on:

- NDIS Worker Screening states, the s14 exception, and the 7-year retention message on screening records
  ([Qualifications and screening](qualifications-and-screening.md#record-an-ndis-worker-screening-result)).
- The paper TFN declaration wording and the ATO check-digit rule
  ([Worker onboarding and profile changes](onboarding-and-profile-changes.md#record-a-workers-paper-tax-file-number-declaration)).
- Super at 12% of gross, due on the pay period's last day; PAYG worked out on the fortnightly scale; a
  worker with no TFN declaration taxed at resident rates with the tax-free threshold (NEW-staff-admin-people-33);
  paid leave at 8 hours a day with a flat 17.5% annual leave loading and nothing for casuals; and the
  check of award rates against the Fair Work pay guide before cutover
  ([Payroll](payroll.md#generate-approve-and-pay-a-payroll-run)). The Generate dialog also says
  "progressive 2025-26 scale": check the brackets in `src/lib/payg-tax.ts` for the current year.
- NES leave entitlements and the part-time accrual proxy on the Time Off page
  ([Timesheets, leave and attendance](timesheets-leave-and-attendance.md#add-a-leave-request-for-a-worker-on-the-time-off-page)).

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by page:
1x employees, 2x qualifications-and-screening, 3x onboarding-and-profile-changes,
4x timesheets-leave-and-attendance, 5x payroll, 6x portals-and-access-requests. Entries marked *Security*
need a fix, not only a docs note. Entries marked *Verify* could not be settled from the repository and are
not cited on a page.

### Employees

- NEW-staff-admin-people-11: *Security.* Removing (soft-deleting) an employee on `/hr` doesn't end their
  phone-app access. Their phone sessions stay valid until they expire (30 days), and an unused set-up link
  still works. Once the record is removed, Portals can't suspend or remove their app access either,
  because `set_portal_access` acts only on records that aren't deleted. Evidence:
  `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"where wms.session_token_hash = _hash and wms.revoked_at is null and wms.expires_at > now()"`;
  `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"where wmi.invite_token = _token and wmi.used_at is null and wmi.expires_at > now()"`;
  `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"where e.id = _subject_id and e.tenant_id = v_tenant and e.deleted_at is null;"`;
  `src/lib/migrate-mutation.ts` · `"{ deleted_at: new Date().toISOString() }"`.
- NEW-staff-admin-people-12: The Employees list loads only the first 50 employees in name order, with no
  paging. With more than 50, the search, the Department filter, the counts and Export cover only those 50,
  and a new employee whose name sorts after the 50th doesn't appear after Add. Evidence:
  `src/pages/HR.tsx` · `".is("deleted_at", null).order("full_name").limit(50)"`.
- NEW-staff-admin-people-13: When copying the set-up link fails, the message says to select the link from
  the console, but the link is never written there. When the browser has no clipboard access,
  **Copy link** does nothing and shows no message. Evidence:
  `src/components/employees/WorkerMobileInviteButton.tsx` · `"Couldn't copy — select the link from the console instead"`;
  `src/components/employees/WorkerMobileInviteButton.tsx` · `"navigator.clipboard?.writeText(setupUrl).then("`.
- NEW-staff-admin-people-14: The employee profile's Overview **Save changes** runs none of the checks the
  Add/Edit Employee box runs (name length, email, Australian phone number), and shows database errors raw.
  Evidence: `src/pages/EmployeeProfile.tsx` · `"onError: (e: any) => toast.error(e.message),"`;
  `src/pages/HR.tsx` · `"const employeeSchema = z.object({"`.
- NEW-staff-admin-people-15: The phone-app invite button has specific messages for an invite already
  waiting, a login without the manager role and a missing email, but none can appear. A refusal from the
  invite function is a non-2xx reply, which supabase-js reports with its generic "Edge Function returned a
  non-2xx status code" message, so every refusal shows the generic "We couldn't send the invite" message.
  Evidence: `src/components/employees/WorkerMobileInviteButton.tsx` · `"const rawMsg = ((res as any)?.error || error?.message || "").toString();"`;
  `supabase/functions/worker-mobile-issue-invite/index.ts` · `"if (!isStaff) return json({ error: 'Manager or admin role required' }, 403)"`.

### Qualifications and screening

- NEW-staff-admin-people-21: Renewing a qualification with the pencil icon drops its certificate unless the
  file is chosen again. The dialog shows "Existing document attached" with a View link, but Save creates a
  new record with no document, and the old file is left unlinked in storage. Evidence:
  `src/components/employees/QualificationDialog.tsx` · `"if (file && qualId) {"`;
  `supabase/migrations/20261029130000_two_person_identity.sql` · `"UPDATE public.employee_qualifications SET deleted_at = now()"`.
- NEW-staff-admin-people-22: The Compliance register never shows a qualification as "Blocked from roster",
  even when an expired First Aid, Police Check or NDIS Worker Screening is what stops rostering. It shows
  "Expired" with "Chase renewal", so Escalate is never offered for it. Evidence:
  `supabase/migrations/20260928120000_provider_workspace.sql` · `"case when q.verified_at is not null then 'verified' else 'unverified' end, false, null::timestamptz"`.
- NEW-staff-admin-people-23: Worker Docs marks a worker "Shift-blocked" when a required compliance document
  is missing, but the roster's screening gate doesn't block on a missing document, so the badge says more
  than the roster enforces. Evidence:
  `src/components/WorkerComplianceHub.tsx` · `"const blocked = result.docs.some((d) => (d.state === "missing" || d.state === "awaiting_check" || d.state === "expired") && d.blocksShifts);"`;
  `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"Absence still passes by default"`.
- NEW-staff-admin-people-24: The screening gate's reason always says the worker's NDIS screening clearance
  is barred, suspended, excluded or expired, even in an aged-care organisation where the record is a
  police certificate. Evidence:
  `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"NDIS screening clearance is barred, suspended, excluded or expired"`.
- NEW-staff-admin-people-25: Compliance-document reminder emails match only documents whose expiry date is
  exactly 90, 60, 30 or 0 days away. A missed or failed daily run skips that reminder for good.
  Qualification reminders catch up; document reminders don't. Evidence:
  `supabase/functions/compliance-expiry-reminders/index.ts` · `".eq("expiry_date", dateStr);"`;
  `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"and eq.expiry_date between p_today - 7 and p_today + 90"`.
- NEW-staff-admin-people-26: The daily qualification expiry reminder and the Compliance register's
  **Chase renewal** and **Remind** notify a worker only through a web login linked to their employee
  record. The phone app has no notifications, so a worker who uses only the phone app with a PIN gets
  nothing, and the register's message says they have "no app login" although they use the app. Evidence:
  `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"v_worker := q.user_id is not null;"`;
  `supabase/migrations/20260928120000_provider_workspace.sql` · `"'worker_notified', _action = 'chase' and v_worker_user is not null,"`;
  `src/hooks/use-provider-workspace.ts` · `"has no app login yet — reminder recorded; contact them directly."`.

### Worker onboarding and profile changes

- NEW-staff-admin-people-31: The "Profile change request" notification sent to company admins and platform
  admins links to the Worker Portal (`/worker`), not to Profile Change Approvals, because every profile
  change notification gets the same hard-coded link. Evidence:
  `supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql` · `"VALUES (p_tenant, p_user, p_title, p_msg, COALESCE(p_type,'info'), '/worker');"`.
- NEW-staff-admin-people-32: Staff can record a paper TFN declaration only from the Onboarding Approvals
  review panel, which lists only workers whose onboarding is submitted, approved or sent back. A worker who
  hasn't sent their onboarding yet has no staff path for a paper declaration. Payroll's tax warning tells
  staff to record the paper form "from their employee file", which has no such place. Evidence:
  `src/pages/OnboardingApprovals.tsx` · `".eq("onboarding_status", tab)"`;
  `src/pages/Payroll.tsx` · `"or record their paper form from their employee file."`.
- NEW-staff-admin-people-33: *Domain review (D8).* Payroll taxes a worker with no TFN declaration on file
  at resident rates with the tax-free threshold, while the worker's TFN form says that without a TFN the
  law requires tax at the top rate. Evidence:
  `src/lib/payg-tax.ts` · `"no TFN declaration on file — resident rates with the tax-free threshold assumed"`;
  `src/components/worker/TaxDeclarationForm.tsx` · `"Without a TFN the law requires tax at the top rate (47% for residents)."`.

### Timesheets, leave and attendance

- NEW-staff-admin-people-41: The "Timesheet correction" notification managers get when a worker adds a
  manual hours entry links to `/timesheet-approvals`, which is not a route, so it opens the not-found page.
  The real page is `/admin/timesheet-approvals`. Evidence:
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"'info', '/timesheet-approvals');"`;
  `src/App.tsx` · `"<Route path="/admin/timesheet-approvals""`.
- NEW-staff-admin-people-42: *Security.* `review_timesheet` doesn't stop someone deciding their own weekly
  timesheet, so a manager or admin who also works shifts can approve their own week. Manual entries have
  that check. Evidence:
  `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF r.status <> 'submitted' THEN RAISE EXCEPTION 'not_pending_review'; END IF;"`
  (the whole check before the update); compare
  `supabase/migrations/20261029130000_two_person_identity.sql` · `"you cannot review your own entry"`.
- NEW-staff-admin-people-43: A TS-01 tolerance of 0 minutes can't be saved: 0, like an empty box, saves as
  15. Evidence: `src/pages/OpsInbox.tsx` · `"Math.max(0, Number(ruleForm.tolerance_minutes) || 15)"`.
- NEW-staff-admin-people-44: **Post to Accounting** on the Expenses page only sets the claim's status to
  posted. Nothing is sent to an accounting system, so the label is misleading. Evidence:
  `src/pages/Expenses.tsx` · `"updateStatus.mutate({ id: r.id, status: "posted" })"`.
- NEW-staff-admin-people-45: *Security.* `/time-off` and `/attendances` have no role gate, and the leave
  policy allows an approved status whenever the login has no employee record. A viewer, or any login
  without an employee record, can open Time Off by typing the address and approve leave, or check workers
  in and out on Attendances. Evidence:
  `src/App.tsx` · `"<Route path="/time-off" element={<ModuleRoute moduleId="time-off"><TimeOff /></ModuleRoute>} />"`;
  `src/App.tsx` · `"<Route path="/attendances" element={<ModuleRoute moduleId="attendances"><Attendances /></ModuleRoute>} />"`;
  `supabase/migrations/20260723140000_module3b_leave_rpcs.sql` · `"OR public.my_employee_id() IS NULL OR status <> 'approved'"`.
- NEW-staff-admin-people-46: Family and domestic violence leave shows as the raw type `fdv` on the
  Employees → Leave Requests and Time Off lists for every manager, while the audit log masks it as
  confidential. The office New Request box can't record it at all: it offers only Annual, Sick, Personal
  and Unpaid. Evidence:
  `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"case when _type = 'fdv' then 'confidential' else _type end"`;
  `src/pages/TimeOff.tsx` · `"<SelectItem value="unpaid">Unpaid</SelectItem>"`.
- NEW-staff-admin-people-47: *Verify.* The weekly timesheet's hours total and the lock on approval use
  `week_start::timestamptz` (midnight UTC), not the organisation's time zone, so check-ins early on Monday
  morning (before 10:00 or 11:00 Australian eastern time) probably fall into the previous week. Not tested.
  Evidence: `supabase/migrations/20261029130000_two_person_identity.sql` · `"AND check_in >= r.week_start::timestamptz AND check_in < (r.week_start + 7)::timestamptz"`.
- NEW-staff-admin-people-48: There is no field to record or correct a worker's start date. `hire_date` is
  always the day the employee record was added, and leave balances (the Time Off page, the Worker Portal
  and the phone app) accrue from it, so a worker added after they started shows less leave than they have
  earned. Neither the add box nor the profile shows or edits it. Evidence:
  `supabase/migrations/20260308130714_ee9c20cc-7c48-4fda-a889-76f4c259a42e.sql` · `"hire_date DATE NOT NULL DEFAULT CURRENT_DATE,"`;
  `src/components/LeaveBalances.tsx` · `"{ hireDate: e.hire_date, employmentType: e.schads_employment_type },"`.

### Payroll

- NEW-staff-admin-people-51: On the SCHADS Rates tab, **Load Default Rates** loads the provisional
  placeholder scale, but its message says "SCHADS Award rates loaded (FY2025-26)". Payroll refuses to run
  on those rates. If no award rates were loaded before, the Award Cutover tab then stops offering
  **Load award rates**, and **Confirm** stays greyed out ("no rate"), so there is no in-app way onto the
  award. **Add Rate** adds to the same placeholder scale. Evidence:
  `src/components/client-management/SchadsRatesManager.tsx` · `"source: "legacy","`;
  `src/components/client-management/SchadsRatesManager.tsx` · `"SCHADS Award rates loaded (FY2025-26)"`;
  `src/lib/schads-cutover.ts` · `"if (readiness.awardLoaded === 0 && readiness.legacyActive === 0) {"`.
- NEW-staff-admin-people-52: The Payslips tab lists only manual payslips. Pay runs never write to that
  table, yet its empty message says to "generate a payroll run and mark it paid". Payslips from a run are
  on the run's entries: the **Payslip** button on Payroll Runs, and the worker's app once the run is
  approved. Evidence:
  `src/pages/Payroll.tsx` · `"Create one manually, or generate a payroll run and mark it paid."`;
  `supabase/migrations/20260728140000_mobile_payslips_from_payroll_entries.sql` · `"never populates"`.
- NEW-staff-admin-people-53: The Super and Bank Payments tabs never move money or close the loop.
  **Submit Batch** always records the batch as waiting for manual lodgement; nothing ever marks a super
  record paid, so every record shows overdue once its due date passes; and **Mark Payroll as Paid** only
  adds a payment-batch row, leaving the run approved. A code comment in `Payroll.tsx` also says the Super
  tab lodges super with the clearing house. Evidence:
  `supabase/functions/submit-super-batch/index.ts` · `"const submittedToProvider = false;"`;
  `src/pages/Payroll.tsx` · `"const isOverdue = s.status !== "paid" && s.due_date && new Date(s.due_date) < new Date();"`;
  `src/components/payroll/PayrollBankPayments.tsx` · `"await insertMutation("payroll_payment_batches", {"`;
  `src/pages/Payroll.tsx` · `"Lodge super to the clearing house directly from the Super tab"`.
- NEW-staff-admin-people-54: `cutover_tenant_to_award` counts every employee marked active without a
  confirmed classification, including removed workers and PRTCAS subcontractor-space workers, but the
  Award Cutover tab's count leaves both out. The tab can say every worker is confirmed while the cutover is
  refused. Evidence:
  `supabase/migrations/20261029130000_two_person_identity.sql` · `"WHERE e.tenant_id = p_tenant AND e.is_active = true"`;
  `src/components/client-management/SchadsCutoverTab.tsx` · `".is("deleted_at", null).is("subcontractor_entity_id", null);"`.
- NEW-staff-admin-people-55: There is no pay frequency setting. Every run withholds PAYG on the fortnightly
  scale whatever dates are picked, so a weekly run under-withholds and a monthly run over-withholds, and
  the Generate dialog doesn't say so. Evidence:
  `src/lib/payroll-engine.ts` · `"const periodsPerYear = config.periodsPerYear ?? 26;"`;
  `src/pages/Payroll.tsx` · `"return generateSchadsPayrollRun(tenantId, user.id, genPeriodStart, genPeriodEnd);"`;
  `src/lib/payg-tax.ts` · `"const annual = grossPay * periodsPerYear;"`.

### Portals and access requests

- NEW-staff-admin-people-61: Portals can't suspend or remove phone-app access for a worker who has no web
  login linked to their employee record, which includes every worker who uses the phone app with a PIN
  only. Their row shows No access (or Invited) and offers only the phone-app invite button, and nothing on
  the row shows whether they have set up the app. Evidence:
  `src/lib/portal-users.ts` · `"e.user_id ? "Active" : inv ? "Invited" : "No access""`;
  `src/pages/Portals.tsx` · `"if (row.status === "Active" && isManager && !isReadOnly && row.appSetUp)"`.
- NEW-staff-admin-people-62: "Portal invite sent to {name}" also appears when the client's email already
  belongs to a login. The invite function then links that login and sends no invitation email. Evidence:
  `supabase/functions/portal-invite/index.ts` · `"Invite failed (usually: email already registered)."`;
  `src/pages/Portals.tsx` · `"Portal invite sent to ${row.name}"`.
- NEW-staff-admin-people-63: A manager's **Link & approve** on a worker access request for a login without
  the employee role is only half applied: the employee record is linked, the role grant is refused
  (company admins and platform admins only), and the request stays pending. The linked record then drops
  out of the Employee record list, so nobody can finish the request from the page. Evidence:
  `src/pages/Requests.tsx` · `"Linked to the employee record, but the employee role could not be granted"`;
  `supabase/migrations/20261029130000_two_person_identity.sql` · `"Only a company admin or a platform admin can change roles."`.
- NEW-staff-admin-people-64: New client and family requests notify only the participant's assigned
  coordinators, with links to `/requests` or `/portals`, which a coordinator with the employee role can't
  open. Managers and company admins are notified only when no coordinator is assigned. Evidence:
  `supabase/migrations/20260928150000_mobile_portals.sql` · `"-- Notify the client's coordinators (or, with none assigned, the tenant's managers)."`;
  `src/App.tsx` · `"<Route path="/requests""`.
- NEW-staff-admin-people-65: Pending counts disagree. The Portal Requests tab count and a manager's Portals
  sidebar badge count portal requests only; a company admin's Portals badge also counts pending worker
  access requests. Evidence:
  `supabase/migrations/20260928120000_provider_workspace.sql` · `"'portals', (select count(*) from public.portal_requests pr"`;
  `supabase/migrations/20261028190000_help_handover.sql` · `"ar.request_type = 'worker_access' and ar.status = 'pending'"`.
- NEW-staff-admin-people-66: Suspend and Remove on the Worker portal tab act on the phone app only. A worker
  with a linked web login keeps web sign-in and the `/worker` Worker Portal while their login holds the
  employee role, even though their row shows Suspended. Evidence:
  `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"and not public._worker_app_suspended(wms.employee_id)"`;
  `src/App.tsx` · `"<Route path="/worker" element={<ProtectedRoute requiredRoles={["employee", "company_admin", "platform_admin"]}"`.
