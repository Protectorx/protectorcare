---
title: Incidents and reportable incidents
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: []
routes:
  - /client-management?tab=incidents
  - /admin/reportable-incidents
  - /regulatory-notifications
  - /regulatory-notifications/:id
sources:
  - src/components/client-management/IncidentsTab.tsx
  - src/pages/admin/ReportableIncidents.tsx
  - src/pages/RegulatoryNotifications.tsx
  - src/lib/admin-design.ts
  - src/pages/ClientManagement.tsx
  - src/components/AppSidebar.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/lib/form-feedback.ts
  - src/lib/approval-engine.ts
  - src/hooks/use-print-document.ts
  - supabase/functions/print-document/index.ts
  - src/lib/approval-completions.ts
  - src/pages/OpsInbox.tsx
  - supabase/migrations/20260811130000_phase1_incident_regulator_config.sql
  - supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20260803130000_regulatory_deadline_escalation.sql
  - supabase/migrations/20260930020000_participant_family_gaps.sql
  - supabase/migrations/20260430143043_bb666a95-9aa0-4f3c-8c78-e61f85e84946.sql
  - supabase/migrations/20261029152000_external_ids_and_audit_ties.sql
covers: [INC-01, INC-02, INC-03, reportable-incident]
gaps: [GAP-016, NEW-staff-admin-compliance-11, NEW-staff-admin-compliance-12, NEW-staff-admin-compliance-13, NEW-staff-admin-compliance-14, NEW-staff-admin-compliance-15, NEW-staff-admin-compliance-16, NEW-staff-admin-compliance-18, NEW-staff-admin-compliance-19]
status: current
last_verified: 444becf
---

# Incidents and reportable incidents

Record what happened to a participant, work the incident through to closed, and keep track of the
incidents a regulator must be told about. Every incident is recorded on the **Incidents** tab of Client
Management. An incident that is reportable is given a notice with a due date in the regulatory queue, and
the NDIS Commission builder records a reportable incident and starts its notice clock in one go.
ProtectorCare sends nothing to the NDIS Commission or the Aged Care Quality and Safety Commission: you
lodge the notice in the regulator's own system, then record its reference here. The notice windows on
this page are quoted from the code and are flagged for a domain reviewer's check (owner decision D8).

## Report and work an incident

### What it's for
Record an incident about a participant, then investigate, resolve and close it. The incident register
keeps the description, the action taken, who investigated and how it was resolved.

### Who can do this
- Platform admins, company admins and managers. The Client Management page admits only these roles, so
  employees and viewers can't open it.

### Before you start
- The participant must already be a client. Until one is added, the **Client** list shows **No clients yet — add a client first**.
- Know when key personnel first became aware of the incident. The notification clock runs from that moment, not from when you save the report.
- A type marked *reportable (NDIS)* or *reportable (SIRS)*, or a high or critical severity, makes the incident reportable, and a regulator deadline starts.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Clinical** → **Incidents** |
| Manager | No sidebar entry (GAP-016). Press Ctrl+K (⌘K on a Mac) → **Navigation** → **Client Management**, then **Clinical** → **Incidents**, or use the guide's Take me there link |

Page: `/client-management?tab=incidents` · Tab: **Incidents** (`?tab=incidents`)

### Steps
1. Open Client Management and choose **Clinical** → **Incidents** in the page's menu. `→ /client-management?tab=incidents`
2. Click **Report Incident**.
3. In **Client**, choose the participant.
4. Leave **Programme** on **Detect from the participant's plan**, or choose **NDIS** or **Aged care** if you know which programme the incident belongs to.
5. Choose the **Type** and the **Severity**.
6. Check **When did key personnel become aware?** and correct it if you are recording the incident after the fact.
7. Describe what happened in **Description** (at least 10 characters).
8. Fill in **Immediate Action Taken** and **Reported To** if you can.
9. If follow-up is needed, turn on **Follow-up Required** and type the **Follow-up Notes**.
10. Click **Submit Incident Report**.
11. When you start looking into it, click **Investigate** on the incident.
12. Click the incident to open its details, and choose the person investigating in **Assign To Manager**.
13. Type what was done in **Resolution Notes** (at least 20 characters), then click outside the box to save it.
14. Click **Resolve**.
15. When nothing more is needed, click **Close**.

