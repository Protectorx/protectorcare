---
title: Availability and leave
personas: [worker]
roles: []
modules: []
routes: [/m/work, /m/work?tab=unav, /m/work?tab=leave, /worker?tab=unavailability, /worker?tab=leave, /login]
sources:
  - src/pages/mobile/work/Unavailability.tsx
  - src/pages/mobile/work/Leave.tsx
  - src/pages/mobile/Work.tsx
  - src/components/mobile/MobileLayout.tsx
  - src/components/mobile/ds.tsx
  - src/hooks/use-worker-work.ts
  - src/hooks/use-worker-mobile.ts
  - src/lib/worker-work.ts
  - src/lib/worker-queue.ts
  - src/lib/worker-mobile.ts
  - src/lib/leave-engine.ts
  - src/components/worker/WorkerUnavailabilityTab.tsx
  - src/components/worker/WorkerLeaveTab.tsx
  - src/pages/WorkerPortal.tsx
  - src/components/worker/RequiresOnline.tsx
  - src/components/worker/WorkerShiftOffersTab.tsx
  - src/lib/worker-allocation-engine.ts
  - src/lib/form-feedback.ts
  - src/lib/query-errors.ts
  - src/pages/TimeOff.tsx
  - supabase/migrations/20260723120000_module3a_worker_unavailability.sql
  - supabase/migrations/20260723140000_module3b_leave_rpcs.sql
  - supabase/migrations/20260927190000_worker_mobile_design_b.sql
  - supabase/migrations/20260927100000_fix_first_hardening.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql
covers: [W25, W26]
gaps: [GAP-042, GAP-046, GAP-047, GAP-048, GAP-059, NEW-worker-49, NEW-worker-51, NEW-worker-52, NEW-worker-57, NEW-worker-60, NEW-worker-61]
status: current
last_verified: 444becf
---

# Availability and leave

Two different things tell the office you won't be working. **Unavailability** is a preference: days or
times you can't work. It needs no approval, and rostering leaves you out of its suggestions for those
times, but you can still accept a shift that clashes. **Leave** is time off that a manager approves. Paid
leave comes out of your balance, and once leave is approved you can't accept a shift on those days.

You can add unavailability and ask for leave in the worker app on your phone (**Work** → **Unavailability**
and **Work** → **Leave**) and in the web Worker Portal (the **Availability** and **Leave** tabs). The two
places don't offer the same things:

| | Worker app on your phone | Web Worker Portal |
|---|---|---|
| Unavailability | One-off date ranges, whole days only. No way to remove an entry. | Recurring (a weekday) or one-off, all day or between two times. Entries can be removed. |
| Leave types | Annual, Personal, FDV | Annual leave, Sick leave, Personal / carer's leave, Unpaid leave, Family & Domestic Violence leave |
| Reason for leave | No reason box | Optional reason |
| Leave balances | Annual, personal/carer's and family and domestic violence leave | Shown, but not reliable (see below) |
| Without signal | Saved on the phone and sent when you are back online | The tabs need a connection |

> Not available: The phone app can only add whole days, it can't add a recurring day or set times, and it
> can't remove an entry. Use the web Worker Portal's **Availability** tab for those, if you have a staff
> login. (GAP-048)

> Not available: The phone offers three leave types and the web offers five. For sick leave or unpaid leave
> from the phone, choose **Personal**, or ask your manager. (GAP-047)

## Add unavailable days

### What it's for
Tell the office which days you can't work, from the worker app on your phone. Nobody needs to approve it,
and rostering leaves you out of its suggestions for those days.

### Who can do this
- Any worker signed in to the worker app on their phone. This includes workers of a subcontractor that works under PRTCAS.

### Before you start
- The first day can be today or later. A block covers whole days, from the first day to the last.
- You don't need signal. A block saved with no signal waits on your phone and is sent when you are back online.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Unavailability** → **+ Add** |

Page: `/m/work?tab=unav` · Tab: **Unavailability** (`?tab=unav`)

### Steps
1. Tap **Work** in the bar at the bottom of the screen. `→ /m/work`
2. Tap the **Unavailability** tab. `→ /m/work?tab=unav`
3. Tap **+ Add**.
4. In **From**, choose the first day you can't work.
5. In **To**, choose the last day. For a single day, leave it on the same day as **From**.
6. If you like, type a reason in **Reason (optional)**.
7. Tap **Save**.

