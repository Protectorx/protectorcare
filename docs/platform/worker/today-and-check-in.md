---
title: "Today's shifts and checking in"
personas: [worker]
roles: [employee]
modules: []
routes: [/m/today, /m/shift/:id/checkin, /m/shift/:id/on, /worker?tab=today, /worker?tab=upcoming, /worker?tab=attendance]
sources:
  - src/pages/mobile/Today.tsx
  - src/pages/mobile/CheckIn.tsx
  - src/pages/mobile/OnShift.tsx
  - src/lib/worker-mobile.ts
  - src/lib/worker-shift.ts
  - src/hooks/use-worker-mobile.ts
  - src/components/mobile/ds.tsx
  - src/components/mobile/MobileLayout.tsx
  - src/pages/WorkerPortal.tsx
  - src/components/compliance/PreShiftComplianceDialog.tsx
  - src/components/OfflineIndicator.tsx
  - src/lib/geofence-engine.ts
  - src/lib/document-compliance.ts
  - supabase/migrations/20260926140000_worker_mobile_app.sql
  - supabase/migrations/20260927100000_fix_first_hardening.sql
  - supabase/migrations/20260927170000_worker_mobile_design_a1.sql
  - supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql
  - supabase/migrations/20260909090000_phaseG1_cancellation_two_rule_sets.sql
  - supabase/migrations/20260929050000_payroll_lock_server_pay.sql
covers: [W14, W15, W16]
gaps: [GAP-038, GAP-043, GAP-045, GAP-057, NEW-worker-27, NEW-worker-28, NEW-worker-29, NEW-worker-30, NEW-worker-31, NEW-worker-32, NEW-worker-33, NEW-worker-39, NEW-worker-51]
status: current
last_verified: 444becf
---

# Today's shifts and checking in

This page covers the start of a working day: seeing today's shifts, checking in when you arrive, and
keeping track of the rostered supports while you are on shift. In the phone app you check in from the
Today screen, and the app checks your worker screening, the check-in window and the client's address
before it lets you start. In the web Worker Portal you check in from the Today tab after a Pre-Shift
Compliance Check, and you check out from the top of the page. Completing a shift (the progress note,
and checking out on the phone) is covered on [Completing a shift](completing-a-shift.md).

## See today's shifts on the phone

### What it's for
See your shifts for today in the worker app, starting with the next one. You start a shift from here.

### Who can do this
- Any worker signed in to the worker app on their phone with a PIN or fingerprint. Without a worker-app session the app sends you to its sign-in screen.
- You see only the shifts rostered to you.

### Before you start
- Sign in to the worker app on your phone.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Tab bar at the bottom → **Today**. The app opens here. |

Page: `/m/today`

### Steps
1. Tap **Today** at the bottom of the screen. `→ /m/today`
2. Read the first card: **Next shift** with how long until it starts, then the client, the service, the time and the address.
3. Scroll down to **Later today** for the rest of today's shifts.

