---
title: In-house coordination
personas: [staff_employee, staff_admin]
roles: [employee, manager, company_admin]
modules: [client-management]
routes: [/coordination, /job-board-approvals]
sources:
  - src/pages/Coordination.tsx
  - src/lib/coordination.ts
  - src/hooks/use-coordination.ts
  - src/pages/JobBoardApprovals.tsx
  - src/components/job-board/JobBoardApprovalsPanel.tsx
  - src/components/job-board/RaiseListingDialog.tsx
  - src/hooks/use-job-board.ts
  - src/components/AppSidebar.tsx
  - src/components/NotificationCenter.tsx
  - src/pages/WorkerPortal.tsx
  - src/App.tsx
  - src/components/ProtectedRoute.tsx
  - src/components/QueryError.tsx
  - src/lib/query-errors.ts
  - src/components/client-management/CarePlansTab.tsx
  - src/components/client-management/GoalsTracker.tsx
  - src/components/client-management/CarePlanSupportsEditor.tsx
  - src/components/client-management/EMARTab.tsx
  - supabase/migrations/20260929100000_coordinator_workspace.sql
  - supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql
  - supabase/migrations/20260925100000_job_board.sql
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
covers: []
gaps: [GAP-016, GAP-074, NEW-staff-employee-21, NEW-staff-employee-22, NEW-staff-employee-23, NEW-staff-employee-24]
status: reference
last_verified: 444becf
---

# In-house coordination

Coordination is the workspace for support coordinators employed by your own organisation. A manager or
company admin assigns participants to a coordinator from Client Management, and those participants make up the
coordinator's caseload. From the caseload you open a participant's care plan, goals and funded
supports, medication chart, notes and timeline, and funding. You can amend the plan, goals, supports
and medication chart. Funding is read-only, and managers approve uploaded plans. Job board approvals is
the second screen a coordinator uses: nothing raised for a participant you coordinate is offered to
subcontractors until you approve it with the participant's consent. This page describes both screens.
It doesn't list click-by-click steps yet.

> Not available: This is not the workspace for support-coordination firms. If you work for a
> support-coordination firm, your participants don't appear in Coordination. You work them in your firm
> workspace, which also has its own job board approvals. (GAP-074)

## Check your coordination caseload

### What it's for
See every participant you coordinate, with the plan problems that need you first.
Upcoming assignments are listed too, so you know who is about to join your caseload.

### Who can do this
- Anyone a manager or company admin has assigned as a participant's coordinator, once the assignment's start date has arrived. Only managers, company admins and employees a manager has marked as a coordinator can be assigned. Viewers and auditors can never coordinate.
- The page opens for any signed-in staff login when Client Management is switched on. What it shows comes only from your own assignments, which the server checks.

### Before you start
- A manager or company admin has assigned you to at least one participant. You get a **Participant added to your caseload** notification when they do (or "{n} participants added to your caseload" when they assign several at once).
- Client Management is switched on for your organisation.

### Where
| You are | How to get there |
|---|---|
| Employee who coordinates and has no support-worker record | You land on Coordination when you sign in. It is also in the sidebar: **Care Operations** → **Coordination**. |
| Employee who coordinates and also has a support-worker record | You land on the Worker Portal. Open the **Coordination** link under the welcome heading (it also says how many participants you coordinate), or use the sidebar: **Care Operations** → **Coordination**. |
| Company admin | Sidebar → **Care Operations** → **Coordination** (shown once you hold a current assignment) |
| Manager | No sidebar link (see Not available). Open the **Participant added to your caseload** notification from the bell (**Notifications**). |

Page: `/coordination`

### What you see after
- Two counts at the top: **Participants** (your current assignments) and **Need attention** (current participants with at least one high-priority alert).
- **Search caseload…** filters the list by name, preferred name or alert text.
- Each participant shows NDIS or Aged care, a plan status (**Active**, **Review due**, **Plan ended** or **No active plan**) and up to three alerts.
- The alerts are "No active care plan", "Plan ended {date}", "Plan ends in {n} day{s}", "Uploaded plan waiting for manager approval", "Plan has no active goals", "{n} open incident{s}" and "Your coordination ends {date}".
- An upcoming assignment shows "Starts {date}" and is greyed out. You can't open it until its start date.
- If you coordinate nobody yet: "You aren't coordinating any participants right now."
- If you also have a support-worker record, a **My shifts** button at the top takes you to the Worker Portal.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "You aren't coordinating any participants right now." | You have no current or upcoming assignment. Ended assignments aren't listed. | Ask a manager or company admin to assign you from Client Management. |
| "Couldn't load {what}" | The caseload failed to load. This is a loading error, not an empty list. | Click **Try again**. If it keeps failing, reload the page. |
| "{Module} is not switched on" | Client Management is switched off for your organisation. | Ask a company admin to switch it on. |
| "Couldn't check which modules are switched on" | The app couldn't read your organisation's modules, so it can't open the page. | Click **Try again**. |

