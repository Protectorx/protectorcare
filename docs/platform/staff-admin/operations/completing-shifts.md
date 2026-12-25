---
title: Completing shifts
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [client-management, planning]
routes: [/client-management?tab=schedule, /ops/roster]
sources:
  - src/components/compliance/ShiftCompletionWizard.tsx
  - src/lib/billing-week.ts
  - src/components/schedule/ShiftDetailSheet.tsx
  - src/components/schedule/ScheduleView.tsx
  - src/components/schedule/AlertsSheet.tsx
  - src/components/ShiftAlertsManager.tsx
  - src/pages/ClientManagement.tsx
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - src/lib/provider-workspace.ts
  - src/lib/schedule.ts
  - src/lib/shift-note-validation.ts
  - src/lib/escalation-engine.ts
  - src/pages/Payroll.tsx
  - src/pages/WorkerPortal.tsx
  - src/pages/mobile/work/Timesheets.tsx
  - src/components/client-management/AttendanceTab.tsx
  - supabase/migrations/20260927100000_fix_first_hardening.sql
  - supabase/migrations/20260929000100_audit_money_write_security.sql
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260807100000_server_side_shift_billing.sql
covers: [COMP-01]
gaps: [GAP-036, NEW-staff-admin-operations-51, NEW-staff-admin-operations-53]
status: current
last_verified: 444becf
---

# Completing shifts

Completing a shift records what happened on a visit and signs it off: the client's condition on arrival
and at the end, the services given, the progress notes, the compliance checklist, any incidents, and the
handover. Workers usually complete their own shifts: on the web Worker Portal with the same 7 steps, or
with the phone app's shorter completion screen. From the Schedule, a company admin or manager can fill in
the 7-step record on the worker's behalf, as long as the worker has checked in and checked out for the
visit. When the shift is completed, ProtectorCare tries to add it to the participant's weekly invoice
straight away and tells you if it couldn't.

This page covers completing a shift from the Schedule, and finding out why a completed shift wasn't
billed.

> Not available: you can't record a check-in or check-out for a worker, so a shift the worker never checked in to can't be completed from the Schedule (GAP-036).

## Complete a shift from the Schedule

### What it's for
Fill in and sign the 7-step completion record for a worker's shift, so the shift is marked completed,
locked and sent for billing. Use it when the worker checked in and out but didn't complete the shift
themselves.

### Who can do this
- Platform admins, company admins and managers. Client Management only opens for these roles, and the
  Schedule shows a shift's actions, including Complete, only to them.
- You sign the record as yourself. It keeps the shift's worker, and it records you as the person who
  completed it.
- Workers complete their own shifts with the same steps on the Worker Portal, or with the phone app's
  own completion screen.

### Before you start
- The worker has checked in and checked out for this visit, for example on the web Worker Portal. The
  wizard can't be completed without both, and you can't record them for the worker.
- The shift shows **Scheduled** or **Approved**, has a worker, and has started. A shift the worker checked in to on the phone app shows **In progress** instead, and is completed from the phone.
- The shift has a support item and rate. If its details say **Not set — it can't be approved or claimed yet**, click **Edit** and set them first, because a completed shift can't be edited from the Schedule.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then **Schedule** under **Operations** in the page menu |
| Manager | There is no sidebar link to Client Management. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then **Schedule**. If your organisation has the Rostering module switched on, the same Schedule is at Sidebar → **Care Operations** → **Roster builder** (`/ops/roster`) |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Open **Schedule** in Client Management's page menu. `→ /client-management?tab=schedule`
2. Click the shift on the calendar to open its details, then click **Complete**.
3. On **Arrival**, check that a check-in time is shown, choose the **Client Condition at Arrival**, tick **Immediate risks identified** if there were any and describe them, then click **Next: Services →**.
4. On **Services**, tick each service given under **Services Provided**, fill in its fields marked *, then click **Next: Notes →**.
5. On **Notes**, write a progress note of at least 50 characters that says what actually happened, then click **Next: Checklist →**. **AI Suggest** drafts a note from the shift's details for you to check and correct.
6. On **Checklist**, complete every item marked * (click **Upload** where it says **Photo required**), then click **Next: Incidents →**.
7. On **Incidents**, tick **Behavioural event occurred**, **Medication issue / error**, **Environmental / safety risk** or **Other incident occurred** for anything that happened and describe each one, explain any difference of more than 15 minutes from the rostered time under **Shift Variation (if applicable)**, then click **Next: Exit →**.
8. On **Exit**, choose the **Client Condition at End**, write **Handover Notes** if the client has another shift that day or the next, check that a check-out time is shown, then click **Next: Sign-Off →**.
9. On **Sign-Off**, check the summary, sign in the box under **Digital Signature**, and tick **Client / Guardian acknowledgment received (optional)** if it applies.
10. Click **✓ Complete & Sign Off**.

