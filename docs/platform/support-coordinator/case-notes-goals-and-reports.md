---
title: "Case notes, goals and reports"
personas: [support_coordinator]
roles: []
modules: []
routes: [/entity?s=notes, /entity?s=goals, /entity?s=reports, /entity?s=billing]
sources:
  - src/components/entities/sc/ScSections.tsx
  - src/components/entities/sc/ScWorkspaceSections.tsx
  - src/components/entities/CoordinationBillingPanel.tsx
  - src/hooks/use-sc-workspace.ts
  - src/lib/sc-workspace.ts
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/lib/coordination-billing.ts
  - supabase/migrations/20260928100000_sc_design.sql
  - supabase/migrations/20260926110000_sc_workspace.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - src/lib/query-errors.ts
covers: [SC-10, SC-11, SC-12]
gaps: [GAP-074, NEW-support-coordinator-51, NEW-support-coordinator-52, NEW-support-coordinator-53, NEW-support-coordinator-54, NEW-support-coordinator-55]
status: current
last_verified: 444becf
---

# Case notes, goals and reports

Four sections of the support-coordination workspace hold the record of your work with each participant:
**Case notes**, **Goals** and **Report builder** under **Coordination**, and **My billing** under
**Finance**. You write a case note after each contact or piece of work, with the time it took. Billable
time becomes a draft entry that the participant's provider bills; nothing is paid when you save the
note. You keep each goal's status and progress up to date, and you compile progress reports from those
records. The report builder doesn't save a report or send it to the NDIA: you print it or save it as a
PDF and send it on yourself.

## Write a case note and bill your time

### What it's for
Record what you did for a participant and how long it took; billable time becomes a draft Coordination of Supports (07_002) entry.
Use it after every contact with a participant or piece of work for them.

### Who can do this
- Any active member of an approved support-coordination firm, for a participant engaged with the firm
  for support coordination. There's no owner or admin restriction: the server checks your membership
  and the participant's engagement each time you save.
- Participants your firm only plan-manages don't appear here, and firms that only do plan management
  have no **Case notes** section.

### Before you start
- The participant must be engaged with your firm for support coordination. Only those participants appear as buttons at the top of **Case notes**.
- Know how long the work took, in hours. The hours box takes decimals, up to 10 hours, and starts at 0.3.
- Check the note before you click **Add**. You can't edit or delete a case note afterwards, and a billable note's draft entry stays in **My billing**.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | In the left rail, click **Case notes**. |
| A member of the firm, on a phone | Choose **Case notes** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, click **Case notes** under **Coordination**. |

Page: `/entity?s=notes`

### Steps
1. Open **Case notes**. `→ /entity?s=notes`
2. Click the participant's name at the top of the section.
3. Type the note in the **Add a case note…** box.
4. To link the note to one of the participant's goals, choose the goal in the list that shows **No goal**.
5. Type the time in hours in the box marked h.
6. Leave the button next to it on **Billable** for time you bill, or click it so it reads **Non-billable**.
7. Click **Add**, or press Enter.

### What you see after
- "Note saved — {hours} h billable to support coordination", followed by "(draft for the provider to approve)" — for a billable note. The time is rounded to a tenth of an hour, and a draft entry for that time appears in **My billing**.
- "Note saved" — for a non-billable note.
- The note appears at the top of the list, marked "Linked: {goal}" or "Not linked to a goal", with the time, your name, the date and a **Billable** or **Non-billable** tag.
- The line under the section title updates: "This month: {hours} billable · {hours} non-billable." It adds up only your own case notes since the start of this month, across all participants.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter the time in hours, up to 10." | The hours box is empty, zero, not a number, or more than 10. **Add** stays greyed out. | Type the time in hours, above 0 and no more than 10. |
| "You don't have access to this request." | The note wasn't saved: your firm is no longer engaged with this participant for support coordination, or your membership or the firm isn't active. | Refresh the page. If the participant is still listed, contact your firm's owner or Protector & Care support. |
| "That goal isn't on this participant's plan." | The goal you picked was removed from the participant's plan after the page loaded. | Refresh the page, then pick the goal again or choose **No goal**. |
| "No case notes for this participant yet." | There are no notes yet, or the notes couldn't be read: the list shows the same message for both. When the notes couldn't be read, the pop-up "Couldn't load some data on this page" appears as well. | Refresh the page. |
| "Couldn't load some data on this page" | Something on the page couldn't be read, so a list may look empty when it isn't. The line under the message gives the reason and warns that what you see may be incomplete. | Refresh the page before you rely on an empty list. If it keeps happening, contact Protector & Care support and quote the message. |

