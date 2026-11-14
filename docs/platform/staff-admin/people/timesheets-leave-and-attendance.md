---
title: Timesheets, leave and attendance
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [hr, time-off, attendances, manager-dashboard, expenses, timesheets]
routes: [/admin/timesheet-approvals, /hr, /time-off, /attendances, /ops-inbox, /expenses, /timesheets]
sources:
  - src/pages/TimesheetApprovals.tsx
  - src/components/ManualTimesheetReview.tsx
  - src/lib/admin-design.ts
  - src/components/QueryError.tsx
  - src/components/worker/WorkerTimesheetsTab.tsx
  - src/pages/OpsInbox.tsx
  - src/pages/HR.tsx
  - src/pages/TimeOff.tsx
  - src/components/LeaveBalances.tsx
  - src/lib/leave-engine.ts
  - src/lib/automations/timeoff-attendance.ts
  - src/pages/Attendances.tsx
  - src/pages/Expenses.tsx
  - src/lib/automations/expenses-finance.ts
  - src/pages/Timesheets.tsx
  - src/lib/form-feedback.ts
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/lib/payroll-engine.ts
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260723100000_module2_worker_timesheets.sql
  - supabase/migrations/20260723110000_timesheet_approval_locks_attendance.sql
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql
  - supabase/migrations/20260803120000_timesheet_automation.sql
  - supabase/migrations/20260908150000_phaseF1_ops_inbox.sql
  - supabase/migrations/20260910150000_phaseK_verification_hardening.sql
  - supabase/migrations/20260911090000_phaseL_ops_actions_act.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260723140000_module3b_leave_rpcs.sql
  - supabase/migrations/20260927100000_fix_first_hardening.sql
  - supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql
  - supabase/migrations/20260927110000_roster_flags_publish.sql
  - supabase/migrations/20260308130714_ee9c20cc-7c48-4fda-a889-76f4c259a42e.sql
covers: [approve-timesheets, approve-leave, TS-01, TS-02]
gaps: [GAP-016, GAP-025, GAP-026, GAP-040, GAP-053, NEW-staff-admin-people-41, NEW-staff-admin-people-42, NEW-staff-admin-people-43, NEW-staff-admin-people-44, NEW-staff-admin-people-45, NEW-staff-admin-people-46, NEW-staff-admin-people-48]
status: current
last_verified: 444becf
---

# Timesheets, leave and attendance

