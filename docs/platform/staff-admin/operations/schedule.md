---
title: The Schedule
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [client-management, planning]
routes: [/client-management?tab=schedule, /planning, /ops/roster, /ops/capacity]
sources:
  - src/components/schedule/ScheduleView.tsx
  - src/components/schedule/ScheduleGrid.tsx
  - src/components/schedule/ShiftFormDialog.tsx
  - src/components/schedule/ShiftDetailSheet.tsx
  - src/components/schedule/BroadcastDialog.tsx
  - src/components/schedule/BulkEditBar.tsx
  - src/components/schedule/AlertsSheet.tsx
  - src/components/schedule/AvailabilityPopover.tsx
  - src/components/client-management/CancellationDialog.tsx
  - src/components/ShiftAlertsManager.tsx
  - src/components/client-management/RosteringTab.tsx
  - src/components/provider/ShiftSwapRequests.tsx
  - src/components/planning/CapacityWeek.tsx
  - src/pages/Planning.tsx
  - src/pages/provider/RosterBuilder.tsx
  - src/pages/provider/Capacity.tsx
  - src/pages/ClientManagement.tsx
  - src/hooks/use-schedule.ts
  - src/lib/schedule.ts
  - src/lib/schedule-actions.ts
  - src/lib/roster.ts
  - src/lib/shift-swap.ts
  - src/lib/capacity.ts
  - src/lib/segment-config.ts
  - src/lib/cancellation-engine.ts
  - src/lib/modules.ts
  - src/lib/provider-workspace.ts
  - src/components/AppSidebar.tsx
  - src/components/provider/ProviderSidebarBody.tsx
  - src/components/CommandPalette.tsx
  - src/App.tsx
  - supabase/migrations/20260927110000_roster_flags_publish.sql
  - supabase/migrations/20261028100000_worker_shift_guards.sql
  - supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql
  - supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql
  - supabase/migrations/20260927100000_fix_first_hardening.sql
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/migrations/20261002040400_shift_swap_colleague_accept.sql
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - supabase/migrations/20260927160000_worker_capacity.sql
covers: [SCHED-01, SCHED-02, SCHED-03, SCHED-04, SCHED-05, SCHED-06, SCHED-07, SCHED-08, SCHED-09]
gaps: [GAP-016, GAP-030, GAP-035, NEW-staff-admin-operations-31, NEW-staff-admin-operations-41, NEW-staff-admin-operations-42, NEW-staff-admin-operations-43, NEW-staff-admin-operations-201]
status: current
last_verified: 444becf
---

# The Schedule

The Schedule is ProtectorCare's one rostering calendar. It shows every shift by worker or by client, for a
day, a week or a fortnight, or as a list. From it you roster shifts, offer vacant shifts to workers, move
and reassign shifts, approve and cancel them, publish a week's roster once nothing blocks it, fill a week
from templates, and deal with shift alerts. The same calendar appears in three places: Client Management's
**Schedule** tab, the **Week** view of Rostering, and Roster builder (which also holds shift swap requests).
Completing a shift with the 7-step wizard (the **Complete** button) has its own page in this folder.
The award checks and the cancellation notice rules on this page are quoted from the code and are flagged
for a domain reviewer (owner decision D8).

## Open the Schedule and choose what it shows

### What it's for
See every shift for a day, a week or a fortnight, by worker or by client, and open any shift to act on it.
Use the filters and search to narrow it down.

### Who can do this
- Platform admins, company admins and managers. Client Management, Rostering and Roster builder admit only
  these three roles. Client Management needs the Client Management module; Rostering and Roster builder
  need the Rostering module.
- Read-only logins see the calendar but none of the buttons that change it. The award checks run only for
  managers and admins.

### Before you start
Nothing is needed. The Schedule opens on the current week.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Operations** → **Schedule**. Or Sidebar → **Care Operations** → **Rostering**: its **Week** view is the same Schedule. |
| Manager | There is no sidebar link to Client Management or Rostering. Press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**, then **Operations** → **Schedule**. Or Sidebar → **Care Operations** → **Roster builder** (`/ops/roster`), which shows the same Schedule. |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Open Client Management and, in its menu under **Operations**, click **Schedule**. `→ /client-management?tab=schedule`
2. Click **Staff** for one row per worker, or **Client** for one row per client.
3. In the period box, choose **Daily**, **Weekly**, **Fortnightly** or **List**.
4. Use the arrows, **Today** or the calendar button to move to the dates you want.
5. Click **Filters** to narrow the shifts by **Program**, by **Shifts** (**Hide cancelled**, **All, including cancelled** or **Cancelled only**), or with **Vacant shifts only**, **Only shifts with award flags** and **Hide staff with nothing rostered**.
6. Type a worker, client or billing item in the search box to find shifts.
7. Click a shift card to open its panel.

### What you see after
- In **Staff** rows, the **Vacant Shift** row always comes first: shifts with no worker sit there. Each worker's row shows the hours rostered against their capacity, and **View Availability** shows their approved leave, unavailability and usual availability.
- Saturday, Sunday and public-holiday columns are marked **Saturday rate**, **Sunday rate** and **Public holiday rate**. A card shows the time, the billing item, the client (or worker) and any award flags. A vacant card says "Not offered yet" or "Offered to {n}, awaiting".
- The shift panel shows the worker, billing item, rate, compliance status, any **Award checks**, open alerts, offers and the **Cost and margin (roster estimate)**, with the actions you can take on that shift.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load the schedule: {reason}" | The shifts or the workers' capacity couldn't be read. | Click **Retry**. If it keeps happening, reload the page. |
| "{total} shifts in this period — more than the Schedule shows at once ({shown}). Pick a shorter period." | The period holds more shifts than the Schedule loads at once. | Choose **Daily** or **Weekly** instead of **Fortnightly**. |
| "No shifts match these filters." | Shifts exist in the period, but the search or filters hide all of them. | Click **Clear filters**. |
| "No shifts in this period." | Nothing is rostered on the dates on screen. | Move to other dates, or add a shift. |
| "That shift isn't in the period on screen — pick its date to see it." | A link asked for a shift outside the dates on screen. | Use the calendar button to go to the shift's date. |
| "Couldn't run the award checks: {reason}. Flags below may be missing." | The award checks failed for this period. | Reload the page before you publish; flags may be missing until they run. |