### Rules behind it
- A note can be added only by an active member of an active support-coordination firm, for a participant with an active support-coordination engagement with that firm. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"where pe.participant_id = _participant_id and pe.service_kind = 'sc' and pe.status = 'active'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"if v_entity is null then raise exception 'not_authorised'; end if;"`
- **Add** stays greyed out until the note has at least 3 characters and the time is above 0 and no more than 10 hours (600 minutes). The server applies the same limits. Every note needs a time, billable or not. — *Source:* `src/components/entities/sc/ScSections.tsx` · `"const hoursBad = !(minutes > 0 && minutes <= 600);"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"if _minutes is null or _minutes <= 0 or _minutes > 600 then raise exception 'invalid_duration'; end if;"`
- Billable time becomes a draft entry under NDIS line item 07_002_0106_8_3, priced at that item's national price limit on the day you save the note, multiplied by the time. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"v_item constant text := '07_002_0106_8_3'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"public.ndis_price_cap(v_item, 'national', current_date)"`
- The entry is recorded as NDIS coordination for every participant, including aged-care participants. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"values (v_tenant, _participant_id, v_uid, 'ndis', v_item,"`
- If no price limit can be found, the entry is saved with a rate of zero, and the provider can't bill an entry worth nothing. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"exception when others then v_price := 0;"` ; `src/lib/coordination-billing.ts` · `"if (!(total > 0)) return { ok: false, error: "unpriced" };"`
- The participant's provider bills the draft, not you. Billing it creates an invoice, takes the amount off the participant's coordination budget and marks the entry billed, so draft time doesn't reduce the budget until then. — *Source:* `src/lib/coordination-billing.ts` · `"Debit the Coordination funding bucket"` ; `src/lib/coordination-billing.ts` · `"status: "billed", invoice_id: invoice.id"`
- The list shows your firm's notes for the participant, newest first, up to 200, including progress notes added from **Goals**. Notes written by the provider's staff aren't shown. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where n.client_id = _participant_id and n.delivered_by_entity_id = v_entity"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"order by n.created_at desc limit 200;"`
- The month line counts only case notes you wrote yourself, from the start of the calendar month in Sydney time. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"n.author_id = auth.uid()::text and n.note_type = 'case_note'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"date_trunc('month', now() at time zone 'Australia/Sydney')"`

### Not available
> There's no phone app for support-coordination firms. The coordinator phone app and the Coordination page are for coordinators employed inside a provider's organisation. On a phone, open the workspace in your browser and choose **Case notes** in the section list. (GAP-074)
>
> Billable time for an aged-care participant is still recorded as NDIS support coordination (07_002_0106_8_3). Check with the participant's provider before you bill time for an aged-care participant. (NEW-support-coordinator-51)
>
> You can't edit or delete a case note, or withdraw the draft entry a billable note creates. If you marked a note **Billable** by mistake, tell the participant's provider before they bill it. (NEW-support-coordinator-53)