Where managers and admins check the hours and the time off their workers record. Weekly timesheets that
workers submit from the web Worker Portal, and the manual hours entries they add in the phone app, wait on
**Timesheet Approvals**. If you turn on automatic approval (rule TS-01), a daily job approves the weeks that
match the roster and sends the rest to the **Ops Inbox**. Leave requests are decided on the Employees page
or the Time Off page, and approved leave blocks the worker's shifts on those days. The Attendances page
checks people in and out from the office, and the Expenses page approves expense claims. The award checks
use the [SCHADS](../../_glossary.md#schads) rules.

> Not available: The **Timesheets** page (`/timesheets`, which company admins open from **Human Resources** → **Timesheets**) logs time spent on projects and tasks. It isn't where care-shift timesheets are approved: use **Timesheet Approvals**. (GAP-025)

## Approve or reject a worker's weekly timesheet

### What it's for
Check the week of hours a worker has submitted, then approve it or send it back with a reason.
Approving locks the worker's check-in records for that week.

### Who can do this
- Managers, company admins and platform admins — the page admits these roles, and no module needs to be switched on.
- The server accepts the decision only from a manager, company admin or platform admin of the worker's own organisation.

### Before you start
- The worker has sent the week with **Submit week** on the **Weekly timesheet** card of the web Worker Portal. Until then the week doesn't appear here.
- If automatic approval (rule TS-01) is on, a daily job may already have approved the weeks that match the roster.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Timesheet Approvals** |
| Manager | Sidebar → **Human Resources** → **Timesheet Approvals** |

Page: `/admin/timesheet-approvals`

### Steps
1. In the sidebar, under **Human Resources**, open **Timesheet Approvals**. `→ /admin/timesheet-approvals`
2. Find the worker in the **Worker** column.
3. Check **Shift** (the week, and how many check-in records it holds), **Hours** and **SCHADS**.
4. To approve the week, click **Approve**.
5. To send it back instead, click **Reject**.
6. Type the reason in the **Reason (shown to the worker)…** box.
7. Click **Reject** in the dialog.

### What you see after
- A confirmation appears, the week leaves the list and its status becomes approved. The worker's check-in records for that week are locked: the worker can no longer change them, but managers and admins still can.
- "Timesheet rejected — returned to the worker." — the week leaves the list. On the worker's **Weekly timesheet** card it shows **Rejected**, with "Rejected: {reason}" when you gave a reason, and the worker can send it again with **Resubmit week**.
- While the award checks load, the **SCHADS** column says "Checking…". Then it shows **Pass**, or "Check:" followed by the first finding.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing awaiting approval." | No worker has a submitted week waiting. | Nothing to do. A worker who uses only the phone app can't submit a week (see Not available). |
| "SCHADS check failed to load" | The award checks for that week didn't load. **Approve** still works, but you haven't seen the checks. | Reload the page and look at the column again before you decide. |
| "Couldn't load {list}" | The list of submitted timesheets didn't load. It is a loading error, not an empty list. | Click **Try again**. |
| `not_pending_review` | The week is no longer waiting: someone else decided it, or it was approved automatically or from the Ops Inbox. | Reload the page. |
| `not_authorised` | Your login isn't a manager or admin of the worker's organisation. | Ask a company admin. |
| `timesheet_not_found` | The timesheet no longer exists. | Reload the page. |

### Rules behind it
- Only a manager, company admin or platform admin of the worker's own organisation can approve or reject a week. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF NOT (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id AND public.is_tenant_staff(v_uid)) THEN"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"SELECT public.has_role(_uid,'manager'::app_role)"`
- Only a week that is waiting (submitted) can be decided. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF r.status <> 'submitted' THEN RAISE EXCEPTION 'not_pending_review'; END IF;"`
- Approving locks every check-in record of that worker whose check-in falls in the 7 days from the start of the week. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"AND check_in >= r.week_start::timestamptz AND check_in < (r.week_start + 7)::timestamptz"`
- A locked record can't be changed from the worker's login. Managers and admins can still correct it. — *Source:* `supabase/migrations/20260723110000_timesheet_approval_locks_attendance.sql` · `"USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR NOT is_locked);"`
- **Hours** is the total of the worked hours on the worker's check-in records for that week at the moment they submitted it, and **Shift** counts those records. — *Source:* `supabase/migrations/20260723100000_module2_worker_timesheets.sql` · `"SELECT COALESCE(sum(worked_hours),0), count(*) INTO v_hours, v_lines"`
- The **SCHADS** column runs the award checks that roster publishing runs (rest breaks, broken shifts, daily and weekly overtime, minimum engagement) over the worker's rostered shifts for that week, not over the hours submitted. — *Source:* `src/lib/admin-design.ts` · `"const SCHADS_CODES = new Set(["rest_break", "broken_breaks", "broken_span", "daily_overtime", "weekly_overtime", "min_engagement"]);"` ; `src/pages/TimesheetApprovals.tsx` · `"dbRpc<RosterFlag[]>("roster_week_flags", { _week_start: w })"` ; `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"from public.client_shifts s"`
- The SCHADS result is a warning only: **Approve** works whatever the column shows. — *Source:* `src/pages/TimesheetApprovals.tsx` · `"onClick={() => review.mutate({ id: r.id, approve: true })}"`
- The reason is optional. The worker sees it only when you give one. — *Source:* `src/pages/TimesheetApprovals.tsx` · `"onClick={() => rejecting && review.mutate({ id: rejecting.id, approve: false, reviewNote: note })}"` ; `src/components/worker/WorkerTimesheetsTab.tsx` · `"{status === "rejected" && header?.review_note && ("`
- The worker can send a rejected week again, but not an approved one. — *Source:* `supabase/migrations/20260723100000_module2_worker_timesheets.sql` · `"IF v_status = 'approved' THEN RAISE EXCEPTION 'already_approved'; END IF;"`
- Each decision is written to the audit log with your note. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"VALUES (r.tenant_id, v_uid, 'timesheet_'||v_new, 'worker_timesheet', _timesheet_id,"`

### Not available
> Workers can submit a week only from the web Worker Portal: the phone app has no way to submit one, so a worker who uses only the phone app never appears in this list. (GAP-053)
>
> The confirmation message says the week is ready for the next pay run. Whether a pay run needs an approved week isn't settled yet, so this page makes no claim either way. (GAP-053)
>
> The daily "Timesheet outstanding" notification, sent to managers and company admins when a worker with completed shifts last week hasn't submitted, opens the Timesheets page. That page logs project time, not care-shift timesheets. Open **Timesheet Approvals** from the sidebar instead. (GAP-025)

> The server doesn't stop a manager or admin deciding their own weekly timesheet, as it does for manual entries. If you also work shifts, ask someone else to decide your week (NEW-staff-admin-people-42).

### Related
- Guide `approve-timesheets` (the hand-written in-app guide for this task). It still says an approved week is ready for the next pay run, which isn't settled: see Not available.
- [Approve or decline a worker's manual hours entry](#approve-or-decline-a-workers-manual-hours-entry)
- [Turn on automatic approval for timesheets that match the roster](#turn-on-automatic-approval-for-timesheets-that-match-the-roster)

## Approve or decline a worker's manual hours entry

### What it's for
Approve or decline hours a worker adds by hand in the phone app, for example when they forgot to check in or out.
Approving adds the hours to the worker's check-in records.

### Who can do this
- Managers, company admins and platform admins — the page admits these roles, and no module needs to be switched on.
- The server accepts the decision only from a manager or admin of the worker's organisation, and never on your own entry: a manager who also works shifts needs someone else to review their entries.

### Before you start
- The worker has added the entry in the phone app. An entry is for today or one of the previous 28 days, and covers at most 16 hours.
- If the times fall around a shift rostered to the worker that day, the entry is already linked to that shift and its client. Otherwise you choose the client when you approve.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Timesheet Approvals**, then the **Manual entries** card |
| Manager | Sidebar → **Human Resources** → **Timesheet Approvals**, then the **Manual entries** card |

Page: `/admin/timesheet-approvals`

### Steps
1. In the sidebar, under **Human Resources**, open **Timesheet Approvals**. `→ /admin/timesheet-approvals`
2. Scroll down to the **Manual entries** card. Each row shows the worker, the day, the times and the hours.
3. If the row doesn't say it is linked to that day's shift, choose the client in **Client worked for**.
4. To leave a note for the worker, type it in **Note (optional)**.
5. Click **Approve**, or click **Decline** to turn the entry down.

### What you see after
- "Entry approved — added to the worker's hours." — a check-in record is created for those hours, with the client and your note, and the entry leaves the card. A worker with a web login also gets a "Timesheet entry approved" notification.
- "Entry declined." — the entry leaves the card. A worker with a web login gets a "Timesheet entry declined" notification that includes your note.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No manual entries waiting." | No entry is waiting for a decision. | Nothing to do. |
| "you cannot review your own entry" | The entry is your own. | Ask another manager or admin to review it. |
| "already reviewed" | Someone else has already approved or declined the entry. | Reload the page. |
| "not allowed" | Your login isn't a manager or admin of the worker's organisation. | Ask a company admin. |
| "client not found" | The client you chose isn't in the worker's organisation any more. | Choose another client. |
| "entry not found" | The entry no longer exists. | Reload the page. |

### Rules behind it
- The server refuses a decision from anyone who isn't a manager, company admin or platform admin of the worker's organisation, and refuses a decision on your own entry. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"if m.employee_id = public.my_employee_id() then raise exception 'you cannot review your own entry'; end if;"`
- **Approve** stays greyed out until the entry has a client. — *Source:* `src/components/ManualTimesheetReview.tsx` · `"disabled={review.isPending || (!e.client_id && !client[e.id])}"`
- Approving creates a check-in record that starts at the entry's start time, in your organisation's time zone, and lasts for the entry's hours. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_in := (m.work_date + m.start_time) at time zone v_tz;"`
- Your approval is recorded as approving any time beyond the roster. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"-- The manager's approval covers any time beyond the roster."`
- Workers can add an entry only for today or the previous 28 days, of more than 0 and at most 16 hours, and not overlapping another of their entries that day. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"if _work_date > v_today or _work_date < v_today - 28 then raise exception 'manual_entry_window'; end if;"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"if v_hours <= 0 or v_hours > 16 then raise exception 'invalid_times'; end if;"`
- An entry is linked to the worker's rostered shift that day when its start time falls between 2 hours before the shift starts and 2 hours after it ends. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"and _start between s.start_time - interval '2 hours' and s.end_time + interval '2 hours'"`
- Each decision is written to the audit log. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"case when _approve then 'manual_timesheet_approved' else 'manual_timesheet_declined' end"`

### Not available
> A new entry also sends managers and admins a "Timesheet correction" notification, but its link leads to a page that doesn't exist. Open **Timesheet Approvals** from the sidebar instead (NEW-staff-admin-people-41).

### Related
- Guide `approve-timesheets` (its notes mention the Manual entries card)
- [Approve or reject a worker's weekly timesheet](#approve-or-reject-a-workers-weekly-timesheet)

### Help guide
```help-guide
id: approve-manual-hours
version: 1
keywords: [manual entry, manual hours, hours, correction, timesheet correction, forgot to check out, forgot to check in, decline entry]
roles: [platform_admin, company_admin, manager]
modules: []
surface: desktop
route: /admin/timesheet-approvals
```

## Turn on automatic approval for timesheets that match the roster

### What it's for
Let a daily job approve submitted weekly timesheets whose hours match the worker's completed rostered shifts within a tolerance you set.
This is rule TS-01. Weeks that don't match become cards in the Ops Inbox for someone to decide.

### Who can do this
- Company admins and platform admins. Managers can open the Ops Inbox and the policy box, but the server refuses their save.
- The Ops Inbox needs the Manager Dashboard module to be switched on.

### Before you start
- Workers submit their weeks from the web Worker Portal, and their shifts are rostered and completed. The job compares the hours submitted with completed rostered shifts only.
- The rule is off until someone turns it on, and its tolerance starts at 15 minutes. Organisations that had turned on the earlier automatic approval setting start with the rule on.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Ops Inbox** → **Auto-approve policy** |

Page: `/ops-inbox`

### Steps
1. In the sidebar, under **Care Operations**, open **Ops Inbox**. `→ /ops-inbox`
2. Click **Auto-approve policy** at the top right.
3. Tick **Auto-approve timesheets that match the roster within tolerance**.
4. Type the number of minutes in **Tolerance (minutes)**.
5. Read the preview under it: it shows what share of the last 4 weeks' submitted timesheets 10, 15, 20 and 30 minutes would have approved.
6. Click **Save**.

### What you see after
- "Policy updated — applies prospectively only" — the rule is saved. A save that changes the tick or the tolerance raises the rule's version by one. From the next daily run, each matching week is approved with the note "Auto-approved by rule TS-01 v{version}: attendance matched roster within {minutes} min", and its check-in records are locked as if you had approved it.
- The **Auto-approved (7d)** tile counts the weeks approved this way in the last 7 days.
- To turn the rule off, open **Auto-approve policy** again, untick the box and click **Save**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No submitted timesheets in the last 4 weeks — nothing to preview yet." | There is nothing to work out the preview from. | You can still save the rule. |

### Rules behind it
- For a new organisation the rule is off until someone turns it on, with a tolerance of 15 minutes until it is changed. While it is off, the job approves nothing and raises no cards. — *Source:* `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"when 'TS-01' then '{"tolerance_minutes": 15, "geofence_required": false}'::jsonb"` ; `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"if not v_rule.enabled then continue; end if;"`
- The job runs once a day at 07:00 UTC (5 pm AEST, 6 pm AEDT). — *Source:* `supabase/migrations/20260803120000_timesheet_automation.sql` · `"SELECT cron.schedule('run-timesheet-automation', '0 7 * * *', 'SELECT public.run_timesheet_automation();');"`
- A submitted week is approved when the worker has completed rostered shifts that week, and their hours are within the tolerance (or 2% of the rostered hours, if that is more) of the hours submitted. — *Source:* `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"if v_rostered > 0 and abs(coalesce(rec.total_hours,0) - v_rostered) <= greatest(v_tol_hours, v_rostered*0.02) then"`
- Every other submitted week becomes a **Timesheet variance** card in the Ops Inbox. — *Source:* `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"rec.tenant_id, 'timesheet_delta', 'money',"`
- Each change to the rule raises its version, and each automatic approval records the version that made it. — *Source:* `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"new.version := old.version + 1;"`
- Only company admins and platform admins can save the rule. — *Source:* `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"and (public.has_role(auth.uid(), 'company_admin'::public.app_role)"`
- If the **Tolerance (minutes)** box is empty or 0 when you save, 15 minutes is saved. — *Source:* `src/pages/OpsInbox.tsx` · `"Math.max(0, Number(ruleForm.tolerance_minutes) || 15)"`
- Organisations that had turned on the earlier automatic approval setting were moved to this rule with it switched on and their earlier tolerance. — *Source:* `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"Carry the legacy opt-in forward"`

### Not available
> A tolerance of 0 minutes can't be saved: 0, like an empty **Tolerance (minutes)** box, is saved as 15 minutes (NEW-staff-admin-people-43).

### Related
- [Settle a timesheet variance in the Ops Inbox](#settle-a-timesheet-variance-in-the-ops-inbox)
- [Approve or reject a worker's weekly timesheet](#approve-or-reject-a-workers-weekly-timesheet)

## Settle a timesheet variance in the Ops Inbox

### What it's for
Decide what happens to a submitted week whose hours don't match the roster: approve the hours, trim them to the rostered hours, or send the week back to the worker.

### Who can do this
- Managers, company admins and platform admins — the page admits these roles, and needs the Manager Dashboard module. The server accepts the action from any manager or admin of the organisation.

### Before you start
- Automatic approval (rule TS-01) is on. The daily run raises variance cards only while it is on.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Ops Inbox** |
| Manager | There is no sidebar or Ctrl/Cmd+K entry for the Ops Inbox (GAP-016). Open the page address ending in `/ops-inbox`, or ask a company admin. |

Page: `/ops-inbox`

### Steps
1. Open the **Ops Inbox** the way the Where table shows for your role. `→ /ops-inbox`
2. Find a card marked **Timesheet variance**. It names the worker, the hours submitted and rostered, and the week.
3. Click the action you want: **Approve the submitted hours**, **Trim to the rostered hours** or **Reject back to the worker**. The suggested one is highlighted.

### What you see after
- "Resolved — the action was applied" — the card closes and the timesheet changes straight away.
- **Approve the submitted hours** approves the week as submitted, and **Trim to the rostered hours** first sets its hours to the completed rostered hours. Either way the week's check-in records are locked.
- **Reject back to the worker** rejects the week. A worker with a web login gets a "Timesheet returned" notification asking them to correct and resubmit it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "cannot trim to the roster — no completed rostered hours found for the week of {date}" | The worker has no completed rostered shifts that week, so there is nothing to trim to. | Approve or reject the week instead. |
| "only staff can resolve exceptions" | Your login isn't a manager or admin. | Ask a company admin. |

### Rules behind it
- The action runs in the same step that closes the card. If it fails, the card stays open. — *Source:* `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"aborts the resolution, so a card can never claim an action that didn't run."`
- A card can outlive its week: if the week was already approved or rejected on Timesheet Approvals, any button on the card only closes it. — *Source:* `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"still be resolved as cleanup — but never mutates anything."`
- **Dismiss** closes the card without changing the timesheet. While the week is still waiting, the next daily run raises a new card for it. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"set status = case when _action = 'dismiss' then 'dismissed' else 'resolved' end,"` ; `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"on conflict (tenant_id, type, source_table, source_id) where status = 'open'"`
- Rejecting notifies the worker only if they have a web login. — *Source:* `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"where e.id = wt.employee_id and e.user_id is not null;"`

### Related
- [Turn on automatic approval for timesheets that match the roster](#turn-on-automatic-approval-for-timesheets-that-match-the-roster)
- [Approve or reject a worker's weekly timesheet](#approve-or-reject-a-workers-weekly-timesheet)

## Approve or reject a leave request

### What it's for
Decide on the leave your workers have requested.
Approved leave blocks the worker's shifts on those days from being published on the roster.

### Who can do this
- Managers, company admins and platform admins — the Employees page admits these roles, and the Employees module must be switched on.
- A worker's own login can't approve leave: the server refuses an approved status from it.

### Before you start
- The worker has asked for leave in the phone app or the web Worker Portal, or someone in the office added it on the Time Off page.
- A request from the phone app also sends managers and admins a "Leave request" notification. It opens the Time Off page, which has the same approve and reject buttons.
- Each request shows the type the worker chose. Family and domestic violence leave shows as fdv.
- If your organisation uses a leave approval flow on the Approvals page, decide leave on the Time Off page instead. Deciding it on this tab leaves the matching request on the Approvals page open.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Employees** → **Leave Requests** tab |
| Manager | Sidebar → **Human Resources** → **Employees** → **Leave Requests** tab |

Page: `/hr` · Tab: **Leave Requests**

### Steps
1. In the sidebar, under **Human Resources**, open **Employees**. `→ /hr`
2. Open the **Leave Requests** tab.
3. On a request whose **Status** is pending, click the green tick (**Approve leave request**) to approve it, or the red cross (**Reject leave request**) to reject it.

### What you see after
- A message confirms the leave request was updated. Its status changes to approved or rejected, and the two buttons disappear.
- The **Pending Leaves** count at the top goes down.
- On the roster, any shift of that worker on a day of approved leave is flagged "Worker has approved leave this day.", and that week can't be published until the shift is given to another worker or moved off that day.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No leave requests" | Nobody in your organisation has requested leave yet. | Nothing to do. |
| "Couldn't {verb} the {item}. Please try again." | The decision wasn't saved. | Reload the page and try again. |

### Rules behind it
- A worker's own login can't save an approved status. Managers and admins can. — *Source:* `supabase/migrations/20260723140000_module3b_leave_rpcs.sql` · `"WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR status <> 'approved');"`
- The tab lists the 50 most recent requests. The Time Off page lists them all. — *Source:* `src/pages/HR.tsx` · `"from("leave_requests").select("*, employees(full_name)").order("created_at", { ascending: false }).limit(50)"` ; `src/pages/TimeOff.tsx` · `"from("leave_requests").select("*, employees(full_name)").eq("tenant_id", tenant!.id).order("created_at", { ascending: false })"`
- Roster checks mark a shift on a day of approved leave as blocking, and a week with a blocking flag can't be published. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"select w.id, w.employee_id, w.shift_date, 'on_leave', 'block', 'Worker has approved leave this day.'"` ; `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"if v_blocks > 0 then raise exception 'roster_has_blocking_flags:%', v_blocks; end if;"`
- A worker can't accept an offered shift on a day of approved leave. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"raise exception 'you are on approved leave for this date';"`
- Deciding on this tab saves only the new status and who decided, and leaves any matching request on the Approvals page open. Deciding on the Time Off page also closes that request, and approving there adds a note to the worker's activity and starts any "leave approved" workflow. — *Source:* `src/pages/HR.tsx` · `"updateMut("leave_requests", id, { status: status as any, reviewed_by: user.id }"` ; `src/pages/TimeOff.tsx` · `"dbRpc("close_approval_for_entity", { _entity_type: "leave", _entity_id: id, _status: status })"` ; `src/lib/automations/timeoff-attendance.ts` · `"triggerWorkflow("leave_approved", tenantId, {"`
- A request from the phone app can't overlap the worker's other pending or approved leave. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"raise exception 'overlapping_leave';"`

### Not available
> Family and domestic violence leave shows as its raw type, fdv, to every manager on the leave lists, although the audit log records it only as confidential (NEW-staff-admin-people-46).

### Related
- Guide `approve-leave` (the hand-written in-app guide for this task)
- [Add a leave request for a worker on the Time Off page](#add-a-leave-request-for-a-worker-on-the-time-off-page)

## Add a leave request for a worker on the Time Off page

### What it's for
Record leave for a worker from the office.
The same page lists every leave request and shows each worker's leave balance.

### Who can do this
- Managers, company admins and platform admins, from the sidebar. The page needs the Leave Management module to be switched on.
- The page address itself isn't limited to these roles, but employees and viewers have no sidebar link to it. A login linked to a worker record sees only that worker's own requests and can't approve any.

### Before you start
- The worker is on the Employees list. Removed employees aren't offered.
- Balances count from the day the worker's employee record was added, and use the employment type on their profile, so check the employment type is set. There's no start-date field (see Not available).

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Leave Management** (the page is headed **Time Off**; GAP-026) |
| Manager | Sidebar → **Human Resources** → **Leave Management** (the page is headed **Time Off**; GAP-026) |

Page: `/time-off`

### Steps
1. In the sidebar, under **Human Resources**, open **Leave Management**. `→ /time-off`
2. Click **New Request**.
3. Choose the worker in **Employee**.
4. Choose **Annual**, **Sick**, **Personal** or **Unpaid** in **Type**.
5. Pick the **Start Date** and the **End Date**.
6. If you want to record why, type it in **Reason**.
7. Click **Submit**.

### What you see after
- A message confirms the leave request was created. It appears at the top of the list as pending, and the **Pending** count goes up.
- To decide it, click the green tick on its row to approve it or the red cross to reject it. A message confirms the leave request was approved or rejected.
- Once approved, the leave counts against the worker's balance in **Leave balances**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Select an employee" | No worker is chosen. | Choose the worker in **Employee**. |
| "Start date is required" | **Start Date** is empty. | Pick a start date. |
| "End date is required" | **End Date** is empty. | Pick an end date. |
| "End date must be on or after start date" | The end date is before the start date. | Fix one of the dates. |
| "No employees yet — add one in HR first" | The **Employee** list is empty. | Add the worker on the Employees page first. |
| "Couldn't {verb} the {item}. Please try again." | The request wasn't saved. | Try again. |

### Rules behind it
- If your organisation has a leave approval workflow set up, a request added here also starts it, sized by the number of business days. Without one, nothing extra happens. — *Source:* `src/pages/TimeOff.tsx` · `"business days is passed as the amount so duration-gated steps (e.g. long leave → higher"`
- A worker's own login sees and changes only their own leave requests, and can't save an approved status. — *Source:* `supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql` · `"'leave_requests','payslips','shift_pay','payroll_entries','super_records','appraisals',"` ; `supabase/migrations/20260723140000_module3b_leave_rpcs.sql` · `"OR public.my_employee_id() IS NULL OR status <> 'approved');"`
- Requests added here aren't checked against the worker's other leave. Only requests from the phone app are. — *Source:* `src/pages/TimeOff.tsx` · `"const created = await insertMutation<{ id: string }>("leave_requests", {"` ; `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"raise exception 'overlapping_leave';"`
- Balances are worked out each time the page opens, from the worker's start date on their record, the employment type and approved leave. The start date is always filled in: it is the day the record was added, and no screen changes it. — *Source:* `src/components/LeaveBalances.tsx` · `"select("id, full_name, hire_date, schads_employment_type")"` ; `supabase/migrations/20260308130714_ee9c20cc-7c48-4fda-a889-76f4c259a42e.sql` · `"hire_date DATE NOT NULL DEFAULT CURRENT_DATE,"`
- Casual workers accrue no paid leave. Part-time workers are treated as working half of full-time hours, whatever their contract says. — *Source:* `src/lib/leave-engine.ts` · `"case "casual": return 0;"` ; `src/lib/leave-engine.ts` · `"return 0.5; // FLAG: proxy until contracted ordinary hours are tracked"`
- Sick and personal leave both count against the personal/carer's balance. Unpaid leave counts against none. — *Source:* `src/lib/leave-engine.ts` · `"default: return null; // unpaid / other"`
- The entitlements used are the ones in the note under the table. — *Source:* `src/components/LeaveBalances.tsx` · `"NES minimums: annual 4 wks/yr, personal/carer's 10 days/yr. Long service default 13 wks after 10 yrs"`

### Not available
> **New Request** offers only **Annual**, **Sick**, **Personal** and **Unpaid**, so family and domestic violence leave can't be recorded from the office (NEW-staff-admin-people-46).

> There's no way to record a worker's real start date: balances count from the day their employee record was added. A worker added after they started shows less leave than they have earned, and you can't correct it on screen (NEW-staff-admin-people-48).

> The page's address isn't limited to managers and admins: a viewer, or any login without a worker record, who types it can add, approve or reject leave (NEW-staff-admin-people-45).

### Related
- [Approve or reject a leave request](#approve-or-reject-a-leave-request)

## Check a worker in or out on the Attendances page

### What it's for
Check a worker in when they start work and out when they finish, from the office.
These records aren't linked to a shift or a client.

### Who can do this
- Managers, company admins and platform admins, from the sidebar. The page needs the Attendances module to be switched on.
- The page address itself isn't limited to these roles, but employees and viewers have no sidebar link to it. A login linked to a worker record sees and changes only that worker's own records.

### Before you start
- The worker is on the Employees list.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Attendances** |
| Manager | Sidebar → **Human Resources** → **Attendances** |

Page: `/attendances`

### Steps
1. In the sidebar, under **Human Resources**, open **Attendances**. `→ /attendances`
2. Choose the worker in **Select employee** at the top right.
3. Click **Check In**.
4. When they finish, click **Check Out** on their row.

### What you see after
- "Checked in" — a new row shows the time, with **Active** in the **Check Out** column. The **Open Check-ins** count goes up.
- "Checked out" — the row shows the check-out time and the hours worked.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No attendance records" | Nobody has been checked in yet. | Choose a worker and click **Check In**. |

### Rules behind it
- The hours are worked out in your browser when you click **Check Out**, from the check-in time to now, rounded to two decimal places. — *Source:* `src/pages/Attendances.tsx` · `"const hours = Math.round(((now.getTime() - checkIn.getTime()) / 3600000) * 100) / 100;"`
- The list shows the 200 most recent records. — *Source:* `src/pages/Attendances.tsx` · `"order("check_in", { ascending: false }).limit(200)"`
- A worker's own login sees and changes only their own records, and can't delete any. — *Source:* `supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql` · `"'document_compliance','shift_alerts','shift_compliance_records','geofence_violations','attendances',"`
- A payroll run counts closed check-ins from this page as well as shift check-ins. When both have the same worker and check-in time, only the shift record counts. — *Source:* `src/lib/payroll-engine.ts` · `"Payroll must aggregate BOTH, or a"` ; `src/lib/payroll-engine.ts` · `"const hrDeduped = hrRows.filter((r) => !careKeys.has(key(r)));"`

### Not available
> The page's address isn't limited to managers and admins: a viewer, or any login without a worker record, who types it can check workers in and out (NEW-staff-admin-people-45).

### Related
- [Approve or decline a worker's manual hours entry](#approve-or-decline-a-workers-manual-hours-entry)

## Approve or reject an expense claim

### What it's for
Decide on expense claims that workers send from the phone app or that the office adds, then mark approved claims as posted to accounting.

### Who can do this
- Managers, company admins and platform admins — the page admits these roles, and the Expenses module must be switched on.

### Before you start
- A claim is waiting with the status submitted. A claim from the phone app arrives as submitted and sends managers and admins an "Expense claim" notification that opens this page.
- A claim under $50 added on this page with **New Expense** is approved as it is saved.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Finance** → **Expenses** |
| Manager | Sidebar → **Human Resources** → **Expenses** |

Page: `/expenses`

### Steps
1. Open **Expenses** from the sidebar. `→ /expenses`
2. Find the claim whose **Status** reads submitted.
3. Click the green tick (**Approve**) to approve it, or the red cross (**Reject**) to reject it.
4. When an approved claim is in your accounts, click its tick (**Post to Accounting**) to mark it posted.

### What you see after
- "Status updated" — the claim's status changes.
- "Expense bill {number} auto-created" — after you approve a claim, a draft vendor bill for its amount is created in Finance. Click **View** to open Finance.
- Approving or rejecting also closes the matching request on the Approvals page, if there is one.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No expenses" | No claim has been sent or added yet. | Nothing to do. |
| "Couldn't {verb} the {item}. Please try again." | The change wasn't saved. | Reload the page and try again. |

### Rules behind it
- When a claim is added on this page, its amount sets its tier: under $50 is approved straight away, $50 to $500 is marked for coordinator approval and over $500 for finance. — *Source:* `src/pages/Expenses.tsx` · `"if (amount < 50) return { tier: "auto", status: "approved" };"`
- The tier isn't checked when a claim is approved: anyone who can open this page can approve a claim of any amount. — *Source:* `src/pages/Expenses.tsx` · `"onClick={() => updateStatus.mutate({ id: r.id, status: "approved" })}"`
- A bill is created only when a claim is approved from the list, and only one per claim. A claim approved automatically under $50 gets none. — *Source:* `src/pages/Expenses.tsx` · `"if (result.status === "approved" && tenant && user) {"` ; `src/lib/automations/expenses-finance.ts` · `"if (existing && existing.length > 0) return;"`
- **Post to Accounting** only changes the claim's status to posted. Nothing is sent to an accounting system. — *Source:* `src/pages/Expenses.tsx` · `"updateStatus.mutate({ id: r.id, status: "posted" })"`
- Approving or rejecting from the list also closes the matching request on the Approvals page. — *Source:* `src/pages/Expenses.tsx` · `"dbRpc("close_approval_for_entity", { _entity_type: "expense", _entity_id: id, _status: status })"`
- The list shows the 50 most recent claims by date. — *Source:* `src/pages/Expenses.tsx` · `".order("expense_date", { ascending: false })"`

### Not available
> A claim from the phone app has no receipt attached, and its date is the day it was sent. (GAP-040)

> **Post to Accounting** only marks the claim as posted. Nothing is sent to an accounting system (NEW-staff-admin-people-44).

### Related
- [Approve or reject a leave request](#approve-or-reject-a-leave-request)