### What you see after
- "Unavailability added" — the block is saved and shows in the list with the tag **Saved**. The days show as a date range, or as one day followed by "all day".
- "Saved — will sync when online" — you have no signal, so the block waits on your phone with the tag **Waiting to sync**. When you are back online it is sent, and you see "Back online — {count} saved {items} sent".
- The list also shows blocks added on the web, including recurring ones, with their times. Blocks that ended before yesterday drop off the list.
- "You haven’t added any unavailability. Rostering won’t offer you shifts in blocked times." — you have no blocks yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Check the dates — To can’t be before From." | **To** is earlier than **From**, or a date is empty. | Choose the dates again, then tap **Save**. |
| `past_dates` | The first day is before yesterday. This can happen when a block waited offline for a few days, or the phone's date is wrong. | Add the block again from today. |
| `invalid_dates` | The last day is more than 366 days after the first day, or **To** is before **From**. | Split a long block into shorter ones. |
| "Couldn’t load {your unavailability}" | The list couldn't be loaded, usually because you have no signal. | Tap **Try again** when you have signal. |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. | Sign in again, then add the block again. |

### Rules behind it
- The phone always saves a one-off, whole-day block. Recurring days and times can only be added on the web. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"values (_session.tenant_id, _session.employee_id, false, _from, _to, nullif(btrim(_reason), ''))"`
- The first day can be no earlier than yesterday, and a block can be at most 366 days long. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"if _from < current_date - 1 then raise exception 'past_dates'; end if;"` ; `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"if _to > _from + 366 then raise exception 'invalid_dates'; end if;"`
- The phone and the web save to the same list, so a block added in one place shows in the other. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"-- Same table the web portal writes; rostering and offers already respect it."`
- The list shows recurring blocks, and one-off blocks that end yesterday or later. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"and (u.is_recurring or u.end_date is null or u.end_date >= current_date - 1)"`
- When workers are suggested for a shift, anyone unavailable for that time is left out. If you are offered a clashing shift anyway, the web shows a warning but lets you accept it. — *Source:* `src/lib/worker-allocation-engine.ts` · `"// 4b. Workers who are unavailable (recurring/one-off) or on approved leave for this slot — exclude."` ; `src/components/worker/WorkerShiftOffersTab.tsx` · `"A soft warning shows when the shift clashes with the worker's stated unavailability"`
- Blocks saved with no signal are sent in order when the phone is back online. One the server refuses is dropped, and you are told why. — *Source:* `src/lib/worker-queue.ts` · `"a server refusal drops that item and"` ; `src/components/mobile/MobileLayout.tsx` · `"refused.forEach(({ item, message }) => toast.error("`

### Not available
> The phone can't remove a block, add a recurring day or block part of a day. Use the web **Availability** tab, or ask your manager. When the server refuses a block, the app shows its code (`past_dates`, `invalid_dates`) instead of a sentence. (GAP-048, GAP-042)