### What you see after
- "Shift completed with full compliance" — the shift is completed and locked. Its details now show **Completed** under Compliance, and **Print** instead of **Complete**.
- "Added to {participant}'s invoice for the week of {week}." — the visit is now a line on the participant's draft invoice for that week. If the visit was already on an invoice, no billing message appears.
- "Shift completed, but it wasn't billed automatically." — the completion still stands. The message gives the reason and ends "Your office will need to review it before it can be invoiced." For most reasons the shift also gets an alert under **Open alerts** in its details.
- "Pay for this shift needs a manager's review." — the worker's pay is worked out on the server when the shift is completed, and no award rate could be found for it, so none was guessed. If your organisation uses Payroll, check it on the **Shift Pay (SCHADS)** tab.
- "Pay for this shift hasn't been calculated yet." — no pay record was found for the shift straight after it was completed.
- If your connection drops before you sign off, the last button reads **📶 Queue Completion**. Clicking it shows "Shift completion queued — will sync when connected", and the completion is saved when you are back online. No billing message appears then; the hourly billing retry picks the shift up.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Arrival: no check-in record found — check in before completing" | No check-in was found for this shift, or for the same worker and client on the shift date. | The worker checks in and out for the visit. If the visit is over, they can add the hours with **+ New entry** in the phone app, and you approve the entry on **Timesheet Approvals** (sidebar → **Human Resources**). |
| "Exit: worker must check out before completing shift" | The worker checked in but hasn't checked out. | Ask the worker to check out, then open the shift and click **Complete** again. Closing the window clears what you entered. |
| "Arrival: client condition at arrival required" | No condition is chosen on the Arrival step. | Choose **Good**, **Fair** or **Poor** under **Client Condition at Arrival**. |
| "Arrival: describe the immediate risks identified (min 10 chars)" | **Immediate risks identified** is ticked, but the description is shorter than 10 characters. | Describe the risks and what was done about them. |
| "At least one service type must be documented" | No service is ticked on the Services step. | Tick at least one service under **Services Provided**. |
| "Service delivery: all mandatory fields must be filled" | A ticked service has an empty field marked *. | Fill in every field marked * for each ticked service. |
| "Progress notes must be at least {minimum} characters and describe what actually happened" | No note reaches the 50-character minimum, or each note only repeats a stock phrase or a handful of words. | Write what support was given, how the client responded and anything you noticed. |
| "Mandatory checklist items incomplete" | An item marked * on the checklist isn't done. | Complete every item marked *, including any **Photo required** upload. |
| "Incident descriptions required (min 20 chars each)" | An incident box is ticked but its description is shorter than 20 characters. | Describe each ticked incident in at least 20 characters, or untick it. |
| "Duration variance >15 min — shift variation explanation required (min 20 chars)" | The checked-in hours differ from the rostered hours by more than 15 minutes. | Explain the difference under **Shift Variation (if applicable)** in at least 20 characters. |
| "Exit: client condition at end required" | No condition is chosen on the Exit step. | Choose **Good**, **Fair** or **Poor** under **Client Condition at End**. |
| "Exit: handover notes required (min 20 chars) — consecutive shift detected" | The client has another shift that day or the next, so a handover is needed. | Write at least 20 characters under **Handover Notes**. |
| "Digital signature required" | The signature box is empty. | Sign in the box under **Digital Signature**. |
| "Shift is dated in the future" | The shift's date is after today. | Complete it on or after the day of the shift. |
| "Cannot mark a future-dated shift as completed (shift on {date})" | The server refused because the shift starts more than 15 minutes from now in your organisation's time zone. | Complete it once the shift has started. |
| "Shift completion already queued — awaiting sync" | A completion for this shift is already waiting in this browser to be sent. | Reconnect and wait for it to sync instead of completing the shift again. |
| "The assistant returned an empty note — write the note manually." | **AI Suggest** didn't produce a note. | Write the note yourself. |
| "Upload failed" | The checklist photo couldn't be uploaded. | Try **Upload** again. |
| "Couldn't confirm the pay calculation for this shift: {error}" | The shift was completed, but the pay record couldn't be read back. | Check the shift's pay later; the completion itself is saved. |