### What you see after
- Until you check in, the first card's top line reads "Next shift · {countdown}" and its button is **Check in**. Once you have checked in it reads "On shift · checked in {time}" and the button is **Continue shift**.
- A shift you have finished shows **Submitted**, with its timesheet reference and "progress note filed".
- Offers you accepted in the last 48 hours are listed under **Later today** with a **New** tag and "accepted from offers". They are for later days, and each shows its own date.
- If you have already allowed location for the app, the first shift card's address also shows how far away you are, for example "{distance} away". Shifts under **Later today** don't show a distance. The Today screen never asks for location itself.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load your shifts" | The app couldn't reach ProtectorCare, often because there is no signal. | Tap **Try again** when you have signal. |
| "No shifts today" | Nothing is rostered to you today. | Tap **Work** to see your roster and new offers. |
| "You can’t start shifts" | A screening or compliance problem blocks you, and the **Check in** buttons are greyed out. | See [Fix "You can't start shifts"](#fix-you-cant-start-shifts). |

### Rules behind it
- "Today" is today's date in your organisation's time zone, not your phone's. — *Source:* `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;"`
- The list holds every shift rostered to you today, in start-time order, including cancelled and finished ones. — *Source:* `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"and cs.shift_date = v_today"`
- Only one shift has a **Check in** button: the earliest one that isn't finished or cancelled. If an earlier shift is still open, later shifts have no button until that shift is completed or cancelled. — *Source:* `src/pages/mobile/Today.tsx` · `"The shift that can be started now: the first one that isn't done or cancelled."`
- The distance uses your location only when you have already allowed it. — *Source:* `src/pages/mobile/Today.tsx` · `"const pos = usePassivePosition();"`

### Not available
> The worker app works on phones only. On an iPad or a computer it sends you to the web sign-in page, and you use the web Worker Portal instead. (GAP-045)

### Related
- [Fix "You can't start shifts"](#fix-you-cant-start-shifts)
- [Check in to a shift](#check-in-to-a-shift)
- [See whether a cancelled shift is paid](#see-whether-a-cancelled-shift-is-paid)
- Guide `mobile-finish-onboarding` · [Before your first shift](before-your-first-shift.md)
- [Getting started with the worker app](getting-started.md)

## Fix "You can't start shifts"

### What it's for
Find out why the worker app has stopped you starting shifts, and who can clear it. While the block is on, you can't check in to any shift.

### Who can do this
- Any worker in the phone app sees the card. Only office staff can clear it, by updating your screening record or your compliance documents.

### Before you start
There is nothing to set up. The card appears on the Today screen by itself while a block applies.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Tab bar at the bottom → **Today** |

Page: `/m/today`

### Steps
1. Tap **Today** at the bottom of the screen. `→ /m/today`
2. Read the reason on the **You can’t start shifts** card.
3. Contact your coordinator or the office and tell them the reason on the card.
4. When the office says it is fixed, tap another tab and then **Today** again to reload it.

### What you see after
- While the block is on, the card stays at the top of **Today** and every **Check in** button is greyed out.
- When the office has fixed your record, the card goes away and **Check in** works again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "NDIS screening clearance is barred, suspended, excluded or expired" | Your NDIS worker screening record is barred, suspended, excluded or expired, or its expiry date has passed. | Ask the office to record your current NDIS Worker Screening check. |
| "a required screening/compliance document is missing, invalid or expired" | A document the office marked as needed for shifts is missing, not yet valid, or past its expiry date. | Give the office the current document so they can update your record. |
| "no verified NDIS worker-screening record on file (this organisation requires one before rostering)" | Your organisation needs a screening record before you work, and none is on your file. | Give the office your NDIS Worker Screening clearance details. |
| "You can't start shifts right now: {reason}. Contact your coordinator." | You tried to check in while the block was on. The reason is one of the three above. | Contact your coordinator with the reason shown. |

### Rules behind it
- The block is worked out on the server for today's date each time the Today screen loads, and again when you check in. A clearance that lapsed after you were rostered still blocks you. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"v_gap := public.worker_compliance_gap(_session.employee_id, current_date);"` ; `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"a clearance that lapsed after rostering blocks"`
- A screening record that is barred, suspended, excluded or expired blocks you straight away, without waiting for an expiry date. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"s.state in ('interim_bar', 'suspended', 'excluded', 'expired')"`
- Only documents the office marked as blocking shifts count. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"and d.blocks_shifts = true"`
- Needing a screening record before any shift is an organisation setting. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"screening_record_required"`
- Only office staff (managers and admins) can record a screening check. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"only tenant staff may record a screening verification"`
- The **Check in** buttons on Today are greyed out while a block is shown. — *Source:* `src/pages/mobile/Today.tsx` · `"disabled={!!a?.compliance_gap}"`

### Related
- [Check in to a shift](#check-in-to-a-shift)
- Guide `mobile-upload-qualification` · [Qualifications and documents](qualifications-and-documents.md)

### Help guide
```help-guide
id: mobile-cant-start-shifts
version: 1
keywords: ["can't start shifts", blocked, screening, compliance, cannot check in, worker screening, greyed out]
roles: [employee]
modules: []
surface: mobile
route: /m/today
```

## Check in to a shift

### What it's for
Record that you have arrived at a shift, within its check-in window, using your phone's location to show you are at the client's address. Checking in starts the shift.

### Who can do this
- A worker signed in to the worker app, for a shift rostered to them that isn't cancelled or finished.
- The server refuses the check-in while a screening or compliance block is on.

### Before you start
- Check-in opens 2 hours before the shift starts and closes 2 hours after it ends.
- Allow location for the worker app. If the client's address is pinned, you must be inside its check-in area (100 m unless the office set another distance).
- You need signal. A check-in isn't saved on the phone to send later.
- The **You can’t start shifts** card must not be showing on **Today**.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Tab bar → **Today** → **Check in** on the shift |

Page: `/m/shift/:id/checkin`

### Steps
1. Tap **Today** at the bottom of the screen. `→ /m/today`
2. Tap **Check in** on the shift.
3. Allow location if your phone asks.
4. Wait until the screen says **You’ve arrived**, or **Ready to check in** if the client's address has no pin.
5. Tap the **Check in** button at the bottom of the screen. It shows the shift's start time.

### What you see after
- "Checked in" — your check-in time and location are saved, the shift is in progress, and the on-shift screen opens with **On shift** at the top.
- On **Today**, the shift now reads "On shift · checked in {time}" and its button is **Continue shift**.
- If the client's address has no pin, the screen says "This client has no service-address pin, so location isn’t checked. It’s recorded at check-in and check-out."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Outside service area" | Your phone puts you further from the pinned address than the check-in area allows. The check-in button stays greyed out. | Move closer to the service address. If the pin is in the wrong place, ask your coordinator to fix the client's address. |
| "Turn on location" | Location is blocked for the app, so the check-in button stays greyed out. | Allow location for this app in your phone's settings. |
| "Location unavailable" | Your phone can't get a location fix right now. | Move to an open spot and wait, or go **Back** and open the shift again. |
| "You're {distance} m from the client's address — check-in works within {radius} m. Your coordinator has been told." | The server measured your location outside the check-in area. The attempt is logged and the office gets a high-priority alert. | Move closer and try again. If the pin is wrong, ask your coordinator to fix it. |
| "Turn on location to check in — this client's visits are checked against their address." | The app couldn't get your location within 8 seconds when you tapped the button. | Allow location, wait for **You’ve arrived**, and try again. |
| "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends." | You are outside the check-in window for this shift. | Check in within the window. If the rostered time is wrong, ask the office to change it. |
| "You can't start shifts right now: {reason}. Contact your coordinator." | A screening or compliance block is on. | See [Fix "You can't start shifts"](#fix-you-cant-start-shifts). |
| "This shift is already closed." | The shift has been cancelled or completed. | Nothing to check in to. Open **Today** to see the shift's status. |
| "Shift not found for this worker" | The shift is no longer rostered to you. | Ask the office. |
| "Your session has ended — sign in again." | Your worker-app sign-in has expired. | Sign in again, then check in. |
| "Couldn’t load {this shift}" | The app couldn't read the shift, often because there is no signal. | Tap **Try again** when you have signal. |

### Rules behind it
- The server checks, in this order: the shift is rostered to you, it isn't cancelled or completed, your screening and compliance, the client's address, then the check-in window. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"raise exception 'shift_closed'"` ; `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"compliance_blocked:%"`
- Checking in again while you are already checked in to the shift reuses the open check-in. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"Idempotent: reuse an already-open attendance for this shift."`
- When the client's address has a pin, location is required and you must be within its radius, 100 m unless the office set another. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"coalesce(geofence_radius_meters, 100) as radius"` ; `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"raise exception 'location_required'"`
- A check-in outside the area is refused, logged, and raised to the office as a high-priority alert. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"'geofence_violation', 'high', 'Geofence Violation — Check-in Blocked',"`
- The window runs from 2 hours before the rostered start to 2 hours after the rostered end, in your organisation's time zone. It applies to every check-in, from the phone or the web. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"Check-in window: from 2 hours before the rostered start to 2 hours after the rostered end."` ; `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"at time zone public.tenant_tz(s.tenant_id)"`
- A successful check-in marks the shift as in progress. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"update public.client_shifts set status = 'in_progress', updated_at = now() where id = _shift_id;"`
- The button on the check-in screen stays greyed out until your location is inside the area. — *Source:* `src/pages/mobile/CheckIn.tsx` · `"disabled={!inside || (fenced && !here) || checkIn.isPending}"`

### Not available
> The bar at the top of the app says "Offline — changes saved to this device" when you lose signal, but a check-in is not saved for later. Without signal the check-in fails, so check in when you have signal. (GAP-043)
>
> Without signal the check-in shows a raw network error instead of a plain message. (NEW-worker-33)

### Related
- [Tick off the rostered supports while you're on shift](#tick-off-the-rostered-supports-while-youre-on-shift)
- Guide `mobile-complete-shift` · [Completing a shift](completing-a-shift.md)
- Guide `mobile-offline`

### Help guide
```help-guide
id: mobile-check-in
version: 1
keywords: [check in, clock on, start shift, location, outside service area, geofence, arrived, check in window, too early, how early, late]
roles: [employee]
modules: []
surface: mobile
route: /m/today
```

## Tick off the rostered supports while you're on shift

### What it's for
Tick each support on the client's care plan as you deliver it, so the ticks are already there when you complete the shift.

### Who can do this
- A worker who has checked in to the shift on the phone.

### Before you start
- Check in to the shift on your phone first.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Straight after you check in, or tab bar → **Today** → **Continue shift** |

Page: `/m/shift/:id/on`

### Steps
1. Tap **Today** at the bottom of the screen. `→ /m/today`
2. Tap **Continue shift** on the shift you are checked in to.
3. Under **Rostered supports · set by your coordinator**, tap each support as you deliver it.
4. Read the **About** card for notes about the client.
5. When you have finished, tap **Complete shift**.

### What you see after
- The bar at the top shows "Checked in · {client}" and the time since you checked in.
- Each tick is saved on this phone straight away and carries into the completion steps.
- If the care plan lists no supports, the shift's service is shown as the one support. Only when the shift has no service either do you see "No supports are listed on {client}’s care plan for this shift."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {this shift}" | The app couldn't read the shift, often because there is no signal. | Tap **Try again** when you have signal. |

### Rules behind it
- The supports come from the shift's care plan, or else the client's current active plan. If the plan lists none, the shift's service is shown instead. — *Source:* `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"Rostered supports: the shift's care plan, else the client's current active plan."`
- Ticks are kept on this phone only until you submit the shift, so they don't follow you to another phone. — *Source:* `src/lib/worker-shift.ts` · `"localStorage.setItem(DRAFT_KEY(shiftId), JSON.stringify(d))"`
- Any support you leave unticked needs a reason before you can submit the shift. — *Source:* `src/lib/worker-shift.ts` · `"return !d.declared || (missed > 0 && !d.missReason.trim());"`
- If you are not checked in, this screen sends you to check in. If you have already checked out, it sends you back to Today. — *Source:* `src/pages/mobile/OnShift.tsx` · `"else if (!shift.checked_in_at) navigate("`

### Related
- [Check in to a shift](#check-in-to-a-shift)
- Guide `mobile-complete-shift` · [Completing a shift](completing-a-shift.md)

## See whether a cancelled shift is paid

### What it's for
Check on the Today screen whether a shift cancelled today will still be paid.

### Who can do this
- Any worker signed in to the worker app on their phone.

### Before you start
Only today's shifts are on this screen. For other days, use the roster on the **Work** tab.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Tab bar at the bottom → **Today** |

Page: `/m/today`

### Steps
1. Tap **Today** at the bottom of the screen. `→ /m/today`
2. Find the shift marked **cancelled by client**, or tagged **Cancelled** under **Later today**.
3. Read its tag: **Paid** or **Not paid** (under **Later today**: **Cancelled · paid** or **Cancelled**).

### What you see after
- "Cancelled under 48 hours notice — you’re paid for the booked time." — a cancellation-pay entry exists for the shift. The line below shows the booked time and whether it has been "paid" or a "timesheet created".
- "Cancelled with more than 48 hours notice — not paid." — no cancellation-pay entry was found for the shift.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Not paid" | No cancellation-pay entry matches this shift's date and client. | If you think you should be paid, ask the office. |

### Rules behind it
- A shift shows as paid when a cancellation-pay entry from the last 30 days has the same date and client, and hasn't been superseded, voided or cancelled. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"and coalesce(p.status, '') not in ('superseded', 'void', 'cancelled');"` ; `src/pages/mobile/Today.tsx` · `"c.shift_date === s.shift_date && (!c.client || c.client === s.client_name)"`
- Whether a cancellation is paid is decided by your organisation's cancellation rule, which is 48 hours' notice unless the organisation changes it. The card's wording always says 48 hours. — *Source:* `supabase/migrations/20260909090000_phaseG1_cancellation_two_rule_sets.sql` · `"CANC-01 defaults to 48h and is tenant-tunable"`
- If the office gives you another shift in the freed time, the cancellation pay is replaced and you are paid for the time you work instead. — *Source:* `supabase/migrations/20260909090000_phaseG1_cancellation_two_rule_sets.sql` · `"window — worker paid for worked time instead, no"`
- The Today card says "cancelled by client" whoever cancelled the shift. The roster on the Work tab says who cancelled it. — *Source:* `src/pages/mobile/Today.tsx` · `"shift · cancelled by client"` ; `src/pages/mobile/work/Roster.tsx` · `"Cancelled by "`

### Not available
> The **Today** card says **cancelled by client** whoever cancelled the shift, and its wording always says 48 hours, even when your organisation's rule is different. (NEW-worker-32)

### Related
- Guide `mobile-roster-next-week`
- [See today's shifts on the phone](#see-todays-shifts-on-the-phone)

## See today's and upcoming shifts on the web

### What it's for
See your shifts for today and the days ahead in the web Worker Portal.

### Who can do this
- A worker signed in on the web with a staff login linked to their worker record. The Worker Portal admits the employee, company admin and platform admin roles.
- Your worker record must be active.

### Before you start
- Sign in on the web with the staff login linked to your worker record.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Sign in on the web. The Worker Portal opens on the **Today** tab. |

Page: `/worker?tab=today` · Tabs: **Today** (`?tab=today`), **Upcoming** (`?tab=upcoming`)

### Steps
1. Open the **Today** tab to see today's shifts. `→ /worker?tab=today`
2. Open the **Upcoming** tab to see the shifts after today. `→ /worker?tab=upcoming`

### What you see after
- Each card on **Today** shows the client, the funding badge, the shift's status, the rostered time and, until the shift is completed, how long you have left to complete it ("{hours}h {minutes}m remaining", or "⏰ OVERDUE").
- **Upcoming** lists each shift's **Date**, **Client**, **Segment**, **Time** and **Status**.
- The counters at the top count **Today's Shifts**, **Upcoming**, **Pending Compliance** and **Certifications**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No shifts scheduled for today" | No shift dated today is in what the portal loaded. The portal takes today's date from UTC, so until 10 am AEST (11 am in daylight saving time) it still treats yesterday as today, and today's shifts sit on **Upcoming** marked **Today**. It also loads only your 50 earliest shifts. | Use **Today** in the phone app, which uses your organisation's time zone, or ask the office. |
| "No upcoming shifts" | No later shift is in what the portal loaded. | Check the phone app's roster, or ask the office. |
| "You're offline — showing your saved schedule" | There is no signal, so you see the copy saved the last time you were online. | Reconnect to see the latest roster. |

### Rules behind it
- The portal loads up to 50 of your shifts with the status scheduled, approved or completed, earliest date first. A shift checked in on the phone is in progress, so it isn't listed. — *Source:* `src/pages/WorkerPortal.tsx` · `".in("status", ["scheduled", "approved", "completed"])"` ; `src/pages/WorkerPortal.tsx` · `".order("shift_date", { ascending: true })"`
- Today and Upcoming are split by comparing each shift's date with today's date in UTC. — *Source:* `src/pages/WorkerPortal.tsx` · `"const todayStr = new Date().toISOString().split("T")[0];"`
- Offline, the portal shows the copy saved on this device. — *Source:* `src/pages/WorkerPortal.tsx` · `"online-first, falling back to the worker-scoped offline cache"`
- The time left to complete counts down to 2 hours after the rostered end. — *Source:* `src/pages/WorkerPortal.tsx` · `"deadline.setHours(deadline.getHours() + 2);"`
- **Pending Compliance** counts your scheduled and approved shifts that haven't been through the completion wizard yet, future ones included. — *Source:* `src/pages/WorkerPortal.tsx` · `"s.compliance_status !== "completed""`

### Not available
> **Pending Compliance** means shifts still waiting for their completion record, not documents. It counts future shifts too. (GAP-057)

> Managers who don't also have the employee role are sent away from the Worker Portal. (GAP-038)

> Not available: until about 10 am AEST (11 am in daylight saving time) the portal still treats yesterday as today, so that morning's shifts sit on **Upcoming**. It also loads only your 50 earliest shifts, so once you have more than 50 past shifts, **Today** and **Upcoming** can be empty. Use **Today** in the phone app instead. (NEW-worker-27, NEW-worker-28)

> Not available: for an overnight shift, the countdown shows "⏰ OVERDUE" before the shift has even ended. (NEW-worker-39)

### Related
- [Check in and out of a shift (web)](#check-in-and-out-of-a-shift-web)
- [See today's shifts on the phone](#see-todays-shifts-on-the-phone)
- [Signing in to the web Worker Portal](web-login.md)

## Check in and out of a shift (web)

### What it's for
Start a shift from the web Worker Portal with the Pre-Shift Compliance Check, and check out at the top of the portal when you finish.

### Who can do this
- A worker signed in on the web with a staff login linked to an active worker record, for a scheduled or approved shift rostered to them.

### Before you start
- Check-in opens 2 hours before the shift starts and closes 2 hours after it ends.
- Allow location for this site in your browser. The portal needs your location for every check-in, and if the client's address is pinned you must be inside its check-in area.
- You need a connection to check in.
- The shift must be on the **Today** tab, because that is where the **Check In** button is.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal → **Today** tab → **Check In** on the shift. The **Check In to {client}** button at the top always opens the first shift on the list. |

Page: `/worker?tab=today` · Tab: **Today** (`?tab=today`)

### Steps
1. Open the **Today** tab. `→ /worker?tab=today`
2. Click **Check In** on the shift you are starting.
3. In **Pre-Shift Compliance Check**, read the shift details, the care plan and any alerts.
4. Tick all five boxes under **Verification Checklist**.
5. Click **Proceed to Check-In**.
6. Allow location if your browser asks.
7. When the shift ends, click **Check Out** at the top of the portal.

### What you see after
- "Checked in ✓" — your check-in time and location are saved. Once the check-in has reached the server, the **Currently Checked In** card shows the client and the time, and the **Check In** buttons are hidden until you check out.
- "Checked out" — your check-out is saved, with the hours from your check-in to now. Next, click **Complete** on the shift to fill in its completion record.
- "Check-out queued offline" — you had no signal. The check-out is saved in this browser and sent when you are back online.
- If the **Currently Checked In** card doesn't appear after "Checked in ✓", reload the page before you click **Check In** again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No shifts scheduled for today" | The shift isn't on the Today tab, so there is no **Check In** button. The portal takes today's date from UTC, so until 10 am AEST (11 am in daylight saving time) it still shows yesterday, and it loads only your 50 earliest shifts. | Check in on the phone app instead, or ask the office. |
| "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends." | By your device's clock, you are outside the check-in window. | Check in within the window. If the rostered time is wrong, ask the office. |
| "Location access is required for check-in. Please enable GPS." | The browser gave no location within 10 seconds, or location is blocked for this site. | Allow location for this site and try again. |
| "Check-in blocked: You are {distance}m from the client (max {radius}m). Admin has been notified." | You are outside the client's check-in area. The attempt is logged and the office gets a high-priority alert. | Go to the service address and try again. If the pin is wrong, ask the office to fix the client's address. |
| "Check-in blocked: Expired documents — {documents}. Please contact admin." | A document on your record that blocks shifts has an expiry date of today or earlier. | Give the office the renewed document. |
| "Failed to record pre-shift check" | The pre-shift check couldn't be saved, so check-in stopped. These words show only when the error has no text of its own: usually the pop-up shows the server's own error text instead, or a network error when you have no connection. | Check your connection and try again. If it keeps happening, ask the office. |
| "{count} need attention" | A check-in or check-out saved in this browser was refused when it was sent, so it isn't recorded. | Click it to open **Sync Queue**, read the reason, then ask the office. |

### Rules behind it
- **Proceed to Check-In** stays greyed out until all five boxes are ticked. — *Source:* `src/components/compliance/PreShiftComplianceDialog.tsx` · `"disabled={!allChecked}"`
- The time of the pre-shift check is saved on the shift first. If that fails, check-in stops. — *Source:* `src/components/compliance/PreShiftComplianceDialog.tsx` · `"If this write fails, do NOT"`
- The browser checks the window with your device's clock before anything is sent, and the server checks it again for every check-in. — *Source:* `src/pages/WorkerPortal.tsx` · `"Same window the server enforces; checked here so an offline check-in isn't queued only to be refused."` ; `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"raise exception 'outside_shift_window'"`
- Unlike the phone app, the web portal needs your location even when the client's address has no pin. — *Source:* `src/pages/WorkerPortal.tsx` · `"if (!loc) throw new Error("Location access is required for check-in. Please enable GPS.");"`
- The check-in area is the client's radius, 100 m unless the office set another. A client with no pin has no area. — *Source:* `src/lib/geofence-engine.ts` · `"geofence_radius_meters ?? 100"` ; `src/lib/geofence-engine.ts` · `"No geofence configured — allow by default"`
- Documents marked as blocking shifts stop a check-in once their expiry date arrives. — *Source:* `src/lib/document-compliance.ts` · `"Used to gate shift check-in."`
- Your check-in can be linked only to a shift rostered to you. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"this shift is not rostered to you"`
- Check-in and check-out are saved in the browser first and sent straight away when you are online. — *Source:* `src/pages/WorkerPortal.tsx` · `"if (navigator.onLine) setTimeout(() => processSyncQueue(), 300);"`
- The **Check In** buttons are hidden while you have an open check-in. — *Source:* `src/pages/WorkerPortal.tsx` · `"{!openRecord && (s.status === "approved" || s.status === "scheduled") && ("`
- At check-out, up to 30 minutes over the roster is accepted. More than that is held at the rostered hours until a manager approves the extra time, and the manager is alerted. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"up to 30 minutes over the roster is accepted as-is"` ; `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"'hours_over_roster', 'medium', 'Hours over the roster — approval needed',"`

### Not available
> Check-in on the web needs a connection. The offline banner says "Clock-ons are saved and sync automatically when you're back online.", but **Proceed to Check-In** first saves the pre-shift check to the server, so without signal you get an error and stay checked out. Check-out is saved in the browser and sent later. (GAP-043)
>
> Until about 10 am AEST (11 am in daylight saving time), or once you have more than 50 past shifts, today's shift may not be on the **Today** tab, so it has no **Check In** button. Check in on the phone app instead. (NEW-worker-27, NEW-worker-28)
>
> "Checked in ✓" shows before the server has accepted the check-in. If the server refuses it, you only see "{count} need attention", and clicking **Check In** again can record a second check-in. (NEW-worker-29)
>
> The web check-in doesn't check your NDIS worker screening record the way the phone app does. If the phone app says "You can’t start shifts", don't check in on the web: ask the office. (NEW-worker-30)
>
> The **Check In to {client}** button at the top always opens the first shift on the **Today** tab, even one you've finished. Use **Check In** on the shift itself. (NEW-worker-31)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Today** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- Guide `worker-complete-shift-web` · [Completing a shift](completing-a-shift.md)
- [See your check-in and check-out history (web)](#see-your-check-in-and-check-out-history-web)
- [Check in to a shift](#check-in-to-a-shift) (phone)

### Help guide
```help-guide
id: worker-check-in-web
version: 1
keywords: [check in, clock on, check out, clock off, start shift, pre-shift check, finish shift, check in window, too early, how early, late]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=today
```

## See your check-in and check-out history (web)

### What it's for
See your recent check-ins and check-outs, the hours recorded and where you checked in.

### Who can do this
- A worker signed in on the web with a staff login linked to their worker record.

### Before you start
- Sign in on the web with the staff login linked to your worker record.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal → **Attendance** tab |

Page: `/worker?tab=attendance` · Tab: **Attendance** (`?tab=attendance`)

### Steps
1. Open the **Attendance** tab. `→ /worker?tab=attendance`
2. Read each row: **Client**, **Check In**, **Check Out**, **Hours** and **Location**.

### What you see after
- A check-in with no check-out yet shows **Active**.
- **Location** is where you checked in, rounded to two decimal places.
- Check-ins from the phone app are listed too.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No attendance records" | You have no check-ins yet, or you are offline and none are saved on this device. | Check in to a shift, or reconnect. |

### Rules behind it
- The tab shows your 20 most recent check-ins, newest first. — *Source:* `src/pages/WorkerPortal.tsx` · `".order("check_in", { ascending: false })"`
- The phone app and the web portal record check-ins in the same place, so both appear here. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)"`
- If you worked more than 30 minutes over the roster, **Hours** shows the rostered hours until a manager approves the extra time. The hours you recorded are kept. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"new.worked_hours := b.rostered_hours;"`

### Related
- [Check in and out of a shift (web)](#check-in-and-out-of-a-shift-web)