### Related
- [Tell the office when you can't work](#tell-the-office-when-you-cant-work) (the web version)
- [Request leave on your phone](#request-leave-on-your-phone)
- [Offers, roster and swaps](offers-roster-and-swaps.md)

### Help guide
```help-guide
id: mobile-unavailability
version: 1
keywords: [unavailable, unavailability, days off, "can't work", cannot work, block days, not available, availability]
roles: [employee]
modules: []
surface: mobile
route: /m/work?tab=unav
checks:
  - file: src/components/mobile/MobileLayout.tsx
    text: 'label="Work"'
  - file: src/pages/mobile/Work.tsx
    text: '["unav", "Unavailability"]'
  - file: src/pages/mobile/work/Unavailability.tsx
    text: 'openLabel="+ Add"'
```

## Tell the office when you can't work

### What it's for
Block a day of the week, or a range of dates, when you can't work, from the web Worker Portal. You can
block the whole day or set times, and remove a block when it no longer applies.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login linked to their worker record. The portal admits the employee, company admin and platform admin roles.
- You see and change only your own blocks.

### Before you start
- You need a connection. The **Availability** tab doesn't open while you are offline.
- A block takes effect straight away. Nobody approves it.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Availability** tab. |

Page: `/worker?tab=unavailability` · Tab: **Availability** (`?tab=unavailability`)

### Steps
1. In the Worker Portal, open the **Availability** tab. `→ /worker?tab=unavailability`
2. In **Type**, choose **Recurring** for the same day every week, or **One-off** for particular dates.
3. For **Recurring**, choose the weekday in **Day**. For **One-off**, choose the first date in **From**, and the last date in **To (optional)** if the block is longer than a day.
4. To block only part of the day, untick **All day** and enter the start and end times.
5. If you like, type a reason in **Reason (optional)**.
6. Click **Add**.
7. To remove a block later, click the bin icon (**Remove**) beside it.

### What you see after
- A message confirms the unavailability is added. The block shows in the list as the weekday or dates, then the times or **All day**. A recurring block is marked **recurring**.
- Removing a block takes effect at once, with no question first, and a message confirms it is removed.
- "No unavailability set — you're available for rostering." — you have no blocks.
- The web list shows all your blocks, newest first, including one-off blocks that have already ended.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{field} is required" | A box the block needs is empty: the first date of a one-off block, or a time when **All day** is unticked. | Fill in the box named in the message, then click **Add**. |
| "Please fix the {count} highlighted fields" | More than one box needs fixing, for example the first date and both times. | Fix each box marked in red, then click **Add**. |
| "To time must be after from time" | The end time is the same as or earlier than the start time. A block can't run past midnight. | Enter a later end time, or add two blocks. |
| "{field} must be on or after {other}" | The last date is before the first date. | Choose a later last date. |
| "You're offline. This will be available again once you're back online" | You have no connection, so the tab can't open. | Reconnect, then open the tab again. |
| "You're offline — reconnect and try again." | The connection dropped as you clicked **Add** or **Remove**. | Reconnect and try again. |

### Rules behind it
- A recurring block is saved for a weekday, and a one-off block for a date range. A one-off block with no last date covers one day. — *Source:* `src/components/worker/WorkerUnavailabilityTab.tsx` · `"day_of_week: kind === "recurring" ? Number(dayOfWeek) : null,"` ; `src/components/worker/WorkerUnavailabilityTab.tsx` · `"end_date: kind === "oneoff" ? (endDate || startDate) : null,"`
- With **All day** ticked, no times are saved. — *Source:* `src/components/worker/WorkerUnavailabilityTab.tsx` · `"start_time: allDay ? null : (startTime || null),"`
- Workers add and remove their own blocks. A block is a scheduling preference, not a record that has to be kept. — *Source:* `supabase/migrations/20260723120000_module3a_worker_unavailability.sql` · `"Worker-managed (own CRUD incl. delete"`
- When workers are suggested for a shift, anyone unavailable for that time is left out. A clashing offer only shows you a warning; it doesn't stop you accepting. — *Source:* `src/lib/worker-allocation-engine.ts` · `"// 4b. Workers who are unavailable (recurring/one-off) or on approved leave for this slot — exclude."` ; `src/components/worker/WorkerShiftOffersTab.tsx` · `"A soft warning shows when the shift clashes with the worker's stated unavailability"`
- The tab is replaced by an offline notice when you have no connection. — *Source:* `src/pages/WorkerPortal.tsx` · `"<RequiresOnline label="Unavailability">"`

### Not available
> If the help panel's Take me there link doesn't switch tabs, click the **Availability** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Add unavailable days](#add-unavailable-days) (on your phone)
- [Request leave (web)](#request-leave-web)
- [Signing in to the web Worker Portal](web-login.md)

### Help guide
```help-guide
id: worker-add-unavailability-web
version: 1
keywords: [unavailable, unavailability, availability, "can't work", cannot work, block days, recurring, days off, not available]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=unavailability
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<CalendarOff className="h-3.5 w-3.5" /> Availability'
  - file: src/components/worker/WorkerUnavailabilityTab.tsx
    text: 'aria-label="Remove"'
```

## Check your leave balances

### What it's for
See how much annual, personal/carer's and family and domestic violence leave you have, in the worker app
on your phone. The balances are an estimate worked out from your start date, your employment type and
your approved leave.

### Who can do this
- Any worker signed in to the worker app on their phone, except workers of a subcontractor that works under PRTCAS (see the error table).

### Before you start
- You need a connection to load the balances.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Leave** |

Page: `/m/work?tab=leave` · Tab: **Leave** (`?tab=leave`)

### Steps
1. Tap **Work** in the bar at the bottom of the screen. `→ /m/work`
2. Tap the **Leave** tab. `→ /m/work?tab=leave`
3. Read the balances at the top, under "Balances as at" and the date.

### What you see after
- "Balances as at {date}" — the date the balances are worked out for, in your organisation's time zone.
- **Annual leave** and **Personal / carer’s leave** in hours, and **Paid family & domestic violence leave** in days.
- Under the balances, **Leave requests** lists your requests and whether each is waiting, approved or declined.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {your leave}" | Your leave couldn't be loaded, usually because you have no signal. | Tap **Try again** when you have signal. |
| `not_available_in_subcontractor_space` | Shown in a pop-up with "Couldn't load some data on this page". You work for a subcontractor that works under PRTCAS, and leave isn't kept in this app for its workers (GAP-059). | Ask your employer about your leave. |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. | Sign in again. |

### Rules behind it
- Only approved leave comes off a balance. A request that is still waiting doesn't. — *Source:* `src/pages/mobile/work/Leave.tsx` · `"const approved = leaves.filter((l) => l.status === "approved");"`
- For a full-time worker, annual leave builds up at 152 hours a year and personal/carer's leave at 76 hours a year, from the start date. Casual workers build up neither. These figures are quoted from the code and are waiting for a domain reviewer to confirm them (owner decision D8). — *Source:* `src/lib/leave-engine.ts` · `"annual: 4 * STANDARD_WEEK_HOURS,"` ; `src/lib/leave-engine.ts` · `"personal: 10 * STANDARD_DAY_HOURS,"` ; `src/lib/leave-engine.ts` · `"case "casual": return 0;"`
- Part-time workers are counted at half of full time until contracted hours are recorded, so their balances are approximate. — *Source:* `src/lib/leave-engine.ts` · `"return 0.5; // FLAG: proxy until contracted ordinary hours are tracked"`
- If your record has no employment type, you are counted as full time. If it has no start date, no annual or personal/carer's leave builds up, so those balances show 0.0 h, or less once leave is approved. Ask your manager to check your record. — *Source:* `src/lib/leave-engine.ts` · `"switch ((employmentType ?? "full_time").toLowerCase()) {"` ; `src/lib/leave-engine.ts` · `"if (!hire || !asOf || asOf < hire) return 0;"`
- Sick leave and personal leave both come out of the personal/carer's balance. — *Source:* `src/lib/leave-engine.ts` · `"case "personal": return "personal";"`
- Family and domestic violence leave is 10 days for every 12 months, for every worker, counted from the anniversary of your start date (or from 1 January if there is no start date). It doesn't build up or carry over. This is quoted from the code for a domain reviewer to confirm (owner decision D8). — *Source:* `src/lib/leave-engine.ts` · `"export const FDV_DAYS_PER_YEAR = 10;"` ; `src/lib/leave-engine.ts` · `"windowStart = new Date(asOf.getFullYear(), 0, 1);"`
- Workers of a subcontractor working under PRTCAS are refused before any leave is read. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_request_profile_change', 'worker_mobile_get_leave', 'worker_mobile_get_leave_basis', 'worker_mobile_get_expenses',"`

### Not available
> The **Leave balances** card on the web **Leave** tab is not reliable: it is worked out without your start date and employment type. Check your balances in the phone app, or ask your manager. (GAP-046)
>
> A subcontractor's worker sees "Couldn’t load {your leave}" with "Check your connection and try again." even when they have signal, because the screen doesn't say leave isn't open to them. (NEW-worker-52)

### Related
- [Request leave on your phone](#request-leave-on-your-phone)
- [Request leave (web)](#request-leave-web)
- [Workers of a subcontractor space](subcontractor-space-workers.md)

## Request leave on your phone

### What it's for
Ask your manager for annual, personal or family and domestic violence leave from the worker app on your
phone.

### Who can do this
- Any worker signed in to the worker app on their phone, except workers of a subcontractor that works under PRTCAS.
- A manager or admin in your organisation approves or declines the request.

### Before you start
- Annual leave can start today or later. Personal and FDV leave can also be recorded for days up to 30 days back.
- The dates can't overlap leave you have already asked for, unless that request was declined.
- You don't need signal. A request saved with no signal waits on your phone and is sent when you are back online.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Leave** → **+ Request** |

Page: `/m/work?tab=leave` · Tab: **Leave** (`?tab=leave`)

### Steps
1. Tap **Work** in the bar at the bottom of the screen. `→ /m/work`
2. Tap the **Leave** tab. `→ /m/work?tab=leave`
3. Tap **+ Request**.
4. Under **Type**, tap **Annual**, **Personal** or **FDV**.
5. Tap the date under **From**, then tap the first day of leave on the calendar.
6. Tap the last day of leave. The form starts with next Monday to Friday until you change it.
7. Tap **Submit request**.

### What you see after
- "Leave request sent to your manager" — the request shows under **Leave requests** with the dates, "awaiting approval" and a **Pending** tag. The managers and admins in your organisation get a notification.
- "Saved — will sync when online" — you have no signal. The request waits on your phone with the tag **Waiting to sync**, and is sent when you are back online.
- When the request is decided, its tag changes to **Approved** or **Declined**. Approved paid leave comes off your balance.
- There is no button to withdraw or change a request once it is sent. To change one, ask your manager.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Choose the type of leave." | No type is chosen. | Tap **Annual**, **Personal** or **FDV**, then tap **Submit request**. |
| `overlapping_leave` | You already have a waiting or approved request that covers some of these days. | Check **Leave requests**. To change an approved or waiting request, ask your manager. |
| `invalid_dates` | The last day is before the first day. | Choose the dates again. |
| "Couldn’t load {your leave}" | The **Leave** tab couldn't load, so **+ Request** isn't shown. Usually you have no signal. For a worker of a subcontractor that works under PRTCAS, it is because leave isn't kept in this app for them, and a pop-up shows `not_available_in_subcontractor_space` (GAP-059). | Tap **Try again** when you have signal. A subcontractor's worker asks their employer about leave. |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. | Sign in again, then send the request again. |

### Rules behind it
- The server refuses a request whose dates overlap a waiting or approved request. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"raise exception 'overlapping_leave';"`
- Sending a request notifies the managers and admins in your organisation. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"perform public._notify_tenant_managers(_session.tenant_id, 'Leave request',"`
- A family and domestic violence leave request is recorded in the audit log as confidential, without its type. The managers who decide it still see its leave type on their leave list. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"jsonb_build_object('type', case when _type = 'fdv' then 'confidential' else _type end,"` ; `src/pages/TimeOff.tsx` · `"<TableCell><Badge variant="outline">{l.type}</Badge></TableCell>"`
- Personal and FDV leave can start up to 30 days back. Annual leave can't start before today. — *Source:* `src/pages/mobile/work/Leave.tsx` · `"const earliest = type === "Personal" || type === "FDV" ? addDays(today, -30) : today;"`
- You can't approve your own leave: only a manager or admin can set a request to approved. Managers are offered approve and reject only while a request is waiting. — *Source:* `supabase/migrations/20260723140000_module3b_leave_rpcs.sql` · `"WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR status <> 'approved');"` ; `src/pages/TimeOff.tsx` · `"{l.status === "pending" && ("`
- Once leave is approved, you can't accept a shift offer on those days. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"raise exception 'you are on approved leave for this date';"`
- Requests saved with no signal are sent in order when the phone is back online. One the server refuses is dropped, and you are told why. — *Source:* `src/lib/worker-queue.ts` · `"a server refusal drops that item and"`

### Not available
> The phone offers Annual, Personal and FDV only, and has no box for a reason. For sick or unpaid leave, choose **Personal** or use the web Worker Portal. When the server refuses a request, the app shows its code instead of a sentence. You aren't sent any notification when a request is decided: check the tag in **Leave requests**. (GAP-047, GAP-042, NEW-worker-57)
>
> You can't withdraw or change a request once it is sent. Ask your manager instead. (NEW-worker-60)

### Related
- Guide `mobile-request-leave` (the hand-written in-app guide for this task)
- [Check your leave balances](#check-your-leave-balances)
- [Request leave (web)](#request-leave-web)

## Request leave (web)

### What it's for
Ask your manager for leave from the web Worker Portal, choosing from five leave types, including
confidential family and domestic violence leave.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login linked to their worker record.
- A manager or admin in your organisation approves or rejects the request.

### Before you start
- You need a connection. The **Leave** tab doesn't open while you are offline.
- Check **My leave** first: the web doesn't stop you asking for days you have already requested.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Leave** tab. |

Page: `/worker?tab=leave` · Tab: **Leave** (`?tab=leave`)

### Steps
1. In the Worker Portal, open the **Leave** tab. `→ /worker?tab=leave`
2. Under **Request leave**, choose the leave type in **Type**.
3. Choose the first day in **From**.
4. For more than one day, choose the last day in **To**.
5. If you like, type a reason in **Reason (optional)**. For family and domestic violence leave, a reason isn't needed.
6. Click **Request**.

### What you see after
- A message confirms the leave is requested, with "Pending approval." under it.
- The request shows under **My leave** with the type, the dates and the **Pending** badge. When it is decided, the badge changes to **Approved** or **Rejected**.
- "FDV leave is a confidential NES entitlement — a reason is optional and not required." — shown under the form when **Family & Domestic Violence leave** is chosen.
- There is no button to withdraw or change a request once it is sent. To change one, ask your manager.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{field} is required" | **From** is empty. | Choose the first day, then click **Request**. |
| "{field} must be on or after {other}" | **To** is before **From**. | Choose a later last day. |
| "You're offline. This will be available again once you're back online" | You have no connection, so the tab can't open. | Reconnect, then open the tab again. |
| "You're offline — reconnect and try again." | The connection dropped as you clicked **Request**. | Reconnect, then click **Request** again. |
| "Your session has expired — sign in again." | Your web sign-in has ended. | Sign in again, then send the request. |

### Rules behind it
- The web offers annual, sick, personal/carer's, unpaid and family and domestic violence leave. — *Source:* `src/components/worker/WorkerLeaveTab.tsx` · `"unpaid: "Unpaid leave", fdv: "Family & Domestic Violence leave","`
- With **To** left empty, the request is for one day. — *Source:* `src/components/worker/WorkerLeaveTab.tsx` · `"_end: end || start"`
- The request is saved for your own worker record, as waiting. A family and domestic violence leave request is recorded in the audit log as confidential; the managers who decide it still see its leave type on their leave list. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"if v_emp is null or v_tenant is null then raise exception 'not_a_worker'; end if;"` ; `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"jsonb_build_object('type', case when _type = 'fdv' then 'confidential' else _type end, 'start', _start, 'end', _end));"` ; `src/pages/TimeOff.tsx` · `"<TableCell><Badge variant="outline">{l.type}</Badge></TableCell>"`
- You can't approve your own leave: only a manager or admin can set a request to approved. Managers are offered approve and reject only while a request is waiting. — *Source:* `supabase/migrations/20260723140000_module3b_leave_rpcs.sql` · `"WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR status <> 'approved');"` ; `src/pages/TimeOff.tsx` · `"{l.status === "pending" && ("`
- Once leave is approved, you can't accept a shift offer on those days. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"raise exception 'you are on approved leave for this date';"`
- The tab is replaced by an offline notice when you have no connection. — *Source:* `src/pages/WorkerPortal.tsx` · `"<RequiresOnline label="Leave">"`

### Not available
> A request sent from the web doesn't notify your managers, and it isn't checked against leave you have already asked for. Tell your manager you have sent it, or send it from the phone app, which does both. (NEW-worker-49)
>
> You aren't sent any notification when a request is decided: check the badge under **My leave**. You can't withdraw or change a request once it is sent. (NEW-worker-57, NEW-worker-60)
>
> The form doesn't stop you choosing a day in the past, so check **From** and **To** before you click **Request**. (NEW-worker-61)
>
> Don't rely on the **Leave balances** card on this tab: it is worked out without your start date and employment type. The phone app's balances use both. (GAP-046)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Leave** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Request leave on your phone](#request-leave-on-your-phone)
- [Check your leave balances](#check-your-leave-balances)
- [Tell the office when you can't work](#tell-the-office-when-you-cant-work)

### Help guide
```help-guide
id: worker-request-leave-web
version: 1
keywords: [leave, request leave, annual leave, sick leave, sick, personal leave, "carer's leave", unpaid leave, fdv, family and domestic violence leave, holiday, time off, day off]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=leave
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<Plane className="h-3.5 w-3.5" /> Leave'
  - file: src/components/worker/WorkerLeaveTab.tsx
    text: '<Send className="h-4 w-4 mr-1" />} Request'
```
