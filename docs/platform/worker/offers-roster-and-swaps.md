---
title: Offers, roster and swaps
personas: [worker]
roles: []
modules: []
routes:
  - /m/work
  - /m/work?tab=offers
  - /m/work?tab=board
  - /m/work?tab=roster
  - /worker
  - /worker?tab=offers
sources:
  - src/components/mobile/MobileLayout.tsx
  - src/pages/mobile/Work.tsx
  - src/pages/mobile/work/Offers.tsx
  - src/pages/mobile/work/Board.tsx
  - src/pages/mobile/work/Roster.tsx
  - src/components/mobile/ShiftSwapForm.tsx
  - src/components/mobile/ShiftSwapAnswer.tsx
  - src/lib/shift-swap.ts
  - src/hooks/use-worker-work.ts
  - src/components/mobile/ds.tsx
  - src/lib/worker-mobile.ts
  - src/lib/worker-queue.ts
  - src/lib/worker-work.ts
  - src/hooks/use-passive-position.ts
  - src/components/worker/WorkerShiftOffersTab.tsx
  - src/pages/WorkerPortal.tsx
  - src/components/worker/RequiresOnline.tsx
  - src/test/worker-gaps-round4.test.ts
  - supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql
  - supabase/migrations/20261028100000_worker_shift_guards.sql
  - supabase/migrations/20260926140000_worker_mobile_app.sql
  - supabase/migrations/20260927190000_worker_mobile_design_b.sql
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260724040000_module7a_shift_offers.sql
  - supabase/migrations/20260909090000_phaseG1_cancellation_two_rule_sets.sql
  - supabase/migrations/20261002040200_shift_swap_requests.sql
  - supabase/migrations/20261002040400_shift_swap_colleague_accept.sql
  - supabase/migrations/20261002040500_swap_ask_sms_auditor_worker_documents.sql
covers: [W20, W21, W22]
gaps: [GAP-042, NEW-worker-15, NEW-worker-32, NEW-worker-40, NEW-worker-41, NEW-worker-42, NEW-worker-43, NEW-worker-51, NEW-worker-73]
status: current
last_verified: 444becf
---

# Offers, roster and swaps

When your organisation's office has a shift that needs a worker, it can offer it to you. You accept or
decline the offer on the **Offers** tab, in the worker app on your phone or in the web Worker Portal, and
the first worker to accept gets the shift. The phone app also shows your shifts on a **Board** from offer
to pay, your **Roster** for this week and next (including cancelled shifts and whether you are paid for
them), and lets you ask a colleague to swap a shift. The Board, the Roster and swaps are only in the phone
app: the web Worker Portal has the **Offers** tab but no swaps. A swap never moves a shift until your
manager approves it, and telling the office you can't work a day does not stop you accepting an offer for
it.

## Accept or decline a shift offer

### What it's for
Take or turn down a shift the office has offered you, from the worker app on your phone. The first worker
to accept gets the shift, and the manager who offered it is told your answer.

### Who can do this
- Workers signed in to the worker app on their phone with their app PIN.
- Only the worker an offer was sent to can answer it. The server refuses anyone else.

### Before you start
- The office has sent you the offer. The **Offers** tab lists only offers that are still open and haven't expired.
- You can answer with no signal: your answer waits on the phone and is sent when you are back online.
- Someone else can accept while your answer waits, so an answer sent later can arrive too late.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Offers** tab |

Page: `/m/work?tab=offers` · Tab: **Offers** (`?tab=offers`)

### Steps
1. Tap **Work** in the bottom bar. `→ /m/work`
2. Tap the **Offers** tab. `→ /m/work?tab=offers`
3. Read the offer card: the day and time, the client, the service, the funding, your hourly rate and how far away it is.
4. Tap **Accept** to take the shift, or **Decline** to turn it down.

