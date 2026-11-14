---
title: Visits and requests
personas: [participant, family]
roles: []
modules: []
routes: [/m/p, /m/f, /m/p/notes, /m/f/notes, /m/inbox, /m/me]
sources:
  - src/pages/mobile/portal/ClientHome.tsx
  - src/pages/mobile/portal/ClientNotes.tsx
  - src/pages/mobile/portal/Inbox.tsx
  - src/pages/mobile/portal/Settings.tsx
  - src/components/mobile/PortalLayout.tsx
  - src/pages/mobile/portal/ui.tsx
  - src/lib/mobile-portal.ts
  - src/lib/portal-plan.ts
  - src/hooks/use-mobile-portal.ts
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20260930020000_participant_family_gaps.sql
  - supabase/migrations/20260930020100_participant_family_review.sql
  - supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql
  - src/pages/Requests.tsx
covers: [fp-request-service, fp-request-change, fp-cancel-visit]
gaps: [GAP-074, GAP-085, GAP-086, NEW-participant-family-31, NEW-participant-family-32]
status: current
last_verified: 444becf
---

# Visits and requests

This page covers the everyday screens of the phone app for participants (`/m/p`) and their family
contacts (`/m/f`): who is coming today, the visits booked for the next three weeks, asking for an extra
visit, cancelling a visit, asking for a change to your details or weekly hours, following your requests,
your Updates and your care notes. Participants and family contacts with full access can request and
cancel. A family contact with care updates only sees visits and, once the participant has made their
sharing choice, care notes. They can't request, cancel or ask for changes. The desktop Family Portal
and Client Portal have their own Requests tab, covered in
[Make a request from the Family Portal or Client Portal](desktop-portals.md#make-a-request-from-the-family-portal-or-client-portal).

On this page, *your coordinator* means the coordinator your provider assigns to you, not a separate
support-coordination business. Requests and approvals go to your provider's assigned coordinators, or to
its managers and company admins when none is assigned, never to a support coordinator from another
business (GAP-074).

> Not available: there is no help assistant in the participant and family app (GAP-086). To ask a
> question, use **Get help from your care team** in Settings, which works only when your provider takes
> help requests in the app (GAP-085), or message your coordinator from **Messages**.

## Check today's visit and your upcoming visits

### What it's for
See who is coming today and which visits are booked for the next three weeks. Family contacts see the
same visits for the person they support.

### Who can do this
- Participants, once their login is linked to their care record. The server works out who you are from your login, never from anything the phone sends.
- Family contacts the provider has approved, with either full access or care updates only.

### Before you start
- Participants: if a family member is waiting for your sharing choice, the app asks for that choice first. Home opens once you've made it.

### Where
| You are | How to get there |
|---|---|
| Participant | Bottom bar → **Home** |
| Family contact | Bottom bar → **Home** |

Page: `/m/p` (participant) · `/m/f` (family contact)

### Steps
1. Tap **Home** in the bottom bar.
2. Read the first card. It shows today's visit, or the next visit when nothing is booked today.
3. Scroll down to **Upcoming visits** to see every visit booked in the next three weeks.

### What you see after
- Before the worker arrives, the first card says "{worker} checks in when they arrive — you’ll see it here." Family contacts see "You’ll see {worker}’s check-in here the moment they arrive."
- Once they arrive it says "{worker} checked in at {time}." When the visit is finished and a note has been written, it says "{worker}’s note is in Care notes."
- If no worker has been found yet, the card says "Worker being matched".
- Each visit under **Upcoming visits** has a tag: "Confirmed", "New" (an extra visit you asked for), "Matching", "In progress", "Completed", "Cancelled" or "Cancelled · short notice".
- With nothing booked, you see "No visits booked in the next three weeks."
- Participants also see **Plan at a glance**, with how much of each part of the plan is used. Tap **Plan & goals ›** to open the plan.
- A family contact with care updates only sees "{name} has shared care updates with you. Budgets, approvals and changes aren’t enabled — {name} can grant full access in their Settings."
- Family contacts also see a wellbeing section headed "Wellbeing · last {n} visits". It fills in once the participant has made their sharing choice.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {what}" | The app couldn't fetch your visits. | Check your connection, then tap **Try again**. |
| "Nothing to show for this login" | Your login isn't linked to a participant record or an approved family contact, or your access has been stopped. | Contact your provider. |

### Rules behind it
- Home lists visits from today up to 21 days ahead, at most 30 of them. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"and s.shift_date between v_today and v_today + 21"`
- "Today" is the date in your provider's time zone. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"v_today := (now() at time zone v_tz)::date;"`
- Booked amounts are never shown to plan-managed participants or to family contacts with care updates only. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"The booked amount is money: never for plan-managed participants or care-updates-only family."`
- Plan-managed participants see how much of the plan is used as a percentage, never in dollars. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"Plan-managed participants see proportions only, never dollar figures."`
- Family contacts see care notes and wellbeing only after the participant has made their sharing choice. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"or exists (select 1 from public.family_portal_users f where f.id = _family and f.access_scope_set_at is not null)"`
- A participant with a family contact still waiting for their sharing choice is sent to that choice first. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"if (role === "participant" && home === "/m/consent""`
- Home refreshes itself every 30 seconds. — *Source:* `src/hooks/use-mobile-portal.ts` · `"mcall<PortalHome>("mportal_home"), refetchInterval: 30_000"`

### Related
- [Request an extra visit](#request-an-extra-visit)
- [Cancel a visit](#cancel-a-visit)
- [Read your care notes](#read-your-care-notes)

## Request an extra visit

### What it's for
Ask for a one-off extra visit, from tomorrow on, for a service your plan funds. Your coordinator
approves it, and then a worker is found.

### Who can do this
- Participants.
- Family contacts with full access. Family contacts with care updates only don't see the button, and the server refuses their requests.

### Before you start
- Your plan needs a funded service with money left. Only those services are offered.
- Pick a day from tomorrow on, with a finish time later than the start time on the same day.
- While your latest request is at **Awaiting approval** or **Approved**, the request button is hidden. It comes back once the request is decided or a worker is matched.

### Where
| You are | How to get there |
|---|---|
| Participant | Bottom bar → **Home** → **Request extra support** (or **Request another service** after an earlier request) |
| Family contact with full access | Bottom bar → **Home** → **Request extra support for {name}** |

Page: `/m/p` (participant) · `/m/f` (family contact)

### Steps
1. On **Home**, tap **Request extra support**. Family contacts tap **Request extra support for {name}**.
2. Under **Service**, tap the service you need.
3. Under **When**, choose the day.
4. Set the **From** and **To** times.
5. Participants only: type anything your coordinator should know in **Anything we should know? (optional)**. The note stays with the request and isn't passed on to the worker.
6. Tap **Send request**.

### What you see after
- "Request sent to {coordinator} for approval" — your coordinator is told. If you have no coordinator, the provider's managers and company admins are told instead.
- The request card on Home shows "Awaiting approval", then "Approved" once your coordinator approves it, then "Worker matched" when a worker has been offered the visit.
- When your coordinator approves the request in their coordinator app, the visit is created and offered to the most suitable available worker. If that worker declines or doesn't answer in time, the next best match is offered it.
- If it isn't approved, the card shows "Not approved", with your coordinator's note if they wrote one. When your coordinator decides in their app, you also get an update in Updates.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pick a service first" | You tapped **Send request** without choosing a service. | Tap a service under **Service**, then send again. |
| "No funded services have money left right now — message {coordinator} to talk about options." | None of the plan's funded services has money left. | Message your coordinator from **Messages**. |
| "That service isn’t funded in the plan — pick one from the list." | That service's funding ran out or ended after the list loaded. | Tap **Close**, open the form again and pick from the new list. |
| "Pick a day from tomorrow on." | The day is today or earlier. | Choose a day from tomorrow on. |
| "Check the times — the finish must be after the start." | The finish time is the same as, or earlier than, the start time. Visits can't run past midnight. | Set a finish time later than the start time. |
| "Keep it under 1,000 characters." | Your note is too long. | Shorten the note. |
| "Only care updates are shared with you — ask for full access to do this." | You're a family contact with care updates only. | Ask the participant to give you full access in their Settings. |
| "This login isn’t linked to a participant or family record." | Your access was stopped or suspended while the app was open. | Contact your provider. |

### Rules behind it
- Only services from the participant's active funding with money left (allocated less spent and committed) are offered, and the server refuses any other. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"coalesce(fb.allocated_amount, 0) - coalesce(fb.spent_amount, 0) - coalesce(fb.committed_amount, 0) > 0"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"raise exception 'service_not_in_plan'"`
- The day must be after today in the provider's time zone. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if _date is null or _date <= v_today then raise exception 'date_must_be_future'; end if;"`
- The finish time must be later than the start time. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if _start is null or _end is null or _end <= _start then raise exception 'invalid_times'; end if;"`
- A family contact needs full access to request. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if _full and v.vscope <> 'full' then raise exception 'family_access_care_only'; end if;"`
- The participant's coordinators are told; with none assigned, the provider's managers and company admins are. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"-- Notify the client's coordinators (or, with none assigned, the tenant's managers)."` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"ur.role in ('manager'::app_role, 'company_admin'::app_role)"`
- Your note is saved on the request, for your coordinator. The visit created on approval doesn't carry it, and the worker's offer has its own fixed wording. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"nullif(btrim(_note), ''))"` ; `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"'Requested by the client — matched on availability'"`
- A coordinator's approval in the coordinator app creates the visit and offers it to the best eligible worker straight away. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"v_emp := public._mportal_offer_next(v_shift, auth.uid());"`
- Workers who have recently visited the participant are offered it first. Workers on leave, unavailable, already booked, without enough hours left that week or with a compliance gap are left out. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"where p.employee_id = e.id and p.client_id = s.client_id and p.status = 'completed'"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"public.worker_compliance_gap(e.id, s.shift_date) is null"`
- An offer lasts 24 hours, or until the visit starts if that is sooner. A declined or lapsed offer goes to the next best match. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"least(now() + interval '24 hours', v_start)"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"if new.status in ('declined', 'expired') and old.status = 'pending'"`
- When nobody eligible is free, the care team is told to arrange cover. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"'No worker available — ' || coalesce(s.client_name, 'client')"`
- Approving or rejecting on the provider's office Portal Requests screen changes only the request's status. It creates no visit and sends you no update. — *Source:* `src/pages/Requests.tsx` · `".update({ status, reviewed_by: user?.id ?? null, reviewed_at: new Date().toISOString() })"`

### Not available
> If your provider approves the request on its office screens instead of the coordinator app, no visit is created and no worker is offered it, and you get no update. The card then says "Approved by {coordinator} — finding a suitable worker with the right qualifications and availability…" until the provider arranges a worker by hand. A request it rejects there shows "Not approved" with no note. If the card doesn't move, message your coordinator. (NEW-participant-family-31)

### Related
- [See where your requests are up to](#see-where-your-requests-are-up-to)
- [Ask for a change to your details or hours](#ask-for-a-change-to-your-details-or-hours)
- [Cancel a visit](#cancel-a-visit)

## Cancel a visit

### What it's for
Cancel a booked visit before it starts. With enough notice nothing is charged. With short notice, the
booked amount can still be charged under your service agreement.

### Who can do this
- Participants.
- Family contacts with full access. Family contacts with care updates only don't see **Cancel visit**, and the server refuses them.

### Before you start
- **Cancel visit** appears only on a booked visit that hasn't started and that the worker hasn't checked in to.
- Your provider sets the notice it needs: 48 hours unless it has chosen a different number. The box you see before you confirm tells you which applies.

### Where
| You are | How to get there |
|---|---|
| Participant | Bottom bar → **Home** → **Upcoming visits** → **Cancel visit** under the visit |
| Family contact with full access | Bottom bar → **Home** → **Upcoming visits** → **Cancel visit** under the visit |

Page: `/m/p` (participant) · `/m/f` (family contact)

### Steps
1. On **Home**, scroll down to **Upcoming visits**.
2. Tap **Cancel visit** under the visit you want to cancel.
3. Read the box. It says either "More than {hours} hours notice — no charge" or "Under {hours} hours notice — the full charge can apply".
4. Tap **Confirm cancellation**, or tap **Keep** to leave the visit booked.

### What you see after
- "Cancelled — no charge ({hours}+ hours notice)" — you gave enough notice.
- "Cancelled — under {hours} hours notice, the booked amount {fee} can still be charged" — you gave short notice. The amount appears in brackets only when the visit has a booked price and you aren't plan-managed.
- The visit stays on the list, tagged "Cancelled" or "Cancelled · short notice". The roster changes straight away, and your worker and your care team are told.
- A short-notice charge isn't added by the app. Your provider decides it under your service agreement.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This visit can’t be cancelled any more." | The visit is no longer booked: it was already cancelled, completed or changed. | Reopen **Home** to see where it is up to. |
| "This visit has already started." | Its start time has passed, or the worker has checked in. | Contact your coordinator or provider. |
| "That visit isn’t on your schedule." | The visit is no longer on your record. | Reopen **Home**. If it still shows, contact your provider. |
| "Only care updates are shared with you — ask for full access to do this." | You're a family contact with care updates only. | Ask the participant to give you full access in their Settings. |

### Rules behind it
- The notice window is the provider's cancellation setting, 48 hours by default. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"r.rule_id = 'CANC-01'), 48);"`
- The server measures the notice when you confirm, from the visit's start time in the provider's time zone, so the result can differ from the box if the time ran out while it was open. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"v_notice := extract(epoch from (v_start - now())) / 3600.0;"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"v_late := v_notice < v_window;"`
- Only a scheduled or approved visit can be cancelled, and never once it has started or the worker has checked in. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if s.status not in ('scheduled', 'approved') then raise exception 'visit_not_cancellable'; end if;"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"if exists (select 1 from public.client_attendance a where a.shift_id = s.id) then raise exception 'visit_already_started'; end if;"`
- The button follows the same rule on the phone. — *Source:* `src/lib/mobile-portal.ts` · `"(v.status === "scheduled" || v.status === "approved") && !v.checked_in_at && v.notice_hours > 0"`
- On short notice the provider gets a task to decide the charge under the service agreement. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"Decide the short-notice charge under the service agreement."`
- On short notice, a worker who was booked is still paid for the booked time. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"v_payable := v_late and s.employee_id is not null;"`
- The amount shown is the booked hours times the booked price, and it is never shown to plan-managed participants. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"'fee', case when v_late and public._mportal_funding(s.client_id) <> 'plan_managed' then v_fee end"`
- The worker and the care team are both notified. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"'Shift cancelled'"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"'Visit cancelled — ' || coalesce(s.client_name, 'client')"`

### Related
- [Check today's visit and your upcoming visits](#check-todays-visit-and-your-upcoming-visits)
- [Request an extra visit](#request-an-extra-visit)

## Ask for a change to your details or hours

### What it's for
Ask the care team to update your details, such as a phone number, address or emergency contact, or to
add support hours each week.

### Who can do this
- Participants.
- Family contacts with full access. The section isn't shown to family contacts with care updates only, and the server refuses them.

### Before you start
- For a one-off extra visit, use **Request extra support** on Home instead. It only offers services the plan funds.
- For more hours, know how many extra hours a week you need, from 1 to 80.

### Where
| You are | How to get there |
|---|---|
| Participant | Tap **Participant** at the top right to open **Settings** → **Ask for a change** |
| Family contact with full access | Tap **Family** at the top right to open **Settings** → **Ask for a change** |

Page: `/m/me`

### Steps
1. Tap your tag at the top right (**Participant** or **Family**) to open **Settings**.
2. Under **Ask for a change**, tap **Update my details or ask for more hours**. Family contacts tap **Update {name}’s details or ask for more hours**.
3. Tap **Update details** or **More hours each week**.
4. For more hours, type the number of hours in **Extra hours per week**.
5. Describe the change in **What should change?**. For more hours, you can add a note in **Anything we should know? (optional)**.
6. Tap **Send**.

### What you see after
- "Sent — the care team will review it" — your coordinator is told. If you have no coordinator, the provider's managers and company admins are told.
- The request appears under **Ask for a change** tagged "With the team". It changes to "Approved", "Done" or "Not approved" as the care team works on it.
- A request someone else on the record sent is marked "by someone else on the record".
- Check the tag under **Ask for a change** to see where a request is up to. See Not available below.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Tell us what should change." | You chose **Update details** and left **What should change?** empty. | Describe the change, then tap **Send**. |
| "Enter the extra hours per week (1–80)." | The hours box is empty, zero or more than 80. | Type a number from 1 to 80. |
| "Keep it under 1,000 characters." | The description is too long. | Shorten it. |
| "Only care updates are shared with you — ask for full access to do this." | You're a family contact with care updates only. | Ask the participant to give you full access in their Settings. |
| "Couldn’t load {what}" | The list of your change requests couldn't be fetched. | Check your connection, then tap **Try again**. |

### Rules behind it
- Extra hours must be more than 0 and no more than 80 a week. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"if _kind = 'additional_hours' and (_hours is null or _hours <= 0 or _hours > 80) then raise exception 'invalid_hours'; end if;"`
- A details request needs a description. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"if _kind = 'update_details' and v_details is null then raise exception 'details_required'; end if;"`
- Only the participant, or a family contact with full access, can ask. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"select * into v from public._mportal_subject(true)"`
- The care team is told, with a link to the provider's Portal Requests screen. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"'info', '/requests');"`
- The provider decides these requests on its Portal Requests screen by changing their status. No update is sent to you. — *Source:* `src/pages/Requests.tsx` · `".update({ status, reviewed_by: user?.id ?? null, reviewed_at: new Date().toISOString() })"`
- The list shows your 20 most recent change requests. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"order by pr.created_at desc limit 20) r), '[]'::jsonb);"`

### Not available
> Decisions on change requests are never posted to Updates, and the care team's decision on the office screen adds no reply under the request. The tag changes, and that is all you see. (NEW-participant-family-32)

### Related
- [See where your requests are up to](#see-where-your-requests-are-up-to)
- [Request an extra visit](#request-an-extra-visit)

## See where your requests are up to

### What it's for
Follow your latest extra-visit request on Home, and your requests for changes in Settings.

### Who can do this
- Participants.
- Family contacts with full access. They see the request card on Home but not the **Your requests** board.

### Before you start
- Home shows an extra-visit request only if it was sent in the last 60 days.

### Where
| You are | How to get there |
|---|---|
| Participant | Bottom bar → **Home** → the **Extra support request** card and **Your requests**; for changes, tap **Participant** at the top right → **Ask for a change** |
| Family contact with full access | Bottom bar → **Home** → the **Extra support request** card; for changes, tap **Family** at the top right → **Ask for a change** |

Page: `/m/p` (participant) · `/m/f` (family contact) · `/m/me` (changes)

### Steps
1. Open **Home**.
2. Read the **Extra support request** card. It shows your most recent extra-visit request.
3. Participants: scroll to **Your requests** to see which column the request has reached: **Requested**, **Approved**, **Matched** or **Scheduled**.
4. For a change request, tap your tag at the top right and look under **Ask for a change**.
5. When a request is settled, tap **Make another request** to start a new one.

### What you see after
- "Awaiting approval" — the request is with your coordinator. The card says "You’ll hear back shortly."
- "Approved" — "Approved by {coordinator} — finding a suitable worker with the right qualifications and availability…"
- "Worker matched" — a worker has been offered the visit ("Awaiting their confirmation."). Once they accept, the card says "{worker} accepted the shift — it’s confirmed in your visits below."
- "Not approved" — the card shows your coordinator's note. Without a note it says "{coordinator} couldn’t approve this one — message them to talk about options."
- "Cancelled" — "This extra visit was cancelled."
- Change requests show "With the team", "Approved", "Done" or "Not approved".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {what}" | Your visits or your change requests couldn't be fetched. | Check your connection, then tap **Try again**. |

### Rules behind it
- Home looks at extra-visit requests from the last 60 days and shows the most recent one. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"and pr.created_at > now() - interval '60 days'"`
- A request counts as scheduled once a worker is on the visit, and as matched while an offer is waiting for a worker's answer. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"when s.employee_id is not null then 'scheduled'"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"when v_offer.status is not null then 'matched'"`
- The request button stays hidden while the latest request is waiting for approval or approved but not yet matched. — *Source:* `src/pages/mobile/portal/ClientHome.tsx` · `"const inFlight = latest && (latest.stage === "sent" || latest.stage === "approved");"`
- Only participants see the **Your requests** board. — *Source:* `src/pages/mobile/portal/ClientHome.tsx` · `"{!family && latest && ("`

### Related
- [Request an extra visit](#request-an-extra-visit)
- [Ask for a change to your details or hours](#ask-for-a-change-to-your-details-or-hours)
- [Read your updates](#read-your-updates)

## Read your updates

### What it's for
Read the news the app sends you, newest first. This includes decisions on extra-visit requests made in
your coordinator's app, decisions on document and statement requests, visits your coordinator
cancelled, invoice queries, new documents and, for family contacts, incident alerts.

### Who can do this
- Participants and family contacts. Which updates each person gets depends on what is shared with them (see Rules behind it).

### Before you start
- A dot on the bell at the top right means you have updates you haven't seen.

### Where
| You are | How to get there |
|---|---|
| Participant or family contact | The bell at the top right (**Updates**), or tap your tag at the top right → **Updates** |

Page: `/m/inbox`

### Steps
1. Tap the bell at the top right. `→ /m/inbox`
2. Read the list. Updates you haven't seen yet are tagged **New**.

### What you see after
- Opening the screen marks every update shown as read, and the dot on the bell goes.
- "Your request was approved" or "Your request was not approved" — your coordinator decided an extra-visit request in their app.
- "Your request was not approved" or "Your request is done" — the care team declined or closed a document-copy or statement request you made, with their note. Only the person who made the request gets this update.
- "Visit cancelled" — your coordinator cancelled a visit.
- "Incident reported — {name}" — family contacts only: an incident involving the participant was recorded. The alert has no clinical detail.
- "Invoice query resolved", "New document in your app" or "Your document is ready" — news about invoices and documents.
- With nothing yet, you see "Nothing yet — decisions on your requests and other news appear here."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {what}" | Your updates couldn't be fetched. | Check your connection, then tap **Try again**. |

### Rules behind it
- Request decisions and invoice news go only to the participant and family contacts with full access. Visit cancellations go to every approved family contact. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"case when _title = 'Visit cancelled' then 'visits' else 'full' end);"`
- When the care team declines or closes a document-copy or statement request, the person who asked gets an update with the team's note. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"case when _outcome = 'rejected' then 'Your request was not approved' else 'Your request is done' end"`
- Incident alerts reach a family contact only after the participant has made their sharing choice. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"and f.access_scope_set_at is not null loop"`
- For the most serious kinds of incident, no automatic alert is sent. The care team decides who in the family to tell, and tells them in person. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"Decide who in the family should be told, and tell them in person."`
- Decisions the provider records on its office Portal Requests screen change the request's status only, so they don't appear here. — *Source:* `src/pages/Requests.tsx` · `".update({ status, reviewed_by: user?.id ?? null, reviewed_at: new Date().toISOString() })"`
- The screen shows your 50 most recent updates and checks for new ones every minute. — *Source:* `src/hooks/use-mobile-portal.ts` · `".limit(50);"` ; `src/hooks/use-mobile-portal.ts` · `"refetchInterval: 60_000"`
- Opening the screen marks what it shows as read. — *Source:* `src/pages/mobile/portal/Inbox.tsx` · `"if (key) mark.mutate(key.split(","));"`

### Not available
> The empty screen says decisions on your requests appear here, but not all of them do. Decisions on change requests, and extra-visit requests your provider decides on its office screens, post no update. Check the request card on Home and the tags under **Ask for a change** instead. (NEW-participant-family-32)

### Related
- [See where your requests are up to](#see-where-your-requests-are-up-to)
- [Cancel a visit](#cancel-a-visit)

## Read your care notes

### What it's for
Read the note your care team writes for each visit, newest first.

### Who can do this
- Participants.
- Family contacts, once the participant has made their sharing choice. Either choice (full access or care updates only) shares care notes.

### Before you start
- Family contacts: notes appear only after the participant has chosen what to share with you.

### Where
| You are | How to get there |
|---|---|
| Participant | Bottom bar → **Notes** |
| Family contact | Bottom bar → **Notes** |

Page: `/m/p/notes` (participant) · `/m/f/notes` (family contact)

### Steps
1. Tap **Notes** in the bottom bar.
2. Scroll through the notes. Each one shows the day, the visit times, the service and who wrote it.

### What you see after
- Notes written in the last 48 hours are tagged **New**.
- With no notes yet, you see "No visit notes yet — they appear here after each visit."
- A family contact whose participant hasn't made their sharing choice sees "Care notes are shared once {name} has chosen what to share with you."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {what}" | Your care notes couldn't be fetched. | Check your connection, then tap **Try again**. |

### Rules behind it
- Only the progress notes written for a visit are shown, the 30 most recent. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"where cn.client_id = v.vclient and cn.tenant_id = v.vtenant and cn.note_type = 'progress' and cn.shift_id is not null"`
- A family contact gets no notes until the participant has made their sharing choice. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if not public._mportal_notes_shared(v.vrole, v.vfamily) then return '[]'::jsonb; end if;"`
- A note counts as new for 48 hours after it is written. — *Source:* `src/pages/mobile/portal/ClientNotes.tsx` · `"Date.now() - new Date(n.created_at).getTime() < 48 * 3600_000"`

### Related
- [Check today's visit and your upcoming visits](#check-todays-visit-and-your-upcoming-visits)
- [Read your updates](#read-your-updates)