### What you see after
- A green message confirms the incident is reported. The form closes and the incident is at the top of the list with the status *Open*.
- A reportable incident whose programme is known shows **Routed to regulator**. A notice with its due date is added to **Regulatory Notifications**, and the organisation's managers and admins get a notification. Nothing is sent to the regulator: lodge the notice in the regulator's own system, then record its reference on **Regulatory Notifications**.
- A reportable incident whose programme can't be worked out shows **Needs triage — NOT reported**, and no deadline runs until you confirm the programme. See [Route a reportable incident to its regulator](#route-a-reportable-incident-to-its-regulator).
- "Status updated" — after **Investigate**, **Resolve** or **Close**, the status changes to *Investigating*, *Resolved* or *Closed*.
- "Updated" — the person you chose, or the notes you typed, are saved.
- Family members with approved access to the participant's family portal get a short in-app notice that an incident was reported, with no details.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No clients yet — add a client first" | Your organisation has no clients yet. | Add the participant as a client first. |
| "{field} is required" | A required box is empty: **Client** or **Description**. The message names it. | Fill in the box it names. |
| "{field} must be at least {n} characters" | The description is shorter than 10 characters. | Describe what happened in more detail. |
| "{field} cannot be in the future" | The awareness time is later than now. | Set the time key personnel actually became aware. |
| "Please fix the {n} highlighted fields" | More than one box needs fixing. | Fix each box that has a red message under it. |
| "To resolve: {what is missing}." | **Resolve** stays greyed out until someone is assigned and the resolution notes have 20 characters or more. | Choose someone in **Assign To Manager**, type the notes, then click outside the box so they save. |
| "This incident is awaiting triage — confirm the programme and regulator before resolving it" | The incident is held for triage. | Click **Needs triage**, confirm the programme in **Confirm programme…**, then resolve. |
| "A regulator notification for this incident is still outstanding — lodge it (or withdraw it) before resolving" | Its regulator notice is still pending or overdue. | Lodge the notice with the regulator and record its reference on **Regulatory Notifications**, then resolve. |

### Rules behind it
- If you leave the programme on detect, the server uses the participant's current programme. When the participant holds both an NDIS plan and an aged-care package at the same time, or no programme can be worked out, a reportable incident is held for triage instead of going to a regulator. — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"incident cannot be tied to one"` ; `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"new.triage_status := 'needs_triage';"`
- An incident whose type isn't one of the programme's reportable types is still treated as reportable when its severity is high or critical. — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"v_reportable := new.severity in ('critical','high','serious');"`
- The deadline is worked out from the awareness time you enter, not from when the record is saved. — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"coalesce(new.became_aware_at, new.reported_at, now())"`
- NDIS notices are due within 24 hours (priority 1) or 5 business days (priority 2). Aged-care (SIRS) notices are due within 24 hours or 30 days, and the code marks the aged-care windows as not yet verified. Flagged for domain review (D8). — *Source:* `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` · `"'NDIS reportable incident — immediate notification'"` ; `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` · `"'NDIS reportable incident — 5 business days'"` ; `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` · `"'SIRS Priority 2 — 30 days'"`
- When a reportable incident is routed, every manager and admin in the organisation gets a notification that links to the regulatory queue. — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"format('Reportable incident — notify %s', upper(v_rule.regulator))"`
- The server refuses to resolve an incident that is unassigned, has fewer than 20 characters of resolution notes, is awaiting triage, or still has a pending or overdue regulator notice. — *Source:* `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` · `"Incident must be assigned before resolving"` ; `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` · `"A regulator notification for this incident is still outstanding"`
- Approved family-portal users for the participant are told an incident was reported. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"'Incident reported — '"`

