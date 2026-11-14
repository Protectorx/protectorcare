---
title: "Agreements, approvals and the job board"
personas: [support_coordinator]
roles: []
modules: []
routes: [/entity?s=agreements, /entity?s=approvals, /entity?s=job-board]
sources:
  - src/components/entities/sc/ScWorkspaceSections.tsx
  - src/components/entities/sc/ScApprovalsSections.tsx
  - src/components/job-board/JobBoardApprovalsPanel.tsx
  - src/components/job-board/RaiseListingDialog.tsx
  - src/hooks/use-job-board.ts
  - src/hooks/use-sc-workspace.ts
  - src/lib/sc-workspace.ts
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/lib/pm-intake-lines.ts
  - supabase/migrations/20260928100000_sc_design.sql
  - supabase/migrations/20260926110000_sc_workspace.sql
  - supabase/migrations/20260925100000_job_board.sql
  - supabase/migrations/20260926130000_job_board_flow.sql
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260930010000_pm_gaps.sql
  - supabase/migrations/20260807104000_shift_not_taken_path.sql
  - src/lib/query-errors.ts
covers: [SC-13, SC-14, SC-15, SC-16]
gaps: [NEW-support-coordinator-11, NEW-support-coordinator-21, NEW-support-coordinator-61, NEW-support-coordinator-62, NEW-support-coordinator-64]
status: current
last_verified: 444becf
---

# Agreements, approvals and the job board

