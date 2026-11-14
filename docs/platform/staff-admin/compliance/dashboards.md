---
title: Dashboards, Ops Inbox and clinical registers
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [manager-dashboard]
routes:
  - /dashboard
  - /manager-dashboard
  - /ops-inbox
  - /client-management?tab=restrictive_practices
  - /client-management?tab=emar
  - /client-management?tab=note_review
sources:
  - src/pages/Dashboard.tsx
  - src/components/TimeSavedCard.tsx
  - src/components/RiskPreventedCard.tsx
  - src/components/dashboard/ExpiringQualificationsCard.tsx
  - src/lib/metric-format.ts
  - src/pages/ManagerDashboard.tsx
  - src/components/compliance/ComplianceOverrideDialog.tsx
  - src/pages/OpsInbox.tsx
  - src/lib/ops-inbox.ts
  - supabase/migrations/20260908150000_phaseF1_ops_inbox.sql
  - supabase/migrations/20260910150000_phaseK_verification_hardening.sql
  - supabase/migrations/20260911090000_phaseL_ops_actions_act.sql
  - src/components/client-management/CancellationDialog.tsx
  - src/pages/ClientManagement.tsx
  - src/components/client-management/RestrictivePracticeTab.tsx
  - src/components/client-management/RpComplianceSection.tsx
  - supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql
  - src/lib/approval-engine.ts
  - src/lib/approval-completions.ts
  - src/pages/Approvals.tsx
  - src/lib/sil-forms.ts
  - src/components/client-management/EMARTab.tsx
  - src/components/QueryError.tsx
  - src/components/client-management/NoteQualityReview.tsx
  - supabase/functions/ai-assistant/index.ts
  - src/components/compliance/ShiftCompletionWizard.tsx
  - src/lib/escalation-engine.ts
  - src/lib/automations/incident-lifecycle.ts
  - src/lib/migrate-mutation.ts
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/components/provider/ProviderSidebarBody.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/components/ProtectedRoute.tsx
  - src/pages/Login.tsx
  - src/App.tsx
  - src/components/client-management/IncidentsTab.tsx
  - src/hooks/use-coordinator-session.ts
  - supabase/migrations/20260405162503_38bdc1b0-cb50-4165-ad59-7ad6a1b1448d.sql
  - supabase/migrations/20260930040000_auditor_evidence_dashboard.sql
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - supabase/migrations/20260719340000_restrictive_practice_authorisations.sql
  - supabase/migrations/20261029152000_external_ids_and_audit_ties.sql
  - supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql
  - supabase/migrations/20260807104000_shift_not_taken_path.sql
covers: []
gaps: [GAP-015, GAP-016, NEW-staff-admin-compliance-11, NEW-staff-admin-compliance-31, NEW-staff-admin-compliance-32, NEW-staff-admin-compliance-33, NEW-staff-admin-compliance-34, NEW-staff-admin-compliance-35, NEW-staff-admin-compliance-36, NEW-staff-admin-compliance-37, NEW-staff-admin-compliance-38]
status: current
last_verified: 444becf
---

# Dashboards, Ops Inbox and clinical registers

This page covers the screens a company admin or manager uses to see what needs attention: the
Dashboard you land on after signing in, the Manager Command Dashboard, the Ops Inbox, and three
registers in the **Clinical** menu of Client Management (Restrictive Practices, eMAR and Note Review).
These screens show and record. None of them sends anything to the NDIS Commission or another
regulator: where a register records a report or a plan as submitted or lodged, you do that outside
ProtectorCare and record it here. Several counts on these screens are worked out in a way you might not
expect; each task's "Rules behind it" says exactly what is counted.

## Read your Dashboard

### What it's for
See today's shifts, open incidents, active workers and clients, and overdue invoices for your
organisation at a glance. A new organisation sees a welcome card instead, with a button to start adding
clients.

### Who can do this
- Company admins, managers and platform admins. The Dashboard is a core part of ProtectorCare, so it is
  always switched on.
- Logins that only have the employee role are sent to the Worker Portal or Coordination instead, and
  auditor logins to the auditor portal.

### Before you start
Nothing is needed. Admins and managers land on the Dashboard when they sign in.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Platform** → **Dashboard**, or sign in |
| Manager | Sign in: there is no sidebar link. To come back later, press Ctrl/Cmd+K and choose **Dashboard** under **Navigation**. |

Page: `/dashboard`

### Steps
1. Sign in, or open **Dashboard**. `→ /dashboard`
2. If you see **Welcome to ProtectorCare**, click **Go to Client Management** to start adding clients and rostering shifts. `→ /client-management`
3. Read the first row of cards: **Compliance Rate**, **Shifts Today**, **SLA Breaches** and **Open Incidents**.
4. Read the second row: **Active Workers**, **Active Clients**, **Overdue Invoices** and **Completed Today**.
5. Click a card to open the page behind it: **SLA Breaches** opens the Manager Command Dashboard, **Active Workers** opens HR, **Overdue Invoices** opens Finance, and the other cards except **Completed Today** open Client Management.
6. Scroll down to read **Time Saved This Week**, **Risks Prevented This Week**, **Today's Shift Status**, **Open Incidents by Severity**, **Budget Utilization**, **Compliance Risk**, **Expiring this month** and **Recent Activity**.
7. Under **Recent Escalations**, click **View all** to open the Manager Command Dashboard. `→ /manager-dashboard`