### Not available
> There is no way to withdraw a regulator notice, although the error on **Resolve** says "lodge it (or withdraw it)". An incident whose notice was raised by mistake can't be resolved until its notice is marked submitted (NEW-staff-admin-compliance-13). On a notice raised from the **Incidents** tab, the priority badge on **Regulatory Notifications** and the time in the alert follow the severity you chose, while the due date follows the incident type. Go by the due date (NEW-staff-admin-compliance-15).

### Related
- Guide `triage-incident-programme` · [Route a reportable incident to its regulator](#route-a-reportable-incident-to-its-regulator)
- [Send an incident for approval](#send-an-incident-for-approval)
- [Complete a regulator notice and record lodgement](#complete-a-regulator-notice-and-record-lodgement)

### Help guide
```help-guide
id: report-incident
version: 1
keywords: [incident, report incident, investigate, resolve, close incident, incident register]
roles: [platform_admin, company_admin, manager]
modules: []
surface: desktop
route: /client-management?tab=incidents
```

## Send an incident for approval

### What it's for
Route an open incident through your organisation's incident approval workflow. Use it when your
procedures need someone else to sign off an incident.

### Who can do this
- Platform admins, company admins and managers, on an incident that is *Open* or *Investigating*.

### Before you start
- The Approvals module must be switched on, and an active approval workflow for incidents must exist. Otherwise **Send for approval** is greyed out and a note above the list says why.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management**, then **Clinical** → **Incidents** |
| Manager | No sidebar entry (GAP-016). Ctrl+K (⌘K on a Mac) → **Navigation** → **Client Management**, then **Clinical** → **Incidents** |

Page: `/client-management?tab=incidents` · Tab: **Incidents** (`?tab=incidents`)

### Steps
1. Open Client Management and choose **Clinical** → **Incidents**. `→ /client-management?tab=incidents`
2. On the incident, click **Send for approval**.

### What you see after
- "Sent for approval — track it in Approvals → My approvals" — the incident is waiting on the first step of the workflow.
- The final decision is recorded only in Approvals. Approving or rejecting doesn't change the incident's status on the **Incidents** tab, so keep working the incident (investigate, resolve, close) as usual.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "the Approvals module isn't switched on for your organisation" | The note above the list explains why **Send for approval** is greyed out. | Ask a company admin to switch the Approvals module on. Recording, investigating and closing still work. |
| "no active incident approval workflow has been set up yet" | The Approvals module is on, but no incident workflow is active. | Ask a company admin to set one up under Approvals → Workflows. |
| "No incident approval workflow configured — set one in Approvals → Workflows" | The workflow could not be started, for example because it was switched off after the page loaded. | Refresh the page, then ask a company admin to check the incident workflow. |

### Rules behind it
- Before you click, the page checks for an active approval workflow for incidents. — *Source:* `src/components/client-management/IncidentsTab.tsx` · `".eq("entity_type", "incident").eq("active", true)"`
- Only incidents that are *Open* or *Investigating* show the button. — *Source:* `src/components/client-management/IncidentsTab.tsx` · `"inc.status === "open" || inc.status === "investigating""`
- If no workflow matches, the server starts nothing, and any failure is shown as "no workflow configured". — *Source:* `supabase/migrations/20261029152000_external_ids_and_audit_ties.sql` · `"IF v_wf.id IS NULL THEN RETURN NULL; END IF;"` ; `src/lib/approval-engine.ts` · `"return (data as string | null) ?? null;"`
- When the workflow finishes, nothing on the incident changes: the approval itself is the record. — *Source:* `src/lib/approval-completions.ts` · `"Other entity types (e.g. incident): the approval_instance IS the record; no cascade."`

### Related
- [Report and work an incident](#report-and-work-an-incident)

## Print an incident report

### What it's for
Print an incident's report, or save it as a PDF from your browser's print window.

### Who can do this
- Platform admins, company admins and managers.

### Before you start
- Allow pop-ups for ProtectorCare in your browser. The report opens in a new tab.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management**, then **Clinical** → **Incidents** |
| Manager | No sidebar entry (GAP-016). Ctrl+K (⌘K on a Mac) → **Navigation** → **Client Management**, then **Clinical** → **Incidents** |

Page: `/client-management?tab=incidents` · Tab: **Incidents** (`?tab=incidents`)

### Steps
1. Open Client Management and choose **Clinical** → **Incidents**. `→ /client-management?tab=incidents`
2. On the incident, click **Print**.
3. Print or save the report from the print window in the new tab.

### What you see after
- A new tab opens with the incident report, then your browser's print window.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pop-up blocked — allow pop-ups for this site to print." | Your browser stopped the new tab. | Allow pop-ups for this site, then click **Print** again. |
| "Print failed" | The report could not be built. The message underneath gives the reason. | Try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- Each print is recorded in the print log when the report is built. The record is best effort: if writing it fails, the report is still returned, so a print can go unrecorded. — *Source:* `supabase/functions/print-document/index.ts` · `"// Best-effort audit — record EVERY print regardless of branch."` ; `supabase/functions/print-document/index.ts` · `"log.warn("print_jobs insert failed""`

### Related
- [Report and work an incident](#report-and-work-an-incident)

## Route a reportable incident to its regulator

### What it's for
Confirm which programme a held reportable incident belongs to, so ProtectorCare creates its regulator notice
and starts the deadline. Until you do, the incident has no notice and no deadline. Either way ProtectorCare
sends nothing to the regulator: you lodge the notice in the regulator's own system.

### Who can do this
- Platform admins, company admins and managers.

### Before you start
- Held incidents show **Needs triage — NOT reported**, and a red banner above the list says how many are awaiting triage.
- No deadline is running for a held incident, so confirm its programme straight away.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management**, then **Clinical** → **Incidents** |
| Manager | No sidebar entry (GAP-016). Ctrl+K (⌘K on a Mac) → **Navigation** → **Client Management**, then **Clinical** → **Incidents**, or use the guide's Take me there link |

Page: `/client-management?tab=incidents` · Tab: **Incidents** (`?tab=incidents`)

### Steps
1. Open Client Management and choose **Clinical** → **Incidents**. `→ /client-management?tab=incidents`
2. Click **Show them** in the red banner, or click **Needs triage**.
3. On each incident, open **Confirm programme…** and choose **NDIS — NDIS Commission** or **Aged care — ACQSC (SIRS)**.
4. Click **Needs triage** again to go back to every incident.

### What you see after
- "Programme confirmed — the incident has been routed and its deadline calculated." — the incident shows **Routed to regulator**, and its notice is added to **Regulatory Notifications**.
- The organisation's managers and admins get a notification about the new notice.
- Nothing is sent to the regulator. Lodge the notice in the regulator's own system, then record its reference on **Regulatory Notifications**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Could not classify the incident" | The programme could not be saved. | Try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- An incident is held when the participant holds engagements in both programmes at once, when no programme can be worked out, or when no regulator rule is set up for its programme and priority. — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"incident cannot be tied to one"` ; `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"no regulator rule configured for %s priority %s"`
- Confirming the programme runs the routing again, and the deadline counts from the awareness time recorded on the incident, not from when you confirm. — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"before insert or update of program, incident_type"` ; `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"coalesce(new.became_aware_at, new.reported_at, now())"`
- Choose the programme that matches the incident's type. An NDIS type confirmed as aged care (or the other way round) is judged on severity alone, and at low or medium severity it stops being reportable. — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"v_reportable := new.severity in ('critical','high','serious');"` ; `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"new.triage_status := 'not_required';"`

### Not available
> The "Reportable incident needs triage — NOT yet routed" notification links to **Regulatory Notifications**, but a held incident has no notice yet, so it isn't listed there. Confirm the programme on the **Incidents** tab instead (NEW-staff-admin-compliance-14).

### Related
- Guide `report-incident` · [Report and work an incident](#report-and-work-an-incident)

### Help guide
```help-guide
id: triage-incident-programme
version: 1
keywords: [triage, needs triage, programme, sirs, regulator, route incident]
roles: [platform_admin, company_admin, manager]
modules: []
surface: desktop
route: /client-management?tab=incidents
```

## Record a reportable incident for the NDIS Commission

### What it's for
Build the NDIS Commission report for a reportable incident, start the notice clock, and record the
Commission's reference once you have lodged it. The notice window follows from the incident type.

### Who can do this
- Platform admins, company admins and managers. The page admits only these roles, and the server records
  the incident only for these roles and only for a participant in your organisation.

### Before you start
- Know when you became aware of the incident. The clock runs from that moment.
- The participant must be an active client.
- You lodge the notification with the NDIS Commission yourself. ProtectorCare records it, tracks the deadline and keeps the Commission's reference.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Reportable incidents** |
| Manager | No sidebar entry (GAP-016). Use the guide's Take me there link |

Page: `/admin/reportable-incidents`

### Steps
1. Open **Reportable incidents**. `→ /admin/reportable-incidents`
2. Under **Incident type**, click the type. The notice window appears underneath.
3. Under **Participant**, click the participant. Type in **Search participants…** if they aren't shown.
4. Set **When you became aware**.
5. Type what happened in the large box (**What happened, when, who was involved, immediate actions taken…**).
6. Click **Build Commission report** and check the summary.
7. Click **Record & start the notice clock**.
8. Click **Open the Commission portal** and lodge the notification with the NDIS Commission.
9. Back in ProtectorCare, click **Complete notice & record lodgement**. `→ /regulatory-notifications`
10. On the notice's row, click **s20 notification**.
11. Fill in the seven fields, or click **Save draft** to finish later.
12. Type the Commission's reference in **Reference number**, then click **Submit**.

### What you see after
- "Recorded — notify the Commission by {due}. Audit-logged." — the incident appears under **Recorded reportable incidents** with the status **Notice pending**, and its notice is on **Regulatory Notifications**.
- "Marked as submitted" — the notice is recorded as lodged, and the incident's row shows **Lodged** with the reference.
- "Regulatory report due soon" and "Regulatory report OVERDUE" — managers and company admins are reminded 6 hours before a 24-hour notice is due (2 days before a 5-business-day notice), and again when it passes. To see which notices are past their deadline, check the **Overdue** count on **Regulatory Notifications**.
- Click **New report** to record another incident.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pick a type and participant first" | No incident type or no participant is selected. | Click a type and a participant. |
| "Describe what happened first" | The description box is empty. | Describe what happened. |
| "No active participants match." | No active client matches your search. | Check the spelling. Only active clients are listed. |
| "Pick a participant from your organisation." | The participant isn't one of your organisation's clients. | Choose the participant again. |
| "Pick an incident type." | The server didn't recognise the incident type. | Click a type again, then build the report again. |
| "Describe what happened." | The server received an empty description. | Describe what happened. |
| "The time you became aware can't be in the future." | The awareness time is later than now. | Set the time you actually became aware. |
| "You don't have permission to do that." | Your login isn't a manager or admin of this organisation. | Ask a company admin. |
| "Reference number is required" | **Reference number** is empty. | Type the Commission's reference. |
| "The s20 notification is incomplete" | One or more of the seven fields is empty. The message lists them. | Fill them in, or click **Save draft** and finish later. |

### Rules behind it
- Death, Serious injury, Abuse or neglect, Unlawful contact and Sexual misconduct must be notified within 24 hours. Unauthorised restrictive practice must be notified within 5 business days. The code marks this split by type as not yet checked against the Rules. Flagged for domain review (D8). — *Source:* `src/lib/admin-design.ts` · `"{ code: "unauthorised_restrictive_practice", label: "Unauthorised restrictive practice", priority: 2 }"` ; `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` · `"NDIS Rules 2018 (categories); priority UNVERIFIED"`
- Business days skip weekends and public holidays, and the deadline keeps the time of day you became aware. — *Source:* `supabase/migrations/20260811130000_phase1_incident_regulator_config.sql` · `"skipping weekends and public holidays"`
- The builder records the incident as an NDIS incident, with critical severity for a 24-hour type and high for a 5-business-day type, and writes an audit-log entry. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"case when v_cat.priority = 1 then 'critical' else 'high' end"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'reportable_incident_recorded'"`
- **Recorded reportable incidents** lists your organisation's 50 most recent reportable NDIS incidents, including those reported on the Incidents tab. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"x.program = 'ndis' and x.triage_status <> 'not_required'"` ; `src/pages/admin/ReportableIncidents.tsx` · `"_limit: 50"`
- The participant list shows active clients only, 12 at a time. — *Source:* `src/pages/admin/ReportableIncidents.tsx` · `".eq("status", "active")"` ; `src/pages/admin/ReportableIncidents.tsx` · `"list.slice(0, 12)"`
- A Commission notice can't be marked submitted until all seven s20 fields are filled in. Drafts save freely. — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"The s20 notification needs all seven content fields before it can be marked submitted"`

### Not available
> For a 24-hour type the builder shows "24 hours + 5-day report", but only the 24-hour notice gets a deadline. Nothing tracks or reminds you about the 5-business-day report, so diary it yourself (NEW-staff-admin-compliance-12). **Complete notice & record lodgement** opens the whole list of notices, not this one: pick the newest row for the **NDIS Commission** with the due time from the message (NEW-staff-admin-compliance-11). The summary's **Immediate actions** line repeats the start of your description, and the builder records no immediate actions of its own (NEW-staff-admin-compliance-16).

> Once a notice passes its deadline, its row under **Recorded reportable incidents** shows **Overdue** only until the hourly check runs. After that the row shows **Needs triage**, tagged like a lodged notice instead of highlighted, although the notice is overdue and not lodged. Go by the **Notice due** column, or the **Overdue** count on **Regulatory Notifications** (NEW-staff-admin-compliance-18).

### Related
- [Complete a regulator notice and record lodgement](#complete-a-regulator-notice-and-record-lodgement)
- Guide `report-incident` · [Report and work an incident](#report-and-work-an-incident)

### Help guide
```help-guide
id: reportable-incident-commission
version: 1
keywords: [reportable incident, ndis commission, commission, deadline, 24 hours, notice, s20, lodgement]
roles: [platform_admin, company_admin, manager]
modules: []
surface: desktop
route: /admin/reportable-incidents
```

## Complete a regulator notice and record lodgement

### What it's for
Fill in a pending regulator notice, save it as a draft, and record the regulator's reference once you
have lodged it. When the NDIS Commission asks for a final report, start its clock here too.

### Who can do this
- Platform admins, company admins and managers of the organisation. Only these roles can read or change
  its notices.

### Before you start
- Lodge the notice with the regulator first, and keep the reference it gives you.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Reportable incidents** → **Open** on any row, the link in a "Reportable incident — notify …" or deadline notification, or the **Incident clock** card in the Ops Inbox (Sidebar → **Care Operations** → **Ops Inbox**, when the Manager Dashboard module is on). Reportable incidents lists NDIS incidents only, but **Open** on any row shows every notice, aged care included. |
| Manager | The link in a notification, or **Open** on any row on `/admin/reportable-incidents` (no sidebar entry, GAP-016). You can also type `/regulatory-notifications` after your ProtectorCare web address. |

Page: `/regulatory-notifications`

### Steps
1. Open **Regulatory Notifications**. `→ /regulatory-notifications`
2. In **All notifications**, find the notice by its **Regulator**, **Due** and **Created** dates.
3. Click **s20 notification** for an NDIS Commission notice, or **Mark submitted** for any other notice or a final report.
4. For an s20 notification, fill in the seven fields. Click **Save draft** if you need to finish later.
5. Type the regulator's reference in **Reference number**, and add **Notes (optional)** if useful.
6. Click **Submit**.
7. If the Commission asks for a final report, click **Final report required** on the submitted notice.

### What you see after
- "s20 draft saved — you can finish it later" — the fields are kept and the notice stays pending.
- "Marked as submitted" — the notice shows its reference, and the incident can now be resolved.
- "Final report clock started — due in 60 business days" — a new row marked **final report** is added. Record its lodgement the same way when it is done.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Reference number is required" | **Reference number** is empty. | Type the regulator's reference. |
| "The s20 notification is incomplete" | One or more of the seven fields is empty. The message lists them. | Fill them in, or click **Save draft** and finish later. |
| "Couldn't save the draft" | The draft could not be saved. | Try again. If it keeps failing, contact ProtectorCare support. |
| "Failed to update" | The notice could not be marked submitted. | Check the message underneath, then try again. |
| "Couldn't record the final-report requirement" | The final-report clock could not be started. | Check the message underneath, then try again. |
| "Failed to load regulatory notifications" | The list could not be loaded. | Refresh the page. |

### Rules behind it
- Only the organisation's platform admins, company admins and managers can read or update its notices. — *Source:* `supabase/migrations/20260430143043_bb666a95-9aa0-4f3c-8c78-e61f85e84946.sql` · `"Tenant admins update regulatory notifications"`
- An hourly job marks a pending notice overdue once its due time passes, and reminds managers and company admins before and after the deadline. — *Source:* `supabase/migrations/20260803130000_regulatory_deadline_escalation.sql` · `"SELECT cron.schedule('escalate-regulatory-deadlines', '0 * * * *'"` ; `supabase/migrations/20260803130000_regulatory_deadline_escalation.sql` · `"v_lead := CASE WHEN rec.priority = 1 THEN interval '6 hours' ELSE interval '2 days' END;"`
- The seven s20 fields are needed only to submit an NDIS Commission notice. Final reports and other regulators' notices need only the reference. — *Source:* `src/pages/RegulatoryNotifications.tsx` · `"r.regulator === "ndis_commission" && (r.kind ?? "notify") === "notify""`
- A final report is due 60 business days from when you click **Final report required**. Flagged for domain review (D8). — *Source:* `supabase/migrations/20260906210000_phaseC2_incident_clocks_awareness.sql` · `"public.add_business_days(now(), 60, public.tenant_jurisdiction(n.tenant_id))"`

### Not available
> A notice can't be withdrawn in ProtectorCare (NEW-staff-admin-compliance-13). A link to one notice, such as **Open** or **Complete notice & record lodgement**, still shows the whole list, and the list has no participant or incident type column (NEW-staff-admin-compliance-11).

> **Regulatory Notifications** has no sidebar link and no Ctrl/Cmd+K entry for anyone, and **Reportable incidents** lists NDIS incidents only. An aged-care (SIRS) notice is reached from its notification, the Ops Inbox **Incident clock** card, **Open** on any row of **Reportable incidents**, or by typing the address (NEW-staff-admin-compliance-19).

### Related
- Guide `reportable-incident-commission` · [Record a reportable incident for the NDIS Commission](#record-a-reportable-incident-for-the-ndis-commission)
- [Report and work an incident](#report-and-work-an-incident)