### What you see after
- "Shift added to your Today list" — the card shows "Accepted — added to Today". The shift is now yours and is on **Today** on the day. The manager who offered it is notified.
- After **Decline**, the card shows "Declined". The manager who offered it is notified.
- With no signal you see "Saved — will sync when online", and the card shows "Will send when back online". When the phone is back online the answer is sent and you see "Back online — {n} saved {items} sent".
- If the shift was filled or changed while your answer waited, a red message names the client and gives one of the reasons in the table below. That answer is dropped.
- With nothing to answer you see "No shift offers right now. New offers from your coordinator appear here."
- The hourly rate shows only when your award level and pay rate are verified for that day. The distance shows only if you have already allowed the app to use your location; otherwise you see the client's suburb.
- An offer for a visit a client asked for in their own app carries the note "Requested by the client — matched on availability".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "this shift has already been filled" | Another worker accepted first, or the shift was cancelled, completed or locked. | Nothing to do. Look for other offers. |
| "you are on approved leave for this date" | You have approved leave that covers the day of the shift. | If you want to work it, talk to your manager about your leave first. |
| "you already have a shift booked at that time" | You are already rostered on a shift that overlaps this one. Overnight shifts count. | Decline the offer, or talk to your manager. |
| "a required compliance document is missing or expired — contact your coordinator" | A screening or compliance document you need on the shift's date is missing, not accepted or expired. | Contact your coordinator. |
| "this offer has expired" | The time to answer the offer ran out. | Ask the office whether the shift is still free. |
| "this offer is no longer open ({status})." | The offer was already answered or withdrawn. {status} says which. | Nothing to do. The offer leaves the list when it refreshes. |
| "Your session has ended — sign in again." | Your app session expired or was ended. | Sign in to the app again. |
| "Couldn't load {shift offers}" | The offers couldn't be loaded, usually because there is no signal. | Check your signal, then tap **Try again**. |

### Rules behind it
- Only the worker an offer was sent to can answer it, and only while it is open and before it expires. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"raise exception 'this offer is not addressed to you'"`
- Before accepting, the server checks in this order: the shift is still free (not filled, cancelled, completed or locked), you are not on approved leave that day, you have no overlapping shift (overnight shifts and group activities follow the double-booking rule), and no required compliance document is missing. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"The double-booking guard's own rule (overnight spans, group activities), so this refusal comes first."`
- The first accept wins: the shift is assigned to you as scheduled, and every other open offer for it is withdrawn. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"set employee_id=v_emp, status='scheduled'"`
- The manager who offered the shift is notified when you accept or decline. If you decline and no other offer for the shift is open, they are told the shift is still unfilled and an alert is raised. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"'Shift still unfilled — all offers declined'"`
- Your stated unavailability is not checked when you accept. — *Source:* `src/components/worker/WorkerShiftOffersTab.tsx` · `"A soft warning shows when the shift clashes with the worker's stated unavailability"`
- An offer for a shift that is filled, moved to another day or time, cancelled or completed is withdrawn automatically. — *Source:* `supabase/migrations/20261028100000_worker_shift_guards.sql` · `"Pending shift offers are withdrawn (status 'expired') when the shift is filled, moved to another"`
- An offer sent from the schedule lapses after 72 hours, or at the time the office sets, and no later than the shift's start (or 2 hours after it was sent, if the shift starts sooner than that). — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"coalesce(p_expires_at, now() + interval '72 hours')"`
- A visit a client asked for is offered to one free worker at a time. That offer lapses after 24 hours, or at the visit's start if that is sooner, and a declined or lapsed offer goes to the next best match. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"least(now() + interval '24 hours', v_start)"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"A declined (or lapsed) offer on a request-created shift moves straight to the next best match."`
- Answers given with no signal are sent in order when the phone is back online. A refused answer is dropped and you are told. — *Source:* `src/lib/worker-queue.ts` · `"Stops at the first network failure; a server refusal drops that item and"`
- The rate on the card is your award rate for that day, and it is left off when your level or the rate isn't verified. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"Hourly rate the worker is paid on a given day, or null when the level / rate isn't verified."`
- The app never asks for your location to show the distance. — *Source:* `src/hooks/use-passive-position.ts` · `"only if they've already allowed location (never prompts)"`