### What you see after
- "—" on a card means there is no figure: it has not loaded, it failed to load, or there is nothing to work it out from. Point at it to see why, for example "Not computable — no shifts recorded yet" on **Compliance Rate**.
- "No escalations. All operations running smoothly." means no escalation has been recorded. It is not an all-clear: late shift notes (SLA breaches) and reported incidents never create an escalation.
- "Qualifications could not be loaded" on **Expiring this month** means the list failed; the card then says "Not computable — qualifications failed to load." instead of "All up to date."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{module} is not switched on" | You clicked a card whose page belongs to a module your organisation hasn't switched on, for example HR, Finance or Manager Dashboard. | Company admin: click **Open Modules** and switch it on if your plan includes it. Manager: ask a company admin. |
| "Couldn't check which modules are switched on" | ProtectorCare couldn't read your organisation's modules, so it can't open the page. | Click **Try again**. |

### Rules behind it
- **Compliance Rate** is the number of shifts whose compliance status is completed, divided by every shift your organisation has ever had, including shifts that haven't happened yet. It shows "—" until there is at least one shift. — *Source:* `src/pages/Dashboard.tsx` · `"(compliance_status='completed' / total shifts, all-time, tenant-scoped)"`
- A shift's compliance status becomes completed when someone finishes its shift completion steps, or when a manager records a compliance override on the Manager Command Dashboard. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"compliance_status: "completed","` ; `src/components/compliance/ComplianceOverrideDialog.tsx` · `".update({ compliance_status: "completed", updated_at: new Date().toISOString() })"`
- **Shifts Today** and **Completed Today** count shifts dated today, but "today" is the date in UTC. Until 10 am AEST (11 am in daylight saving time) on the east coast, they still count yesterday's shifts. — *Source:* `src/pages/Dashboard.tsx` · `"const today = new Date().toISOString().split("T")[0];"`
- **SLA Breaches** counts every shift ever flagged, not just today's. A shift is flagged when its completion notes are submitted more than 120 minutes after its recorded completion time. — *Source:* `src/pages/Dashboard.tsx` · `".eq("sla_breach", true);"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"const slaBreach = delayMinutes > 120;"`
- **Open Incidents** counts every incident whose status is not resolved, so closed incidents are counted too. **Open Incidents by Severity** shows only High, Medium and Low, so a critical incident is in the count but not in the chart. — *Source:* `src/pages/Dashboard.tsx` · `".neq("status", "resolved");"` ; `src/pages/Dashboard.tsx` · `"i.severity === "high""` ; `src/components/client-management/IncidentsTab.tsx` · `"const SEVERITIES = ["low", "medium", "high", "critical"];"`
- If the count of today's shifts, open incidents or SLA breaches fails to load, its card shows 0 rather than "—". — *Source:* `src/pages/Dashboard.tsx` · `"data: slaBreaches = 0"`
- **Active Workers** counts active employee records, **Active Clients** counts clients whose status is active, and **Overdue Invoices** counts invoices whose status is overdue. — *Source:* `src/pages/Dashboard.tsx` · `".eq("status", "overdue");"`
- The welcome card replaces the whole Dashboard while there are no shifts today, no open incidents and no active workers. — *Source:* `src/pages/Dashboard.tsx` · `"const hasAnyData = isDemo || totalShifts > 0 || displayIncidents.length > 0 || (displayEmployees ?? 0) > 0;"`
- The **Compliance Risk** score adds the two counts under it: 0 is Low, 1 to 3 is Medium, more is High. "Expired worker certifications" counts Carer Skills entries past their expiry date. "Unreviewed critical incidents" counts high and critical incidents that have no review recorded; nothing in ProtectorCare records that review yet, so this count does not go down. — *Source:* `src/pages/Dashboard.tsx` · `"riskScore <= 3 ? "Medium" : "High""` ; `src/pages/Dashboard.tsx` · `".is("reviewed_at", null);"` ; `supabase/migrations/20260405162503_38bdc1b0-cb50-4165-ad59-7ad6a1b1448d.sql` · `"IF NEW.severity IN ('critical', 'high') THEN"`
- **Budget Utilization** shows at most 5 active care plans, each with what has been spent from its funding against its total budget. — *Source:* `src/pages/Dashboard.tsx` · `"displayBudgets.slice(0, 5)"`
- **Time Saved This Week** is an estimate: 8 minutes for each completed shift and each invoice created in the last 7 days, plus each compliance check logged by the AI agents. **Risks Prevented This Week** counts actions the AI agents logged in the last 7 days. — *Source:* `src/components/TimeSavedCard.tsx` · `"const avgMinutes = 8;"` ; `src/components/RiskPreventedCard.tsx` · `".eq("action_type", "incident_flag")"`
- **Expiring this month** lists employee qualifications that expire in the next 30 days and shows the first 5; click a name to open that employee. — *Source:* `src/components/dashboard/ExpiringQualificationsCard.tsx` · `"const in30 = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)"` ; `src/components/dashboard/ExpiringQualificationsCard.tsx` · `"rows.slice(0, 5)"`
- **Recent Escalations** shows the 5 newest escalations whatever their status. The only escalations created are for an automatic invoice step that fails after a shift is completed. The Incidents tab is written to create one for each incident it records, but that step needs the saved incident back, and the save doesn't return it, so the step is skipped. — *Source:* `src/pages/Dashboard.tsx` · `".limit(5);"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"await escalateFailure(tenantId, shiftId, "invoice", err);"` ; `src/components/client-management/IncidentsTab.tsx` · `"if (inserted?.id) {"` ; `src/lib/migrate-mutation.ts` · `"if (options?.select) query = query.select(options.select);"`
- Admins and managers land on the Dashboard after signing in; employee-only logins are sent on to their own home page. — *Source:* `src/pages/Login.tsx` · `"return "/dashboard";"` ; `src/App.tsx` · `"if (isEmployeeOnly) return <Navigate to={employeeHomeRoute(coordination)} replace />;"`

