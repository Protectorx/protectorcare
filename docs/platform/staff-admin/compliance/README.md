# Staff admin: compliance

These pages are for company admins, managers and platform admins who record incidents and keep track of
the ones a regulator must be told about, give external auditors read-only access and read their findings,
and watch the screens that show what needs attention: the Dashboard, the Manager Command Dashboard, the
Ops Inbox and the clinical registers (restrictive practices, eMAR and note review).

ProtectorCare lodges nothing with a regulator. Where a page records a notice, a report or a plan as
submitted or lodged, the person lodges it in the regulator's own system and records the reference here.

Help persona: staff_admin. The guides on these pages are generated into
`src/lib/help/generated/staff-admin-compliance.ts` by `npm run docs:guides -- staff-admin/compliance`.

## Pages

| Page | What it covers |
|---|---|
| [Incidents and reportable incidents](incidents.md) | Reporting an incident and working it to closed, sending it for approval, printing it, routing a held reportable incident to its regulator, recording a reportable incident for the NDIS Commission, and completing a regulator notice and recording its lodgement. |
| [External auditors and audit reports](external-auditors-and-audit-reports.md) | Giving an external auditor a read-only login, confirming their result or revoking access, reading their shift audit findings, and responding to their notes. |
| [Dashboards, Ops Inbox and clinical registers](dashboards.md) | The Dashboard's cards and what they count, the Manager Command Dashboard and compliance overrides, the Ops Inbox, restrictive practices and their monthly reports and behaviour support plan clocks, eMAR, and AI note review. |

## Flagged for domain review (D8)

Owner decision D8: statutory content is quoted from the code that enforces it, never from memory, and a
domain reviewer checks it before anyone relies on it. Each passage below names where it is on a page and
the code it is quoted from. Where the code itself says a value is unverified, the page says so too.