### Rules behind it
- **Complete** appears only on a Scheduled or Approved shift that has a worker and isn't completed yet, and only for platform admins, company admins and managers. — *Source:* `src/components/schedule/ShiftDetailSheet.tsx` · `"(s.status === "approved" || s.status === "scheduled") && !completed && !vacant"` ; `src/components/schedule/ScheduleView.tsx` · `"const canManage = !isReadOnly && isStaff;"`
- Checking in on the phone app moves the shift to In progress, and the phone's own completion checks the worker out, completes the shift and bills it, so such a shift never shows **Complete**. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"update public.client_shifts set status = 'in_progress', updated_at = now() where id = _shift_id;"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"Bill it through the same chain the wizard uses"`
- The wizard looks for the check-in linked to the shift first, then for one by the same worker for the same client on the shift date. A check-in on the web Worker Portal is linked to its shift. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"Fall back to the same employee+client+date match"` ; `src/pages/WorkerPortal.tsx` · `"shift_id: shiftId || null,"`
- The **Attendance** tab's **Check In** records a check-in for your own staff record, not for another worker. — *Source:* `src/components/client-management/AttendanceTab.tsx` · `"employee_id: currentEmployee.id,"`
- Approving a worker's manual hours entry records a check-in and check-out for those hours. The entry is linked to that day's rostered shift when its start time falls between 2 hours before the shift starts and 2 hours after it ends. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, recorded_hours,"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"and _start between s.start_time - interval '2 hours' and s.end_time + interval '2 hours'"`
- A progress note needs at least 50 characters, and it fails if it is only a stock phrase or uses fewer than 6 different words. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const MIN_NOTE_LENGTH = 50;"` ; `src/lib/shift-note-validation.ts` · `"export const MIN_DISTINCT_WORDS = 6;"`
- **AI Suggest** is told to use only the shift's own details and to invent nothing; if it fails, you see the error rather than a stock note. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"Use ONLY the facts supplied above — do not invent activities, events, observations or outcomes."`
- When your organisation has no active default checklist, the Checklist step doesn't block completion and the summary shows it as not configured. When the checklist has items marked *, every one must be done. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const checklistValid = completionPct === null || completionPct === 100;"`
- Each ticked incident needs a description of at least 20 characters. When the checked-in hours differ from the rostered hours by more than 15 minutes, a variation explanation of at least 20 characters is required. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const variationRequired = durationVariance !== null && Math.abs(durationVariance) > 15;"`
- Handover notes are required when the client has another scheduled, confirmed or in-progress shift on the same day or the next day. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `".in("shift_date", [shiftDate, nextDay])"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `".in("status", ["scheduled", "confirmed", "in_progress"])"`
- The wizard refuses a shift dated after today, and the server refuses to complete a shift that starts more than 15 minutes from now in your organisation's time zone. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"String(shift.shift_date).slice(0, 10) > todayIso()"` ; `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"if shift_start > now() + interval '15 minutes' then"`
- Completing saves the record, marks the shift completed, records who completed it and locks the shift. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"completed_by_user_id: user?.id || null,"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"is_locked: true, locked_at: now"`
- The shift is then billed on the server. Staff can send any shift in their organisation, and a shift that is already on an invoice is never billed again. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"if not public.is_tenant_staff(v_uid) then"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Already on a live invoice (weekly line or legacy per-shift invoice): never bill twice."`
- If the billing call itself fails, the completion is kept and every manager and admin in your organisation gets a "Downstream Process Failed" notification. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"DO NOT lose or rollback compliance record — escalate instead"` ; `src/lib/escalation-engine.ts` · `"Downstream Process Failed"`
- The worker's pay is calculated on the server from the award data when the shift becomes completed; the browser doesn't price it. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"Worker pay (shift_pay) is calculated on the SERVER when the shift becomes 'completed'"`