### Not available
> A manager whose card opens a module that is switched off can't switch it on: the **Open Modules** and **Upgrade plan** buttons on that screen send managers back to the Dashboard. Ask a company admin. (GAP-015)

> Some figures mislead. **Open Incidents** and **Open Incidents by Severity** count closed incidents as open, the chart leaves out critical incidents, "Unreviewed critical incidents" never goes down because no screen records a review, and **Compliance Rate** counts shifts that haven't happened yet. Check the Incidents tab before you rely on these numbers. (NEW-staff-admin-compliance-34)

> **Shifts Today** and **Completed Today** use the UTC date, so until 10 am AEST (11 am in daylight saving time) they show yesterday's shifts. (NEW-staff-admin-compliance-35)

> If **Shifts Today**, **Open Incidents** or **SLA Breaches** fails to load, the card shows 0 instead of "—". Reload the page before you treat a 0 as an all-clear. (NEW-staff-admin-compliance-32)

> An incident reported on the Incidents tab never appears under **Recent Escalations** or on the Manager Command Dashboard, because the step that should open an escalation for it doesn't run. Check the Incidents tab for new incidents. (NEW-staff-admin-compliance-37)

### Related
- [Check shifts and escalations on the Manager Command Dashboard](#check-shifts-and-escalations-on-the-manager-command-dashboard)
- [Override a shift's compliance status](#override-a-shifts-compliance-status)

## Check shifts and escalations on the Manager Command Dashboard

### What it's for
See past shifts that were never completed, shifts with late notes, shifts whose invoice step failed, and
open escalations, in one place.

### Who can do this
- Company admins, managers and platform admins, when the Manager Dashboard module is switched on. The
  page checks both the role and the module.

### Before you start
- The **Manager Dashboard** module must be switched on for your organisation.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Manager Dashboard**, or the Dashboard's **SLA Breaches** card or **View all** link |
| Manager | Sidebar → **Care modules** → **Manager Dashboard**, or the Dashboard's **SLA Breaches** card or **View all** link |

Page: `/manager-dashboard`

### Steps
1. Open **Manager Dashboard**. `→ /manager-dashboard`
2. Read the four counts at the top: **Non-Compliant**, **SLA Breaches**, **Failed Syncs** and **Open Escalations**.
3. Open the tab you want: **Non-Compliant**, **SLA Breaches**, **Failed Syncs** or **Escalations**.
4. To see only one day's non-compliant shifts, pick the date in the date box above the tabs.
5. Click **Clear** to remove the filters.
6. On a non-compliant shift you have dealt with another way, click **Override** (see [Override a shift's compliance status](#override-a-shifts-compliance-status)).

### What you see after
- "Some compliance data failed to load. The counts below may be incomplete — do not treat this dashboard as all clear. Refresh to retry." — at least one list didn't load. Its count shows "—" and its tab says it could not be loaded.
- "No non-compliant shifts", "No SLA breaches", "No failed syncs" or "No open escalations" — that list loaded and is empty.
- The **Non-Compliant** and **Escalations** lists update by themselves when shifts or escalations change. Reload the page to update the other two.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Non-compliant shifts could not be loaded — not an all-clear." | The list failed to load. The same message appears for the other tabs. | Refresh the page. If it keeps happening, contact ProtectorCare support. |
| "{module} is not switched on" | The Manager Dashboard module is off for your organisation. | Company admin: click **Open Modules** and switch it on if your plan includes it. Manager: ask a company admin. |

### Rules behind it
- **Non-Compliant** lists shifts dated before today (the UTC date) whose compliance status is anything but completed. These are mostly shifts nobody finished the completion steps for, and shifts whose invoice step failed (compliance shown as error). — *Source:* `src/pages/ManagerDashboard.tsx` · `".not("compliance_status", "eq", "completed")"` ; `src/pages/ManagerDashboard.tsx` · `".lt("shift_date", new Date().toISOString().split("T")[0])"` ; `src/lib/escalation-engine.ts` · `".update({ compliance_status: "error", sync_status: "failed" })"`
- Each tab shows at most 50 rows, newest first, and the counts stop at 50. — *Source:* `src/pages/ManagerDashboard.tsx` · `".limit(50);"`
- The worker and client boxes don't remove rows: a shift that doesn't match stays in the list with its Worker or Client shown as "—". The filters and the date apply to the **Non-Compliant** tab only. — *Source:* `src/pages/ManagerDashboard.tsx` · `"q.ilike("employees.full_name""` ; `src/pages/ManagerDashboard.tsx` · `"queryKey: ["manager-noncompliant", tenantId, workerFilter, clientFilter, dateFilter],"`
- **SLA Breaches** lists shifts whose notes were submitted more than 120 minutes after the shift's recorded completion time. The breach notification goes only to the person who submitted the notes, not to managers. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const slaBreach = delayMinutes > 120;"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"user_id: user!.id,"`
- **Failed Syncs** lists shifts whose automatic invoice step failed after completion. Managers, company admins and platform admins get a notification that links here. Nothing on this page retries the invoice step, and only a successful completion clears a failed sync. — *Source:* `src/lib/escalation-engine.ts` · `"await dbRpc("notify_tenant_managers", {"` ; `src/lib/escalation-engine.ts` · `"link: "/manager-dashboard","` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"sync_status: "success""`
- **Escalations** lists every escalation whose status is open. The tab has no actions, so you can't resolve an escalation here. — *Source:* `src/pages/ManagerDashboard.tsx` · `".eq("status", "open")"`
- An SLA breach never creates an escalation: the shift completion steps use only the invoice-failure escalation. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"import { escalateFailure } from "@/lib/escalation-engine";"`
- The page listens for changes to shifts and escalations and reloads those two lists. — *Source:* `src/pages/ManagerDashboard.tsx` · `".channel("manager-dashboard")"`

### Not available
> The worker and client filter boxes don't narrow the list, each list and its count stop at 50, and there is no way to close an escalation or clear a failed sync, so those two lists only grow. (NEW-staff-admin-compliance-36)

> **Non-Compliant** works out which shifts are before today from the UTC date, so until 10 am AEST (11 am in daylight saving time) yesterday's unfinished shifts are not listed yet. (NEW-staff-admin-compliance-35)

### Related
- [Override a shift's compliance status](#override-a-shifts-compliance-status)
- [Read your Dashboard](#read-your-dashboard)

## Override a shift's compliance status

### What it's for
Record an audited override that marks a non-compliant shift's compliance as completed, with the reason.
Use it only when the shift can't be completed through the normal shift completion steps.

### Who can do this
- Company admins, managers and platform admins, from the Manager Command Dashboard. The Manager Dashboard
  module must be switched on.

### Before you start
- The shift must be on the **Non-Compliant** tab.
- Have a reason of at least 50 characters ready. It is kept with your name, the time and the override type.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Manager Dashboard** → **Non-Compliant** tab |
| Manager | Sidebar → **Care modules** → **Manager Dashboard** → **Non-Compliant** tab |

Page: `/manager-dashboard` · Tab: **Non-Compliant**

### Steps
1. Open **Manager Dashboard**. `→ /manager-dashboard`
2. On the **Non-Compliant** tab, find the shift and click **Override**.
3. In **Compliance Override**, choose the **Override Type**: **Missing Check-Out**, **Late Documentation**, **Duration Variance**, **Incomplete Checklist**, **Vague Notes Override** or **Other**.
4. Type at least 50 characters in **Reason**.
5. Click **Submit Override**.

### What you see after
- "Override recorded and logged" — the override is saved and the shift's compliance status becomes completed. The shift leaves the **Non-Compliant** list and counts as completed in the Dashboard's **Compliance Rate**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Not authenticated" | Your session hasn't loaded your login or organisation. | Sign out, sign in again and retry. |

### Rules behind it
- **Submit Override** stays greyed out until you choose a type and the reason has at least 50 characters. — *Source:* `src/components/compliance/ComplianceOverrideDialog.tsx` · `"const reasonValid = reason.trim().length >= 50;"` ; `src/components/compliance/ComplianceOverrideDialog.tsx` · `"disabled={!overrideType || !reasonValid || submitOverride.isPending}"`
- The override changes only the shift's compliance status. It doesn't complete the shift: no invoice, timesheet or pay is created, and the shift's own status stays the same. Worker pay is worked out only when a shift's status becomes completed. — *Source:* `src/components/compliance/ComplianceOverrideDialog.tsx` · `".update({ compliance_status: "completed", updated_at: new Date().toISOString() })"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"trg_client_shift_compute_pay"`
- A shift on the **Failed Syncs** tab stays there after an override: the override doesn't change its sync status. — *Source:* `src/components/compliance/ComplianceOverrideDialog.tsx` · `"compliance_status: "completed""`
- The override is written to the audit log and can't be undone in ProtectorCare. — *Source:* `src/components/compliance/ComplianceOverrideDialog.tsx` · `""compliance_override""` ; `src/components/compliance/ComplianceOverrideDialog.tsx` · `"This action is fully audited and cannot be reversed."`
- The auditor evidence summary counts your organisation's overrides. — *Source:* `supabase/migrations/20260930040000_auditor_evidence_dashboard.sql` · `"select count(*) into v_ovr from public.compliance_overrides o where o.tenant_id = a.tenant_id;"`
- The page doesn't read back the result of the change to the shift's compliance status before it shows its message. — *Source:* `src/components/compliance/ComplianceOverrideDialog.tsx` · `"await dbUntyped.from("client_shifts")"`

### Not available
> "Override recorded and logged" can appear even if the shift's compliance status wasn't changed, because the page doesn't check that save. Check that the shift has left the **Non-Compliant** list before you rely on the override (NEW-staff-admin-compliance-38).

### Related
- [Check shifts and escalations on the Manager Command Dashboard](#check-shifts-and-escalations-on-the-manager-command-dashboard)

## Clear exceptions in the Ops Inbox

### What it's for
Deal with the items ProtectorCare couldn't process on its own: regulator notification deadlines, worker
screening problems, rejected claims, timesheet variances, cancellations and clinic booking issues.

### Who can do this
- Company admins, managers and platform admins, when the Manager Dashboard module is switched on (the Ops
  Inbox runs on it). The server accepts an action only from a manager, company admin or platform admin of
  the same organisation.

### Before you start
- The **Manager Dashboard** module must be switched on.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Ops Inbox** |
| Manager | There is no sidebar link and no Ctrl/Cmd+K entry. Open it from a notification that links to it, or type `/ops-inbox` after your ProtectorCare web address. |

Page: `/ops-inbox`

### Steps
1. Open **Ops Inbox**. `→ /ops-inbox`
2. Read the counts at the top: **Open exceptions**, **Statutory**, **$ at risk in queue**, **Median time to clear** and **Auto-approved (7d)**.
3. Start with the top card. Its badges show how urgent it is and its type, for example **Incident clock**, **Screening**, **Claim rejection** or **Timesheet variance**.
4. Click the card's highlighted button to act on it, or one of its other buttons if that fits better.
5. Click **Dismiss** if the card needs no action.

### What you see after
- "Resolved — the action was applied" — the card closes. Some buttons also do the work: **Approve the submitted hours**, **Trim to the rostered hours** and **Reject back to the worker** change the timesheet; **Mark as booked (confirmed at the clinic)** confirms the clinic booking; **Confirm private (self-funded)** records the booking as privately funded; **Notify the worker to renew** sends the worker a notification.
- "Cause cleared — {n} exceptions resolved in one commit" — a card marked **{n} records · one fix** closed all its records at once.
- Some buttons take you to another page and leave the card open: **Open the pre-filled draft**, **Check the plan dates / regenerate periods**, **Attach a funding line**, **Fix the cause and resubmit the group** and **Stage reassignments for affected shifts**. The card closes by itself at the next hourly check once the cause has gone.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "cannot trim to the roster — no completed rostered hours found for the week of {week}" | The worker has no completed rostered shifts that week, so there is nothing to trim to. | Use **Approve the submitted hours** or **Reject back to the worker** instead. |
| "this booking can no longer be confirmed (state: {state}) — dismiss the card instead" | The clinic booking was cancelled, completed or deleted. | Click **Dismiss**. |
| "{worker} has no portal account — contact them directly" | The worker can't receive a notification in ProtectorCare. | Contact the worker yourself, then dismiss the card. |

### Rules behind it
- Cards are ordered statutory first (least time left first), then money (largest net amount first), then operational. — *Source:* `src/lib/ops-inbox.ts` · `"if (a.deadline && b.deadline) return a.deadline.localeCompare(b.deadline);"` ; `src/lib/ops-inbox.ts` · `"const d = Math.abs(b.net) - Math.abs(a.net);"`
- A check runs every hour at 17 minutes past. It first closes cards whose cause has gone, then raises cards for: regulator notifications due within 48 hours or overdue, worker screening clearances expiring within 14 days or in a blocking state, rejected NDIS claims, draft claims outside every funding period, clinic booking handoffs unconfirmed for 24 hours (they expire after 7 days), and confirmed clinic bookings with no funding line. — *Source:* `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"select cron.schedule('ops-inbox-sweep', '17 * * * *',"` ; `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"and rn.due_at <= now() + interval '48 hours'"` ; `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"and sr.expiry_date <= current_date + 14)"` ; `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"if rec.handed_off_at <= now() - interval '7 days' then"`
- Statutory cards are never grouped and close one at a time. — *Source:* `src/lib/ops-inbox.ts` · `"if (r.group_key && r.severity !== "statutory") {"` ; `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"statutory exceptions resolve one at a time through the inbox — never in bulk, never by direct update"`
- **Dismiss** closes any card, a statutory one included, and the same situation never re-opens a card by itself. Dismissing an **Incident clock** card doesn't submit or cancel the regulator notification. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"Once a human closed this exact situation, automation never re-opens it;"`
- Only these buttons do work beyond closing the card: approve, trim or reject a timesheet, mark a booking as booked, confirm a booking as private, and notify a worker. Every other button that doesn't open another page just closes the card, with the same "Resolved — the action was applied" message. **Accept the pay item** on a cancellation card closes the card and leaves the short-notice pay item as it is. — *Source:* `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"same transaction: approve/trim/reject a timesheet,"` ; `src/pages/OpsInbox.tsx` · `"else resolve.mutate({ card, action: a.key });"` ; `src/components/client-management/CancellationDialog.tsx` · `"Offer a fill shift for the freed window"`
- Every action is written to the audit log. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"'ops_exception_resolved'"`
- Only managers, company admins and platform admins can act on a card. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"only staff can resolve exceptions"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"SELECT public.has_role(_uid,'manager'::app_role)"`
- The queue reloads every minute and reads the latest 500 exceptions. If it can't load, the page still shows "Queue clear.", so a clear queue straight after a connection problem isn't proof that nothing is waiting. — *Source:* `src/pages/OpsInbox.tsx` · `"refetchInterval: 60_000,"` ; `src/pages/OpsInbox.tsx` · `".order("created_at", { ascending: false }).limit(500);"` ; `src/pages/OpsInbox.tsx` · `"const { data: rows = [], isLoading } = useQuery({"`

### Not available
> Managers have no sidebar link to the Ops Inbox, and it isn't in Ctrl/Cmd+K, because it isn't a module. Use a notification link or type the address. (GAP-016)

> **Nudge the booker**, **Offer a fill shift for the freed window** and **Open a security incident** only close the card. You still see "Resolved — the action was applied", but no message is sent, no shift is offered and no incident is opened. **Write the group off** and **Write off** also only close the card and leave the claim as it was. Do the work yourself before you click. (NEW-staff-admin-compliance-31)

> If the queue can't load, the page shows "Queue clear." anyway. Reload the page before you trust an empty queue. (NEW-staff-admin-compliance-32)

> **Open the pre-filled draft** on an **Incident clock** card opens the whole Regulatory Notifications list, not that notice, and nothing in the notice is filled in for you. Find the notice in the list by the regulator and due date the card names. (NEW-staff-admin-compliance-11)

### Related
- The **Auto-approve policy** button (rule TS-01, timesheets that match the roster) is covered with timesheet approvals in the people pages.
- Guide `approve-timesheets`

## Record a restrictive practice and send it for authorisation

### What it's for
Record a regulated restrictive practice for a participant, then send it through your organisation's
approval workflow for sign-off.

### Who can do this
- Company admins, managers and platform admins. Client Management admits only these roles, and the server
  lets only them create or change these records.

### Before you start
- To route the record to approvers, a company admin needs an active restrictive practice workflow on the **Workflows** tab of the **Approvals** page (the Approvals module must be on). Without one, **Submit** only marks the record pending and nobody is asked to approve it.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management**, then the page menu **Clinical** → **Restrictive Practices** |
| Manager | There is no sidebar link: press Ctrl/Cmd+K, choose **Client Management** under **Navigation**, then **Clinical** → **Restrictive Practices** |

Page: `/client-management?tab=restrictive_practices` · Tab: **Restrictive Practices** (`?tab=restrictive_practices`)

### Steps
1. Open **Restrictive Practices** from the **Clinical** menu. `→ /client-management?tab=restrictive_practices`
2. Click **Record RP**.
3. In **Record a restrictive practice**, choose the person in the first box and the **Practice type**.
4. Fill in **Description (use, triggers, least-restrictive alternatives)**.
5. Add the **BSP reference**, **Risk level**, **Expected frequency**, **Review date** and **Authoriser (guardian)** if you have them.
6. Click **Save draft**.
7. On the new record, click **Submit**.

### What you see after
- "Restrictive practice recorded (draft)" — the record is listed with the status draft.
- "Submitted for authorisation — track in Approvals → My approvals" — your workflow has started and the record shows pending. When the last approver approves it, it shows authorised; if it is rejected, it shows rejected.
- "Marked pending — configure a 'restrictive_practice' workflow in Approvals → Workflows to route it" — the record shows pending, but no workflow started, so nobody has been asked to approve it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Describe the restrictive practice" | The description box is empty. | Describe the practice, then click **Save draft** again. |

### Rules behind it
- Only managers, company admins and platform admins of your organisation can create or change these records. — *Source:* `supabase/migrations/20260719340000_restrictive_practice_authorisations.sql` · `"CREATE POLICY rpa_staff_write"`
- The practice types are seclusion, chemical, mechanical, physical, environmental and psychosocial restraint. — *Source:* `src/components/client-management/RestrictivePracticeTab.tsx` · `"const PRACTICE_TYPES = ["seclusion", "chemical", "mechanical", "physical", "environmental", "psychosocial"];"`
- **Submit** starts your newest active restrictive practice workflow that has at least one step. With none, nothing is routed. If the workflow fails to start for any other reason, you see the same "Marked pending" message. — *Source:* `supabase/migrations/20261029152000_external_ids_and_audit_ties.sql` · `"IF v_wf.id IS NULL THEN RETURN NULL; END IF;"` ; `src/lib/approval-engine.ts` · `"return (data as string | null) ?? null;"`
- The final approval decision sets the record to authorised or rejected. — *Source:* `src/lib/approval-completions.ts` · `"status === "approved" ? "authorised" : "rejected""`
- The **Form** and **Blank use record** buttons are meant to open a printable form in a new tab, but the tab is opened in a way that stops ProtectorCare writing the form into it. — *Source:* `src/lib/sil-forms.ts` · `"const w = window.open("", "_blank", "noopener,noreferrer");"` ; `src/lib/sil-forms.ts` · `"if (!w) return;"`

### Not available
> The **Form** and **Blank use record** buttons open an empty browser tab instead of the printable form. Contact ProtectorCare support if you need the forms. (NEW-staff-admin-compliance-33)

> "Restrictive practice recorded (draft)", and the message you see after **Submit**, can appear even when the change wasn't saved, because the page doesn't check the save. Check that the record is listed with the status draft, or shows pending after **Submit**, before you rely on it. (NEW-staff-admin-compliance-38)

### Related
- [Log restrictive-practice uses and the monthly report](#log-restrictive-practice-uses-and-the-monthly-report)

## Log restrictive-practice uses and the monthly report

### What it's for
Log each use of a restrictive practice, record that you submitted the monthly report to the Commissioner,
and track the behaviour support plan deadlines.

### Who can do this
- Company admins, managers and platform admins on this page. The server also lets a worker log a use, and
  lets managers, company admins and platform admins update monthly reports and behaviour support plans.

### Before you start
- Log each use when it happens. Use records can't be edited or deleted, so a mistake is corrected with a new record.
- Submit the monthly report in the Commission's own portal first, and keep the reference number it gives you.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management**, then the page menu **Clinical** → **Restrictive Practices** |
| Manager | There is no sidebar link: press Ctrl/Cmd+K, choose **Client Management** under **Navigation**, then **Clinical** → **Restrictive Practices** |

Page: `/client-management?tab=restrictive_practices` · Tab: **Restrictive Practices** (`?tab=restrictive_practices`)

### Steps
1. Open **Restrictive Practices** from the **Clinical** menu. `→ /client-management?tab=restrictive_practices`
2. In **Use log**, click **Log a use**.
3. Choose the **Participant** and the **Practice type**, set **When it was used** and **Duration (minutes)**, and describe **What happened**.
4. Click **Log use**.
5. In **Monthly reports to the Commissioner**, click **Mark submitted** next to the month you submitted.
6. Type the **Commissioner portal reference** and click **Submit**.
7. When a behaviour support practitioner is engaged, click **Record practitioner engagement** under **Behaviour support plans**.
8. Choose the **Participant**, type the **Practitioner** and the **Engaged on** date, and click **Record**.
9. When a plan has been lodged, click **Interim lodged** or **Comprehensive lodged** on its row.

### What you see after
- "Use logged — it will appear in the monthly report" — the use is in the log, which shows the latest 20.
- "Monthly report recorded as submitted" — the month shows submitted with your reference.
- "BSP engagement recorded — interim due in 1 month, comprehensive in 6" — the plan's two due dates are set from the engagement date.
- "Recorded" — the interim or comprehensive plan shows as lodged on that date.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Describe what happened" | **What happened** is empty. | Describe the use, then click **Log use** again. |
| "Reference number is required" | **Commissioner portal reference** is empty. | Type the reference from the Commission's portal. |
| "Choose the participant" | No participant was chosen for the behaviour support plan. | Choose the **Participant**, then click **Record**. |

### Rules behind it
- A row for last month is created automatically by a daily job for every organisation with an authorised or pending restrictive practice, or a use logged that month. Months with no uses get a nil report row too. — *Source:* `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"where a.tenant_id = t.id and a.status in ('authorised', 'pending'))"` ; `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"select cron.schedule('rp-monthly-cycle', '0 2 * * *',"`
- The report is due 5 business days after the month ends, unless a different number has been set for your organisation (there is no screen for this setting). — *Source:* `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"select coalesce(nullif(ts.settings->>'rp_report_due_business_days', '')::int, 5)"`
- Managers, company admins and platform admins are notified when the row is created, and once more if it becomes overdue. — *Source:* `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"'Restrictive practice monthly report due',"` ; `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"'Restrictive practice monthly report OVERDUE',"` ; `supabase/migrations/20260807104000_shift_not_taken_path.sql` · `"ur.role in ('manager'::app_role, 'company_admin'::app_role, 'platform_admin'::app_role)"`
- The use count is taken when the month's row is created. A use logged later for that month isn't added to it. — *Source:* `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"on conflict (tenant_id, period_month) do nothing;"`
- **Mark submitted** only records the reference in ProtectorCare. Nothing is sent to the Commission. — *Source:* `src/components/client-management/RpComplianceSection.tsx` · `"status: "submitted", submitted_at"`
- The interim behaviour support plan is due 1 month after the engagement date and the comprehensive plan 6 months after; the server sets both. Reminders go out 7 days and 1 day before each due date, then weekly while it is overdue. — *Source:* `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"v_interim := (new.engaged_on + interval '1 month')::date;"` ; `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"(r.i_due - current_date) in (7, 1)"`
- Use records are append-only. — *Source:* `supabase/migrations/20260907090000_phaseC3_rp_monthly_and_bsp_clocks.sql` · `"restrictive-practice use records are append-only — corrections are new rows"`

### Related
- [Record a restrictive practice and send it for authorisation](#record-a-restrictive-practice-and-send-it-for-authorisation)

## Keep a medication chart and record doses (eMAR)

### What it's for
Keep a client's medication chart up to date and record each dose as given, refused, withheld or not
available.

### Who can do this
- Company admins, managers and platform admins on this page. The server lets managers, company admins,
  platform admins and the client's assigned support coordinator change the chart, and lets workers record
  doses for their own clients.

### Before you start
- Record the client's allergies on the **Clinical Record** tab first. The eMAR checks each medication against the client's current allergies.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management**, then the page menu **Clinical** → **eMAR** |
| Manager | There is no sidebar link: press Ctrl/Cmd+K, choose **Client Management** under **Navigation**, then **Clinical** → **eMAR** |

Page: `/client-management?tab=emar` · Tab: **eMAR** (`?tab=emar`)

### Steps
1. Open **eMAR** from the **Clinical** menu. `→ /client-management?tab=emar`
2. Choose the client in **Select client**.
3. On **Medications**, click **Add Medication**.
4. Fill in **Medication Name**, **Dosage**, **Route**, **Frequency**, **Prescriber**, **Instructions**, **Start Date** and **End Date**, and switch on **PRN (As Needed)** if it is taken only as needed.
5. If an allergy warning appears, tick **Prescriber has confirmed this despite the recorded allergy** only once the prescriber has confirmed it.
6. Click **Add Medication**.
7. To record a dose, click **Record Admin** on the medication.
8. Choose the **Status**, type the **Refusal Reason** if it was refused, add any **Notes**, and click **Record**.
9. To change a medication, click **Amend**, make the change and click **Save changes**. To stop it, click **Discontinue**.
10. Open **Administration History** to see the latest 50 records and who recorded each one.

### What you see after
- A confirmation that the medication was added, updated or discontinued, or that the administration was recorded.
- "Given despite a recorded allergy — prescriber confirmed." — shown on a dose recorded with the allergy confirmation ticked.
- "Recorded by — (no staff attribution on this entry)" — an older entry that doesn't say who gave the dose.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Refusal reason is mandatory" | The status is refused but **Refusal Reason** is empty. | Type the reason, then click **Record**. |
| "Acknowledge the allergy to continue" | The medication matches one of the client's current allergies. | Confirm with the prescriber. Tick the box only if they confirm it. |
| "Couldn't load {list}" | The client's allergies didn't load, so the allergy check can't run. **Add Medication** and **Amend** stay greyed out. | Click **Try again**. |
| "Medication not updated — you don't have permission to change this medication chart." | The server refused the change. | Ask a manager or company admin to make it. |
| "Medication not discontinued — you don't have permission to change this medication chart." | The server refused to stop the medication. | Ask a manager or company admin to do it. |

### Rules behind it
- The allergy check compares the medication name with the client's current allergies; ended allergies are ignored. It never blocks, but saving needs the prescriber confirmation tick, which is stored with the medication or dose. — *Source:* `src/components/client-management/EMARTab.tsx` · `".is("ended_at", null);"` ; `src/components/client-management/EMARTab.tsx` · `"allergy_override_ack: medConflicts.length > 0,"`
- Only a dose recorded as given needs the confirmation. Refused, withheld and not available doses don't. — *Source:* `src/components/client-management/EMARTab.tsx` · `"const adminOverrideNeeded = adminConflicts.length > 0 && adminForm.status === "given";"`
- Each dose is recorded against your login, and your staff record if you have one. The time given is recorded only for a dose that was given. — *Source:* `src/components/client-management/EMARTab.tsx` · `"administered_at: adminForm.status === "given" ? new Date().toISOString() : null,"`
- **Discontinue** doesn't delete the medication: it marks it inactive with today's date as the end date, and it drops off the list. — *Source:* `src/components/client-management/EMARTab.tsx` · `"is_active: false"`
- Only managers, company admins, platform admins and the client's assigned support coordinator can change the chart. — *Source:* `supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql` · `"clinical PLAN records are written only by managers, company_admins, platform_admins and"`
- The **Coordinating** bar above this tab is separate from **Select client**: choosing someone there logs billable support coordination time for them while you work. — *Source:* `src/pages/ClientManagement.tsx` · `"const clientContextTabs = ["clients", "care_plans", "incidents", "emar", "notes"];"` ; `src/hooks/use-coordinator-session.ts` · `"const COORD_ITEM = "07_002_0106_8_3";"`

### Related
- [Review note quality with the AI scorer](#review-note-quality-with-the-ai-scorer)

## Review note quality with the AI scorer

### What it's for
Score recent client notes with the AI, then say whether it judged each one fairly, so scoring matches your
organisation's standards.

### Who can do this
- Company admins, managers and platform admins.

### Before you start
- Only notes of at least 50 characters that nobody has reviewed yet are listed.
- Scoring uses ProtectorCare's AI assistant, so it needs a working connection.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management**, then the page menu **Clinical** → **Note Review** |
| Manager | There is no sidebar link: press Ctrl/Cmd+K, choose **Client Management** under **Navigation**, then **Clinical** → **Note Review** |

Page: `/client-management?tab=note_review` · Tab: **Note Review** (`?tab=note_review`)

### Steps
1. Open **Note Review** from the **Clinical** menu. `→ /client-management?tab=note_review`
2. On a note, click **Score with AI**.
3. Read the **AI score** out of 100 and the feedback next to it.
4. Click **AI got it right** if you agree with the score.
5. If you don't agree, click **AI was wrong**, say what it got wrong, and click **Send correction**.

### What you see after
- "Verdict recorded — the scorer learns from this." — the note leaves the queue, and your verdict and reason are used in future scoring.
- "Scorer accuracy: learning — your verdicts calibrate it to your standards." — shown under the heading until the first verdict is recorded. After that, the line shows how often the scorer has matched supervisors.
- "No notes awaiting quality review." — there is nothing to review.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "The scorer returned no score" | The AI replied without a score. | Click **Score with AI** again. |
| "Couldn't score this note — try again." | Scoring failed for an unknown reason. | Click **Score with AI** again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- The queue takes the 50 newest notes nobody has reviewed and then hides those shorter than 50 characters, so it can show fewer than 50. — *Source:* `src/components/client-management/NoteQualityReview.tsx` · `".limit(50);"` ; `src/components/client-management/NoteQualityReview.tsx` · `".filter((n) => (n.content ?? "").trim().length >= 50)"`
- The AI scores each note from 0 to 100 on specificity, objectivity, professional language, actionable detail and relevance to care delivery. Past supervisor corrections are added to every request. — *Source:* `supabase/functions/ai-assistant/index.ts` · `"Score the note in the user message from 0-100 based on: specificity, objectivity, professional language, actionable detail, and relevance to care delivery."` ; `src/components/client-management/NoteQualityReview.tsx` · `"supervisor corrections on note scoring"`
- A score isn't saved until you give a verdict. The verdict writes the score, the feedback, your verdict and your name onto the note. — *Source:* `src/components/client-management/NoteQualityReview.tsx` · `"quality_verdict: verdict,"`
- If you send a correction without a reason, "AI score was wrong" is recorded as the reason. — *Source:* `src/components/client-management/NoteQualityReview.tsx` · `"note_reason: reason.trim() || "AI score was wrong""`
- If the queue fails to load, the page shows the same "No notes awaiting quality review." message. — *Source:* `src/components/client-management/NoteQualityReview.tsx` · `"const { data: notes = [], isLoading } = useQuery({"`

### Not available
> If the queue can't load, the page shows "No notes awaiting quality review." anyway. Reload the page before you treat the queue as empty. (NEW-staff-admin-compliance-32)

> "Verdict recorded — the scorer learns from this." can appear even if the verdict wasn't saved on the note, because the page doesn't check that save. If the note is still in the queue afterwards, the verdict wasn't saved: give it again. (NEW-staff-admin-compliance-38)

### Related
- [Keep a medication chart and record doses (eMAR)](#keep-a-medication-chart-and-record-doses-emar)