### Related
- Guide `sc-my-billing` · [See your coordination billing](#see-your-coordination-billing)
- Guide `sc-goal-progress` · [Update goal progress](#update-goal-progress)
- [Home](home.md#triage-your-day-from-home)

### Help guide
```help-guide
id: sc-case-note-billable
version: 1
keywords: [case note, billable, time, bill coordination, billable case note, write case note, notes, hours, non-billable, 07_002]
personas: [support_coordinator]
entitySection: notes
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=notes
```

## Update goal progress

### What it's for
Record where a participant is up to with a goal on their plan: its status, a progress percentage and an optional note.
The same section shows the notes linked to each goal, including what workers recorded on shifts.

### Who can do this
- Any active member of an approved support-coordination firm, for a participant engaged with the firm
  for support coordination. The server checks your membership and the engagement each time you save.

### Before you start
- The participant's care plan must have goals. You can't add, rename or remove goals here: they come from the participant's care plan.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | In the left rail, click **Goals**. |
| A member of the firm, on a phone | Choose **Goals** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, click **Goals** under **Coordination**. |

Page: `/entity?s=goals`

### Steps
1. Open **Goals**. `→ /entity?s=goals`
2. Click the participant's name at the top of the section.
3. Find the goal under its plan area and click **Update**.
4. Choose the status: **Not started**, **Progressing**, **On track**, **At risk**, **Achieved** or **Discontinued**.
5. Type a number from 0 to 100 in **Progress %**.
6. If you want to, type what you saw or heard in **What progress did you see or hear about? (optional)**.
7. Click **Save**.

### What you see after
- "Goal progress saved" — the goal's tag and progress bar change. The bar of its plan area shows the average of the percentages its goals have.
- "Progress note linked to the goal" — when you typed a note of at least 3 characters. The note appears under **Progress timeline**, and in **Case notes** as a non-billable note with no time.
- A plan area's tag reads **At risk** if any of its goals is at risk, **Achieved** when all of them are achieved, and **On track** otherwise.
- Goals with no plan area are grouped under **Other goals**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Progress is a percentage from 0 to 100." | The progress box holds something other than a number from 0 to 100. **Save** stays greyed out. | Type a number from 0 to 100, or clear the box. |
| "That goal isn't on this participant's plan." | The goal was removed from the plan after the page loaded. | Refresh the page. |
| "You don't have access to this request." | Nothing was saved: your firm is no longer engaged with this participant for support coordination, or your membership or the firm isn't active. | Refresh the page. If it keeps happening, contact your firm's owner or Protector & Care support. |
| "No plan goals are recorded for this participant yet." | The plan has no goals, or the goals couldn't be read: the section shows the same message for both. When the goals couldn't be read, the pop-up "Couldn't load some data on this page" appears as well. | Refresh the page. If the goals are still missing, ask the participant's provider to add them to the care plan. |

### Rules behind it
- The status and percentage are saved on the goal in the participant's care plan itself, not on a copy kept by your firm. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"update public.care_plan_goals g set status = coalesce(_status, g.status), progress_pct = coalesce(_progress_pct, g.progress_pct), updated_at = now()"`
- If you leave **Progress %** empty, the percentage already saved stays; you can't clear it back to blank. A decimal is rounded to a whole number. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"pct: pct === "" ? null : Math.round(Number(pct))"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"progress_pct = coalesce(_progress_pct, g.progress_pct)"`
- **Save** always saves the status shown. The list starts at the goal's current status, or at **Progressing** when the goal's status isn't one of the six. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"GOAL_STATUSES.some((s) => s.value === goal.status) ? goal.status : "in_progress""`
- A progress note shorter than 3 characters isn't saved; the status and percentage still are. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"if (note.trim().length >= 3) await logNote.mutateAsync"`
- The goals come from every care plan on the participant's record, the active plan first. Goals dismissed when a plan was reviewed are left out. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"coalesce(g.review_status, 'active') <> 'dismissed'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"order by (cp.status = 'active') desc, cp.plan_start_date desc nulls last, g.created_at;"`
- Each goal carries its 20 most recent linked notes, whoever wrote them, including workers' shift records. **Progress timeline** shows the 12 newest across all goals and marks notes from shifts "(shift record)". — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where n0.related_goal_id = g.id order by n0.created_at desc limit 20"` ; `src/lib/sc-workspace.ts` · `"export function goalTimeline(goals: ScGoal[], limit = 12)"`

### Not available
> **Save** always saves the status shown in the list. For a goal whose status isn't one of the six, the list starts at **Progressing**, so saving only a percentage or a note changes that goal to **Progressing**. Choose the right status before you click **Save**. (NEW-support-coordinator-52)

### Related
- Guide `sc-case-note-billable` · [Write a case note and bill your time](#write-a-case-note-and-bill-your-time)
- Guide `sc-compile-report` · [Compile an NDIA progress report](#compile-an-ndia-progress-report)

### Help guide
```help-guide
id: sc-goal-progress
version: 1
keywords: [goals, progress, at risk, achieved, goal progress, update goal, progress note, on track, goal status]
personas: [support_coordinator]
entitySection: goals
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=goals
```

## Compile an NDIA progress report

### What it's for
Draft an 8-week progress, mid-term review or reassessment report from a participant's goals, shifts and budgets, then edit and print it.
The builder doesn't save the report or send it anywhere: you print it or save it as a PDF and send it on
yourself.

### Who can do this
- Any active member of an approved support-coordination firm, for a participant engaged with the firm
  for support coordination. Records are read only for those participants.

### Before you start
- Have your recommendations ready: the builder leaves **Recommendations** blank for you to write.
- Finish the report in one sitting. Choosing another participant, report type or section, or leaving the section, clears the draft and your edits.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | In the left rail, click **Report builder**. |
| A member of the firm, on a phone | Choose **Report builder** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, click **Report builder** under **Coordination**. |

Page: `/entity?s=reports`

### Steps
1. Open **Report builder**. `→ /entity?s=reports`
2. Click the participant's name at the top of the section.
3. Click the report type: **8-week progress**, **Mid-term review** or **Reassessment**.
4. Under **Sections to include**, click the sections to add or remove. All but **Risks & incidents** are selected at the start.
5. Click **Compile report**.
6. Read each section of the draft and edit the text in its box, including your own text under **Recommendations**.
7. Click **Print / save as PDF**, then print the report or save it as a PDF from your browser's print window.

### What you see after
- "Report compiled from records — review below" — the draft appears below the buttons, headed with the report type and the participant's name.
- The line under the heading reads "Compiled {date} · {author} · period {from} – {to} · draft for review before submission". An **8-week progress** report covers the last 8 weeks; a **Mid-term review** or **Reassessment** covers the plan start date to today.
- Each section is filled from the records: **Goals & progress** lists each goal with its status and latest note; **Supports delivered** counts completed shifts, their hours, the workers and any cancelled shifts in the period; **Budget utilisation** shows how much of the plan has elapsed and each support category's spending; **Risks & incidents** gives only the number of incidents recorded in the period.
- When there is nothing to report, a section reads "No plan goals are recorded for this participant.", "No completed shifts are recorded in this period.", "No funding categories are loaded for this plan." or "No incidents recorded in this period."
- The printed copy shows the report text without the buttons and edit boxes.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No participants have chosen your service yet." | No participant is engaged with your firm for support coordination, so there is no one to report on. | Ask Protector & Care to record your firm for each participant who has chosen you. Accepting a provider's referral in **RFS inbox** also links the participant. |
| "Loading records…" | Shown on the greyed-out button: the participant's goals, shifts and budgets are still loading. | Wait until the button reads **Compile report**. |
| "No completed shifts are recorded in this period." | No completed shift falls inside the report period, or the shifts couldn't be read: the builder compiles from whatever it could read. When a read failed, the pop-up "Couldn't load some data on this page" appeared as well. | Check the report type, then refresh the page and click **Compile report** again. |

### Rules behind it
- An 8-week progress report covers the 56 days up to today. The other types run from the plan start date to today, or cover the last 56 days when there is no plan start date. — *Source:* `src/lib/sc-workspace.ts` · `"if (type === "8-week progress" || !planStart) {"` ; `src/lib/sc-workspace.ts` · `"d.setUTCDate(d.getUTCDate() - 56);"`
- **Compile report** stays greyed out while the records load and when no section is selected. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"disabled={loading || sections.length === 0}"`
- **Supports delivered** counts the participant's completed shifts in the period, their hours and the number of different workers, and also the cancelled shifts. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"count(distinct employee_id) filter (where status = 'completed')::int,"` ; `supabase/migrations/20260926110000_sc_workspace.sql` · `"count(*) filter (where status = 'cancelled')::int,"`
- **Risks & incidents** counts the incidents recorded for the participant whose date falls in the period. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"coalesce(i.occurred_at, i.created_at)::date between _from and _to"`
- The builder never writes **Recommendations**; that section starts empty. — *Source:* `src/lib/sc-workspace.ts` · `"Recommendations are left for the"`
- Nothing is saved or sent. The draft exists only on your screen, and changing the participant, report type or sections clears it. **Print / save as PDF** opens your browser's print window. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"const reset = () => setCompiled(null);"` ; `src/components/entities/sc/ScWorkspaceSections.tsx` · `"onClick={() => window.print()}"`
- Records are read only for a participant engaged with your firm for support coordination. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"if public._sc_entity_for(_participant_id, auth.uid()) is null then return; end if;"`

### Not available
> When incidents were recorded, **Risks & incidents** tells the reader to "see the incident register for detail and outcomes", but your workspace has no incident register. Rewrite that sentence before you print. (NEW-support-coordinator-54)
>
> The builder compiles, and shows "Report compiled from records — review below", even when some records couldn't be read: a section then reads as if there were nothing to report. The only sign is the pop-up "Couldn't load some data on this page" when the records failed to load. If you saw it, or a section looks empty when it shouldn't be, refresh the page and compile again. (NEW-support-coordinator-55)

### Related
- Guide `sc-goal-progress` · [Update goal progress](#update-goal-progress)
- Guide `sc-case-note-billable` · [Write a case note and bill your time](#write-a-case-note-and-bill-your-time)

### Help guide
```help-guide
id: sc-compile-report
version: 1
keywords: [report, 8-week, progress report, reassessment, mid-term review, ndia report, report builder, print report, pdf]
personas: [support_coordinator]
entitySection: reports
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=reports
```

## See your coordination billing

### What it's for
See the support-coordination time your firm has billed against participants' coordination budgets, and whether each entry is on an invoice yet.
The section is read-only: entries come from billable case notes.

### Who can do this
- Any active member of an approved support-coordination firm. Every member sees the whole team's
  entries, not only their own.

### Before you start
Nothing is needed. Entries appear once someone in your firm adds a billable case note.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | In the left rail, click **My billing** under **Finance**. |
| A member of the firm, on a phone | Choose **My billing** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, click **My billing** under **Finance**. |

Page: `/entity?s=billing`

### Steps
1. Open **My billing**. `→ /entity?s=billing`
2. Read the four totals: **Not yet invoiced**, **On an invoice**, **Coordination time billed** and **Entries**.
3. In the table, find the entry by its **Date**, **Participant** and **Coordinator**.
4. Check **Status** and **Invoice** to see whether the participant's provider has billed it.

### What you see after
- **Not yet invoiced** adds up the entries that aren't on an invoice, and **On an invoice** adds up those that are. **Coordination time billed** is the time of all entries, invoiced or not, and **Entries** counts them.
- **Status** shows draft until the participant's provider bills the entry, then billed. **Invoice** shows **Not invoiced**, or the invoice number with the invoice's status under it.
- Each row shows the **Line item**, the **Time** in hours, the hourly **Rate** and the **Amount**. A billable case note shows **L2 Coordination of Supports** with "Support Coordination — case note ({minutes} min)".
- "No coordination time has been billed yet." — no one in your firm has billed time for a participant currently engaged with your firm.
- An entry stays draft until the participant's provider bills it. An entry with a zero **Rate** can't be billed: contact the participant's provider about it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load your coordination billing: {message}" | The entries couldn't be read. | Refresh the page. If it keeps happening, contact Protector & Care support and quote the message. |

### Rules behind it
- You see the entries logged by any active member of your firm, for participants actively engaged with the firm, while you are an active member yourself. When an engagement ends, or the member who logged the time leaves, those entries drop out of the list. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"the coordinator who logged the time belongs to this entity"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"the participant is actively engaged with this entity"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"and the CALLER belongs to that same entity"`
- No amount is shown as paid to you: payment follows the invoice, so the invoice's status is the real position. — *Source:* `src/components/entities/CoordinationBillingPanel.tsx` · `"Coordination payment follows the invoice being processed by Protector & Care"`
- When the provider bills an entry, an invoice is created, the amount comes off the participant's coordination budget, and the entry is marked billed with the invoice attached. — *Source:* `src/lib/coordination-billing.ts` · `"Debit the Coordination funding bucket"` ; `src/lib/coordination-billing.ts` · `"status: "billed", invoice_id: invoice.id"`
- **Line item** shows the name of the NDIS item rather than its code: 07_002_0106_8_3 reads **L2 Coordination of Supports**. — *Source:* `src/components/entities/CoordinationBillingPanel.tsx` · `""07_002_0106_8_3": "L2 Coordination of Supports","`
- **My billing** appears only for firms that do support coordination. — *Source:* `src/lib/entity-sections.ts` · `"{ id: "billing", label: "My billing", group: "Finance""` ; `src/pages/EntityPortal.tsx` · `"const hasSC = entities.some((e) => e.entity_type === "support_coordination");"`

### Related
- Guide `sc-case-note-billable` · [Write a case note and bill your time](#write-a-case-note-and-bill-your-time)
- [Home](home.md#triage-your-day-from-home)

### Help guide
```help-guide
id: sc-my-billing
version: 1
keywords: [my billing, coordination billing, invoiced, not yet invoiced, billed time, invoice, draft entry, coordination time]
personas: [support_coordinator]
entitySection: billing
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=billing
```
