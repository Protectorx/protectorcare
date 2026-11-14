---
title: Timesheets
personas: [worker]
roles: []
modules: []
routes: [/m/work, /m/work?tab=timesheets, /worker?tab=timesheets, /login]
sources:
  - src/pages/mobile/work/Timesheets.tsx
  - src/pages/mobile/Work.tsx
  - src/components/mobile/MobileLayout.tsx
  - src/components/mobile/ds.tsx
  - src/hooks/use-worker-work.ts
  - src/lib/worker-work.ts
  - src/lib/worker-queue.ts
  - src/lib/worker-mobile.ts
  - src/components/worker/WorkerTimesheetsTab.tsx
  - src/pages/WorkerPortal.tsx
  - src/components/worker/RequiresOnline.tsx
  - src/lib/form-feedback.ts
  - src/App.tsx
  - supabase/migrations/20260927190000_worker_mobile_design_b.sql
  - supabase/migrations/20260723100000_module2_worker_timesheets.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20260908150000_phaseF1_ops_inbox.sql
  - supabase/migrations/20260803120000_timesheet_automation.sql
covers: [W23, W24]
gaps: [GAP-042, GAP-053, GAP-059, NEW-worker-15, NEW-worker-45, NEW-worker-47, NEW-worker-48, NEW-worker-51]
status: current
last_verified: 444becf
---

# Timesheets

Your timesheet is the record of the hours you worked. Each time you check in and out of a shift, an entry
is made for you automatically. There are two places to see it. In the worker app on your phone, **Work** →
**Timesheets** lists this week's entries, says whether your award pay rate is verified for the week, and
lets you add a manual entry for time the app didn't record. In the web Worker Portal, the **Timesheet** tab
shows any week's recorded hours, and that is where you submit the week to your manager. Manual entries can
only be added in the phone app.

> Not available: The worker app on your phone has no weekly submit. A week can only be submitted from the
> web Worker Portal, which needs a staff login. (GAP-053)

## Check this week's timesheet on your phone

### What it's for
See the entries on your timesheet for this week, and whether each one is approved yet. The screen also says
whether your award pay rate and SCHADS level are verified for this week.

### Who can do this
- Any worker signed in to the worker app on their phone. You see only your own entries: the app finds them from your sign-in.

### Before you start
- You need a connection to load the list.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Timesheets** |

Page: `/m/work?tab=timesheets` · Tab: **Timesheets** (`?tab=timesheets`)

### Steps
1. Tap **Work** in the bar at the bottom of the screen. `→ /m/work`
2. Tap the **Timesheets** tab. `→ /m/work?tab=timesheets`
3. Scroll down the list to see each entry and the tag beside it.

### What you see after
- The week's dates are at the top. Under them, a line reads "Payroll submits only once award pay rates and SCHADS levels are verified for the period." and ends with "This period: {status}". The status is "verified ✓", or "not verified yet — your manager is checking".
- An entry made by a check-in shows the day, the client, the times and the hours, and for a rostered shift its timesheet reference. Its tag is **Pending** until the week's timesheet is approved, then **Approved**.
- A manual entry shows the day, **Manual entry** and the times you entered. While it waits it says "awaiting coordinator approval" with a **Pending** tag. Then the tag changes to **Approved** or **Declined**. A declined entry also shows the reason, if the person who declined it gave one.
- An entry you saved with no signal shows **Waiting to sync** until it is sent.
- "No entries yet this week. Check-ins create timesheets automatically; use New entry for manual corrections." — nothing has been recorded for you this week yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Check your connection and try again." | The list couldn't be loaded, usually because you have no signal. | Tap **Try again** when you have signal. |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. The app signs you out. | Sign in again, then open **Timesheets** again. |

### Rules behind it
- The list shows the current week only, Monday to Sunday. There is no way to go back to an earlier week here. — *Source:* `src/pages/mobile/work/Timesheets.tsx` · `"const week = isoDay(mondayOf(new Date()));"` ; `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"m.work_date between _week_start and _week_start + 6"`
- A check-in makes an entry only once you have checked out. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"where a.employee_id = _session.employee_id and a.check_out is not null"`
- A check-in entry shows as approved when the week's timesheet is approved, or when its record has been locked. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"'status', case when coalesce(v_ts.status, 'open') = 'approved' or a.is_locked then 'approved' else 'pending' end"`
- An approved manual entry is listed once, as a manual entry, not again as a check-in. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"and not exists (select 1 from public.timesheet_manual_entries m where m.attendance_id = a.id)"`
- "verified ✓" shows only when your SCHADS level is confirmed and a verified award pay rate covers both the first and the last day of the week. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"v_level_ok := exists (select 1 from public.schads_worker_mapping m where m.employee_id = _session.employee_id and m.status = 'confirmed');"` ; `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"and public._worker_day_rate(_session.employee_id, _week_start + 6) is not null;"`
- If your sign-in has ended, the app signs you out instead of leaving the screen stuck on an error. — *Source:* `src/components/mobile/MobileLayout.tsx` · `"if (err instanceof Error && err.message.includes("Invalid or expired session")) {"`