### Rules behind it
- Your caseload lists open assignments that are current or start in the future. Ended assignments drop off. — *Source:* `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"and (ca.is_active or ca.start_date > v_today)"`
- An assignment is current from its start date to its end date, in your organisation's own time zone, and an hourly job switches assignments on and off as those dates pass. An assignment made with a later start date opens within the first hour of that day. — *Source:* `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"is_active = not ended AND start_date <= today"` ; `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"an hourly job flips rows whose window opened or closed"`
- Only managers, company admins, and employees a manager has marked as a coordinator can coordinate. Viewer, auditor, client and family logins never can. — *Source:* `src/lib/coordination.ts` · `"Coordinators are managers, company admins, or employees a manager has marked as a coordinator."` ; `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"r.role::text in ('auditor', 'client', 'family', 'viewer')"`
- If your role changes so that you can no longer coordinate, your open assignments end automatically and you are told. — *Source:* `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"end_reason = 'No longer eligible to coordinate'"`
- A plan ending within 60 days raises an alert. It is high priority within 30 days. — *Source:* `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"case when b.pend - v_today <= 30 then 'high' else 'medium' end"`
- The plan status reads **Review due** when the plan ends within 60 days. — *Source:* `src/lib/coordination.ts` · `"if (r.days_to_plan_end !== null && r.days_to_plan_end <= 60) return "Review due";"`
- The list shows current participants first, then those with high-priority alerts, then by name. — *Source:* `src/lib/coordination.ts` · `"Caseload order: current before upcoming, then clients with high alerts, then by name."`
- An employee who coordinates but has no support-worker record lands on Coordination at sign-in. Everyone else who is employee-only lands on the Worker Portal. — *Source:* `src/App.tsx` · `"Coordinators who don't also deliver shifts land on Coordination"` ; `src/lib/coordination.ts` · `"if (access && access.active_assignments > 0 && !access.is_support_worker) return "/coordination";"`
- The sidebar shows **Coordination** only while you hold at least one current assignment and Client Management is on. — *Source:* `src/components/AppSidebar.tsx` · `"isCoordinator: !isReadOnly && showsCoordinationNav(coordinationAccess) && isModuleEnabled("client-management")"`

### Not available
> Managers have no sidebar link to Coordination, and Ctrl/Cmd+K doesn't list it. Use the **Participant added to your caseload** notification to get there. (GAP-016)

