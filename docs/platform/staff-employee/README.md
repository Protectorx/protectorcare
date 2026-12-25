# Staff employee: employees and viewers in the back office

These pages are for employees and viewers who use back-office pages: what they can open, requesting leave
and checking in on the back-office pages, their settings, and the in-house coordination workspace for
coordinators employed by the organisation. Pages every staff login uses (getting around, sign-in, messages,
the Knowledge Base, the help assistant) are in [shared](../shared/README.md).

Help persona: staff_employee. The guides on these pages are generated into
`src/lib/help/generated/staff-employee.ts` by `npm run docs:guides -- staff-employee`.

## Pages

| Page | What it covers |
|---|---|
| [What employees and viewers can open](what-you-can-open.md) | Which back-office pages open for employees and viewers, requesting leave on Time Off, checking in and out on Attendances, your settings, and going back to the Worker Portal. |
| [In-house coordination](coordination.md) | Reference: the coordination caseload, a participant's coordination record, and approving, declining or raising job board listings for participants you coordinate. Not the support-coordination firm workspace. |

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages cite them by
id. They go to the owner for the register (decision D9). Ids are numbered by page: 1x what-you-can-open,
2x coordination. Entries marked *Security* need a fix, not only a docs note.

### What employees and viewers can open

- NEW-staff-employee-11 (*Security*): Viewers, and any other non-staff login with no linked staff record, can
  approve or reject any pending leave request on Time Off, and can check out (and, under the database rules,
  delete) any open attendance on Attendances. The restrictive worker policies exempt callers with no linked
  staff record, so the organisation-wide policy lets them write. The batch C fix closed this only for the
  employees table, and the screen shows the tick, cross and **Check Out** buttons to every role. Cited in the
  page-level callout at the top of what-you-can-open.md, which the in-app guides don't carry; the Time Off
  and Attendances tasks limit their own-records claims to logins linked to a staff record. Evidence: `supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql`
  `public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id()`
  (applied to `leave_requests` and `attendances`); `supabase/migrations/20260723140000_module3b_leave_rpcs.sql`
  `OR public.my_employee_id() IS NULL OR status <> 'approved'`; `src/pages/TimeOff.tsx`
  `{l.status === "pending" && (`; `supabase/migrations/20260924130000_batchC_security.sql` (employees only).
- NEW-staff-employee-12: Time Off shows the approve and reject buttons to employees, and there is no way to
  withdraw a request. The tick is refused. The cross succeeds: it marks the employee's own request rejected,
  with themselves as reviewer, and it can't be reopened because the buttons show only on pending requests.
  Evidence: `src/pages/TimeOff.tsx` `{l.status === "pending" && (` and
  `updateMutation("leave_requests", id, { status, reviewed_by: user.id }`;
  `supabase/migrations/20260723140000_module3b_leave_rpcs.sql` (the self-approval block covers only
  `approved`).
- NEW-staff-employee-13: The Time Off and Attendances employee lists show "No employees yet — add one in HR
  first" or "No options yet" to a viewer or an unlinked employee. That reads as if the organisation has no
  staff, when the real cause is that the login isn't linked to a staff record. Evidence:
  `src/pages/TimeOff.tsx` (`emptyText`); `src/components/ui/select.tsx` (default "No options yet");
  `supabase/migrations/20260924130000_batchC_security.sql` "KNOWN, ACCEPTED CONSEQUENCE".

### In-house coordination

- NEW-staff-employee-21: Employee coordinators have no sidebar link to Job board approvals, and the
  Coordination page doesn't link to it either. The only way in is the "Job board approval needed"
  notification. GAP-016 covers only the manager case. Evidence: `src/components/AppSidebar.tsx`
  `const umbrella = (c: NavCtx) => c.isManagerPlus && !c.isEntityMember;` (the `job-board-approvals` item is
  `show: umbrella`); `src/pages/Coordination.tsx` has no link to `/job-board-approvals`.
- NEW-staff-employee-22: The source label "Raised by PRTCAS" is shown for every listing raised by a manager or
  company admin of the participant's organisation who isn't the coordinator, even when that organisation
  isn't PRTCAS. The page cites it in the job board task's Not available section. Evidence:
  `src/hooks/use-job-board.ts` `staff: "Raised by PRTCAS",`;
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` `raise_job_listing`
  `v_source := coalesce(_source, 'staff');`.
- NEW-staff-employee-23 (to confirm against real data): Approving a listing makes offers only to active
  provider firms held in the listing's own organisation, and only at the moment of approval. Under BR-1
  subcontractors exist only under PRTCAS, so an in-house coordinator in another organisation would likely see
  "0 eligible subcontractors notified", and nothing is offered later. The page cites it in the job board
  task's Not available section, and its Rules bullet no longer repeats the panel's "every eligible PRTCAS
  subcontractor" as fact. Evidence:
  `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` `decide_job_listing`
  `WHERE b.tenant_id = l.tenant_id AND b.entity_type = 'provider' AND b.status = 'active'`; offers are
  inserted only in `decide_job_listing`.
- NEW-staff-employee-24: The "Participant added to your caseload" notification for a future-dated assignment
  links to `/coordination?client=…`. Until the start date, that link shows "That participant isn't on your
  current caseload (the assignment may have ended or not started yet)." The page tells the coordinator to
  open the participant from the start date rather than ask a manager. Evidence:
  `supabase/migrations/20260929100000_coordinator_workspace.sql` `assign_coordinator`
  `'/coordination?client=' || _client_id::text`; `src/pages/Coordination.tsx`
  `assignment_status === "current"`.