### Rules behind it
- Client Management's Schedule, Rostering's Week view and Roster builder are one component, so they show and do the same things. — *Source:* `src/components/schedule/ScheduleView.tsx` · `"is also the Week view of"` ; `src/pages/Planning.tsx` · `"view === "grid" ? <ScheduleView />"` ; `src/pages/provider/RosterBuilder.tsx` · `"<ScheduleView />"`
- In Client Management, the Schedule follows the segment selector at the top of the page: **Add Shift** lists only clients of that segment. Rostering and Roster builder pass no segment, so every client is listed there. — *Source:* `src/pages/ClientManagement.tsx` · `"<ScheduleView segment={legacySegment}"` ; `src/components/schedule/ShiftFormDialog.tsx` · `"viewSegment ? clients.filter((c) => segmentOf(c) === viewSegment)"`
- Cancelled shifts are hidden until you change the **Shifts** filter. — *Source:* `src/lib/schedule.ts` · `"search: "", segment: "all", status: "active""`
- The Vacant Shift row is always shown in Staff rows, so there is always somewhere to add or drop a vacant shift. — *Source:* `src/lib/schedule.ts` · `"the pinned Vacant row first"`
- The award checks are worked out by the database for staff only; anyone else gets no flags. — *Source:* `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"if v_tenant is null or not public.is_tenant_staff(v_uid) then return; end if;"` ; `src/components/schedule/ScheduleView.tsx` · `"award checks are run by managers"`
- Read-only logins can look but not change anything: the add, edit, move and publish controls need a manager or admin who isn't read-only. — *Source:* `src/components/schedule/ScheduleView.tsx` · `"const canManage = !isReadOnly && isStaff;"`
- Old links to the retired tabs still work: `?tab=shifts` opens the List view, `?tab=shift_alerts` the alerts drawer, `?tab=rostering` the templates and `?tab=shift_offers` vacant shifts only. — *Source:* `src/lib/schedule.ts` · `"case "shifts": return { period: "list" };"`

### Not available
> Managers have no sidebar link to Client Management or Rostering. Use Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**, or open **Roster builder** from the sidebar. (GAP-016) On Rostering, the **Roster a shift** button takes you to Client Management's Schedule instead of opening a form; the **Week** view's own **Add Shift** works in place. (GAP-035)