### Related
- [Open a participant's coordination record](#open-a-participants-coordination-record)
- [Approve or decline a job board listing](#approve-or-decline-a-job-board-listing)

## Open a participant's coordination record

### What it's for
Read and amend the record of a participant you coordinate: care plan, goals and supports, medication chart, notes and funding.
You amend the plan, its goals and supports, and the medication chart. A manager looks after funding and approves uploaded plans.

### Who can do this
- The participant's coordinator, while the assignment is current. Every read behind the record is checked on the server against your assignment, and plan and medication changes are allowed only while it is current.

### Before you start
- The participant is on your caseload with a current assignment (not greyed out).

### Where
| You are | How to get there |
|---|---|
| Any coordinator | Open Coordination and choose the participant in your caseload. Once the assignment has started, a **Participant added to your caseload** notification opens that participant directly. |

Page: `/coordination` · the open participant is kept in the address as `?client=`

### What you see after
- The header shows the participant's name, NDIS or Aged care, the masked participant number, the primary disability and "You coordinate {dates}".
- Allergies are listed under the header in red, or "none recorded".
- **Care plan** lists the participant's plans. You can add one with **New Care Plan** or change one with **Edit plan**, but the **Total Budget ($)** box is greyed out: "A manager sets up the plan's budget and funding."
- If you add a plan, you see "Plan saved. A manager sets up this plan's budget and funding."
- **Goals & supports** shows the current plan's **Care Plan Goals** (**Add Goal**, **Achieved**) and **Funded supports** (**Add support**). With no active plan: "No active care plan yet — add one under Care plan, then its goals and supports."
- A goal or support you add to an uploaded plan that a manager hasn't approved yet shows "Awaiting manager approval".
- **Medication chart** lets you **Add Medication**, **Amend** a medication or **Discontinue** it. There is no **Record Admin** button and no administration history here.
- **Notes & timeline** lists progress notes, past visits and incidents, newest first. With nothing recorded: "No notes, visits or incidents recorded yet."
- **Funding** is a read-only table of **Category**, **Allocated**, **Spent**, **Committed** and **Remaining**: "Read-only. A manager sets up funding — ask them if a budget is missing or wrong."
- On a narrower screen the record replaces the list, and **Caseload** takes you back to it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That participant isn't on your current caseload (the assignment may have ended or not started yet)." | The link or address names a participant whose assignment has ended or hasn't started. Most often it is the **Participant added to your caseload** notification for an assignment that starts later. | If the participant is greyed out in your caseload with a start date, open them from that date. Otherwise ask a manager to check your assignment. |
| "You don't have access to this data {detail}" | The server refused the read, usually with `not_your_participant`: your assignment ended while the page was open. | Reload the page. If the participant is gone from your caseload, ask a manager. |
| "Couldn't load {what}" | The participant's details, timeline or funding failed to load. | Click **Try again**. |
| "The care plan was not updated — you don't have permission to change this client's plan." | The plan change was refused, because you are no longer the participant's current coordinator. | Ask a manager to check your assignment. |
| "Goal not updated — you don't have permission to change this care plan." | The goal change was refused for the same reason. | Ask a manager to check your assignment. |
| "Support line not updated — you don't have permission to change this care plan." | The change to a funded support was refused for the same reason. | Ask a manager to check your assignment. |
| "Support line not added — you don't have permission to change this care plan." | The new funded support was refused for the same reason. | Ask a manager to check your assignment. |
| "A manager approves uploaded plans. You can amend the plan's details, goals and supports, but not approve or reject it." | The goal or support change would have approved or rejected an uploaded plan or one of its items, which only a manager or company admin can do. | Ask a manager to approve or reject it. |
| "No funding set up for this participant yet — a manager sets up funding." | No funding has been set up for the participant. | Ask a manager. You can't set up funding yourself. |

### Rules behind it
- Each read of the record is checked on the server: only the participant's current coordinator gets it. — *Source:* `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"raise exception 'not_your_participant'"`
- A coordinator may change a participant's care plans while the assignment is current. — *Source:* `supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql` · `"the client's assigned support coordinator (active assignment, same tenant)"`
- Deleting a care plan or a medication is for managers and company admins only, and so is deleting a goal or a support line. A coordinator ends a medication by discontinuing it. — *Source:* `supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql` · `"DELETE of a care plan or a medication is staff-only (NOT coordinators)"` ; `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"DELETE of care_plan_goals / care_plan_supports becomes staff-only"`
- A coordinator's save never changes the plan's budget, and a plan a coordinator adds gets no funding set up. — *Source:* `src/components/client-management/CarePlansTab.tsx` · `"A coordinator amends the plan, not its money"` ; `src/components/client-management/CarePlansTab.tsx` · `"disabled={coordinatorMode}"`
- Only a manager or company admin approves or rejects an uploaded plan or its items. — *Source:* `supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql` · `"raise exception 'care_plan_review_requires_manager'"`
- Funding is shown read-only. — *Source:* `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"Funding is shown READ-ONLY: funding buckets stay a manager decision"`
- The medication chart here has no administration history. Recording doses stays with the people who deliver care. — *Source:* `src/components/client-management/EMARTab.tsx` · `"{!chartOnly && <TabsTrigger value="history">"`
- A coordinator can read the participant's allergies, so the medication chart's allergy check works. — *Source:* `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"or public._is_client_coordinator(client_id)));"`
- The timeline shows the latest 100 entries: notes, visits up to today, and incidents. — *Source:* `src/hooks/use-coordination.ts` · `"useClientTimeline(clientId: string | null, limit = 100)"` ; `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"and s.shift_date <= (now() at time zone public.tenant_tz(v_tenant))::date"`
- The record opens only for a current assignment, and the assignment notification links straight to the participant. — *Source:* `src/pages/Coordination.tsx` · `"r.client_id === clientId && r.assignment_status === "current""` ; `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"'info', '/coordination?client=' || _client_id::text);"`

### Not available
> The **Participant added to your caseload** notification links straight to the participant even when the assignment starts later. Until the start date, that link shows "That participant isn't on your current caseload (the assignment may have ended or not started yet)." Nothing is wrong with the assignment: open the participant from your caseload once the start date arrives (NEW-staff-employee-24).

### Related
- [Check your coordination caseload](#check-your-coordination-caseload)

## Approve or decline a job board listing

### What it's for
Decide whether a service a participant you coordinate needs is offered to other subcontractors.
Nothing reaches the job board until the participant's coordinator approves it, and approving needs the participant's consent.

### Who can do this
- The participant's coordinator: someone with a current in-house assignment for that participant. The page opens for any signed-in staff login, but the server lists, and lets you decide, only listings for participants you coordinate.
- If more than one person coordinates the participant, whoever decides first settles it.

### Before you start
- Someone has raised a listing for a participant you coordinate. You get a **Job board approval needed** notification.
- You have the consent of the participant (or their nominee) to the service going to a different subcontractor.

### Where
| You are | How to get there |
|---|---|
| Employee who coordinates | No sidebar link. Open the **Job board approval needed** notification from the bell (**Notifications**). |
| Company admin | Sidebar → **Care Operations** → **Job board approvals** |
| Manager | No sidebar link (see Not available). Open the **Job board approval needed** notification from the bell (**Notifications**). |

Page: `/job-board-approvals`

### What you see after
- A table with **Request**, **Client**, **Source** and **Status**. Listings waiting for you come first, marked "Awaiting your approval", with **Approve & list** and **Decline**.
- **Source** says who raised it: **Client request**, **Family request**, **Provider can't deliver**, **Raised by coordinator** or **Raised by PRTCAS** (see Not available).
- To approve, you tick "The participant (or their nominee) consented to this service being offered to a different subcontractor." and can add a **Note (optional)**. **Approve & list** stays greyed out until you tick it.
- After approving: "Approved — listed on the job board; {n} eligible subcontractor{s} notified". The row then reads "Approved {date} — live on job board", followed by the number of subcontractors offered it.
- To decline, you give a **Reason**. **Decline listing** stays greyed out until you do.
- After declining: "Declined — reason recorded on the listing". The row then reads "Declined". If someone else raised the listing, they are told.
- When a subcontractor takes the listing on, the row reads "Filled — {provider}".
- With no listings for your participants: "No listings waiting for your approval."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only the participant's support coordinator can decide this listing." | Your assignment for this participant has ended, or hasn't started yet. | Ask a manager to check your assignment. |
| "This listing has already been decided." | Another coordinator of the same participant approved or declined it first. | Reload the page to see its status. |
| "Confirm the participant consented before approving." | The consent box wasn't ticked when the approval reached the server. | Tick the consent box, then click **Approve & list** again. |
| "Give a reason for declining the listing." | The reason was empty. | Type a reason, then click **Decline listing**. |
| "Couldn't load job board approvals." | The list failed to load. | Reload the page. |
| "Couldn't load {what}" | The list of participants you coordinate failed to load, so **+ New listing** stays greyed out. | Click **Try again**. |

### Rules behind it
- Only the participant's coordinator decides a listing: someone with a current in-house assignment, or an active member of a support-coordination firm engaged with the participant. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"RAISE EXCEPTION 'not_coordinator'"` ; `supabase/migrations/20260925100000_job_board.sql` · `"WHERE ca.client_id = _participant_id AND ca.user_id = _uid AND ca.is_active"`
- Approving needs the consent box. Declining needs a reason. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"IF NOT coalesce(_consent_confirmed, false) THEN RAISE EXCEPTION 'consent_required'"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"IF coalesce(btrim(_notes), '') = '' THEN RAISE EXCEPTION 'reason_required'"`
- Only a listing that is still waiting can be decided. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"IF l.status <> 'pending_approval' THEN RAISE EXCEPTION 'already_decided'"`
- Approving makes offers at once, and only then, to each active, set-up subcontractor firm held under the participant's own organisation, except the one the participant is moving from and any already serving the participant. The panel describes this as offering the listing to every eligible PRTCAS subcontractor (see Not available). — *Source:* `src/components/job-board/JobBoardApprovalsPanel.tsx` · `"Approving offers the listing to every eligible PRTCAS subcontractor."` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"WHERE b.tenant_id = l.tenant_id AND b.entity_type = 'provider' AND b.status = 'active'"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"AND b.id IS DISTINCT FROM l.exclude_entity_id"`
- Subcontractors who are offered the listing have 3 days to respond, and the first to accept takes the participant on. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"_notes text DEFAULT NULL, _respond_days integer DEFAULT 3"` ; `src/components/job-board/JobBoardApprovalsPanel.tsx` · `"the first to accept takes the participant on."`
- Before they accept, subcontractors see the service and the suburb, not the participant's name or address. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"the only location a subcontractor sees pre-accept"`
- The table shows every listing still waiting, plus anything raised in the last 90 days, up to 200 rows. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"l.raised_at > now() - interval '90 days'"` ; `supabase/migrations/20260925100000_job_board.sql` · `"LIMIT 200;"`
- Every coordinator with a current assignment for the participant is notified when a listing is raised. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"'Job board approval needed'"`

### Not available
> Managers have no sidebar link to Job board approvals, and Ctrl/Cmd+K doesn't list it (GAP-016). Employee coordinators have no sidebar link either, and the Coordination page doesn't link to it (NEW-staff-employee-21). Use the **Job board approval needed** notification to get there.
>
> Offers go only to subcontractor firms held by the participant's own organisation, and only at the moment you approve. Subcontractors work under PRTCAS, so in any other organisation an approval can offer the listing to no one (the approval message reports 0 subcontractors notified), and nothing is offered later (NEW-staff-employee-23).
>
> **Raised by PRTCAS** is shown for any listing that a manager or company admin of the participant's organisation raised without being its coordinator, even when that organisation isn't PRTCAS (NEW-staff-employee-22).

### Related
- [Raise a job board listing for a participant you coordinate](#raise-a-job-board-listing-for-a-participant-you-coordinate)
- [Check your coordination caseload](#check-your-coordination-caseload)

## Raise a job board listing for a participant you coordinate

### What it's for
Ask for a service your participant needs to be offered to other subcontractors, for example one their current provider can't deliver.
Raising a listing offers nothing yet. It waits on Job board approvals until you, as the coordinator, approve it.

### Who can do this
- The participant's coordinator, with a current assignment. The **Participant** list holds only the participants you currently coordinate.

### Before you start
- You currently coordinate at least one participant. **+ New listing** stays greyed out when you coordinate nobody.
- Leave the participant's name and address out of the details. Subcontractors see the suburb only until they accept.

### Where
| You are | How to get there |
|---|---|
| Any coordinator | Job board approvals → **+ New listing** (see the previous task for how to reach the page) |

Page: `/job-board-approvals`

### What you see after
- The **New job board listing** form asks for **Participant**, **Service needed**, **Frequency**, **Hours per visit**, **From** and **Details for subcontractors**.
- **Raise listing** stays greyed out until you choose a participant and the service needed has at least 3 characters.
- After raising it: "Listing raised — it reaches the job board once the support coordinator approves it". The listing appears in the table as "Awaiting your approval", and you approve it or decline it there.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "You can't act on this listing." | The server doesn't count you as the participant's coordinator any more, usually because the assignment has ended. | Ask a manager to check your assignment. |
| `participant_not_found` | The participant's record has been removed. | Ask a manager. |

### Rules behind it
- A listing raised by the participant's coordinator is recorded as **Raised by coordinator** and waits for approval. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_source := coalesce(_source, 'coordinator');"` ; `src/components/job-board/RaiseListingDialog.tsx` · `"Raising never offers anything: the support coordinator approves first."`
- The service needed is 3 to 200 characters, and hours per visit, if given, is more than 0 and at most 24. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"CHECK (length(btrim(service_summary)) BETWEEN 3 AND 200)"` ; `supabase/migrations/20260925100000_job_board.sql` · `"hours_per_visit > 0 AND hours_per_visit <= 24"`
- The suburb shown to subcontractors is taken from the participant's record. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"select tenant_id, city into v_tenant, v_suburb from public.clients"`

### Related
- [Approve or decline a job board listing](#approve-or-decline-a-job-board-listing)
