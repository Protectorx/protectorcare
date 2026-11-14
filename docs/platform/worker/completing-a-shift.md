---
title: Completing a shift
personas: [worker]
roles: [employee]
modules: []
routes: [/m/today, /m/shift/:id/on, /m/shift/:id/complete, /m/shift/:id/done, /worker?tab=today, /worker?tab=compliance, /worker?tab=attendance]
sources:
  - src/pages/mobile/CompleteShift.tsx
  - src/lib/worker-shift.ts
  - src/pages/mobile/ShiftDone.tsx
  - src/pages/mobile/OnShift.tsx
  - src/pages/mobile/Today.tsx
  - src/components/mobile/MobileLayout.tsx
  - src/components/mobile/ds.tsx
  - src/hooks/use-worker-mobile.ts
  - src/lib/worker-mobile.ts
  - src/components/compliance/ShiftCompletionWizard.tsx
  - src/lib/shift-note-validation.ts
  - src/lib/billing-week.ts
  - src/components/worker/SleepoverActiveLog.tsx
  - src/pages/WorkerPortal.tsx
  - supabase/migrations/20260927170000_worker_mobile_design_a1.sql
  - supabase/migrations/20260807100000_server_side_shift_billing.sql
  - supabase/migrations/20260927100000_fix_first_hardening.sql
  - supabase/migrations/20260929000100_audit_money_write_security.sql
  - supabase/migrations/20260929090500_worker_shift_billing_guard.sql
  - supabase/migrations/20260929050000_payroll_lock_server_pay.sql
  - supabase/migrations/20260906120000_phaseB2_sleepover_periods.sql
covers: [W17, W18, W19]
gaps: [GAP-036, GAP-043, GAP-057, GAP-058, NEW-worker-27, NEW-worker-34, NEW-worker-35, NEW-worker-36, NEW-worker-37, NEW-worker-38, NEW-worker-39, NEW-worker-51]
status: current
last_verified: 444becf
---

# Completing a shift