### Related
- [Getting around Client Management](client-management-tour.md#open-client-management)
- [Roster a shift](#roster-a-shift) · [Export or print the Schedule](#export-or-print-the-schedule)

## Roster a shift

### What it's for
Create a shift for a client, with a worker or left vacant to offer later. Every roster check runs when you
save, and the database checks again.

### Who can do this
- Platform admins, company admins and managers who aren't read-only. **Add Shift** shows only for them.

### Before you start
- The client's billing item is in your price guide. If none are loaded, the billing list says so.
- The worker is an active employee. Only active employees are listed.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Open the Schedule. `→ /client-management?tab=schedule`
2. Click **Add Shift**, or point at a day in a worker's or client's row and click the + that appears.
3. Choose the client. In Client Management, only clients of the segment chosen at the top of the page are listed.
4. Choose the worker in **Select worker**, or choose **Vacant — offer it to workers later**.
5. Pick the billing item in **NDIS Support Item (for billing)**, or **Support at Home service (for billing)** for an aged-care client. The rate and where it claims to show underneath.
6. Set the date, start time and end time, and type any **Notes (optional)**.
7. Tick **Sleepover shift** or **Broken shift** if they apply.
8. Click **Create Shift**.

### What you see after
- "Shift created" — the shift appears in the worker's row, or in the **Vacant Shift** row. If the client has a tracked budget for that funding category, the shift's cost is held against it, and a roster cost estimate is saved for the shift panel.
- "Created, but the budget hold of {cost} wasn't recorded — the {budget} still shows it as available." — the shift was saved, but the budget still shows that money as free.
- If the worker is on approved leave or has marked themselves unavailable, the form says "This worker is {state} for this shift. You can still assign them — check first." It doesn't stop you.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Choose a worker, or Vacant to offer it later." | **Create Shift** is greyed out because no worker is chosen. | Choose a worker, or **Vacant — offer it to workers later**. |
| "Pick the date." | No date is set. | Set the date. |
| "Start and end time can't be the same." | The start and end times are equal. | Change one of them. |
| "Insufficient funding: this shift ({cost}) exceeds the {person}'s remaining {budget} for this category." | The client's remaining budget for this funding category can't cover the shift. | Check the client's budget for that category, or shorten the shift. |
| "This {item} can't be matched to a funding category. Check the {code}, or record the {person}'s {budget} first." | The billing item doesn't belong to any funding category recorded for the client. | Check the item, or record the client's budget first. |
| "The worker already has {client} {start}–{end} on {day} — the hours overlap. A worker can only be on one shift at a time (group activities may overlap only when both shifts bill a group-activity item)." | The worker is already rostered at those hours. | Choose another worker or other hours. |
| "Cannot roster this worker: {reason} (screening gate — no role may override; renew the document or choose another worker)" | The database refused the worker because their screening or another required document is missing or expired that day. | Renew the document, or choose another worker. |
| "No NDIS support items loaded — load the NDIS Price Guide first." | Your organisation's NDIS price guide is empty. | Load the price guide under Client Management → **Price Guide** first. |

### Rules behind it
- The database re-checks every save: worker double-booking, screening, qualifications, the subcontractor rules and the pay lock. Its refusal is shown as the error. — *Source:* `src/components/schedule/ShiftFormDialog.tsx` · `"The database re-checks everything on write"`
- A shift that would overspend a client's tracked budget is refused, and a saved shift holds its cost against that budget. — *Source:* `src/components/schedule/ShiftFormDialog.tsx` · `"Commit-at-roster funding gate: hard-block a shift that would overspend a TRACKED budget."`
- Billing items come from the client's own program's price list (NDIS or Support at Home). — *Source:* `src/components/schedule/ShiftFormDialog.tsx` · `"Billing pick list — from the segment's OWN price table"`
- Only active employees are offered as workers. — *Source:* `src/components/schedule/ShiftFormDialog.tsx` · `"from("employees").select("id, full_name").eq("is_active", true)"`
- Leave and unavailability warn but don't block. — *Source:* `src/components/schedule/ShiftFormDialog.tsx` · `"General availability / leave conflict for the selected worker (warn + override, doesn't block)."`
- A worker can't be on two overlapping shifts, except group activities where both shifts bill a group item. — *Source:* `supabase/migrations/20261028100000_worker_shift_guards.sql` · `"A worker can't be booked on two overlapping shifts."`
- No role can override the screening gate. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"screening gate — no role may override"`

### Not available
> For 30 seconds after you open Client Management's **Clients** tab, the shift form offers only clients from the 50 added most recently, because it reuses that tab's list. If the client you need is missing, reload the page and open the form again. (NEW-staff-admin-operations-201)

### Related
- Guide `create-shift` (the in-app guide for this task)
- [Offer a vacant shift to workers](#offer-a-vacant-shift-to-workers) · [Set the billing item on shifts that have none](#set-the-billing-item-on-shifts-that-have-none)

## Offer a vacant shift to workers

### What it's for
Send a vacant shift to the workers you choose; the first to accept gets it. Use it when nobody is rostered
on a shift yet.

### Who can do this
- Platform admins, company admins and managers who aren't read-only. The database lets only these roles
  send offers.

### Before you start
- The shift has no worker and isn't completed or cancelled. To make one, choose **Add a vacant shift** from the arrow beside **Add Shift**.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Company admins: in the sidebar, open **Client Management**. Managers: press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**.
2. In the page's menu, under **Operations**, click **Schedule**. `→ /client-management?tab=schedule`
3. Click the shift's card in the **Vacant Shift** row.
4. In the shift panel, click **Broadcast**.
5. Tick the suggested workers you want to offer it to. Each shows a score, and **skills gap** or **excluded** where that applies.
6. To offer it to someone who isn't suggested, tick **Show all workers (override)**, then tick them in the list below.
7. Type a **Note (optional)** if you want to add one.
8. Click the **Broadcast** button, which now shows how many workers you ticked.

### What you see after
- "Offer sent to {n} worker{s}." — each worker gets an app notice, "New shift offer", that opens their Worker Portal, where they accept or decline it under Shift offers.
- The shift's card reads "Offered to {n}, awaiting", and the panel's **Offers** list shows each offer's status. **Recent offers** in the three-dot menu lists the latest offers for every shift.
- The first worker to accept gets the shift. Leave, double-booking and compliance are checked again when they accept.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Tick at least one worker above — an offer with no recipients can't be sent." | You pointed at **Broadcast** while it is greyed out: it stays greyed out until you tick a worker. | Tick at least one worker. |
| "No conflict-free workers suggested." | Nobody passed the checks for a suggestion. | Tick **Show all workers (override)** and choose from the full list. The hard checks still apply when they accept. |
| "Couldn't rank workers: {reason}." | The suggestions couldn't be worked out. | Tick **Show all workers (override)** to offer it anyway. |
| "this shift is not open for offers" | The shift already has a worker, or it is cancelled, completed or locked. | Close the dialog and check the shift. |

### Rules behind it
- Only a shift with no worker that isn't cancelled, completed or locked can be offered. — *Source:* `supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql` · `"raise exception 'this shift is not open for offers';"`
- Only managers, company admins and platform admins of the organisation can send offers. — *Source:* `supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql` · `"only tenant staff may broadcast shift offers"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"SELECT public.has_role(_uid,'manager'::app_role)"`
- An offer stays open for 72 hours, or until the shift starts if that is sooner, but never less than 2 hours from when you send it. — *Source:* `supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql` · `"v_expires := least(coalesce(p_expires_at, now() + interval '72 hours'),"`
- A worker who already has a pending offer for the shift isn't offered it again, so the number sent can be lower than the number ticked. — *Source:* `supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql` · `"o.offered_to_employee_id = e and o.status = 'pending'"`
- The first worker to accept wins, and leave, double-booking and compliance are re-checked at that point, so an override can't get round a hard check. — *Source:* `src/components/schedule/BroadcastDialog.tsx` · `"first accept wins, and leave, double-booking and compliance are re-checked at accept"`
- When the shift is filled, moved, cancelled or completed, its pending offers are withdrawn. — *Source:* `supabase/migrations/20261028100000_worker_shift_guards.sql` · `"Pending shift offers are withdrawn (status 'expired') when the shift is filled, moved to another"`

### Related
- [Roster a shift](#roster-a-shift) · [Move or reassign a shift](#move-or-reassign-a-shift)

### Help guide
```help-guide
id: broadcast-vacant-shift
version: 1
keywords: [vacant, vacant shift, open shift, offer, broadcast, fill shift, offer shift]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=schedule
```

## Move or reassign a shift

### What it's for
Give a shift to another worker or move it to another day, by dragging it, with Edit, or for many shifts at
once with Bulk edit. Some shifts can't move, and the Schedule says why.

### Who can do this
- Platform admins, company admins and managers who aren't read-only.

### Before you start
- The shift is scheduled or draft, and not completed, cancelled or pay-locked.
- A priced shift (one with a billing item and a rate) keeps its day and hours. You can change only its worker.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Company admins: in the sidebar, open **Client Management**. Managers: press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**.
2. In the page's menu, under **Operations**, click **Schedule**. `→ /client-management?tab=schedule`
3. To move one shift, drag its card to another worker's row, to the **Vacant Shift** row, or to another day. Use **Staff** rows to change the worker.
4. To change the worker without dragging, click the shift and click **Edit** in its panel.
5. Choose the new worker in the worker box and click **Save changes**.
6. To reassign several shifts, click **Bulk edit** and tick the shifts.
7. Click **Assign worker**, choose the worker in **Choose a worker**, then click **Assign to** and the number of shifts.

### What you see after
- "Moved to {worker} on {day}." after a drag, or "Shift updated" after **Save changes**.
- After **Bulk edit**, each shift is listed as **Done**, **Done, with a problem** or **Not done**, with the reason. When every shift was done cleanly, a single message says so and bulk edit closes.
- Moving or filling a vacant shift withdraws its pending offers. If the shift belongs to a subcontractor and had been authorised, you see "Its subcontractor authorisation no longer covers it — it's back on the list for the support coordinator and PRTCAS to authorise {where}."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Not moved: {reason}" | The drag was refused before anything was saved. The reason follows. | Read the reason in this table. |
| "Locked by a finalised pay run — it can't be moved." | The shift is in a finalised pay run. | Leave it. Roster a new shift if something must change. |
| "Its pay is locked — it can't be moved." | The shift's pay is locked. | Leave it. |
| "Already completed — it can't be moved." | The shift has been completed. | Leave it. |
| "Cancelled — it can't be moved." | The shift is cancelled. | Roster a new shift instead. |
| "This shift is {status} — only a scheduled shift can be moved. Open it to change it." | The shift is approved, in progress or in another state that can't be dragged. | Open the shift to see what you can do with it. |
| "It is priced ({item}) for its day and hours — the {billingItem} and the budget hold don't follow a move." | A priced shift can't change day or time. The message goes on to say what you can do. | Change only the worker, or cancel it and roster a new shift. |
| "A shift stays with its client — drop it on another day in its own row." | In **Client** rows you can only move a shift to another day in the same client's row. | Drop it in its own row, or switch to **Staff** rows. |
| "The worker is on approved leave on {day}." | The worker has approved leave that day. | Choose someone else, or open the shift and use **Edit** if you mean to roster them. |
| "The worker has marked themselves unavailable then." | The worker marked those hours unavailable. | Choose someone else, or use **Edit** to roster them anyway. |

### Rules behind it
- Only a scheduled or draft shift can be moved. Once approved, in progress, completed, cancelled, pay-locked or locked by payroll, it stays put. — *Source:* `src/lib/schedule.ts` · `"if (s.status !== "scheduled" && s.status !== "draft") {"`
- A priced shift's billing item and budget hold were set for its day and hours, and the database doesn't re-price them, so only its worker can change. — *Source:* `src/lib/schedule.ts` · `"the database does not re-price or re-commit on a time change"`
- In Client rows a drag changes only the day; a shift is never moved to another client. Edit can't change the client either. — *Source:* `src/lib/schedule.ts` · `"Client mode only changes the day"` ; `src/components/schedule/ShiftFormDialog.tsx` · `"the client can't be changed; cancel and re-roster to move it to someone else."`
- Leave and unavailability stop a drag or a bulk assign, but Edit lets you roster the worker anyway. The database enforces the hard rules on every move: overlap, screening, qualifications, the subcontractor rules and the pay lock. — *Source:* `src/lib/schedule-actions.ts` · `"add the one soft rule the database leaves to"` ; `src/lib/schedule-actions.ts` · `"The database enforces the"`
- A move to a date the worker's screening doesn't cover is refused with a message that starts "Cannot roster this worker on" and gives the day and the reason. Renew the document, or choose another worker. — *Source:* `src/lib/schedule-actions.ts` · `"Cannot roster this worker on ${dayText(date)}: ${data}."`
- Bulk edit acts only on the ticked shifts that are on screen, and checks each one as if you did it by itself. — *Source:* `src/components/schedule/ScheduleView.tsx` · `"a ticked shift hidden by a search or filter is not acted on"` ; `src/components/schedule/BulkEditBar.tsx` · `"Each action runs per shift with the same"`
- Changing a subcontractor shift's subcontractor, client, day, hours, price or support item resets its authorisation by the support coordinator and PRTCAS. — *Source:* `src/lib/schedule-actions.ts` · `"subcontractor, client, day, hours, price or support item changes (the database resets it"`

### Related
- [Offer a vacant shift to workers](#offer-a-vacant-shift-to-workers) · [Approve a shift](#approve-a-shift)

### Help guide
```help-guide
id: move-shift
version: 1
keywords: [move shift, reassign, drag, change worker, bulk edit, assign worker, swap worker, reschedule, reschedule shift, change shift time, change shift date, priced shift]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=schedule
```

## Approve a shift

### What it's for
Mark a scheduled shift as approved once it has a worker, a billing item and a rate. Approving records that
the shift was checked and who approved it. It doesn't decide billing or pay: those follow completion, and a
Scheduled shift can be completed without being approved.

### Who can do this
- Platform admins, company admins and managers who aren't read-only. **Approve** shows only on scheduled
  shifts.

### Before you start
- The shift's status is Scheduled.
- It has a worker, a billing item and a rate. The panel says "Not set" next to a missing billing item.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Company admins: in the sidebar, open **Client Management**. Managers: press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**.
2. In the page's menu, under **Operations**, click **Schedule**. `→ /client-management?tab=schedule`
3. Click the shift's card to open its panel.
4. Click **Approve**. To approve several shifts, click **Bulk edit**, tick them, then click **Approve** in the bar.

### What you see after
- "Shift approved" — the shift's status changes from Scheduled to Approved, and your login is recorded as the approver.
- An approved shift can no longer be dragged. Open it to complete it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No worker is assigned to this shift — assign one before approving." | The shift is vacant. | Assign a worker first, or offer the shift. |
| "This shift has no {item} — without a {code} it cannot be claimed. Set one before approving." | The shift has no billing item, for example one generated from a template. | Set its billing item with **Bulk edit**, then approve. |
| "This shift has no rate ($0.00) — approving it would send a claim worth nothing. Set the rate first." | The shift's rate is zero. | Give the shift a billing item that has a price, then approve. |
| "It is {status}, not scheduled." | In **Bulk edit**, a ticked shift wasn't in the Scheduled status. | Leave that shift out. Only scheduled shifts can be approved. |

### Rules behind it
- Approving needs a worker, a billing item and a rate. Compliance isn't checked here; the completion wizard does that. — *Source:* `src/lib/schedule.ts` · `"Compliance is not one of them — the completion wizard is that gate."`
- The **Approve** button stays clickable when something is missing, so clicking it tells you what. — *Source:* `src/components/schedule/ShiftDetailSheet.tsx` · `"Still clickable when blocked"`
- Approving sets the status to approved and records who approved it. — *Source:* `src/lib/schedule-actions.ts` · `"status: "approved", approved_by: ctx.userId"`
- Only a scheduled shift can be moved, so an approved shift stays where it is. — *Source:* `src/lib/schedule.ts` · `"only a scheduled shift can be moved"`
- Billing needs a completed shift, not an approved one, and **Complete** is offered on Scheduled shifts as well as Approved ones. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"if s.status <> 'completed' then"` ; `src/components/schedule/ShiftDetailSheet.tsx` · `"(s.status === "approved" || s.status === "scheduled") && !completed && !vacant"`

### Related
- [Set the billing item on shifts that have none](#set-the-billing-item-on-shifts-that-have-none) · [Move or reassign a shift](#move-or-reassign-a-shift)

### Help guide
```help-guide
id: approve-shift
version: 1
keywords: [approve shift, approve, support item, rate, no rate, no support item, shift approval]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=schedule
```

## Cancel a shift

### What it's for
Cancel a scheduled or draft shift and record who cancelled it. Before you confirm, the dialog shows both
outcomes: whether the worker is still paid, and whether the cancellation can be claimed.

### Who can do this
- Platform admins, company admins and managers who aren't read-only. **Cancel shift** shows only on
  scheduled and draft shifts.

### Before you start
- Know who cancelled: the participant (or care recipient), family, clinic, provider or worker.
- For a short-notice NDIS cancellation, check your service agreement: the claim needs it to include a short-notice cancellation term.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Open the Schedule. `→ /client-management?tab=schedule`
2. Click the shift's card to open its panel.
3. Click **Cancel shift**.
4. Choose who cancelled it in **Cancelled by**, and type a **Reason** if you like.
5. Read the worker pay box and the claimability box.
6. For a short-notice cancellation, tick each condition that is true: **The time could not be refilled with other billable work**, **The worker had to be paid for the cancelled time** and **Short-notice cancellation is a term of the service agreement**.
7. If the NDIS cancellation is claimable, choose the **Cancellation reason code**.
8. Click **Confirm cancellation**, or **Keep the shift** to back out.

### What you see after
- A message states the outcome, for example "Cancelled — worker pay item queued and {outcome}." or "Cancelled — outside both windows; nothing payable, nothing claimable."
- The shift is marked cancelled and leaves the live roster. If the worker has a login, they get an app notice, "Shift cancelled".
- When the worker is still paid, a pay item is queued for payroll. For NDIS, a claimable cancellation is drafted as a CANC claim; for aged care nothing is drafted.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Shift cancelled, but the CANC claim couldn't be drafted: {reason}" | The shift was cancelled, but the cancellation claim wasn't written. | Note the reason and raise the claim with whoever looks after your NDIS claims. |
| "The worker had to be paid — unavailable: no worker is assigned to this shift" | A vacant shift has no worker, so this condition can't be ticked. | Nothing to do. A vacant shift's cancellation can't meet that condition. |
| "Cancelled — the claimable slot was absorbed (see the recorded forgone revenue)." | The cancellation was inside the claiming window, but the worker isn't being paid, so it can't be claimed. The lost amount is recorded. | Nothing more to do. Next time, check the dialog's warning before you confirm. |

### Rules behind it
- Cancelling always goes through this dialog, never a plain status change. — *Source:* `src/components/schedule/ShiftDetailSheet.tsx` · `"Cancellation goes through the two-rule-set dialog"`
- Worker pay follows your organisation's cancellation policy (CANC-01). If none is set, the pay window is 48 hours. A paid cancellation is at least the minimum engagement. — *Source:* `src/components/client-management/CancellationDialog.tsx` · `"worker_pay_window_hours ?? 48"` ; `src/lib/cancellation-engine.ts` · `"Math.max(input.rosteredHours, RATES.schads.minEngagementHoursDisability)"`
- Short notice means fewer than 7 clear days for support items starting 01_ (disability support worker supports), and fewer than 2 clear business days for anything else. — *Source:* `src/lib/cancellation-engine.ts` · `"DSW supports → 7-clear-day rule; else 2 clear business days"`
- A CANC claim is drafted only for NDIS shifts that are claimable and priced. An aged-care cancellation is recorded, and any charge is raised on the Services Australia invoice. — *Source:* `src/components/client-management/CancellationDialog.tsx` · `"if (isNdis && evaln.claim.claimable"` ; `src/components/client-management/CancellationDialog.tsx` · `"claim_type: "CANC", cancellation_reason: nsdCode,"`
- The worker is told by an app notice; a failed notice never undoes the cancellation. — *Source:* `src/components/client-management/CancellationDialog.tsx` · `"title: "Shift cancelled","`

### Related
- Guide `cancel-shift` (the in-app guide for this task)
- [Roster a shift](#roster-a-shift)

## Publish next week's roster

### What it's for
Publish a week's roster once nothing in it blocks publishing, so every rostered worker is told their week is
ready. Fix each blocking award flag first.

### Who can do this
- Platform admins, company admins and managers who aren't read-only. The database refuses anyone else.

### Before you start
- Nothing in the week is flagged **Blocks publish**. Open **Award checks** under the calendar to see the flags.
- Use the **Weekly** or **Fortnightly** view. They stop you publishing a week with nothing rostered.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Company admins: in the sidebar, open **Client Management**. Managers: press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**.
2. In the page's menu, under **Operations**, click **Schedule**. `→ /client-management?tab=schedule`
3. Move to the week you want with the arrows or the calendar button.
4. Open **Award checks** under the calendar and fix every flag marked **Blocks publish**: click the shift in the list to open it.
5. Click **Publish week**. It reads **Re-publish** if the week was published before. In the **Fortnightly** view, click **Publish** and choose the week.

### What you see after
- "Roster published — {shifts} shifts, {workers} worker{s} notified{warnings}." — the week is recorded as published. On a wide screen, the time shows beside the button as "Published {date}".
- Every worker with a login who has a shift that week gets an app notice, "Your roster is published", that opens their Worker Portal.
- Warnings don't stop publishing; their number is recorded with the week.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Fix the {n} blocking flag{s} first" | **Publish week** is greyed out because the week still has blocking flags. | Open **Award checks** and fix each **Blocks publish** flag. |
| "Fix the {n} blocking flag(s) before publishing." | The database refused to publish because blocking flags remain. | Fix the flags, then publish again. |
| "Nothing rostered that week" | The week has no live shifts. | Roster shifts first. |
| "Only managers can publish the roster." | Your login isn't a manager or admin. | Ask a manager or company admin to publish. |
| "Pick a week starting on Monday." | The week asked for didn't start on a Monday. | Move to the week in the **Weekly** view and publish from there. |
| "Only {hours} h rest since the previous day's shift — at least 10 h is required." | Blocks publish: the worker has less than 10 hours between days. | Move or reassign one of the shifts. |
| "{n} engagements on one day — a broken shift allows at most 2 breaks (3 engagements)." | Blocks publish: too many separate shifts on one day. | Combine or reassign shifts. |
| "The day's work spans {hours} h — a broken shift must finish within 12 h of starting." | Blocks publish: the day's first start and last finish are more than 12 hours apart. | Move or reassign a shift. |
| "Worker has approved leave this day." | Blocks publish: the worker is on approved leave. | Reassign the shift. |
| "Overlaps this worker's {day} shift {start}–{end}{client} — a worker can only be on one shift at a time." | Blocks publish: the worker is double-booked. | Move or reassign one of the shifts. |

### Rules behind it
- If ProtectorCare can't read whether the week is already published, the publish button stays greyed out and says "Couldn't check whether it's already published". Reload the page and try again. — *Source:* `src/components/schedule/ScheduleView.tsx` · `"Couldn't check whether it's already published"`
- A worker whose screening or a required compliance document is missing or expired on the shift's day gets a blocking flag that starts "Worker can't be rostered:" and gives the reason. Renew the document, or reassign the shift. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"be rostered: ' || public.worker_compliance_gap(w.employee_id, w.shift_date) || '.'"`
- Publishing is refused while any blocking flag remains in the week. — *Source:* `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"if v_blocks > 0 then raise exception 'roster_has_blocking_flags:%', v_blocks; end if;"`
- Blocking flags: Rest < 10 h, Too many breaks, Span > 12 h, On leave, Not compliant and Double-booked. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"'worker_overlap', 'block',"` ; `src/lib/roster.ts` · `"worker_overlap: "Double-booked","`
- Warnings that don't block: Min engagement (under 2 hours, paid as 2), Daily OT (over 10 hours in a day), Weekly OT (over 38 hours in the week), Unavailable and Unassigned. — *Source:* `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"WARN   min_engagement  shift under 2 hours (paid as 2)"`
- Only managers, company admins and platform admins can publish; read-only logins are refused. — *Source:* `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"raise exception 'not_authorised';"`
- A roster week starts on Monday. — *Source:* `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"if extract(isodow from _week_start) <> 1 then raise exception 'week_must_start_monday'; end if;"`
- Workers notified are those with a login and a shift that week that isn't cancelled. Re-publishing updates the record and notifies them again. — *Source:* `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"and coalesce(s.status, '') <> 'cancelled' and e.user_id is not null"` ; `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"Re-publishing after changes updates the record and notifies again."`
- Publishing records the week and tells the workers; it doesn't change the shifts, so you can still edit them and re-publish. — *Source:* `supabase/migrations/20260927110000_roster_flags_publish.sql` · `"insert into public.roster_publications (tenant_id, week_start, published_by, shift_count, warning_count, notes)"`

### Not available
> In the **Daily** view, **Publish week** isn't stopped when the week has nothing rostered, and the database doesn't refuse an empty week either. Publish from the **Weekly** or **Fortnightly** view. (GAP-030)

### Related
- [Move or reassign a shift](#move-or-reassign-a-shift) · [Open the Schedule and choose what it shows](#open-the-schedule-and-choose-what-it-shows)

### Help guide
```help-guide
id: publish-roster-week
version: 1
keywords: [publish, publish roster, roster, week, award flags, blocks publish, notify workers, award checks]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=schedule
```

## Fill a week from roster templates

### What it's for
Create a week's shifts from a repeating pattern instead of adding them one by one. Generate fills the week on
screen with the template's shifts.

### Who can do this
- Platform admins, company admins and managers who aren't read-only. The templates are opened from the
  arrow beside **Add Shift**, which only they see.

### Before you start
- Move the Schedule to the week you want to fill. Generate fills that week, and it must be this week or a later one.
- Give every template shift a client. The form marks the client as optional, but the database needs a client on every shift, so a template shift without one stops Generate.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Company admins: in the sidebar, open **Client Management**. Managers: press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**.
2. In the page's menu, under **Operations**, click **Schedule**. `→ /client-management?tab=schedule`
3. Move to the week you want to fill.
4. Click the arrow beside **Add Shift** and choose **Templates — generate the week of**, which ends with the Monday of the week on screen.
5. To start a new pattern, click **New Template**, type a **Name**, choose the **Recurrence** and click **Create**.
6. Choose the template in **Select template**.
7. Click **Add Shift** to add a shift to the template.
8. In **Add Template Shift**, set the **Day of Week**, **Start Time** and **End Time**, choose the client and a **Worker**, then click **Add Shift**.
9. Click **Generate This Week**. For another week it reads Generate week of and that week's Monday.

### What you see after
- "{n} shift{s} generated for {week}" — the shifts appear on the Schedule as scheduled shifts.
- "Set each shift's billing item before it is completed — generated shifts have no support item or rate yet." Use **Bulk edit** to set it.
- If some template shifts clash with the worker's other shifts, you see "{n} shift{s} generated for {week}; {m} left out", with the reason for each one left out.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That week has passed — templates only generate into this week or a later one." | The week on screen is in the past. | Move to this week or a later one. |
| "{worker}, {when}: overlaps another row of this template" | Two shifts in the template give the same worker overlapping hours. That shift was left out. | Fix the template, or roster that shift by hand. |
| "{when}: start and end time are the same" | A template shift starts and ends at the same time. It was left out. | Remove it from the template and add it again with the right times. |

### Rules behind it
- Generate fills only the week on screen, whatever the template's **Recurrence** says. For a fortnightly pattern, generate each week you need. — *Source:* `src/components/schedule/ScheduleView.tsx` · `"Generate fills the week of {weeks[0]} (the week on screen) with the template's shifts."`
- Generated shifts are created as scheduled, with no billing item and no rate, so they can't be approved or claimed until one is set. — *Source:* `src/components/client-management/RosteringTab.tsx` · `"status: "scheduled","` ; `src/components/client-management/RosteringTab.tsx` · `"Templates carry no billing item, so generated shifts are unbillable until one is set."`
- Each template shift is checked against the worker's existing shifts and the other template shifts; a clash is left out and named, not saved. — *Source:* `src/components/client-management/RosteringTab.tsx` · `"leave out the ones that clash, saying which"`
- The template's client list shows only clients of the segment you are viewing. — *Source:* `src/components/client-management/RosteringTab.tsx` · `"Template-shift picker: only clients filed under the view's segment"`
- Every shift needs a client: the shift table doesn't allow an empty client, and Generate saves the week's shifts together. — *Source:* `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql` · `"client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,"` ; `src/components/client-management/RosteringTab.tsx` · `"if (kept.length) await insertMutation("client_shifts", kept);"`
- Removing a template shift doesn't change shifts already generated from it. — *Source:* `src/components/client-management/RosteringTab.tsx` · `"Shifts already generated from it are not changed."`

### Not available
> A template's **Recurrence** is saved and shown, but nothing uses it: generating always fills just the week on screen. Generate each week you need. (NEW-staff-admin-operations-41)

> The client box in **Add Template Shift** says "Optional", but every template shift needs a client. One without a client makes generating fail for the whole week, so choose a client for every template shift. (NEW-staff-admin-operations-42)

### Related
- [Set the billing item on shifts that have none](#set-the-billing-item-on-shifts-that-have-none) · [Roster a shift](#roster-a-shift)

### Help guide
```help-guide
id: roster-templates
version: 1
keywords: [template, roster template, repeat, recurring roster, generate week, copy week, pattern]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=schedule
```

## Set the billing item on shifts that have none

### What it's for
Give a billing item to shifts that have none yet, such as shifts generated from a template or vacant shifts
added without one. The budget check runs as it does when a shift is created.

### Who can do this
- Platform admins, company admins and managers who aren't read-only. **Bulk edit** shows only for them.

### Before you start
- Tick shifts of one program only (NDIS or aged care): billing items come from one price list.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Open the Schedule. `→ /client-management?tab=schedule`
2. Click **Bulk edit** and tick the shifts.
3. Click the button that starts with **Set** (Set support item for NDIS shifts, Set service type for aged-care shifts).
4. Choose the item in the list.
5. Click **Apply to** and the number of shifts.

### What you see after
- Each shift is listed as **Done**, **Done, with a problem** or **Not done**, with the reason. When every shift was done cleanly, a single message says so and bulk edit closes.
- Shifts that already had a priced billing item are left as they are; the button counts them as already priced.
- "The budget hold of {cost} wasn't recorded — the {budget} still shows it as available." — the item was set, but the budget still shows the money as free.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pick shifts of one program (NDIS or aged care) — billing items come from one price list." | The ticked shifts mix NDIS and aged care, so the button is greyed out. | Tick shifts of one program only. |
| "Every selected shift already has a billing item." | There is nothing to set. | Nothing to do. |
| "It already bills {item} — cancel and re-roster it to bill a different {billingItem}." | The shift already has a priced item. | Cancel it and roster a new shift if it must bill something else. |
| "Insufficient funding: {cost} exceeds the {person}'s remaining {budget} for this category." | The client's remaining budget for that category can't cover the shift. | Check the client's budget, or choose another item. |
| "This {billingItem} can't be matched to a funding category." | The item doesn't belong to a funding category recorded for the client. | Check the item, or record the client's budget first. |

### Rules behind it
- The funding check runs first, as it does when a shift is created, and the cost is held against the budget. — *Source:* `src/lib/schedule-actions.ts` · `"The commit-at-roster funding gate runs first"`
- A shift that already has a priced item is refused, because its budget hold was made at that rate. — *Source:* `src/lib/schedule-actions.ts` · `"priced shift is refused: its budget commitment was made at that rate and would not follow a change."`
- The item list comes from the client's own program. — *Source:* `src/lib/schedule-actions.ts` · `"The client's own program decides the price list"`

### Related
- [Fill a week from roster templates](#fill-a-week-from-roster-templates) · [Approve a shift](#approve-a-shift)

## Resolve shift alerts and approve extra hours

### What it's for
Clear the open shift alerts in your organisation, and approve extra time a worker recorded beyond the roster.
Approved extra time is paid at the hours the worker recorded.

### Who can do this
- Platform admins, company admins and managers who aren't read-only. Read-only logins see the alerts without
  the buttons.

### Before you start
- The **Alerts** button on the Schedule shows how many alerts are open. It turns red when there are any.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Company admins: in the sidebar, open **Client Management**. Managers: press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**.
2. In the page's menu, under **Operations**, click **Schedule**. `→ /client-management?tab=schedule`
3. Click **Alerts** to open **Alerts and offers** on the **Shift alerts** tab.
4. For an alert titled Hours over the roster — approval needed, click **Approve extra hours**.
5. For any other alert, click **Resolve**.
6. Type at least 10 characters in the resolution notes and click **Resolve**.

### What you see after
- "Extra time approved — pay uses the recorded hours." — the worker's recorded hours replace the rostered hours on their attendance, and the alert is resolved.
- "Alert resolved" — the alert moves from **Open** to **Resolved**, with your notes.
- **Show on schedule** on an alert takes you to its shift on the calendar.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing left to approve on this shift." | The extra time was already approved, or there is no held figure to approve. | Resolve the alert instead if it is still open. |
| "Couldn't load alerts: {reason}" | The alerts couldn't be read. | Reload the page. |
| "No open alerts — all clear!" | There are no open alerts. | Nothing to do. |

### Rules behind it
- When a worker records more than 30 minutes over the roster, the hours used are held at the rostered length and an alert is raised until a manager approves the extra time. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"v_cap := b.rostered_hours + 0.5;"`
- Approving sets the attendance hours to what the worker recorded, records who approved it and resolves the alert. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"set worked_hours = v_hours, overrun_approved_by = v_uid, overrun_approved_at = now()"`
- Billing reads the attendance hours when the shift is billed, so a shift billed after you approve bills the approved hours. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"hours (attendance worked_hours, else the rostered span)"`
- On a shift with subcontractor sign-offs, an approval that makes it bill more than the sign-offs covered clears them. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"an attendance change that makes a shift bill more than its sign-offs"`
- Only managers, company admins and platform admins can approve extra time; read-only logins are refused. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"if public.current_user_is_auditor() then raise exception 'read_only'; end if;"`
- **Resolve** needs at least 10 characters of notes. — *Source:* `src/components/ShiftAlertsManager.tsx` · `"disabled={resolutionNotes.length < 10"`
- The drawer lists alerts from the whole organisation, not just the week on screen, up to 200 at a time. — *Source:* `src/components/ShiftAlertsManager.tsx` · `".limit(200);"`

### Not available
> The message after **Approve extra hours** also says billing stays at the rostered hours. It doesn't: a shift billed after you approve bills the approved hours. (NEW-staff-admin-operations-43)

### Related
- [Open the Schedule and choose what it shows](#open-the-schedule-and-choose-what-it-shows)

### Help guide
```help-guide
id: resolve-shift-alerts
version: 1
keywords: [alerts, shift alerts, overrun, extra hours, late check out, resolve alert, overtime, approve overtime, over rostered hours, worked over rostered hours, hours capped, paid hours capped]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=schedule
```

## Approve a shift swap

### What it's for
Approve or decline a shift swap two workers have agreed on their phones. A request reaches you only after the
named colleague accepts it.

### Who can do this
- Platform admins, company admins and managers. The database lets only these roles list and decide swaps.
- Your organisation must have the Rostering module switched on: Roster builder runs on it.

### Before you start
- A worker asked a named colleague on their phone, and the colleague accepted.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Care Operations** → **Roster builder** |
| Company admin or platform admin | There is no sidebar link to Roster builder. Open the notification titled Shift swap to approve, or use this guide's Take me there link. |

Page: `/ops/roster`

### Steps
1. Open **Roster builder**. Managers: in the sidebar under **Care Operations**. Company admins: from the Shift swap to approve notification. `→ /ops/roster`
2. In the shift swap requests panel above the calendar, read the request: who asks whom to take which shift, and any shift given in return.
3. Click **Approve** to make the swap.
4. To refuse it instead, click **Decline**.
5. Type the reason (the workers see it) and click **Decline swap**.

### What you see after
- "Swap approved, roster updated" — the shift (and any shift given in return) moves to the other worker on the calendar.
- "Swap declined" — the roster doesn't change.
- Both workers get an app notice, and a text where one can be sent. **Recent outcomes** shows how each worker was told.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Can't approve: {reason}" | Something would stop the swap now, such as leave, a clash, compliance, or the shift having changed. **Approve** is greyed out. | Decline it with a reason, or fix the cause and reload. |
| "This request has already been answered or decided." | Someone else decided it, or the worker cancelled it. | Reload the page. |
| "Give a reason when declining." | The reason is shorter than 3 characters. | Type a longer reason. |
| "You don't have permission to do that." | Your login isn't a manager or admin of this organisation. | Ask a manager or company admin. |
| "Nothing to decide. Requests appear here once the named colleague accepts on their phone." | There are no requests waiting for you. | Nothing to do. |

### Rules behind it
- Only a request the colleague has accepted is the manager's to decide. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"if r.status <> 'pending_manager' then raise exception 'swap_not_pending'; end if;"`
- Approving locks both shifts and checks them again; nothing moves unless all of it can. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"Lock both shifts, then re-check: nothing moves unless all of it can."`
- Declining needs a reason of at least 3 characters, and both workers see it. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"if not _approve and length(btrim(coalesce(_reason, ''))) < 3 then raise exception 'reason_required'; end if;"` ; `src/components/provider/ShiftSwapRequests.tsx` · `"Reason (the workers see this)"`
- When the colleague accepts, every manager, company admin and platform admin gets a notice that links to Roster builder. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"approve or decline on Roster builder."`
- Only managers, company admins and platform admins of the organisation can decide. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"not public.is_tenant_staff(v_uid) or r.tenant_id is distinct from public.get_user_tenant_id(v_uid)"`
- The panel is hidden when there is nothing waiting and no recent outcomes. — *Source:* `src/components/provider/ShiftSwapRequests.tsx` · `"Hidden when there is nothing"`

### Not available
> Company admins and platform admins have no sidebar link to Roster builder, the only page where shift swaps are decided. Open the Shift swap to approve notification, or use this guide's Take me there link. (NEW-staff-admin-operations-31)

### Related
- [Move or reassign a shift](#move-or-reassign-a-shift)

### Help guide
```help-guide
id: approve-shift-swap
version: 1
keywords: [swap, shift swap, exchange shift, swap request, decline swap, roster builder]
roles: [platform_admin, company_admin, manager]
modules: [planning]
surface: desktop
route: /ops/roster
```

## Check and set worker capacity

### What it's for
See each worker's rostered hours against the hours they are available for in a week, and set a worker's own
weekly hours. The Schedule's worker rows show the same figures.

### Who can do this
- Platform admins, company admins and managers. Only they see the pencil to change capacity, and the
  database refuses anyone else.

### Before you start
- Your organisation has the Rostering module switched on.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Rostering**, then **Capacity** |
| Manager | Sidebar → **Care Operations** → **Capacity** (`/ops/capacity`) shows this week. To change a worker's hours, click **Rostering → Capacity** on that page. |

Page: `/planning` · Tab: **Capacity**

### Steps
1. Open Rostering. `→ /planning`
2. Click **Capacity**.
3. Choose the week with the arrows or **This week**.
4. Click the pencil beside a worker's hours.
5. Type the hours a week, or leave the box empty to use the default, then click **Save**.

### What you see after
- "Capacity saved." — the worker's capacity changes, and so does the figure on their Schedule row.
- The team line shows how much of the team's capacity is rostered and how many hours are open.
- Under a worker near or over capacity, a note says so, for example "Near capacity." with a suggestion of someone with open hours.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter 0–80 hours." | The number is below 0 or above 80. | Type a number from 0 to 80, or leave it empty for the default. |
| "No active workers." | There are no active employees to show. | Add employees first. |

### Rules behind it
- With no hours of its own, a worker's capacity defaults by employment type: 38 hours full-time, 24 part-time, 20 otherwise. — *Source:* `supabase/migrations/20260927160000_worker_capacity.sql` · `"case _emp.schads_employment_type when 'full_time' then 38 when 'part_time' then 24 else 20 end"`
- Capacity must be between 0 and 80 hours a week. — *Source:* `supabase/migrations/20260927160000_worker_capacity.sql` · `"if _hours is not null and (_hours < 0 or _hours > 80) then raise exception 'invalid_hours'; end if;"`
- Only managers, company admins and platform admins can change it; read-only logins are refused. — *Source:* `supabase/migrations/20260927160000_worker_capacity.sql` · `"if public.current_user_is_auditor() then raise exception 'read_only'; end if;"`
- The Capacity page in the manager's sidebar shows the current week only, and has no pencil. — *Source:* `src/pages/provider/Capacity.tsx` · `"const week = mondayOf(new Date());"` ; `src/pages/provider/Capacity.tsx` · `"Capacity hours are edited in Planning → Capacity."`

### Related
- [Open the Schedule and choose what it shows](#open-the-schedule-and-choose-what-it-shows)

## Export or print the Schedule

### What it's for
Download the shifts on screen as a CSV file, or print the calendar as you see it. A completed shift can also
be printed on its own as a shift report.

### Who can do this
- Platform admins, company admins and managers. **Print** on a completed shift is shown to everyone who can
  open the shift.

### Before you start
- Set the period, search and filters to show the shifts you want. The export takes only the shifts on screen.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Rostering** → **Week** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Navigation** → **Client Management** → **Operations** → **Schedule**, or Sidebar → **Care Operations** → **Roster builder** |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Open the Schedule. `→ /client-management?tab=schedule`
2. Set the period, search and filters.
3. Click the three-dot **More** button.
4. Choose **Export shifts (CSV)** to download the shifts, or **Print this view** to print the calendar.
5. To print one completed shift, open it and click **Print** in its panel.

### What you see after
- "Exported {n} shift{s}." — a CSV file named after the first and last dates on screen is downloaded.
- **Print this view** opens your browser's print dialog.
- **Print** on a completed shift prints a shift report with its attendance and the 7-step checklist.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No shifts in this period." | Nothing is on screen, so **Export shifts (CSV)** is greyed out. | Change the dates or clear the filters. |

### Rules behind it
- The CSV holds the shifts on screen after the search and filters, with the date, start, end, worker, client, billing item, rate, status, compliance and award flags. — *Source:* `src/components/schedule/ScheduleView.tsx` · `"const cols = ["date", "start", "end", "worker", "client", "billing_item", "rate", "status", "compliance", "flags"];"`
- Export is greyed out when no shift is on screen. — *Source:* `src/components/schedule/ScheduleView.tsx` · `"disabled={visible.length === 0}>Export shifts (CSV)"`
- **Print** shows only on completed shifts, and each print is logged. — *Source:* `src/components/schedule/ShiftDetailSheet.tsx` · `"{completed && <PrintButton"` ; `src/components/schedule/ShiftDetailSheet.tsx` · `"Print shift report with attendance + 7-step checklist (signed copy, logs to print_jobs)"`

### Related
- [Open the Schedule and choose what it shows](#open-the-schedule-and-choose-what-it-shows)