1. **NDIS and SIRS notice windows.** NDIS notices are due within 24 hours (priority 1) or 5 business days
   (priority 2); SIRS notices within 24 hours or 30 days, which the code marks UNVERIFIED.
   [incidents.md](incidents.md#report-and-work-an-incident) line 113 (Rules behind it). Source:
   `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` lines 103, 106, 112 and 114.
2. **Which NDIS incident types are 24-hour types.** Death, Serious injury, Abuse or neglect, Unlawful
   contact and Sexual misconduct are 24 hours; Unauthorised restrictive practice is 5 business days.
   [incidents.md](incidents.md#record-a-reportable-incident-for-the-ndis-commission) line 338. Source:
   `src/lib/admin-design.ts` lines 10–15, and the seed in
   `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` lines 140–145, where each row
   says "priority UNVERIFIED".
3. **The 5-business-day report after a 24-hour notice.** The builder shows "24 hours + 5-day report" and
   "Notify within 24 hours; full report within 5 business days.", but no deadline is tracked for the
   report (NEW-staff-admin-compliance-12). [incidents.md](incidents.md#record-a-reportable-incident-for-the-ndis-commission)
   line 346. Source: `src/pages/admin/ReportableIncidents.tsx` line 156; `src/lib/admin-design.ts`
   lines 22–23.
4. **Business days.** Weekends and public holidays (national, and the state worked out from the
   organisation's time zone) are skipped,
   and the time of day is kept. [incidents.md](incidents.md#record-a-reportable-incident-for-the-ndis-commission)
   line 339. Source: `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql`
   lines 172–198 (`add_business_days`); state rows are loaded by
   `supabase/migrations/20260910120000_phaseJ_public_holidays_loader.sql`.
5. **The 60-business-day final report.** Due 60 business days from when **Final report required** is
   clicked. [incidents.md](incidents.md#complete-a-regulator-notice-and-record-lodgement) lines 398 and
   414. Source: `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` line 300;
   `src/pages/RegulatoryNotifications.tsx` line 155.
6. **The seven s20 content fields.** All seven must be filled in before an NDIS Commission notice can be
   marked submitted. [incidents.md](incidents.md#record-a-reportable-incident-for-the-ndis-commission)
   lines 314, 343 and 413. Source: `src/pages/RegulatoryNotifications.tsx` lines 45–55 (comment
   "NDIS Rules s20(3)"); `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql`
   line 250.
7. **The clock runs from awareness.** Notice deadlines count from when key personnel became aware, not from
   when the incident is saved. [incidents.md](incidents.md) lines 61, 112 and 291. Source:
   `src/components/client-management/IncidentsTab.tsx` line 341;
   `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` lines 138 and 205.
8. **Reminder lead times.** Managers and company admins are reminded 6 hours before a priority-1 notice is
   due and 2 days before a priority-2 notice. [incidents.md](incidents.md#record-a-reportable-incident-for-the-ndis-commission)
   line 320 and [incidents.md](incidents.md#complete-a-regulator-notice-and-record-lodgement) line 412.
   Source: `supabase/migrations/20260803130000_regulatory_deadline_escalation.sql` line 40.
9. **Restrictive-practice monthly report.** Due 5 business days after the month ends unless the
   organisation's setting says otherwise; the code says the 5 comes from Commission guidance, not the
   Rules. [dashboards.md](dashboards.md#log-restrictive-practice-uses-and-the-monthly-report) line 428.
   Source: `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` lines 9–11, 130–131
   and 239.
10. **Nil-use months.** A monthly report row is created for every organisation with an authorised or
    pending restrictive practice, or a use logged that month, by a daily job at 02:00.
    [dashboards.md](dashboards.md#log-restrictive-practice-uses-and-the-monthly-report) line 427. Source:
    `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` lines 218–229 and 318.
11. **Behaviour support plan clocks.** The interim plan is due 1 month after the practitioner is engaged and
    the comprehensive plan 6 months after; reminders go 7 days and 1 day before, then weekly while overdue.
    [dashboards.md](dashboards.md#log-restrictive-practice-uses-and-the-monthly-report) lines 416 and 432.
    Source: `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` lines 165–166,
    289–290 and 300–301; `src/components/client-management/RpComplianceSection.tsx` line 122.
12. **Ops Inbox windows next to regulator deadlines.** Incident-clock cards are raised for notices due
    within 48 hours or overdue, and screening cards 14 days before a clearance expires. These are product
    windows, not statutory ones, but they sit beside statutory deadlines.
    [dashboards.md](dashboards.md#clear-exceptions-in-the-ops-inbox) line 304. Source:
    `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` lines 305 and 328.

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by page:
1x incidents, 2x external-auditors-and-audit-reports, 3x dashboards. Entries marked *Not cited* are
described plainly on a page (or not at all) and carry no callout. Entries marked *Verify* could not be
settled from the repository and are not cited on a page.

### Incidents and reportable incidents

- NEW-staff-admin-compliance-11: `/regulatory-notifications/:id` ignores the id. **Complete notice &
  record lodgement** (builder), **Open** (Recorded reportable incidents) and the Ops Inbox's **Open the
  pre-filled draft** (Incident clock cards) all land on the full list, with nothing opened, highlighted or
  pre-filled (the s20 dialog starts from a saved draft only). The list has no participant or incident-type column, so the notice
  must be picked out by regulator and dates. Evidence: `src/pages/RegulatoryNotifications.tsx` has no
  `useParams`, and `load()` runs `.from("regulatory_notifications").select("*")` over every notice;
  `src/App.tsx` routes both `/regulatory-notifications` and `/regulatory-notifications/:id` to
  `<RegulatoryNotifications />`. The table columns are Regulator, Priority, Status, Due, Created and
  Action. `src/pages/OpsInbox.tsx` `open_notification` navigates to
  `/regulatory-notifications/${f.source_id}`; the label comes from
  `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` (`'Open the pre-filled draft'`), and
  nothing writes `payload.s20` except **Save draft**. Cited on the incidents and dashboards pages.
- NEW-staff-admin-compliance-12: For a 24-hour NDIS type the builder says "24 hours + 5-day report" and
  "Notify within 24 hours; full report within 5 business days.", but only the 24-hour notice gets a
  deadline. No row, clock or reminder exists for the 5-business-day report. Statutory: see D8 item 3.
  Evidence: `src/pages/admin/ReportableIncidents.tsx` line 156; `src/lib/admin-design.ts` line 23;
  `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql`
  `check (kind in ('notify', 'final'))`; `tg_incident_regulatory_notification` inserts a single
  `notify` row.
- NEW-staff-admin-compliance-13: A regulator notice can't be withdrawn in the app. The `withdrawn` status
  exists, but no control sets it, and the resolve error still says "lodge it (or withdraw it)". An incident
  whose notice was raised in error can't be resolved unless the notice is marked submitted. Evidence:
  `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` `validate_incident_resolution`
  ("A regulator notification for this incident is still outstanding — lodge it (or withdraw it) before
  resolving"); `src/pages/RegulatoryNotifications.tsx` offers only Save draft, Submit and Final report
  required.
- NEW-staff-admin-compliance-14: The "Reportable incident needs triage — NOT yet routed" notification
  links to `/regulatory-notifications`, but an untriaged incident has no notice row, so it isn't listed
  there. Triage happens only on Client Management → Incidents → **Needs triage**. Evidence:
  `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` `tg_incident_triage_notify`
  passes the link `'/regulatory-notifications'`;
  `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql`
  `tg_incident_regulatory_notification` returns early unless the incident is routed and has a programme.
- NEW-staff-admin-compliance-15: For an incident reported on the Incidents tab, the due date follows the
  incident type (its category priority), but the notice's P1/P2 badge, its notify-within text, the
  manager alert's "within …" wording and the reminder lead time follow the severity. A 24-hour type
  reported at low severity shows P2 and "5 business_days" but is due in 24 hours; Unauthorised restrictive
  practice at critical shows P1 "24 hours" but is due in 5 business days. The builder avoids this because
  it derives the severity from the priority. Evidence:
  `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql`
  `v_priority := coalesce(v_cat.priority, 2);` against
  `priority = case when new.severity in ('critical','serious') then 1 else 2 end` and
  `coalesce(new.notification_due_at, …)`;
  `supabase/migrations/20260803130000_regulatory_deadline_escalation.sql`
  `v_lead := CASE WHEN rec.priority = 1 THEN interval '6 hours' ELSE interval '2 days' END;`.
- NEW-staff-admin-compliance-16: The builder summary's **Immediate actions** row shows the first 60
  characters of the description. The builder has no immediate-actions field and sends none to the server.
  Evidence: `src/pages/admin/ReportableIncidents.tsx` `["Immediate actions", desc.trim().length > 60 ? …]`
  and `_immediate_actions: null`.
- NEW-staff-admin-compliance-17 (*Verify*): The "Regulatory report due soon" and "Regulatory report
  OVERDUE" notifications format the due time with `to_char` on a timestamptz without the organisation's
  time zone, so they probably show database time (UTC), not local time. Evidence:
  `supabase/migrations/20260803130000_regulatory_deadline_escalation.sql` and
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  `to_char(rec.due_at,'DD Mon HH24:MI')`.
- NEW-staff-admin-compliance-18: Under **Recorded reportable incidents**, an overdue notice shows
  **Overdue** only until the hourly job runs. The job sets the notice's status to `overdue`, and the list
  shows Overdue only for a `pending` notice past its due time, so every other status falls through to
  **Needs triage**, with the neutral tag a lodged notice gets. An overdue, unlodged statutory notice is
  then labelled as if it were waiting for triage. Evidence: `src/pages/admin/ReportableIncidents.tsx`
  `const overdue = r.notification_status === "pending" && r.due_at` and
  `: overdue ? "Overdue" : r.notification_status === "pending" ? "Notice pending" : "Needs triage";`;
  `supabase/migrations/20260803130000_regulatory_deadline_escalation.sql` (hourly
  `escalate-regulatory-deadlines`) `UPDATE public.regulatory_notifications SET status='overdue'`;
  `supabase/migrations/20260928130000_admin_prtcas_design.sql` `list_reportable_incidents` returns
  `rn.status` as `notification_status`.
- NEW-staff-admin-compliance-19: **Regulatory Notifications** has no navigation entry for anyone: no
  sidebar link, and no Ctrl/Cmd+K entry because it isn't a module. **Reportable incidents** lists NDIS
  incidents only, so an aged-care (SIRS) notice can be reached only from a notification link, an Ops Inbox
  Incident clock card, **Open** on any (NDIS) row of Reportable incidents, or by typing the address.
  GAP-016 doesn't list this page. Evidence: links to `/regulatory-notifications` in `src/` exist only in
  `src/pages/admin/ReportableIncidents.tsx` and `src/pages/OpsInbox.tsx`; `src/components/AppSidebar.tsx`
  `FIXED_LINKS` has no entry; `src/components/CommandPalette.tsx` lists registry modules only;
  `supabase/migrations/20260928130000_admin_prtcas_design.sql` `list_reportable_incidents` filters
  `x.program = 'ndis'`.

### External auditors and audit reports

- NEW-staff-admin-compliance-21: The auditor's own screens say Protector & Care confirms the result,
  issues new logins and assigns auditors. Since `20260801090000` the audited organisation's own company
  admin issues the login and confirms the result, so auditors are told to wait for, or contact, the wrong
  party. Evidence: `src/components/auditor/AuditorNotes.tsx` "Result submitted — awaiting Protector & Care
  confirmation" and "Submitted — awaiting Protector & Care confirmation."; `src/pages/AuditorPortal.tsx`
  "Audit access ended" ("confirmed by Protector & Care … Protector & Care will issue a new login") and "No
  Active Audit Assignment" ("Contact a platform administrator to be assigned");
  `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` `_can_admin_tenant_auditors`.
- NEW-staff-admin-compliance-22: Admins are never notified when an auditor submits their overall pass or
  fail. `auditor_submit_result` inserts no notification, so a waiting result is seen only by opening Admin
  → Auditors (the list then opens on **Awaiting confirmation**). Only per-shift audits notify. Evidence:
  `supabase/migrations/20260731100000_auditor_model_redesign.sql` `auditor_submit_result` (no
  notifications insert); `notify_managers_of_audit` is called only from
  `src/components/auditor/AuditorShiftReview.tsx`; the only notify trigger on `auditor_assignments`
  (`tg_auditor_assignment_notify_prtcas`, `20261029130000_two_person_identity.sql`) fires only for
  access to PRTCAS itself.
- NEW-staff-admin-compliance-23 (*Not cited*): **Revoke** ends an auditor's access in one click, with no
  "are you sure" step and no undo. A revoked or completed login can't be reopened from the UI, and the same
  auditor then needs a new login with a different email, because create-auditor refuses an address that
  already has an account. The page states this plainly. Evidence:
  `src/components/admin/AuditorAssignmentManager.tsx` `onClick={() => revokeMutation.mutate(a.id)}`;
  `supabase/functions/create-auditor/index.ts` "an account with that email already exists — use a fresh
  auditor email"; `supabase/migrations/20261029130000_two_person_identity.sql` (signed-in users lose
  direct writes to `auditor_assignments`).
- NEW-staff-admin-compliance-24 (*Not cited*): A lost auditor password can't be shown again or reset from
  the admin UI. The only way out is to revoke the login and create a new one with a different email
  address. The page states this plainly. Evidence: `supabase/functions/create-auditor/index.ts`
  "Not stored anywhere retrievable."; `src/components/admin/AuditorAssignmentManager.tsx` has no reset
  control.
- NEW-staff-admin-compliance-25: The tooltip on the greyed-out **Create auditor login** button points to
  "Apps & modules", but modules are switched on in the App Store; Apps & modules only shows the plan and
  links to the App Store. Evidence: `src/components/admin/AuditorAssignmentManager.tsx` "Switch on the
  Auditor Portal module (requires Compliance Docs) in Apps & modules first"; `src/pages/AppsModules.tsx`
  "Switch individual modules on or off in the".

### Dashboards, Ops Inbox and clinical registers

- NEW-staff-admin-compliance-30 (*Not cited*): Two minor display issues. The restrictive-practice monthly
  report's use count is fixed when the month's row is created, so a use logged later for that month is
  never added (the page states this plainly). The Ops Inbox has no label for `audit_chain_break`, so that
  card shows the raw code. Evidence:
  `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql`
  `on conflict (tenant_id, period_month) do nothing;`; `src/pages/OpsInbox.tsx` `TYPE_LABEL` against
  `supabase/migrations/20260910090000_phaseI1_audit_chain_retention.sql`.
- NEW-staff-admin-compliance-31: In the Ops Inbox, **Nudge the booker**, **Offer a fill shift for the freed
  window**, **Open a security incident** (on the statutory audit-chain card), **Write the group off** and
  **Write off** only close the card. The page still shows "Resolved — the action was applied", but nothing
  is sent, offered, opened or written off, and once a card is closed the same situation never re-opens it.
  (**Accept the pay item** is not counted: closing the card is what accepting means.) Evidence:
  `src/pages/OpsInbox.tsx` `NAV_ACTIONS` has five navigation keys and every other key calls
  `resolve.mutate`; `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql`
  `tg_ops_exception_apply_action` acts only on approve, trim, reject, mark_booked, confirm_private and
  notify_worker; `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` "Once a human
  closed this exact situation, automation never re-opens it". The comment in `OpsInbox.tsx` saying the
  resolution trigger performs every other action is wrong.
- NEW-staff-admin-compliance-32: A failed load is shown as an all-clear. The Ops Inbox shows "Queue
  clear.", Note Review shows "No notes awaiting quality review.", and the Dashboard's **Shifts Today**,
  **Open Incidents** and **SLA Breaches** cards show 0. Evidence: `src/pages/OpsInbox.tsx`
  `const { data: rows = [], isLoading } = useQuery`;
  `src/components/client-management/NoteQualityReview.tsx` `data: notes = []`; `src/pages/Dashboard.tsx`
  (defaults of `[]` and `0`, no `isError` check).
- NEW-staff-admin-compliance-33: The restrictive-practice **Form**, **Blank use record** and per-record
  use-record buttons open an empty tab. `window.open` with `noopener` returns null, so `openPrint` returns
  before writing the form. The same pattern is in the PDF/print export in `src/lib/report-export.ts`.
  Not checked in a browser. Evidence: `src/lib/sil-forms.ts`
  `const w = window.open("", "_blank", "noopener,noreferrer");` then `if (!w) return;`.
- NEW-staff-admin-compliance-34: Dashboard incident and compliance figures mislead. **Open Incidents**
  counts closed incidents, because it excludes only `resolved`; **Open Incidents by Severity** leaves out
  critical incidents; "Unreviewed critical incidents" (Compliance Risk) never goes down, because nothing
  writes `incidents.reviewed_at`; **Compliance Rate** divides by every shift ever recorded, including
  future and cancelled ones. Evidence: `src/pages/Dashboard.tsx` `.neq("status", "resolved")`, the
  High/Medium/Low chart, the `requires_review`/`reviewed_at` query and the compliance query;
  `src/components/client-management/IncidentsTab.tsx` (statuses open → investigating → resolved → closed,
  and `SEVERITIES` includes critical); no writer of `incidents.reviewed_at` in `src`, `supabase/functions`
  or the migrations.
- NEW-staff-admin-compliance-35: "Today" is the UTC date. Until 10 am AEST (11 am AEDT), **Shifts Today**
  and **Completed Today** show yesterday's shifts, and the Manager Dashboard's Non-Compliant cut-off,
  expired certifications and expiring qualifications are a day behind. Evidence: `src/pages/Dashboard.tsx`
  and `src/pages/ManagerDashboard.tsx` `new Date().toISOString().split("T")[0]`;
  `src/components/dashboard/ExpiringQualificationsCard.tsx`;
  `src/components/client-management/RpComplianceSection.tsx` `dueBadge`.
- NEW-staff-admin-compliance-36: On the Manager Command Dashboard the worker and client filters don't
  narrow the list (they filter an embedded resource without `!inner`, so rows stay with the Worker or
  Client shown as "—"); every list and count is capped at 50; escalations can never be resolved (the tab
  has no action and nothing writes `system_escalations.status` or `resolved_at`); and a failed sync is
  cleared only by a later successful wizard completion, so **Open Escalations** and **Failed Syncs** only
  grow. Evidence: `src/pages/ManagerDashboard.tsx` `q.ilike("employees.full_name"` and `.limit(50)`; no
  update of `system_escalations` anywhere; `sync_status: "success"` is written only in
  `src/components/compliance/ShiftCompletionWizard.tsx`; the auditor evidence count in
  `supabase/migrations/20260930040000_auditor_evidence_dashboard.sql` counts `resolved_at is null`.
- NEW-staff-admin-compliance-37: Reporting an incident on the Incidents tab never runs the incident
  escalation chain, so no escalation is opened (incidents never reach **Recent Escalations** or the
  Manager Command Dashboard), and the manager notification and next-day follow-up task that chain creates
  are never made. The tab calls `onIncidentLogged` only when the insert returns the new row, but the insert
  asks for no row back (supabase-js sends `Prefer: return=minimal` unless `.select()` is called, and the
  mutation helper adds `.select()` only when `options.select` is set), so `inserted` is null. The
  registered `incident_logged` automation is never emitted either, as the comment in `IncidentsTab.tsx`
  says. Regulator routing and its notifications are server-side and unaffected. Not checked in a browser.
  Evidence: `src/components/client-management/IncidentsTab.tsx`
  `insertMutation<any>("incidents", {` … `{ tenantId: tenantId!, userId: user?.id, single: true })` then
  `if (inserted?.id) {`; `src/lib/migrate-mutation.ts`
  `if (options?.select) query = query.select(options.select);`; `src/lib/automations/incident-lifecycle.ts`
  `escalation_type: "incident_logged",`.
- NEW-staff-admin-compliance-38: Some success messages don't check the database write. The compliance
  override ignores the result of its `client_shifts` update, so "Override recorded and logged" can show
  while the shift stays non-compliant; the restrictive-practice tab ignores errors on both the insert and
  the status update, so "Restrictive practice recorded (draft)" and the Submit messages can show after a
  refused write; Note Review ignores the `client_notes` update, so "Verdict recorded" can show while the
  note stays in the queue; and `startApproval` swallows RPC errors, so any failure shows the "Marked
  pending — configure a workflow" message. Cited on the dashboards page (override, restrictive practice
  and note review tasks). Evidence:
  `src/components/compliance/ComplianceOverrideDialog.tsx`;
  `src/components/client-management/RestrictivePracticeTab.tsx`;
  `src/components/client-management/NoteQualityReview.tsx`; `src/lib/approval-engine.ts`.
- NEW-staff-admin-compliance-39 (*Not cited*): An SLA breach notifies only the person who submitted the
  notes, with a link to `/client-management`; it never creates an escalation or tells managers (the page
  states this plainly). `escalateSLABreach`, `escalateComplianceError` and `escalateSyncFailure` are dead
  code, yet the Dashboard's demo data shows SLA escalations. Evidence:
  `src/components/compliance/ShiftCompletionWizard.tsx` imports only `escalateFailure` and notifies
  `user!.id`; `src/lib/escalation-engine.ts`.