Completing a shift is how you hand in the record of a visit: what support you gave, your progress note,
how the client was, any incident, and (on the phone) medication and travel. In the worker app you
complete the shift and check out in one go with a 4-step wizard. In the web Worker Portal you check out
first, then fill in a 7-step record and sign it. Complete each shift once, in either the app or the web.
This page also covers logging active time on a sleepover, and what happens to your hours when you work
more than 30 minutes past your rostered finish. Checking in is covered in
[Today's shifts and checking in](today-and-check-in.md).

## Complete a shift and check out

### What it's for
Record the supports you delivered, your progress note, wellbeing, any incident, medication and travel, then check out of the shift.
Use it in the worker app at the end of every shift you checked in to.

### Who can do this
- A worker signed in to the worker app who is checked in to the shift. The app finds the shift by your sign-in on this phone, and the server only completes a shift rostered to you.

### Before you start
- You must be checked in to the shift. Submitting the wizard is what checks you out.
- You need signal to submit. Your answers are kept on this phone until you submit, so you can finish when you're back in signal.
- Any supports you ticked on the On shift screen are already ticked in step 1.

### Where
| You are | How to get there |
|---|---|
| Support worker (worker app) | **Today** → **Continue shift** → **Complete shift** |

Page: `/m/shift/:id/complete`, then `/m/shift/:id/done`

### Steps
1. On **Today**, tap **Continue shift** on the shift you're checked in to. `→ /m/today`
2. Tap **Complete shift**.
3. On **Supports delivered**, tick each support you delivered, then tap **Next**.
4. On **Progress note**, type what happened in plain, objective words. You can tap **Dictate note** and speak instead, or tap **AI assist** for a draft, then read and correct it.
5. Tap **Next**. The app fills in step 3 from your note, and if the note mentions no incident it skips straight to step 4.
6. On **Wellbeing & incidents**, choose an answer for **Mood**, **Meals** and **Mobility**.
7. Choose **No incident to report**, or choose **Report an incident**, describe what happened and pick a **Severity** (**Minor**, **Moderate** or **Reportable**). Then tap **Next**.
8. On **Medication, travel & submit**, choose **Prompted & taken**, **Refused — coordinator notified** or **Not scheduled**.
9. Type the kilometres you travelled for this shift in **Distance (km) — travel for this shift**, and tap **Client was transported** if you drove the client.
10. If the screen says some rostered supports were not completed, type why in the box under that message.
11. Tick **I declare this record is true and accurate.**
12. Tap **Submit & check out**.
13. Read **What just happened**, then tap **Back to Today**.

### What you see after
- "Shift complete." — you are checked out and the shift is marked completed. On **Today** the shift now shows **Submitted**.
- "Progress note saved to {first}’s client record" — your note, with the wellbeing answers, supports delivered, medication and transport, is on the client's record.
- "Incident report sent to your coordinator" — shown when you reported an incident. The incident is created for the office to triage.
- "Travel claim added to your next pay — ${amount}" — shown when you entered kilometres. The amount uses the per-kilometre rate shown on step 4.
- "Timesheet {ref} created — {hours}" — the hours on the clock, from check-in to check-out, are recorded against the shift. If they are more than 30 minutes over the roster, see [Get paid for time past your rostered finish](#get-paid-for-time-past-your-rostered-finish).
- "Sent for billing — {service}, {hours}" — the shift is sent to the client's invoice. This line appears even if billing hit a problem; in that case the office gets an alert to fix it, and your check-out still counts.
- "{name} (coordinator) notified of completion", or "Completion visible to your manager" when the client has no coordinator assigned. Coordinators are told how many supports were delivered, any reason for missed ones, and whether an incident was reported.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Write a little more in your progress note (step 2)." | The progress note is shorter than 20 characters. | Tap **Back** to step 2 and add more detail. |
| "Describe what happened in a little more detail." | You chose **Report an incident**, but the description is shorter than 20 characters. | Go back to step 3 and describe what happened, when and who was involved. |
| "Check the kilometres." | The distance is below 0 or above 1,000 km. | Correct the number in **Distance (km) — travel for this shift**. |
| "You haven't checked in to this shift yet." | There is no open check-in for this shift. You may never have checked in, or you were already checked out (for example on the web). | If you never checked in, tell your manager. If you checked out on the web, complete the shift there. |
| "Your session has ended — sign in again." | Your sign-in on this phone has expired. | Sign in again. Your answers are still on the phone, so open the shift and tap **Submit & check out** again. |
| "Shift not found for this worker" | The shift is no longer rostered to you, or it was removed. | Ask your manager. |
| "Translation isn’t available right now." | Your dictation was in another language and couldn't be translated. | Type the note in English, or try **Dictate note** again later. |
| "Couldn't load {this shift}" | The phone couldn't fetch the shift, usually because of the connection. | Tap **Try again** when you have signal. |

### Rules behind it
- **Submit & check out** stays greyed out until the declaration is ticked and, if any support is unticked, a reason is typed. — *Source:* `src/lib/worker-shift.ts` · `"return !d.declared || (missed > 0 && !d.missReason.trim());"`
- The server refuses a record without the declaration, with a note under 20 characters, with kilometres outside 0 to 1,000, or with an incident description under 20 characters. — *Source:* `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"if not coalesce(_declared, false) then raise exception 'declaration_required'"` ; `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"length(btrim(coalesce(_note, ''))) < 20 then raise exception 'note_too_short'"` ; `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"_km < 0 or _km > 1000"`
- Moving from step 2 with a note fills in mood, meals and mobility from your words, sets **No incident to report** when the note mentions no incident, and pre-ticks the declaration. Mood is set to **Good** when the note doesn't say otherwise, so check the answers before you submit. — *Source:* `src/lib/worker-shift.ts` · `"patch.declared = true;"` ; `src/pages/mobile/CompleteShift.tsx` · `"setWiz(r.skip ? 4 : 3)"`
- **AI assist** writes the draft on the phone from what you have already entered: the supports you ticked and any wellbeing and medication answers. It always ends with "No concerns to escalate beyond this note.", so delete that sentence if it isn't true. — *Source:* `src/lib/worker-shift.ts` · `"export function composeDraft(first: string"` ; `src/lib/worker-shift.ts` · `"No concerns to escalate beyond this note."`
- If your phone can't do speech recognition, **Dictate note** is greyed out. — *Source:* `src/pages/mobile/CompleteShift.tsx` · `"disabled={!noteDict.supported}"`
- Dictation listens in your phone's language. Anything not in English is translated to English, and the original words are attached to the record. — *Source:* `src/pages/mobile/CompleteShift.tsx` · `"if (lang.english) { onEnglish(text); return; }"` ; `src/pages/mobile/CompleteShift.tsx` · `"Original transcript attached to the record"`
- An incident is saved as Reportable → critical, Moderate → medium, Minor → low, marked for the office to triage. If you pick no severity it is saved as Minor. — *Source:* `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"when 'reportable' then 'critical' when 'moderate' then 'medium' else 'low' end"` ; `src/lib/worker-shift.ts` · `"severity: (d.sev ??"`
- Kilometres above 0 become one travel claim per shift at the ATO per-kilometre rate for the shift's date. A distance that isn't a number is dropped without a message. — *Source:* `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"on conflict (idempotency_key) do nothing"` ; `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"v_rate := public.ato_km_rate(_shift.shift_date);"` ; `src/lib/worker-shift.ts` · `"Number.isFinite(km) ? km : null"`
- Billing is tried as part of the check-out and never blocks it. If billing fails, the office gets a high-priority shift alert. — *Source:* `supabase/migrations/20260807100000_server_side_shift_billing.sql` · `"Never blocks the clock-out."` ; `supabase/migrations/20260807100000_server_side_shift_billing.sql` · `"Mobile clock-out succeeded but billing failed"`
- The client's active coordinators get a notification when you submit. — *Source:* `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"'Shift completed — ' || coalesce(_shift.client_name, 'client')"`
- Your answers are saved on this phone as you go and cleared once the shift is submitted. — *Source:* `src/lib/worker-shift.ts` · `"localStorage.setItem(DRAFT_KEY(shiftId), JSON.stringify(d))"`

### Not available
> **Submit & check out** needs signal. Unlike leave, expenses and timesheet entries, a shift completion is not queued to send later: with no signal the submit fails. Your answers stay on the phone, so tap **Submit & check out** again when you're back in signal. (GAP-043)
>
> If you never checked in to the shift, the app can't complete it, and a manager can't complete a shift you never checked in to either. Tell your manager straight away. (GAP-036)
>
> **What just happened** says "Sent for billing — {service}, {hours}" even when billing failed. (NEW-worker-35)
>
> A distance that isn't a plain number, for example one with km typed after it, is dropped without a message, so no travel claim is made. Type digits only. (NEW-worker-38)

### Related
- [Complete a shift and sign off (web)](#complete-a-shift-and-sign-off-web)
- [Get paid for time past your rostered finish](#get-paid-for-time-past-your-rostered-finish)
- [Sign in to the worker app](getting-started.md#sign-in-to-the-worker-app)

### Help guide
```help-guide
id: mobile-complete-shift
version: 1
keywords: [complete, complete shift, check out, checkout, progress note, dictate, incident, report incident, reportable, km, kilometres, mileage, travel, clock off, ai assist, declaration, supports, medication]
roles: [employee]
modules: []
surface: mobile
route: /m/today
```

## Complete a shift and sign off (web)

### What it's for
Fill in the 7-step completion record for a shift in the web Worker Portal and sign it, after you have checked in and out.
The steps are Arrival, Services, Notes, Checklist, Incidents, Exit and Sign-Off.

### Who can do this
- A worker signed in to the web Worker Portal with a staff login linked to their employee record. The Worker Portal admits the employee, company admin and platform admin roles.
- Only for a shift rostered to you that hasn't been completed yet.

### Before you start
- Check in and check out of the shift first. The record needs both, and anything you type is lost if you close the wizard to check out.
- If the status next to the client's name on the **Today** tab says approved, the web portal can't complete the shift for you. Check in and complete it in the worker app instead, or ask your manager.
- Open the wizard while you have signal: it looks up your check-in and check-out only when you are online.
- The shift must be dated today or earlier.

### Where
| You are | How to get there |
|---|---|
| Support worker (web) | Worker Portal → **Today** tab → **Complete** on the shift |
| Support worker (web), shift not on Today | Worker Portal → **Compliance** tab → **Complete Now** |

Page: `/worker?tab=today` · Tab: **Today** (`?tab=today`), or `/worker?tab=compliance` · Tab: **Compliance** (`?tab=compliance`)

### Steps
1. When you finish work, click **Check Out** at the top of the Worker Portal. `→ /worker?tab=today`
2. Click **Complete** on the shift on the **Today** tab. If it isn't there, open the **Compliance** tab and click **Complete Now**. `→ /worker?tab=compliance`
3. On **Arrival**, choose the **Client Condition at Arrival**. If there were risks, tick **Immediate risks identified** and describe them. Click **Next: Services →**.
4. On **Services**, tick each service under **Services Provided** and fill in the fields marked * for each one. Click **Next: Notes →**.
5. On **Notes**, write a progress note of at least 50 characters. You can click **AI Suggest** for a draft, then check it against what actually happened. Click **Next: Checklist →**.
6. On **Checklist**, complete every item marked *, then click **Next: Incidents →**.
7. On **Incidents**, tick **Behavioural event occurred**, **Medication issue / error**, **Environmental / safety risk** or **Other incident occurred** if any happened, and describe each one.
8. If you started or finished more than 15 minutes away from the roster, explain why in **Shift Variation (if applicable)**. Click **Next: Exit →**.
9. On **Exit**, choose the **Client Condition at End** and add **Handover Notes** for the next worker. Click **Next: Sign-Off →**.
10. On **Sign-Off**, sign in the **Sign here** box with your mouse or finger.
11. Click **✓ Complete & Sign Off**.

### What you see after
- "Shift completed with full compliance" — the record is saved, the shift is marked completed and it leaves the **Compliance** tab.
- "Added to {participant}'s invoice for the week of {week}." — the shift was billed on the client's weekly invoice.
- "Shift completed, but it wasn't billed automatically." — your record is saved, but the office has to review the shift before it can be invoiced. You don't need to do anything.
- "Shift completion queued — will sync when connected" — you had no signal when you clicked **📶 Queue Completion**. The record is sent when you're back online.
- "Pay for this shift needs a manager's review." — no award rate could be worked out for the shift. Your manager is told, and no rate is guessed.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Arrival: no check-in record found — check in before completing" | There is no check-in for this shift, or you opened the wizard with no signal. | Close the wizard, check in (or get signal), and open it again. |
| "Arrival: client condition at arrival required" | **Client Condition at Arrival** is empty. | Choose **Good**, **Fair** or **Poor**. |
| "Arrival: describe the immediate risks identified (min 10 chars)" | You ticked **Immediate risks identified** but wrote less than 10 characters. | Describe the risks and what you did. |
| "At least one service type must be documented" | No service is ticked. | Tick at least one service under **Services Provided**. |
| "Service delivery: all mandatory fields must be filled" | A ticked service has an empty field marked *. | Fill in every field marked * for each ticked service. |
| "Progress notes must be at least {50} characters and describe what actually happened" | The note is too short, is only a stock phrase, or repeats too few words. | Write what you did, how the client responded and anything you noticed. |
| "Note uses only {n} distinct word{s} — add specific, objective detail." | The note uses fewer than 6 different words. | Add specific detail about the shift. |
| "AI note generation failed" | **AI Suggest** couldn't produce a draft. | Write the note yourself. |
| "Mandatory checklist items incomplete" | An item marked * on the checklist isn't done. | Complete every item marked *. |
| "Incident descriptions required (min 20 chars each)" | An incident you ticked has a description under 20 characters. | Describe each ticked incident in at least 20 characters. |
| "Duration variance >15 min — shift variation explanation required (min 20 chars)" | Your checked-in time differs from the roster by more than 15 minutes. | Explain why in **Shift Variation (if applicable)**, in at least 20 characters. |
| "Exit: worker must check out before completing shift" | No check-out is recorded for this shift. | Close the wizard, click **Check Out**, then open the wizard again. |
| "Exit: client condition at end required" | **Client Condition at End** is empty. | Choose **Good**, **Fair** or **Poor**. |
| "Exit: handover notes required (min 20 chars) — consecutive shift detected" | The client has another shift today or tomorrow, so the next worker needs a handover. | Write at least 20 characters in **Handover Notes**. |
| "Digital signature required" | You haven't signed. | Sign in the **Sign here** box. |
| "Shift is dated in the future" | The shift hasn't happened yet. | Complete it on or after the shift's date. |
| "Shift completion already queued — awaiting sync" | You already queued a completion for this shift while offline. | Wait until you're back online; it sends by itself. |
| "workers cannot approve, authorise or lock their own shift" | The office approved this shift on the roster, and the web portal can't change an approved shift to completed for a worker. The shift stays on the **Compliance** tab. | Ask your manager to complete it. Don't submit it again. |

### Rules behind it
- A progress note needs at least 50 characters, and is rejected if it is only a stock phrase such as "all good" or uses fewer than 6 different words. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const MIN_NOTE_LENGTH = 50;"` ; `src/lib/shift-note-validation.ts` · `"export const MIN_DISTINCT_WORDS = 6;"`
- Arrival needs your check-in, and Exit needs your check-out. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const exitValid = !!clientConditionEnd && !!attendance?.check_out"`
- The wizard looks up your check-in and check-out only while you are online. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"enabled: !!shiftId && !!shift && open && navigator.onLine,"`
- Closing the wizard throws away what you typed: it is rebuilt from empty each time you open it. — *Source:* `src/pages/WorkerPortal.tsx` · `"{completionShiftId && ("`
- A shift variation explanation is required when your hours differ from the roster by more than 15 minutes. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const variationRequired = durationVariance !== null && Math.abs(durationVariance) > 15;"`
- Handover notes are required when the client has another shift on the same day or the next day. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"[shiftDate, nextDay]"`
- If your organisation has no checklist set up, the Checklist step shows **No checklist configured** and doesn't block you. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const checklistValid = completionPct === null || completionPct === 100;"`
- **AI Suggest** is told to use only the facts on the form and not to invent anything. You still check and own the note. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"Use ONLY the facts supplied above"`
- When you're online the shift is marked completed straight away and then billed by the server, which bills only your own shifts. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"do DIRECTLY when online so invoice generation can read it"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"You can only send your own shifts for billing"`
- A worker can't move a shift into or out of approved, so the web completion of a shift the office has already approved is refused. The shift's status is the badge next to the client's name on the **Today** tab. — *Source:* `supabase/migrations/20260929090500_worker_shift_billing_guard.sql` · `"or (new.status = 'approved') is distinct from (old.status = 'approved')"` ; `src/pages/WorkerPortal.tsx` · `"{s.status}</Badge>"`

### Not available
> The **Pending Compliance** count at the top of the Worker Portal, and the **Compliance** tab, are the shifts still waiting for you to complete them. They are not about your documents or qualifications. (GAP-057)
>
> If you never checked in to the shift, Arrival stays blocked, and a manager can't complete a shift you never checked in to either. Tell your manager straight away. (GAP-036)
>
> The web portal can't complete a shift the office has approved. It shows "workers cannot approve, authorise or lock their own shift", but by then your notes and records have already been saved, so each new try adds them again. (NEW-worker-34)
>
> Closing the wizard throws away everything you typed, and you have to close it to reach **Check Out**. Check out before you open the wizard. (NEW-worker-37)
>
> Until about 10 am AEST (11 am in daylight saving time) that morning's shifts aren't on the **Today** tab. Use **Complete Now** on the **Compliance** tab instead. For an overnight shift, the countdown shows "⏰ OVERDUE" before the shift has even ended. (NEW-worker-27, NEW-worker-39)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Today** or **Compliance** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Complete a shift and check out](#complete-a-shift-and-check-out) (worker app)
- [Log active time on a sleepover](#log-active-time-on-a-sleepover)
- [Sign in to the web Worker Portal](web-login.md#sign-in-to-the-web-worker-portal)

### Help guide
```help-guide
id: worker-complete-shift-web
version: 1
keywords: [complete shift, progress note, sign off, signature, complete now, compliance, shift notes, handover, incident, report incident]
roles: []
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=today
```

## Log active time on a sleepover

### What it's for
Record each time you get up with the participant during a sleepover, so the time awake is paid on top of the sleepover allowance.
A night with no active time pays the allowance alone.

### Who can do this
- A worker signed in to the web Worker Portal, on a shift the office has marked as a sleepover. You can only log time for your own shifts.

### Before you start
- The shift must be marked as a sleepover. Only then does its card on the **Today** tab show **Sleepover — active time**.
- Log each period as it happens. You can't enter or change times afterwards.

### Where
| You are | How to get there |
|---|---|
| Support worker (web) | Worker Portal → **Today** tab → the sleepover shift's card → **Sleepover — active time** |

Page: `/worker?tab=today` · Tab: **Today** (`?tab=today`)

### Steps
1. Open the **Today** tab and find the sleepover shift. `→ /worker?tab=today`
2. Click **I'm up** when you get up with the participant.
3. Click **Back to sleep** when you are done.
4. Repeat for every time you get up during the night.

### What you see after
- "Active time started — tap again when you're back down" — the period is running, and the card shows **up since** and the time you started.
- "Active time ended" — the period is listed on the card with its start, end and length.
- If you have no signal, the period is saved on your device and sent when you're back online.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't start active time: {message}" | Your device couldn't save the start of the period. | Click **I'm up** again. |
| "Couldn't end active time: {message}" | Your device couldn't save the end of the period. | Click **Back to sleep** again. |

### Rules behind it
- Only periods that have been ended count for pay, so always click **Back to sleep**. — *Source:* `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"where sp.shift_id = _shift_id and sp.end_ts is not null"`
- An ended period can't be changed or deleted. Corrections are new entries, which your manager can add. — *Source:* `supabase/migrations/20260906120000_phaseB2_sleepover_periods.sql` · `"a closed sleepover period is immutable — corrections are new rows"`
- A period longer than 12 hours is refused when you end it, as a logging error. Ask your manager to correct it. — *Source:* `supabase/migrations/20260906120000_phaseB2_sleepover_periods.sql` · `"an active period longer than 12 hours is a logging error"`
- You can log periods only for your own shifts. — *Source:* `supabase/migrations/20260906120000_phaseB2_sleepover_periods.sql` · `"or employee_id = public.my_employee_id()));"`
- The card appears only on shifts marked as a sleepover. — *Source:* `src/pages/WorkerPortal.tsx` · `"{s.is_sleepover && ("`

### Not available
> Sleepover active time can be logged only in the web Worker Portal. The worker app has no sleepover log. (GAP-058)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Today** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Complete a shift and sign off (web)](#complete-a-shift-and-sign-off-web)

### Help guide
```help-guide
id: worker-sleepover-active-time
version: 1
keywords: [sleepover, active time, woke up, up with participant, back to sleep, night shift, overnight]
roles: []
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=today
```

## Get paid for time past your rostered finish

### What it's for
Make sure extra time you work past the roster is paid. Up to 30 minutes over the roster is accepted as recorded; anything more is held at the rostered hours until a manager approves it.

### Who can do this
- You record the time by checking out when you actually finish. Only a manager or company admin can approve hours over the roster.

### Before you start
- Check out when you actually stop work, not when the roster says the shift ends.

### Where
| You are | How to get there |
|---|---|
| Support worker (worker app) | **Today** → **Continue shift** → **Complete shift** → **Submit & check out** |
| Support worker (web) | **Check Out** at the top of the Worker Portal; your hours are on the **Attendance** tab |

Page: `/m/today`, `/worker?tab=attendance`

### Steps
1. Check out when you finish: tap **Submit & check out** in the worker app, or click **Check Out** in the web Worker Portal.
2. If you complete the shift on the web, explain the extra time in **Shift Variation (if applicable)** on the **Incidents** step.
3. Tell your manager why you worked past the roster and ask them to approve the extra time.
4. On the web, open the **Attendance** tab to see the hours that pay uses. `→ /worker?tab=attendance`

### What you see after
- Your manager gets an alert: "Hours over the roster — approval needed".
- The **Hours** column on the **Attendance** tab shows the rostered hours until the extra time is approved, then the approved hours.
- **What just happened** in the worker app shows the hours on the clock, not the hours held at the roster.

### If something goes wrong
Nothing on screen tells you that your hours were held at the roster. If the **Hours** on the **Attendance** tab are lower than the time you worked, ask your manager to approve the extra time.

### Rules behind it
- Up to 30 minutes over the roster is accepted as-is. Anything more is held at the rostered length, your recorded figure is kept, and the manager is alerted. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"v_cap := b.rostered_hours + 0.5;"` ; `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"'hours_over_roster', 'medium', 'Hours over the roster — approval needed'"`
- The rule is checked on every check-in and check-out record, so it applies the same in the worker app and on the web. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"before insert or update of check_in, check_out, worked_hours on public.client_attendance"`
- Only a manager, company admin or platform admin can approve the extra time, and never more than the hours you recorded. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"if v_hours <= 0 or v_hours > a.recorded_hours then raise exception 'invalid_hours'"` ; `supabase/migrations/20260929050000_payroll_lock_server_pay.sql` · `"only a manager can approve hours over the roster"`
- Approving changes the hours you are paid for. The client was already billed at the rostered hours, and billing them for the extra time is a separate invoice. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"The participant was already billed at the rostered hours"`
- The worker app's check-out works out your hours from your check-in time to the moment you submit. — *Source:* `supabase/migrations/20260807100000_server_side_shift_billing.sql` · `"_hours := round((extract(epoch from (now() - _att.check_in)) / 3600.0)::numeric, 2);"`

### Not available
> Neither the worker app nor the web portal tells you that your hours were held at the roster. **What just happened** shows the hours on the clock. (NEW-worker-36)

### Related
- [Complete a shift and check out](#complete-a-shift-and-check-out)
- [Complete a shift and sign off (web)](#complete-a-shift-and-sign-off-web)