### Not available
> The reason an offer can't be accepted is shown as the server words it, starting with a small letter, for example "this shift has already been filled". The table above says what each one means. (GAP-042)

### Related
- [Accept or decline a shift offer (web)](#accept-or-decline-a-shift-offer-web)
- [Follow your shifts on the Board](#follow-your-shifts-on-the-board)
- [Getting started with the worker app](getting-started.md)

### Help guide
```help-guide
id: mobile-accept-offer
version: 1
keywords: [offer, shift offer, accept, accept shift, decline, open shift, new shift, pick up shift]
roles: [employee]
modules: []
surface: mobile
route: /m/work?tab=offers
checks:
  - file: src/pages/mobile/work/Offers.tsx
    text: 'fn: "worker_mobile_respond_offer"'
```

## Accept or decline a shift offer (web)

### What it's for
Take or turn down a shift the office has offered you, in the web Worker Portal. The first worker to accept
gets the shift, and a clash with the days you said you can't work is only a warning.

### Who can do this
- Workers whose staff login is linked to their worker record. The Worker Portal opens for logins with the employee role (and for company admins and platform admins), and needs the Client Management module.
- Only the worker an offer was sent to can answer it.

### Before you start
- Your staff login is linked to your worker record. If it isn't, see [Signing in to the web Worker Portal](web-login.md).
- You are online. The **Offers** tab doesn't open without a connection.
- The list can still show an offer after its expiry time, but it can't be accepted then.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Sign in on the web. The Worker Portal opens. Click the **Offers** tab. |

Page: `/worker?tab=offers` · Tab: **Offers** (`?tab=offers`)

### Steps
1. Open the Worker Portal. `→ /worker`
2. Click the **Offers** tab. `→ /worker?tab=offers`
3. Find the offer under **Shift offers**: the client, the day and time, any note from the office, and when the offer expires.
4. If a warning says the shift clashes with your stated unavailability, decide whether you can still work it.
5. Click **Accept** to take the shift, or **Decline** to turn it down.

### What you see after
- "Shift accepted — it's now on your roster." — the offer leaves the list and the shift is assigned to you. The manager who offered it is notified.
- "Offer declined." — the offer leaves the list. The manager who offered it is notified.
- "This clashes with your stated unavailability — you can still accept if you're able to work it." — shown under an offer on a day or time you told the office you can't work. It doesn't stop you accepting.
- "No shift offers right now." — nothing is waiting for you. The same text shows if the list couldn't be loaded, so refresh the page if you expected an offer.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "this shift has already been filled" | Another worker accepted first, or the shift was cancelled, completed or locked. | Nothing to do. Look for other offers. |
| "you are on approved leave for this date" | You have approved leave that covers the day of the shift. | If you want to work it, talk to your manager about your leave first. |
| "you already have a shift booked at that time" | You are already rostered on a shift that overlaps this one. Overnight shifts count. | Decline the offer, or talk to your manager. |
| "a required compliance document is missing or expired — contact your coordinator" | A screening or compliance document you need on the shift's date is missing, not accepted or expired. | Contact your coordinator. |
| "this offer has expired" | The offer's expiry time has passed, even though it was still listed. | Ask the office whether the shift is still free. |
| "this offer is no longer open ({status})." | The offer was already answered or withdrawn. {status} says which. | Refresh the page. |
| "{Shift offers} needs a connection" | You are offline, so the **Offers** tab can't open. | Reconnect, then open the tab again. |

### Rules behind it
- The web and the phone app answer offers through the same server rules: first accept wins, and approved leave, an overlapping shift or a missing compliance document stop an accept. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"Both now run the same rules."`
- The unavailability warning is worked out in your browser from your saved unavailability. The server doesn't check it. — *Source:* `src/components/worker/WorkerShiftOffersTab.tsx` · `"A soft warning shows when the shift clashes with the worker's stated unavailability"`
- You can read only the offers sent to you. — *Source:* `supabase/migrations/20260724040000_module7a_shift_offers.sql` · `"offered_to_employee_id = public.my_employee_id()"`
- The web list shows every open offer sent to you, newest first, without checking the expiry time. The phone app hides offers whose time has passed. — *Source:* `src/components/worker/WorkerShiftOffersTab.tsx` · `".eq("status", "pending").order("offered_at", { ascending: false })"` ; `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"and o.status = 'pending' and (o.expires_at is null or o.expires_at > now())"`
- The Worker Portal opens for logins with the employee, company admin or platform admin role, and needs the Client Management module. — *Source:* `src/App.tsx` · `"requiredRoles={["employee", "company_admin", "platform_admin"]} moduleId="client-management""`

### Not available
> The reason an offer can't be accepted is shown as the server words it, starting with a small letter, for example "you already have a shift booked at that time". The table above says what each one means. (GAP-042)
>
> The **Offers** tab also lists offers whose expiry time has passed, and accepting one fails with "this offer has expired". If the list can't be loaded, it shows "No shift offers right now." instead of an error. (NEW-worker-42, NEW-worker-43)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Offers** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Accept or decline a shift offer](#accept-or-decline-a-shift-offer) (phone app)
- [Signing in to the web Worker Portal](web-login.md)

### Help guide
```help-guide
id: worker-accept-offer-web
version: 1
keywords: [offer, shift offer, accept shift, open shift, decline, pick up shift, first to accept]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=offers
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<TabsTrigger value="offers"'
  - file: src/components/worker/WorkerShiftOffersTab.tsx
    text: 'The first person to accept gets the shift.'
```

## Follow your shifts on the Board

### What it's for
See all your shifts in one place, from offer to pay, in five columns on the phone app's Board. The Board
only shows where things are up to: you answer offers on the **Offers** tab.

### Who can do this
- Workers signed in to the worker app on their phone with their app PIN.

### Before you start
Nothing is needed. Cards move between columns by themselves as your shifts and pay progress.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Board** tab |

Page: `/m/work?tab=board` · Tab: **Board** (`?tab=board`)

### Steps
1. Tap **Work** in the bottom bar. `→ /m/work`
2. Tap the **Board** tab. `→ /m/work?tab=board`
3. Swipe the columns under **My shifts** sideways to see them all.

### What you see after
- **Offered** — offers waiting for your answer, tagged **New**.
- **Accepted** — your rostered shifts from today on that you haven't checked in to yet, tagged **Rostered**. An offer you accepted with no signal shows here tagged **Will sync** until it is sent.
- **In progress** — a shift you are checked in to, with "Checked in — on shift now", tagged **Live**.
- **Submitted** — shifts you have checked out of that are not yet in an approved pay run, with the shift reference and hours.
- **Paid** — your last four approved pay runs, each shown as "Pay run {date}" with the number of shifts and the net pay.
- A column with no cards says "Nothing here".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {the board}" | The Board couldn't be loaded, usually because there is no signal. | Check your signal, then tap **Try again**. |
| "Your session has ended — sign in again." | Your app session expired or was ended, so the app signed you out. | Sign in to the app again. |

### Rules behind it
- The Board covers shifts from six weeks ago to four weeks ahead. Cancelled shifts are left off. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"and s.shift_date between v_today - 42 and v_today + 28"`
- **Accepted** holds every shift rostered to you from today on that you haven't checked in to, not only shifts you took from an offer. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"from shifts where check_in is null and shift_date >= v_today"`
- A checked-out shift stays in **Submitted** until its date falls inside an approved pay run. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"and not exists (select 1 from paid_runs p where s.shift_date between p.period_start and p.period_end)"`
- **Paid** lists only the four most recent approved pay runs. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"from (select * from paid_runs order by period_end desc limit 4) p"`
- Offers you accepted with no signal are shown from the phone's waiting list until they are sent. — *Source:* `src/pages/mobile/work/Board.tsx` · `"waiting.filter((q) => q.args._accept)"`

### Related
- [Accept or decline a shift offer](#accept-or-decline-a-shift-offer)
- [See next week's roster and cancellation pay](#see-next-weeks-roster-and-cancellation-pay)

## See next week's roster and cancellation pay

### What it's for
See your shifts for this week or next, day by day, including shifts that were cancelled and whether you are
paid for them. Each week runs from Monday to Sunday.

### Who can do this
- Workers signed in to the worker app on their phone with their app PIN.

### Before you start
- The Roster shows this week and next week only.
- A cancelled shift stays on the Roster, struck through, with who cancelled it and whether you are paid.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Roster** tab |

Page: `/m/work?tab=roster` · Tab: **Roster** (`?tab=roster`)

### Steps
1. Tap **Work** in the bottom bar. `→ /m/work`
2. Tap the **Roster** tab. `→ /m/work?tab=roster`
3. Read each day of this week. A day with no shifts says **Nothing scheduled**.
4. Tap **Next week →** to see next week.
5. Tap **← This week** to go back.

### What you see after
- Each shift shows the client, the service, the funding and the time. Today's date is marked "· Today".
- A cancelled shift is struck through, with "Cancelled by {who}": {who} is "the provider", "you" or "client".
- "· paid" means you are paid for the cancelled shift, and "(under 48 h)" is added when it was cancelled less than 48 hours before it started. "· not paid" means you are not paid for it.
- When a shift was cancelled without a cancellation record, the line has no paid or not paid part, and it says "client" whoever cancelled it. Ask your manager if you are unsure.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {your roster}" | Your roster couldn't be loaded, usually because there is no signal. | Check your signal, then tap **Try again**. |
| "Your session has ended — sign in again." | Your app session expired or was ended, so the app signed you out. | Sign in to the app again. |

### Rules behind it
- The week starts on Monday, and the Roster offers only this week and the next. — *Source:* `src/lib/worker-work.ts` · `"startOfWeek(d, { weekStartsOn: 1 })"` ; `src/pages/mobile/work/Roster.tsx` · `"next ? 7 : 0"`
- Whether you are paid comes from the shift's cancellation record, which the office's cancellation sets from your organisation's worker-pay notice window. — *Source:* `supabase/migrations/20260927190000_worker_mobile_design_b.sql` · `"case when s.status = 'cancelled' then sc.worker_pay_outcome = 'payable' end"`
- The worker-pay notice window is 48 hours unless your organisation has changed it. — *Source:* `supabase/migrations/20260909090000_phaseG1_cancellation_two_rule_sets.sql` · `"CANC-01 defaults to 48h and is tenant-tunable"`
- The "(under 48 h)" note always compares the notice with 48 hours, even if your organisation uses a different window. — *Source:* `src/pages/mobile/work/Roster.tsx` · `"i.cancel_notice_hours < 48"`
- A cancellation with no record, or with a cancelling party other than the provider or you, is shown as cancelled by the client. — *Source:* `src/pages/mobile/work/Roster.tsx` · `"i.cancelled_by === "worker" ? "you" : "client""`

### Not available
> "(under 48 h)" always compares with 48 hours, even when your organisation's notice window is different. A shift cancelled without a cancellation record shows as cancelled by the client, with no paid or not paid part, whoever cancelled it. (NEW-worker-32)

### Related
- [Ask a colleague to swap a shift](#ask-a-colleague-to-swap-a-shift)
- [Follow your shifts on the Board](#follow-your-shifts-on-the-board)

### Help guide
```help-guide
id: mobile-roster-next-week
version: 1
keywords: [roster, next week, this week, my shifts, cancelled shift, cancellation pay, paid, schedule, cancel, client cancelled, client cancels, paid for cancelled shift]
roles: [employee]
modules: []
surface: mobile
route: /m/work?tab=roster
```

## Ask a colleague to swap a shift

### What it's for
Ask a colleague to take one of your upcoming shifts, and if you like, take one of theirs in return. Your
colleague accepts first, then your manager decides, and you keep the shift until it is approved.

### Who can do this
- Workers signed in to the worker app on their phone with their app PIN. Swaps are not in the web Worker Portal.
- You can ask only about your own shifts.

### Before you start
- **Swap** shows only on shifts on a day after today that aren't cancelled.
- The shift must not have started, been checked in to or been locked, or the request is refused.
- Only colleagues who are free and cleared for the shift are listed. You aren't told why anyone else is missing.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Roster** tab → **Swap** next to the shift |

Page: `/m/work?tab=roster` · Tab: **Roster** (`?tab=roster`)

### Steps
1. Tap **Work** in the bottom bar. `→ /m/work`
2. Tap the **Roster** tab. `→ /m/work?tab=roster`
3. If the shift is next week, tap **Next week →**.
4. Tap **Swap** next to the shift.
5. Under **Who could take it?**, choose a colleague.
6. To take one of their shifts in return, choose it under **Take one of their shifts in return? (optional)**. Otherwise leave **No — just hand this shift over**.
7. If you want, type a note in **Note for your colleague and manager (optional)**.
8. Tap **Send request**.

### What you see after
- "Swap request sent — your colleague accepts first, then your manager decides." — the shift now shows **Swap pending**, and under **Shift swaps** the request says "You asked {colleague} to take {shift}", tagged **Asked**.
- When your colleague accepts, the request says "{colleague} accepted — waiting for your manager", tagged **With manager**. Your manager then approves or declines it.
- "Approved — your roster is updated" — the shift has moved to your colleague, and their shift to you if you chose one in return. If your colleague or your manager declines, the request ends with "Roster unchanged." and any reason they gave.
- Your colleague sees the day and time only, not your client. Only your manager sees your note: your colleague's app doesn't show it.
- To change your mind before your manager decides, see [Answer or cancel a swap request](#answer-or-cancel-a-swap-request).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No colleague is free and cleared for this shift. Message your coordinator instead." | Nobody else is both free and cleared to work the shift. | Message your coordinator. |
| "This shift can't be swapped any more — it has started, changed or been locked." | Your shift has started, been checked in to, cancelled, changed or locked. The same message shows when the colleague's shift you chose in return can no longer be swapped. | Close the form with **Cancel** and check the shift. If you chose a return shift, try another one, or none. |
| "There's already a swap request waiting for one of these shifts." | Your shift, or the return shift you chose, is already in an open swap request. | Wait for that request to finish, or cancel yours under **Shift swaps**. |
| "That colleague isn't available for this shift" | The colleague became busy, went on leave or is no longer cleared since the list loaded. | Choose another colleague. |
| "{name} already has a shift at that time" | Shown with your own name when you chose a return shift: you already have a shift that overlaps it. | Choose another return shift, or none. |
| "{name} is on approved leave that day" | Shown with your own name: you are on approved leave on the day of the return shift you chose. | Choose another return shift, or none. |
| "Couldn't load {who can take this shift}" | The list of colleagues couldn't be loaded. | Check your signal, then tap **Try again**. |
| "Your session has ended — sign in again." | Your app session expired or was ended. | Sign in to the app again. |
| "Something went wrong — try again." | The request was refused for a reason the app doesn't explain. | Try again. If it keeps happening, message your coordinator. |

### Rules behind it
- A shift can be swapped only while it is yours, scheduled, confirmed or approved, not locked, not checked in to, and hasn't started. — *Source:* `supabase/migrations/20261002040200_shift_swap_requests.sql` · `"and s.status in ('scheduled', 'confirmed', 'approved')"`
- The app shows **Swap** only on shifts on a day after today. — *Source:* `src/pages/mobile/work/Roster.tsx` · `"!i.cancelled && d > nowIso"`
- The colleague list holds active workers in your organisation with no approved leave, no overlapping shift and no compliance gap on that day. It shows names only. — *Source:* `supabase/migrations/20261002040200_shift_swap_requests.sql` · `"Names only — why someone else isn't available (leave, compliance) is"`
- Return shifts are the colleague's swappable shifts in the next 28 days that you are free and cleared for. — *Source:* `supabase/migrations/20261002040200_shift_swap_requests.sql` · `"and s.shift_date between v_today and v_today + 28"`
- Each shift can be in only one open swap request at a time. — *Source:* `supabase/migrations/20261002040500_swap_ask_sms_auditor_worker_documents.sql` · `"raise exception 'swap_already_pending'"`
- Your colleague sees the request in their app's Roster list, under **Shift swaps**. If their mobile number is on file, a text message is also queued to them, with your first name and the day and time only. A colleague with a staff login also gets a saved notification, but neither the worker app nor the Worker Portal shows notifications. — *Source:* `supabase/migrations/20261002040500_swap_ask_sms_auditor_worker_documents.sql` · `"the day and time only and the requester's first name"` ; `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"insert into public.notifications (tenant_id, user_id, title, message, type, link)"`
- Managers see a request only after your colleague accepts it. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"requests they haven't answered or declined never reach managers"`
- The note can be up to 500 characters. Managers see it with the request; the notice and text to your colleague leave it out, and the phone app doesn't show it. — *Source:* `src/components/mobile/ShiftSwapForm.tsx` · `"maxLength={500}"` ; `src/components/provider/ShiftSwapRequests.tsx` · `"{r.note && "` ; `supabase/migrations/20261002040500_swap_ask_sms_auditor_worker_documents.sql` · `"requester's first name, day and time only — no client, no note."`

### Not available
> The note box is labelled **Note for your colleague and manager (optional)**, but your colleague never sees the note. Tell them anything they need to know yourself. (NEW-worker-40)
>
> When the return shift you chose can no longer be swapped, the message talks about your own shift instead. (NEW-worker-41)
>
> Managers decide swaps on the Roster builder, which needs your organisation's Rostering module. If your organisation doesn't use it, an accepted swap stays **With manager** and nobody can decide it, so ask your manager before you send one. (NEW-worker-73)
>
> Your colleague isn't told about your request in the app outside the **Shift swaps** list: the notification saved for a staff login doesn't show in the worker app or the Worker Portal. (NEW-worker-15)

### Related
- [Answer or cancel a swap request](#answer-or-cancel-a-swap-request)
- [See next week's roster and cancellation pay](#see-next-weeks-roster-and-cancellation-pay)

### Help guide
```help-guide
id: mobile-swap-shift
version: 1
keywords: [swap, shift swap, exchange shift, give away shift, swap with colleague, can't work shift]
roles: [employee]
modules: []
surface: mobile
route: /m/work?tab=roster
checks:
  - file: src/pages/mobile/work/Roster.tsx
    text: '<ShiftSwapForm shiftId={i.id}'
```

## Answer or cancel a swap request

### What it's for
Accept or decline a colleague's request for you to take one of their shifts, or withdraw a swap request you
sent. Nothing on the roster changes until your manager approves an accepted request.

### Who can do this
- Workers signed in to the worker app on their phone with their app PIN.
- Only the colleague a request names can accept or decline it. Only the worker who sent a request can cancel it, until the manager decides.

### Before you start
- A request waiting for your answer is tagged **Your answer** under **Shift swaps**.
- You can cancel your own request while it is tagged **Asked** or **With manager**.
- A request shows the day and time only, never the other worker's client.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Roster** tab → **Shift swaps**, below the week |

Page: `/m/work?tab=roster` · Tab: **Roster** (`?tab=roster`)

### Steps
1. Tap **Work** in the bottom bar. `→ /m/work`
2. Tap the **Roster** tab. `→ /m/work?tab=roster`
3. Scroll down to **Shift swaps**.
4. To take the shift, tap **Accept** under the request tagged **Your answer**.
5. To turn it down, tap **Decline**, type a reason in **Reason (optional — your colleague sees it)** if you want, then tap **Decline** again.
6. To withdraw a request you sent, tap **Cancel request** under it.

### What you see after
- "Accepted — your manager decides next. Nothing changes until then." — the request is tagged **With manager**, and your organisation's managers are asked to approve or decline it.
- "Declined — they keep the shift." — the request is tagged **Declined**. Your colleague sees your reason.
- "Swap request cancelled" — your request says "You cancelled this request", and your colleague's says "Withdrawn".
- When your manager approves, the request says "Approved — your roster is updated" and the shift is on your roster.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This request has already been answered or decided." | The request was answered, cancelled or decided before your tap reached the server. | Nothing to do. Check where the request is up to under **Shift swaps**. |
| "That swap request isn't there any more." | The request no longer exists, or it isn't yours to answer or cancel. | Nothing to do. |
| "The shift has changed since the request" | Shown when you tap **Accept**: your colleague's shift has started, changed, been locked or been checked in to since they asked. A similar message says when your own shift in return has changed. | Tell your colleague. They can send a new request. |
| "{name} already has a shift at that time" | Shown with your own name when you tap **Accept**: you now have a shift that overlaps the one you were asked to take. | Decline the request, or talk to your manager. |
| "{name} is on approved leave that day" | Shown with your own name: you are on approved leave on the day of the shift. | Decline the request. |
| "{name} can no longer take your shift in return" | The colleague who asked can't take the shift you would give in return any more. | Decline the request, or ask them to send a new one. |
| "Your session has ended — sign in again." | Your app session expired or was ended. | Sign in to the app again. |
| "Something went wrong — try again." | The answer was refused for a reason the app doesn't explain. | Try again. If it keeps happening, message your coordinator. |

### Rules behind it
- Only the named colleague can answer, and only while the request is waiting for them. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"if r.status <> 'pending_colleague' then raise exception 'swap_not_pending'"`
- Accepting re-checks both shifts, leave, overlapping shifts and compliance at that moment, then sends the request to the managers. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"Re-check now. The colleague learns only about their own side"` ; `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"'Shift swap to approve'"`
- The manager re-checks everything again when approving and moves both shifts together, or nothing. A manager who declines must give a reason. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"Lock both shifts, then re-check: nothing moves unless all of it can."` ; `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"raise exception 'reason_required'"`
- The worker who asked can cancel until the manager decides. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"if r.status not in ('pending_colleague', 'pending_manager') then raise exception 'swap_not_pending'"`
- A decline reason can be up to 300 characters. — *Source:* `src/components/mobile/ShiftSwapAnswer.tsx` · `"maxLength={300}"`
- **Shift swaps** lists open requests that involve you, plus those that changed in the last 30 days. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"x.updated_at > now() - interval '30 days'"`
- Each outcome shows on the request under **Shift swaps** for the workers it concerns, and is queued as a text message to those with a mobile number on file. A worker with a staff login also gets a saved notification, but neither the worker app nor the Worker Portal shows notifications. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"Tell one worker about an outcome: in-app notice and a queued SMS, each recorded truthfully."` ; `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"insert into public.notifications (tenant_id, user_id, title, message, type, link)"`

### Not available
> Managers decide swaps on the Roster builder, which needs your organisation's Rostering module. If your organisation doesn't use it, a request you accept stays **With manager** and nobody can decide it. (NEW-worker-73)
>
> Check **Shift swaps** for news of a swap. The notification saved for a staff login doesn't show in the worker app or the Worker Portal. (NEW-worker-15)

### Related
- [Ask a colleague to swap a shift](#ask-a-colleague-to-swap-a-shift)
- [See next week's roster and cancellation pay](#see-next-weeks-roster-and-cancellation-pay)

### Help guide
```help-guide
id: mobile-answer-swap
version: 1
keywords: [swap request, accept swap, decline swap, cancel swap, withdraw swap, shift swap]
roles: [employee]
modules: []
surface: mobile
route: /m/work?tab=roster
checks:
  - file: src/components/mobile/ShiftSwapAnswer.tsx
    text: '{answer.isPending ? "Sending…" : "Accept"}'
  - file: src/components/mobile/ShiftSwapAnswer.tsx
    text: '{answer.isPending ? "Sending…" : "Decline"}'
  - file: src/pages/mobile/work/Roster.tsx
    text: '{r.can_answer && <ShiftSwapAnswer id={r.id} />}'
```