These three sections of the support-coordination workspace are where you act on what your participants'
providers and families send you. **Agreements & consents** lists the service agreements and consents on
record for everyone on your caseload, and lets you chase the provider about one that is missing.
**Approvals** is where you release delivered shifts for payment and decide extra service and extra hours
requests from participants and their families. **Job board approvals** is where you decide whether a
service is offered to other [PRTCAS](../_glossary.md#prtcas) subcontractors, and where you raise a listing
yourself. You can't record a consent, sign an agreement, create an invoice or book a worker in these
sections: the participant and their provider do that.

## Chase an agreement or request a consent

### What it's for
Ask the participant's provider to follow up an unsigned service agreement, or a consent that is missing,
expiring, expired or revoked. Use it when a gap on the list has to be closed before services can start or
carry on.

### Who can do this
- Any active member of an approved support-coordination firm. There is no role or module gate: the
  workspace shows the section to support-coordination firms, and the server checks that your firm is
  actively engaged to coordinate the participant.

### Before you start
- The participant must be on your caseload: your firm has an active coordination engagement with them.
- You can chase each participant's agreements once every 24 hours, and request their consents once every 24 hours.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | Click **Agreements & consents** in the left rail of the workspace. |
| A member of the firm, on a phone | Choose **Agreements & consents** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, under **Coordination**, click **Agreements & consents**. |

Page: `/entity?s=agreements`

### Steps
1. Open **Agreements & consents**. `→ /entity?s=agreements`
2. Find the participant's row. Rows tagged **Not yet given**, **Revoked**, **Expired**, **Expiring**, **Signature awaited** or **Variation pending** are listed first. The rest follow by participant name, including **Draft** agreements, which still have **Chase**.
3. Read the **Instrument**, **Status** and **Expiry / review** columns for that row.
4. Click **Chase** on an agreement row, or **Request** on a consent row.

### What you see after
- "{action} sent — the participant's provider is notified" — the managers and admins of the organisation that holds the participant's record get a notification in ProtectorCare: "Service agreement signature awaited" for a chase, or "Consent requested by the support coordinator" for a request.
- "Recorded — the participant's provider has no manager on the platform to notify" — your request is logged, but nobody was told. Contact the provider directly.
- The button changes to **Chased** ✓ or **Requested** ✓ and stays greyed out for 24 hours. It changes on every agreement row (or every consent row) for that participant, because the 24 hours count per participant, not per row.
- On a row that needs nothing, the button is **View**: it opens the participant's profile in **Participants**.
- **Expiry / review** shows the expiry or end date. A consent not given yet shows **Onboarding**, and a consent with no expiry date shows **Review annually**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Already sent in the last 24 hours." | Someone in your firm already chased this participant's agreement, or requested their consent, in the last 24 hours. | Wait until the 24 hours have passed, or contact the provider directly. |
| "You don't have access to this request." | Your firm is no longer actively engaged to coordinate this participant, or your membership of the firm is no longer active. | Refresh the page. If the participant should still be on your caseload, contact Protector & Care support. |
| "Couldn't load instruments: {message}" | The list could not be read. | Refresh the page. If it keeps happening, contact Protector & Care support and quote the message. |
| "No participants on your caseload yet." | No participant has an active coordination engagement with your firm. | Accept a provider's referral in **RFS inbox**, or, once a participant has chosen your firm, ask Protector & Care to record your firm as their support coordinator. |

### Rules behind it
- The list covers every participant your firm actively coordinates: their consents on record, their service agreements (drafts, sent and signed), agreements filed only as a document, and a "Consent — data sharing" row marked Not yet given when no consent to share is on record. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"'Consent — data sharing', 'Not yet given'"`
- A revoked consent stays on the list for 90 days after it was revoked. A consent is marked Expiring from 30 days before its expiry date. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where (cc.revoked_at is null or cc.revoked_at > now() - interval '90 days')"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"when cc.expires_at is not null and cc.expires_at <= now() + interval '30 days' then 'Expiring'"`
- Chase appears on every agreement that is not Active, drafts included. Request appears on consents that are Not yet given, Expiring, Expired or Revoked. Every other row has View. — *Source:* `src/lib/sc-workspace.ts` · `"if (r.kind === "agreement" && r.status !== "Active") return "Chase";"` ; `src/lib/sc-workspace.ts` · `"["Not yet given", "Expired", "Revoked", "Expiring"].includes(r.status)) return "Request";"`
- Rows tagged Not yet given, Revoked, Expired, Expiring, Signature awaited or a status containing "pending" (such as Variation pending) come first, then the rest by participant name. A Draft agreement, or an uploaded agreement with any other status, sorts with the rest although it has Chase. — *Source:* `src/lib/sc-workspace.ts` · `"if (status === "Not yet given" || status === "Revoked" || status === "Expired") return "outline";"` ; `src/lib/sc-workspace.ts` · `"if (status === "Expiring" || status === "Signature awaited" || status.toLowerCase().includes("pending")) return "accent";"` ; `src/lib/sc-workspace.ts` · `"const rank = (s: string) => (instrumentTone(s) === "neutral" ? 1 : 0);"`
- Only participants with an active support-coordination engagement are listed. Accepting a provider's referral creates one; accepting a request you logged or imported, or onboarding a client yourself, doesn't. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where pe.service_kind = 'sc' and pe.status = 'active'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"if r.source = 'tenant_referral' and r.participant_id is not null then"`
- The server refuses a second chase, or a second consent request, for the same participant from your firm within 24 hours. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"r.created_at > now() - interval '24 hours'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"raise exception 'recently_requested';"`
- The notification goes to every manager, company admin and platform admin of the organisation that holds the participant's record, and links to its client list. — *Source:* `supabase/migrations/20260807104000_shift_not_taken_path.sql` · `"ur.role in ('manager'::app_role, 'company_admin'::app_role, 'platform_admin'::app_role)"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"'info', '/clients'), 0);"`
- You can't record a consent or sign an agreement here. The participant or their provider records them. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"Consents are recorded by the participant or their provider."`
- Members whose firm has its own workspace see these sections in the full app's sidebar; other members get the standalone workspace with its own rail. — *Source:* `src/pages/EntityPortal.tsx` · `"Members whose entity has its own tenant work inside the full app (AppSidebar lists these same"`

### Not available
> Accepting a request you logged or imported in **RFS inbox**, or onboarding a client with **+ Onboard client**, doesn't add the person to this list: it links nobody to your firm. Only accepting a provider's referral, or Protector & Care recording your firm as the participant's support coordinator, does. (NEW-support-coordinator-21)

### Related
- [Move a client along the onboarding board](requests-and-onboarding.md#move-a-client-along-the-onboarding-board) (guide `sc-onboarding-board`), including the consent and agreement stages.
- [Home](home.md#triage-your-day-from-home)

### Help guide
```help-guide
id: sc-chase-agreement
version: 1
keywords: [agreement, consent, chase, signature, service agreement, request consent]
personas: [support_coordinator]
entitySection: agreements
modules: []
surface: desktop
route: /entity?s=agreements
```

## Release a delivered shift for payment

### What it's for
Tell the provider, and the plan manager when there is one, that you are satisfied a completed shift was
delivered. Released shifts move to the Approved tab with a note of how the provider bills them.

### Who can do this
- Any active member of an approved support-coordination firm, for participants the firm is actively
  engaged to coordinate. There is no role or module gate.

### Before you start
- The provider must have marked the shift completed. Only completed shifts from the last 45 days are listed.
- Know what was delivered, so you can check the date, times, hours, service, worker and funding type on the card.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | Click **Approvals** in the left rail of the workspace. The **Approvals** tab opens first. |
| A member of the firm, on a phone | Choose **Approvals** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, under **Coordination**, click **Approvals**. |

Page: `/entity?s=approvals` · Tab: **Approvals**

### Steps
1. Open **Approvals**. `→ /entity?s=approvals`
2. On the **Approvals** tab, find the shift under **Shift reviews — release for payment**. Each waiting shift is tagged **Awaiting review**.
3. Check the card: the date, start and end times and hours, the participant and service, the worker, and the funding type.
4. Click **Mark satisfied — release for payment**.
5. Open the **Approved** tab to see the shift tagged **Released**.

### What you see after
- "Released for payment — {where}; {who} notified" — the shift leaves the list. The middle part says how the provider bills it, and the end says who was told: the provider, the plan manager, or both.
- The provider's managers and admins get a notification, "Coordinator released a shift for payment", that says how to bill the shift and links to their billing page.
- For a plan-managed participant, the members of their plan-management firm on the platform are told "Shift released for payment by the coordinator" and to expect the provider's invoice. While they review that invoice, it shows "Coordinator released ✓" on their claims board.
- How the provider bills it follows the participant's funding type: "routed to the plan manager" (plan-managed), "routed to the provider's NDIA claim" (NDIA-managed), "routed for invoice to the client / family" (self-managed), "routed to the provider's package billing" (aged care), or "the provider checks the funding type" when no funding type is recorded. When nobody could be notified, the message stops after that part.
- On the **Approved** tab, each released shift says how it is billed and who released it.
- When more than 40 shifts are waiting, the list says "Showing the 40 most recent of {n}."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This shift was already released." | Someone in your firm released it while your list was open. | Refresh the page. The shift is on the **Approved** tab. |
| "Only completed shifts can be released." | The provider has changed the shift, and it is no longer marked completed. | Refresh the page. If you think the shift was delivered, contact the provider. |
| "You don't have access to this request." | Your firm is no longer actively engaged to coordinate this participant. | Refresh the page. If the participant should still be on your caseload, contact Protector & Care support. |
| "No delivered shifts waiting for your review." | Nothing is waiting, or the shift is older than 45 days or isn't marked completed. The list also shows this message when the shifts could not be read; then the pop-up "Couldn't load some data on this page" appears as well. | Refresh the page. If the shift still doesn't appear, ask the provider whether it is marked completed. |
| "Couldn't load some data on this page" | A list on the page could not be read, so it may look empty when it isn't. The line under the message gives the reason and warns that what you see may be incomplete. | Refresh the page before you rely on an empty list. If it keeps happening, contact Protector & Care support and quote the message. |

### Rules behind it
- Only completed shifts from the last 45 days, for participants your firm actively coordinates, are listed. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where s.status = 'completed' and s.shift_date >= current_date - 45"`
- At most 40 waiting shifts are shown at a time. — *Source:* `src/components/entities/sc/ScApprovalsSections.tsx` · `"pendingShifts.slice(0, 40)"`
- A shift can be released once, by anyone in the firm. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"raise exception 'already_released'"`
- The funding type is worked out when you release: the management type of the participant's current care plan first, then their client record. An aged-care participant's shifts go to their package billing. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"How a participant's services are paid: the care plan's management type, else the client's."`
- Releasing records your sign-off and sends notifications. It doesn't create an invoice or a claim: the notification tells the provider how to bill the shift, and the provider bills it. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"Include it in the next NDIA claim batch."` ; `supabase/migrations/20260928100000_sc_design.sql` · `"Bill it to the plan manager."`
- For the plan manager, your release is information shown beside the invoice. Paying it is still the plan manager's decision. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"Informational: payment is"`
- The plan manager is told only when the participant is plan-managed and has an active plan-management firm on the platform. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where pe.participant_id = s.client_id and pe.service_kind = 'pm' and pe.status = 'active' limit 1;"`

### Not available
> The release message says the shift is "routed to the plan manager", "routed to the provider’s NDIA claim" and so on, and the **Approved** tab says "Queued for the provider’s NDIA claim batch (bulk claim)." Releasing doesn't route or queue anything: it records your sign-off and sends the notifications. The provider still bills the shift, and the plan manager still decides whether to pay. (NEW-support-coordinator-61)
>
> When the shifts can't be loaded, the list still shows "No delivered shifts waiting for your review.", and the only sign of the failure is the pop-up "Couldn't load some data on this page". Refresh the page before you rely on an empty list. (NEW-support-coordinator-11)

### Related
- [Approve or decline a client or family service request](#approve-or-decline-a-client-or-family-service-request)
- [Home](home.md#triage-your-day-from-home)

### Help guide
```help-guide
id: sc-release-shift
version: 1
keywords: [release shift, approve shift, payment, satisfied, delivered shift, mark satisfied]
personas: [support_coordinator]
entitySection: approvals
modules: []
surface: desktop
route: /entity?s=approvals
```

## Approve or decline a client or family service request

### What it's for
Approve or decline an extra service or extra hours that a participant or their family asked for in their
portal. Approving tells the provider to find a worker; declining sends your reason to the person who asked.

### Who can do this
- Any active member of an approved support-coordination firm, for participants the firm is actively
  engaged to coordinate. There is no role or module gate.
- The participant's provider can act on the same request, for example by sending it to the job board, so
  whoever acts first decides it.

### Before you start
- A participant or family member has sent an extra service or extra hours request from their portal. It shows under **Service requests from clients & family**, tagged **Awaiting approval**.
- Before you decline, decide what to tell the requester. They see your reason.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | Click **Approvals** in the left rail of the workspace. The **Approvals** tab opens first. |
| A member of the firm, on a phone | Choose **Approvals** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, under **Coordination**, click **Approvals**. |

Page: `/entity?s=approvals` · Tab: **Approvals**

### Steps
1. Open **Approvals**. `→ /entity?s=approvals`
2. On the **Approvals** tab, find the request under **Service requests from clients & family**. It is marked **Extra hours request** or **Extra service request**, with the participant, their message and the portal it came from.
3. To approve, click **Approve**. It is approved straight away, with no confirmation step.
4. To decline instead, click **Decline**.
5. Type your reason in **Reason (the requester sees this)**.
6. Click **Decline** in the dialog.

### What you see after
- "Approved — the provider is notified to match a suitable worker" — the provider's managers and admins are told to match a worker or send the request to the job board. The requester is told "Your request was approved".
- "Declined — the requester sees your reason" — the requester is told "Your request was not approved", with "Your support coordinator: {reason}".
- The request moves to the **Approved** tab, tagged **Approved** with "Approved by the support coordinator", or tagged **Declined** with your reason. Decided requests stay there for 60 days.
- If the provider sends the request to the job board, it is tagged **Actioned** on the **Approved** tab, and the listing comes to **Job board approvals** for a coordinator's approval.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Someone in your team has already decided this request." | The request was decided while your list was open: by someone in your firm, by a coordinator at the provider, or the provider sent it to the job board. | Refresh the page and check the **Approved** tab. |
| "You don't have access to this request." | Your firm is no longer actively engaged to coordinate this participant. | Refresh the page. If the participant should still be on your caseload, contact Protector & Care support. |
| "No service requests waiting for you." | Nothing is waiting. The list also shows this message when the requests could not be read; then the pop-up "Couldn't load some data on this page" appears as well. | Refresh the page. |
| "Couldn't load some data on this page" | A list on the page could not be read, so it may look empty when it isn't. The line under the message gives the reason and warns that what you see may be incomplete. | Refresh the page before you rely on an empty list. If it keeps happening, contact Protector & Care support and quote the message. |

### Rules behind it
- Only extra service and extra hours requests for participants your firm coordinates come here. Waiting requests always show; decided ones show for 60 days. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where r.request_type in ('service','additional_hours')"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"and (r.status = 'pending' or r.reviewed_at > now() - interval '60 days')"`
- A request can be decided once. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"if r.status <> 'pending' then raise exception 'already_decided'; end if;"`
- A decline needs a reason, and the requester's notification carries it. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"if not _approve and nullif(btrim(_notes), '') is null then raise exception 'reason_required'; end if;"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"'Your support coordinator: ' || btrim(_notes)"`
- In the dialog, **Decline** stays greyed out until the reason has some text. — *Source:* `src/components/entities/sc/ScApprovalsSections.tsx` · `"disabled={!reason.trim() || decide.isPending}"`
- Approving doesn't book a shift or choose a worker. The provider's managers and admins are told to match a worker or send the request to the job board. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"Match a worker or send it to the job board."` ; `supabase/migrations/20260807104000_shift_not_taken_path.sql` · `"ur.role in ('manager'::app_role, 'company_admin'::app_role, 'platform_admin'::app_role)"`
- The provider can send a waiting or approved request to the job board, which marks it actioned. — *Source:* `supabase/migrations/20260926130000_job_board_flow.sql` · `"if r.status not in ('pending', 'approved') then raise exception 'request_closed'; end if;"` ; `supabase/migrations/20260926130000_job_board_flow.sql` · `"update public.portal_requests set status = 'actioned'"`

### Not available
> "Approved — the provider is notified to match a suitable worker" appears even when the provider has no manager or admin on ProtectorCare to notify. If nothing happens after you approve, contact the provider directly. (NEW-support-coordinator-64)
>
> When the requests can't be loaded, the list still shows "No service requests waiting for you.", and the only sign of the failure is the pop-up "Couldn't load some data on this page". Refresh the page before you rely on an empty list. (NEW-support-coordinator-11)

### Related
- [Approve or decline a job board listing](#approve-or-decline-a-job-board-listing)
- [Home](home.md#triage-your-day-from-home)

### Help guide
```help-guide
id: sc-service-request-decide
version: 1
keywords: [extra hours, service request, family request, client request, approve request, decline request]
personas: [support_coordinator]
entitySection: approvals
modules: []
surface: desktop
route: /entity?s=approvals
```

## Approve or decline a job board listing

### What it's for
Decide whether a service one of your participants needs is offered to other PRTCAS subcontractors.
Nothing reaches the job board until a coordinator approves it, and approving needs the participant's
consent.

### Who can do this
- Any active member of your firm, while the firm is actively engaged to coordinate the participant. There
  is no role or module gate.
- A coordinator employed by the participant's provider can decide the same listing from their own page,
  so whoever decides first wins.

### Before you start
- Ask the participant (or their nominee) whether they agree to the service being offered to a different subcontractor. You can't approve without confirming they did.
- Listings come from client and family requests the provider sent to the job board, from a subcontractor that can't deliver a service, from PRTCAS staff, and from coordinators.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | Click **Job board approvals** in the left rail of the workspace. From **Approvals**, you can also click **Open job board approvals** under **Job board listings**. |
| A member of the firm, on a phone | Choose **Job board approvals** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, under **Coordination**, click **Job board approvals**. |

Page: `/entity?s=job-board`

### Steps
1. Open **Job board approvals**. `→ /entity?s=job-board`
2. Find the listing tagged **Awaiting your approval**, and read its **Request**, **Client** and **Source** columns.
3. To approve, click **Approve & list**.
4. Tick **The participant (or their nominee) consented to this service being offered to a different subcontractor.**
5. If you want, type a note in **Note (optional)**.
6. Click **Approve & list** in the dialog.
7. To decline instead, click **Decline**.
8. Type the reason in **Reason**.
9. Click **Decline listing**.

### What you see after
- "Approved — listed on the job board; {n} eligible subcontractor{s} notified" — the owners and admins of each subcontractor offered it get a "New job offer" notification with the service, the suburb and the date to respond by. They don't see the participant's name until one of them accepts.
- "Declined — reason recorded on the listing" — the person who raised the listing (when it wasn't you), and the client or family member when it came from their request, get a notification with your reason.
- The listing's status changes to "Approved {date} — live on job board", with the number of subcontractors offered it. When one accepts, it changes to "Filled — {firm}".
- Subcontractors can accept until the respond-by date, 3 days after you approve. The first to accept takes the participant on, and the other offers close. If the approval message says 0 subcontractors, nobody was offered the listing: contact Protector & Care support.
- In **Approvals**, the **Approved** tab lists approved listings, tagged **Listed** or **Filled**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only the participant's support coordinator can decide this listing." | Your firm is no longer actively engaged to coordinate this participant. | Refresh the page. If the participant should still be on your caseload, contact Protector & Care support. |
| "This listing has already been decided." | Someone else decided it while your list was open: a member of your firm, or a coordinator at the provider. | Refresh the page to see the decision. |
| "Couldn't load job board approvals." | The list could not be read. | Refresh the page. If it keeps happening, contact Protector & Care support. |
| "No listings waiting for your approval." | Nothing has been raised for your participants in the last 90 days. | Nothing to do. |

### Rules behind it
- Only the participant's coordinator can decide: an active member of a firm actively engaged to coordinate them, or a coordinator assigned to them at the provider. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"IF NOT public._is_participant_coordinator(l.participant_id, v_uid) THEN RAISE EXCEPTION 'not_coordinator'; END IF;"` ; `supabase/migrations/20260925100000_job_board.sql` · `"The participant's support coordinator: an active coordinator assignment in the participant's"`
- In the dialog, Approve & list stays greyed out until the consent box is ticked, and Decline listing stays greyed out until the reason has some text. — *Source:* `src/components/job-board/JobBoardApprovalsPanel.tsx` · `"disabled={decide.isPending || (deciding?.approve ? !consent : !notes.trim())}"`
- Approving needs the consent confirmed, and the database refuses an open listing without it. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"IF NOT coalesce(_consent_confirmed, false) THEN RAISE EXCEPTION 'consent_required'; END IF;"` ; `supabase/migrations/20260925100000_job_board.sql` · `"CONSTRAINT jbl_open_needs_consent CHECK ("`
- Declining needs a reason, and a listing can be decided once. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"IF coalesce(btrim(_notes), '') = '' THEN RAISE EXCEPTION 'reason_required'; END IF;"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"IF l.status <> 'pending_approval' THEN RAISE EXCEPTION 'already_decided'; END IF;"`
- Approving offers the listing to every active subcontractor of the participant's provider that has its own workspace or space, except the subcontractor that raised it because it can't deliver, and any subcontractor already serving the participant. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"WHERE b.tenant_id = l.tenant_id AND b.entity_type = 'provider' AND b.status = 'active'"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"AND b.id IS DISTINCT FROM l.exclude_entity_id"`
- The respond-by date is 3 days after approval, on Sydney time, and an offer can't be accepted after it. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"_notes text DEFAULT NULL, _respond_days integer DEFAULT 3"` ; `supabase/migrations/20260925100000_job_board.sql` · `"IF l.respond_by < (now() AT TIME ZONE 'Australia/Sydney')::date THEN RAISE EXCEPTION 'offer_expired'; END IF;"`
- Until they accept, subcontractors see the service and the suburb, not the participant's identity. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"Subcontractors see the service and the suburb, never the"`
- The first subcontractor to accept fills the listing, the other offers are withdrawn, and the participant is allocated to that subcontractor. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"UPDATE public.job_board_offers SET status = 'withdrawn' WHERE listing_id = l.id AND id <> o.id AND status = 'offered';"`
- Each offer notifies the owners and admins of that subcontractor. — *Source:* `supabase/migrations/20260926130000_job_board_flow.sql` · `"perform public._notify_entity_members(new.entity_id, 'New job offer',"`
- The list shows listings waiting for a decision, plus every listing raised in the last 90 days, up to 200. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"AND (l.status = 'pending_approval' OR l.raised_at > now() - interval '90 days')"`

### Not available
> A listing can't be withdrawn or offered again. An approved listing that was offered to 0 subcontractors, or whose offers passed their respond-by date, keeps reading "Approved {date} — live on job board" for 90 days, but nobody can accept it. Contact Protector & Care support to find a subcontractor another way. (NEW-support-coordinator-62)

### Related
- [Raise a new job board listing](#raise-a-new-job-board-listing)
- [BR-1](../_glossary.md#br-1): subcontractors work only under PRTCAS.

### Help guide
```help-guide
id: sc-job-board-approve
version: 1
keywords: [job board, listing, approve listing, consent, decline listing, subcontractor]
personas: [support_coordinator]
entitySection: job-board
modules: []
surface: desktop
route: /entity?s=job-board
```

## Raise a new job board listing

### What it's for
Ask for another PRTCAS subcontractor to deliver a service for one of your participants. The listing
waits for a coordinator's approval before any subcontractor sees it.

### Who can do this
- Any active member of your firm, for participants the firm is actively engaged to coordinate. There is
  no role or module gate.

### Before you start
- Know the service the participant needs, and if you can, how often, how long each visit is and when it should start.
- Keep the participant's name and address out of the details: subcontractors see the suburb only until they accept.
- The participant must be on your caseload. When no participant is, **+ New listing** is greyed out.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | Click **Job board approvals** in the left rail of the workspace. |
| A member of the firm, on a phone | Choose **Job board approvals** in the section list at the top of the screen. |
| An owner or admin of the firm | In the sidebar, under **Coordination**, click **Job board approvals**. |

Page: `/entity?s=job-board`

### Steps
1. Open **Job board approvals**. `→ /entity?s=job-board`
2. Click **+ New listing**.
3. In **Participant**, choose the participant.
4. In **Service needed**, describe the service in a few words.
5. If you know them, set **Frequency**, **Hours per visit** and **From**.
6. In **Details for subcontractors**, say what the visit involves, without the participant's name or address.
7. Click **Raise listing**.
8. Find the new listing, tagged **Awaiting your approval**, and approve it with **Approve & list** once the participant has consented.

### What you see after
- "Listing raised — it reaches the job board once the support coordinator approves it" — the listing is in the table, tagged **Awaiting your approval**, with the source **Raised by coordinator**.
- Every member of your firm, you included, gets a "Job board approval needed" notification for it.
- Nothing is offered to subcontractors until a coordinator approves it with the participant's consent.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "You can't act on this listing." | Your firm is no longer actively engaged to coordinate this participant. | Refresh the page. If the participant should still be on your caseload, contact Protector & Care support. |

### Rules behind it
- A listing you raise as the participant's coordinator has the source Raised by coordinator. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_source := coalesce(_source, 'coordinator');"` ; `src/hooks/use-job-board.ts` · `"coordinator: "Raised by coordinator","`
- Raising a listing never offers it to anyone. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"never offers anything — the coordinator decides."`
- The suburb subcontractors see is the city on the participant's record. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"select tenant_id, city into v_tenant, v_suburb from public.clients"`
- Service needed must be 3 to 200 characters, and hours per visit more than 0 and at most 24. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"CHECK (length(btrim(service_summary)) BETWEEN 3 AND 200)"` ; `supabase/migrations/20260925100000_job_board.sql` · `"CHECK (hours_per_visit IS NULL OR (hours_per_visit > 0 AND hours_per_visit <= 24))"`
- Only participants your firm coordinates are in the Participant list, and + New listing is greyed out when there are none. — *Source:* `src/pages/EntityPortal.tsx` · `"<JobBoardApprovalsPanel participants={scPicker} />"` ; `src/components/job-board/JobBoardApprovalsPanel.tsx` · `"disabled={participants.length === 0}"`
- Raise listing stays greyed out until a participant is chosen and Service needed has at least 3 characters. Hours per visit can be left empty; if you fill it in, it must be more than 0 and at most 24. — *Source:* `src/components/job-board/RaiseListingDialog.tsx` · `"const valid = !!participantId && summary.trim().length >= 3 && (hoursNum == null || (hoursNum > 0 && hoursNum <= 24));"`
- A new listing notifies every active member of each support-coordination firm engaged with the participant. — *Source:* `supabase/migrations/20260926130000_job_board_flow.sql` · `"perform public._notify_entity_members(e.entity_id, 'Job board approval needed',"`

### Related
- [Approve or decline a job board listing](#approve-or-decline-a-job-board-listing)

### Help guide
```help-guide
id: sc-raise-listing
version: 1
keywords: [new listing, job board, find provider, raise listing, another subcontractor]
personas: [support_coordinator]
entitySection: job-board
modules: []
surface: desktop
route: /entity?s=job-board
```