### Not available
> The worker app has no weekly submit, so a check-in entry stays **Pending** unless the week is submitted from the web Worker Portal and approved. (GAP-053)
>
> The list shows this week only, and doesn't show the reason when your manager rejects a week. Neither the phone app nor the Worker Portal shows you the notifications sent when an entry is approved or declined, or when a timesheet is due. (NEW-worker-48, NEW-worker-15)

### Related
- [Add a missed or corrected timesheet entry](#add-a-missed-or-corrected-timesheet-entry)
- [Submit your weekly timesheet](#submit-your-weekly-timesheet)
- [SCHADS](../_glossary.md#schads)

## Add a missed or corrected timesheet entry

### What it's for
Add time you worked that the app didn't record from a check-in, so the office can approve it. An entry adds
hours: it doesn't change or remove an entry a check-in already made.

### Who can do this
- Any worker signed in to the worker app on their phone, except workers of a subcontractor that works under PRTCAS (see the error table).
- A manager or admin in your organisation approves or declines the entry.

### Before you start
- The day must be today or one of the last 28 days. You can't add a day in the future.
- An entry can be up to 16 hours long. If the end time is earlier than the start time, the entry is counted as running past midnight.
- You don't need signal. An entry saved with no signal waits on your phone and is sent when you are back online.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Timesheets** → **+ New entry** |

Page: `/m/work?tab=timesheets` · Tab: **Timesheets** (`?tab=timesheets`)

### Steps
1. Tap **Work** in the bar at the bottom of the screen. `→ /m/work`
2. Tap the **Timesheets** tab. `→ /m/work?tab=timesheets`
3. Tap **+ New entry**.
4. In **Day**, choose the day you worked. It starts on today.
5. In **Start**, enter the time you started.
6. In **End**, enter the time you finished.
7. Tap **Save entry**.

### What you see after
- "Timesheet entry submitted" — the entry is saved. If its day is in this week, it shows in the list as **Manual entry** with "awaiting coordinator approval" and a **Pending** tag. The managers and admins in your organisation get a notification.
- "Saved — will sync when online" — you have no signal, so the entry waits on your phone with a **Waiting to sync** tag. When you are back online it is sent, and you see "Back online — {count} saved {items} sent".
- When the entry is approved, its tag changes to **Approved** and its hours are added to your recorded hours. If it is declined, the tag shows **Declined**, with the reason if one was given.
- An entry for a day in an earlier week is saved, but it doesn't show in the list, which shows this week only.
- If an entry you saved with no signal is refused when it is sent, a red message names the day and **Manual entry**, followed by the reason code from the table below.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Add the day, start and end." | **Day**, **Start** or **End** is empty. | Fill in all three, then tap **Save entry**. |
| `manual_entry_window` | The day is in the future, or more than 28 days ago. | Choose a day in the last 28 days. For older time, ask your manager. |
| `invalid_times` | The entry would be longer than 16 hours. This includes a start and end at the same time, which counts as 24 hours. | Check **Start** and **End**, then save again. |
| `overlapping_entry` | Another manual entry on the same day, waiting or approved, overlaps these times. | Check the list. If the other entry is wrong, ask the office to decline it, then add the right one. |
| `not_available_in_subcontractor_space` | You work for a subcontractor that works under PRTCAS, and manual entries aren't open to its workers in this app (GAP-059). | Ask your employer how to record the time. |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. | Sign in again, then add the entry again. |

### Rules behind it
- The day must be no later than today and no more than 28 days before it, counted in your organisation's time zone. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"if _work_date > v_today or _work_date < v_today - 28 then raise exception 'manual_entry_window'; end if;"`
- The hours are worked out from the start and end times. An end at or before the start adds 24 hours, and anything over 16 hours is refused. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"case when _end <= _start then 24 else 0 end"` ; `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"if v_hours <= 0 or v_hours > 16 then raise exception 'invalid_times'; end if;"`
- Only other manual entries are checked for overlap, and declined ones don't count. An entry that overlaps a check-in entry is accepted, so don't add time that is already on your timesheet from a check-in. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"and m.status <> 'declined' and m.start_time < _end and m.end_time > _start) then"`
- If your start time falls between 2 hours before and 2 hours after one of your rostered shifts that day, the entry is linked to that shift and its client. Otherwise the person approving it chooses the client. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"and _start between s.start_time - interval '2 hours' and s.end_time + interval '2 hours'"`
- Saving the entry notifies the managers and admins in your organisation. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"perform public._notify_tenant_managers(_session.tenant_id, 'Timesheet correction',"`
- Approving an entry creates a recorded-hours (attendance) record for it, including any time beyond the roster. That is why it also shows on the web weekly timesheet once approved. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"-- The manager's approval covers any time beyond the roster."`
- Only a manager or admin in your organisation can approve or decline an entry, and never their own. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"if m.tenant_id is distinct from public.get_user_tenant_id(auth.uid()) or not public.is_tenant_staff(auth.uid()) then raise exception 'not allowed'; end if;"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"if m.employee_id = public.my_employee_id() then raise exception 'you cannot review your own entry'; end if;"`
- Entries saved with no signal are sent in order when the phone is back online. One the server refuses is dropped, and you are told why. — *Source:* `src/lib/worker-queue.ts` · `"a server refusal drops that item and"` ; `src/components/mobile/MobileLayout.tsx` · `"refused.forEach(({ item, message }) => toast.error("`
- Workers of a subcontractor working under PRTCAS are refused before anything is saved. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"raise exception 'not_available_in_subcontractor_space' using"`

### Not available
> When the server refuses an entry, the app shows its code (`manual_entry_window`, `invalid_times`, `overlapping_entry`, `not_available_in_subcontractor_space`) instead of a sentence. The table above says what each code means. (GAP-042, GAP-059)
>
> An entry that repeats time already on your timesheet from a check-in is accepted, and approving it counts those hours twice. Add only time that no check-in recorded. (NEW-worker-47)
>
> An entry for a day in an earlier week disappears from the list after you save it, so you can't follow whether it was approved. (NEW-worker-48)

### Related
- [Check this week's timesheet on your phone](#check-this-weeks-timesheet-on-your-phone)
- [Submit your weekly timesheet](#submit-your-weekly-timesheet)
- [Sign in to the worker app](getting-started.md#sign-in-to-the-worker-app)
- Guide `approve-timesheets` (how the office approves timesheets)

### Help guide
```help-guide
id: mobile-manual-timesheet
version: 1
keywords: [timesheet, manual entry, new entry, forgot to check out, forgot to check in, clock off, wrong hours, missing hours, correct hours, add hours]
roles: [employee]
modules: []
surface: mobile
route: /m/work?tab=timesheets
checks:
  - file: src/components/mobile/MobileLayout.tsx
    text: 'label="Work"'
  - file: src/pages/mobile/Work.tsx
    text: '["timesheets", "Timesheets"]'
  - file: src/pages/mobile/work/Timesheets.tsx
    text: 'openLabel="+ New entry"'
```

## Submit your weekly timesheet

### What it's for
Send a week of recorded hours to your manager for approval from the web Worker Portal. If your manager
rejects the week, you can check it and send it again.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login that is linked to their worker record. The portal admits the employee, company admin and platform admin roles, and needs the Client Management module.
- You can submit only your own timesheet: the server finds your worker record from your login.
- A manager or admin in your organisation approves or rejects it.

### Before you start
- You need a connection. The **Timesheet** tab doesn't open while you are offline.
- The hours come from your check-ins and from manual entries that have been approved. Manual entries still waiting for approval aren't included.
- Submit a week once it is complete. After you submit, you can't submit that week again unless your manager rejects it.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Timesheet** tab. |

Page: `/worker?tab=timesheets` · Tab: **Timesheet** (`?tab=timesheets`)

### Steps
1. In the Worker Portal, open the **Timesheet** tab. `→ /worker?tab=timesheets`
2. Click the **Previous week** or **Next week** arrow until the week you want shows. **This week** takes you back to the current week.
3. Check each row's **Day**, **Client**, **In**, **Out** and **Hours**, and the **Total** at the bottom.
4. Click **Submit week**. If your manager rejected the week, the button says **Resubmit week**.

### What you see after
- A message confirms the timesheet is submitted, with "Awaiting your manager's approval." under it.
- The badge at the top of **Weekly timesheet** changes to **Awaiting approval**, the line under the table reads "Submitted — awaiting your manager.", and **Submit week** is greyed out.
- When your manager approves the week, the badge shows **Approved** and the line reads "Approved — locked."
- If your manager rejects the week, the badge shows **Rejected**, the reason shows as "Rejected: {reason}" if they gave one, and the button says **Resubmit week**.
- A week you haven't submitted shows **Not submitted**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No recorded hours for this week." | There are no check-ins or approved manual entries in this week, so **Submit week** is greyed out. | Check that you chose the right week. If you worked and have no hours, add a manual entry in the worker app on your phone, or tell your manager. |
| "You're offline. This will be available again once you're back online" | You have no connection, so the **Timesheet** tab can't open. | Reconnect, then open the tab again. |
| "You're offline — reconnect and try again." | The connection dropped as you clicked **Submit week**. | Reconnect, then click **Submit week** again. |
| "We couldn't reach the server — check your connection and try again." | The submit didn't reach ProtectorCare. | Check your connection, then click **Submit week** again. |
| "Your session has expired — sign in again." | Your web sign-in has ended. | Sign in again, then submit the week. |

### Rules behind it
- Submitting adds up the hours recorded for you that week (check-ins, and manual entries once approved) and sends that total for approval. — *Source:* `supabase/migrations/20260723100000_module2_worker_timesheets.sql` · `"SELECT COALESCE(sum(worked_hours),0), count(*) INTO v_hours, v_lines"`
- **Submit week** stays greyed out when the week has no recorded hours, or is already submitted or approved. — *Source:* `src/components/worker/WorkerTimesheetsTab.tsx` · `"disabled={locked || att.length === 0 || submit.isPending}"`
- A rejected week can be submitted again, and the earlier reviewer and reason are cleared. An approved week can't be submitted again. — *Source:* `supabase/migrations/20260723100000_module2_worker_timesheets.sql` · `"reviewed_by=NULL, reviewed_at=NULL, review_note=NULL, updated_at=now()"` ; `supabase/migrations/20260723100000_module2_worker_timesheets.sql` · `"IF v_status = 'approved' THEN RAISE EXCEPTION 'already_approved'; END IF;"`
- Only a manager or admin in your organisation can approve or reject a submitted week. Approving locks that week's attendance records. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF NOT (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id AND public.is_tenant_staff(v_uid)) THEN"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"SET is_locked=true, locked_at=now()"`
- Your organisation can switch on automatic approval, which is off unless switched on. A scheduled daily check then approves a submitted week whose total is within the tolerance of your completed rostered shifts, with no manager needed. — *Source:* `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"every STP rule is OPT-IN"` ; `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"Auto-approved by rule TS-01 v%s: attendance matched roster within %s min"` ; `supabase/migrations/20260803120000_timesheet_automation.sql` · `"cron.schedule('run-timesheet-automation'"`
- Every submit is written to the audit log. — *Source:* `supabase/migrations/20260723100000_module2_worker_timesheets.sql` · `"VALUES (v_tenant, auth.uid(), 'timesheet_submitted', 'worker_timesheet', v_id,"`
- The tab is replaced by an offline notice when you have no connection. — *Source:* `src/pages/WorkerPortal.tsx` · `"<RequiresOnline label="Timesheets"><WorkerTimesheetsTab employeeId={currentEmployee?.id} /></RequiresOnline>"`

### Not available
> The worker app on your phone has no weekly submit. If you only use the phone app, ask your manager how your week is approved. (GAP-053)
>
> The web week starts at midnight UTC, not midnight in Australia, so a check-in in the first 10 to 11 hours of a Monday counts toward the week before. If a Monday shift is missing, look at the previous week. (NEW-worker-45)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Timesheet** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Check this week's timesheet on your phone](#check-this-weeks-timesheet-on-your-phone)
- [Add a missed or corrected timesheet entry](#add-a-missed-or-corrected-timesheet-entry)
- [Get a staff login for the web Worker Portal](web-login.md#get-a-staff-login-for-the-web-worker-portal)
- Guide `approve-timesheets` (how your manager approves timesheets)

### Help guide
```help-guide
id: worker-submit-timesheet
version: 1
keywords: [timesheet, submit timesheet, submit week, weekly timesheet, hours, rejected timesheet, resubmit, timesheet approval]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=timesheets
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<Timer className="h-3.5 w-3.5" /> Timesheet'
  - file: src/components/worker/WorkerTimesheetsTab.tsx
    text: '{status === "rejected" ? "Resubmit week" : "Submit week"}'
```