### Not available
> You can't record a check-in or check-out for a worker, so you can't complete a shift the worker never checked in to (GAP-036). The **Attendance** tab's **Check In** records only your own attendance. If the worker forgot to check in, they can add the hours with **+ New entry** on the phone app's Timesheets screen, within 28 days. An entry that starts between 2 hours before the shift and 2 hours after it ends is linked to that shift. When you approve it on **Timesheet Approvals**, it counts as their check-in and check-out for the shift, and you can complete it. The notification you get for the worker's entry links to a page that doesn't exist, so open **Timesheet Approvals** from the sidebar under **Human Resources** instead (NEW-staff-admin-operations-53).

### Related
- Guide `create-shift` · Guide `cancel-shift` · Guide `approve-timesheets`
- [Find out why a completed shift wasn't billed](#find-out-why-a-completed-shift-wasnt-billed)
- [Getting around Client Management](client-management-tour.md#open-client-management)

### Help guide
```help-guide
id: complete-shift-for-worker
version: 1
keywords: [complete shift, sign off, completion wizard, progress note, no check-in record, check out, shift completion, digital signature, not billed]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=schedule
lead: "You can complete a shift only after the worker has checked in and out for it; you can't record that for them."
```

## Find out why a completed shift wasn't billed

### What it's for
Find the reason ProtectorCare couldn't add a completed shift to the participant's weekly invoice, and who
can fix it. The completion message gives the reason, and for most reasons the shift also gets an alert.

### Who can do this
- Platform admins, company admins and managers: the people who can open the Schedule.

### Before you start
- The shift is completed. A completed shift that isn't on an invoice yet is retried every hour for 60 days after it was completed.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Schedule**, then click the shift. Its alerts are under **Open alerts** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then **Schedule**, and click the shift. Or use **Alerts** at the top of the Schedule |

Page: `/client-management?tab=schedule` · Tab: **Schedule** (`?tab=schedule`)

### Steps
1. Open **Schedule** in Client Management's page menu. `→ /client-management?tab=schedule`
2. Click the completed shift to open its details.
3. Read the alert under **Open alerts**. A billing alert's title starts with "Shift not billed".
4. Click **Resolve in Alerts** to open **Alerts and offers** on the **Shift alerts** tab, which lists the alert with its worker, client and time.
5. Find the alert or the completion message's reason in the table below, and fix the cause.

### What you see after
- Once the cause is fixed, the next hourly retry adds the shift to the participant's draft invoice for that week.
- The completion message and the From Shifts list on the Finance page explain a refused shift in the same words.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Shift not billed: no price set" | The shift has no support-item price, so there is nothing to bill. | Set the support item and rate before a shift is completed (**Edit** on the shift). The Schedule can't change a completed shift. |
| "Shift not billed: no worked hours" | The shift has no checked-in hours and no usable rostered start and end time. | Check the visit's check-in and check-out and the shift's times. |
| "Shift not billed: engagement could not be determined" | No care plan covers the shift date, more than one does, or the shift is linked to another participant's care plan. The completion message says which. | Fix the care plan dates on the **Care Plans** tab so that exactly one of the participant's plans covers the shift date. |
| "Shift not billed: engagement classification is not confirmed" | On the shift date, the care plan's programme or plan-management type isn't confirmed, or it isn't claimable. | Confirm the programme and plan-management type on the participant's care plan (**Care Plans** tab). |
| "Shift not billed: subcontractor not authorized" | A subcontractor delivered the visit without both sign-offs, from the support coordinator and from PRTCAS. The subcontractor bears the cost until both authorise it. | Both sign-offs are given on Subcontractor Claims → Shift authorisations. |
| "subcontractor claim still needs both sign-offs (Subcontractor claims)" | A subcontractor visit under PRTCAS is waiting for its two sign-offs. | It is billed once both sign-offs are given. |
| "sign-offs were cleared because the hours, price or support item changed" | What the visit bills changed after both people signed it off, so their sign-offs were cleared and nothing was billed. | Both people sign it again on Subcontractor Claims → Shift authorisations. |
| "subcontractor hasn't submitted this visit on an invoice yet" | The subcontractor hasn't put this visit on a claim yet. | It can be billed once the subcontractor submits it. |
| "subcontractor claim was rejected" | PRTCAS turned down the subcontractor's claim for this visit. | Nothing is billed for it here. |
| "billed through its subcontractor claim (Subcontractor claims)" | The visit is billed through its subcontractor claim, not through the shift. | Nothing to do on the shift. |
| "server didn't say why" | The billing check returned no reason. | Check **Open alerts** on the shift. If there is none, ask ProtectorCare support. |
| "Downstream Process Failed" | This notification means the billing call itself failed. The shift is still completed. | Ask ProtectorCare support, quoting the shift and the error in the notification. |

### Rules behind it
- Before a shift is billed, the server checks in this order: that it is completed, the subcontractor claim and sign-offs if there are any, the care plan that covers the date, that plan's classification, the subcontractor authorisation, the price and the hours. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"-- ---- ENGAGEMENT + CLASSIFICATION GATE ----"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"if coalesce(s.unit_price, 0) <= 0 then"`
- The care plan's classification that counts is the one in force on the shift date, not today's. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"-- Classification AS AT THE SERVICE DATE governs — not the client's current state."`
- The hours billed are the checked-in hours, or the rostered span when there are none. A support item priced by the hour bills those hours; any other unit bills once. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Hours (attendance, else the rostered span), unit of measure (phase A2: 'H' bills worked hours, anything else one"`
- An hourly job bills completed shifts that have no invoice yet, for up to 60 days after they were completed. — *Source:* `supabase/migrations/20260807100000_server_side_shift_billing.sql` · `"perform cron.schedule('bill-unbilled-shifts', '20 * * * *',"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"and coalesce(cs.completed_at, cs.updated_at, now()) > now() - interval '60 days'"`
- An unauthorised subcontractor delivery is recorded as the subcontractor's cost. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"The subcontractor bears the cost until the support coordinator and PRTCAS authorize the shift."`
- The completion message explains a refused shift in the same words as the From Shifts list. — *Source:* `src/lib/billing-week.ts` · `"A visit that wasn't billed is explained in the same"`

### Not available
> A shift completed without a price can't be priced on any screen: the Schedule can't edit a completed shift, and the Finance page has no control for it. Such a shift is never billed, so contact ProtectorCare support. (NEW-staff-admin-operations-51)

### Related
- [Complete a shift from the Schedule](#complete-a-shift-from-the-schedule)
- Guide `create-shift` (set the support item and rate when you roster the shift)
