---
title: Money, plan, agreement and documents
personas: [participant, family]
roles: []
modules: []
routes:
  - /m/p/budget
  - /m/f/budget
  - /m/p/statement/:month
  - /m/f/statement/:month
  - /m/p/plan
  - /m/f/plan
  - /m/p/agreement
  - /m/f/agreement
  - /m/p/docs
  - /m/f/docs
  - /m/me
sources:
  - src/pages/mobile/portal/ClientBudget.tsx
  - src/pages/mobile/portal/Statement.tsx
  - src/pages/mobile/portal/Plan.tsx
  - src/pages/mobile/portal/Agreement.tsx
  - src/pages/mobile/portal/Documents.tsx
  - src/pages/mobile/portal/Settings.tsx
  - src/pages/mobile/portal/ClientHome.tsx
  - src/pages/mobile/portal/ui.tsx
  - src/components/mobile/PortalLayout.tsx
  - src/lib/mobile-portal.ts
  - src/lib/portal-plan.ts
  - src/lib/portal-docs.ts
  - src/lib/print-html.ts
  - src/hooks/use-mobile-portal.ts
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20260929040000_weekly_participant_invoices.sql
  - supabase/migrations/20260930020000_participant_family_gaps.sql
  - supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql
  - supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql
  - supabase/functions/mportal-document-url/index.ts
  - supabase/functions/mportal-statement-resend/index.ts
covers: [fp-invoice-statement, fp-agreement-docs]
gaps: [GAP-027, GAP-074, GAP-086, NEW-participant-family-41, NEW-participant-family-42, NEW-participant-family-43]
status: current
last_verified: 444becf
---

# Money, plan, agreement and documents

Participants and their family contacts use the phone app (the participant screens under `/m/p` and the
family screens under `/m/f`) to see how the plan's funding is going, approve or query invoices on a
self-managed plan, get monthly statements, read the care plan and its goals, sign the service agreement,
and open documents the provider has shared. What appears depends on how the plan is funded
(self-managed, plan-managed, NDIA-managed, or Support at Home) and, for a family contact, on whether the
participant has given them full access or care updates only.

On this page, *your coordinator* means the coordinator your provider assigns to you, not a separate
support-coordination business. Invoice approvals and queries, document requests and signed agreements
are sent to your provider's team, never to a support coordinator from another business (GAP-074).

> Not available: participant and family logins have no in-app help assistant (GAP-086). If you are stuck,
> contact your provider.

## Check your budget or statements

### What it's for
See how much of each funding category has been used, and what has been spent or charged recently. The
screen is called Budget for an NDIS plan, and Statements for Support at Home.

### Who can do this
- The participant. The app knows you are the participant because your login is linked to the
  participant's record.
- A family contact whom the participant has given full access. Family contacts with care updates only
  don't see the tab at all.

### Before you start
- Nothing is needed. If no funding categories have been recorded yet, the screen says "No funding
  categories are recorded for this plan yet."

### Where
| You are | How to get there |
|---|---|
| Participant | Bottom tab **Budget** (or **Statements** on Support at Home) |
| Family contact with full access | Bottom tab **Budget** (or **Statements** on Support at Home) |

Page: `/m/p/budget` (participant) · `/m/f/budget` (family)

### Steps
1. Tap the **Budget** tab at the bottom of the screen. On Support at Home the tab is called **Statements**. `→ /m/p/budget`
2. Scroll down to read each part of the screen: the funding categories (or the itemised services), any invoices, **Statements** and **Recent activity**.

### What you see after
- An NDIS plan shows a card for each funding category with the amount left, or the share used, and a
  pace note: "On track", "Faster than planned" or "Underspent". Under the cards, the categories are
  grouped into "Core supports", "Capacity building" and "Capital".
- On a plan-managed plan there are no dollar amounts, only the share used, and the **Plan-managed** card
  says your invoices go to your plan manager for approval, so there is nothing for you to do.
- On Support at Home there are no invoices. The **Support at Home** card explains that the provider
  manages the funding, and the list shows this month's itemised services, or "No charges yet this
  month."
- **Recent activity** lists the latest changes to the budget, marked **New** for the first 48 hours, or
  "No spending recorded yet." Family contacts don't see this section, the funding-route cards or the
  pace notes under each group.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {item}" | The app couldn't reach the server. | Check your connection, then tap **Try again**. |
| "No funding categories are recorded for this plan yet." | Your provider hasn't recorded the plan's funding categories, or the ones recorded have ended. | Ask your coordinator to add the plan's funding. |
| "Monthly statements appear here after the first month of services." | No services have been completed in an earlier month yet. | Wait until a month with completed services has ended. |

### Rules behind it
- The screen follows the plan's funding: a Support at Home participant sees Statements, and everyone else sees the plan's management type. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"select case when c.segment = 'aged_care' then 'aged_care'"`
- On a plan-managed plan the server sends no dollar amounts for the funding categories. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"'total', case when v_funding = 'plan_managed' then null else fb.allocated_amount end"`
- Only active funding categories that have not ended are shown. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"(fb.effective_until is null or fb.effective_until >= v_today)"`
- A family contact with care updates only is refused, and the app sends them back to Home. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if _full and v.vscope <> 'full' then raise exception 'family_access_care_only'; end if;"` ; `src/pages/mobile/portal/ClientBudget.tsx` · `"if (!allowed) return <Navigate to="/m/f" replace />;"`
- Recent activity shows the last 8 budget entries. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"order by b.created_at desc limit 8"`
- Support at Home itemised services are this month's services that have been billed, each at the amount billed for it. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"'date', s.shift_date, 'who', e.full_name, 'amt', public.shift_billed_amount(s.id)) as x"`

### Not available
> On an NDIA-managed plan, the **NDIA-managed** card says claims go to the NDIA through PRODA and shows
> the last batch. ProtectorCare sends nothing to PRODA itself: the card shows the latest batch your
> provider marked as submitted in ProtectorCare (GAP-027).

### Related
- [Approve or query an invoice](#approve-or-query-an-invoice)
- [View, download or email a monthly statement](#view-download-or-email-a-monthly-statement)

## Approve or query an invoice

### What it's for
Tell your provider an invoice is OK to be paid, or put it on hold while your coordinator looks into it.
This applies only to self-managed NDIS plans, where you pay the provider yourself.

### Who can do this
- The participant, when the plan is self-managed.
- A family contact with full access to a self-managed participant. Their card says "Awaiting approval ·
  you’re authorised".

### Before you start
- Your plan is self-managed. Plan-managed invoices go to the plan manager, NDIA-managed services are
  claimed by your provider, and Support at Home has no invoices.
- The invoice shows under **Awaiting your approval**: your provider has marked it sent, and nobody has
  approved it yet.

### Where
| You are | How to get there |
|---|---|
| Participant | Bottom tab **Budget** → the card marked **Awaiting your approval** |
| Family contact with full access | Bottom tab **Budget** → the card marked **Awaiting approval · you’re authorised** |

Page: `/m/p/budget` (participant) · `/m/f/budget` (family)

### Steps
1. Tap the **Budget** tab at the bottom of the screen. `→ /m/p/budget`
2. Find the card marked **Awaiting your approval** and check the invoice number, the total, and the services listed under it.
3. Tap **Approve** if the invoice is right, or tap **Query** to put it on hold.

### What you see after
- "Approved — {provider} has been told it’s OK to be paid" — the invoice is approved for payment, and
  your coordinators are told (or, if no coordinator is assigned, your provider's managers and company admins).
- "Query sent to {coordinator} — the invoice is on hold" — the invoice is on hold and your coordinator
  is told. In the invoice list it shows "Queried — {coordinator} notified".
- If your coordinator marks the query resolved, you get an update called "Invoice query resolved" in
  **Updates**, and the invoice is back under **Awaiting your approval**.
- Invoices that aren't waiting are listed below with **Approved** or **Paid**. See Not available below
  for invoices from your provider's weekly billing.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This invoice has already been dealt with." | Someone has already approved or queried it, or your provider has changed it. | Open another tab and come back to **Budget** to see where it is up to. Message your coordinator if the invoice looks wrong. |
| "Invoices go to your plan manager — nothing to approve here." | The plan is no longer self-managed. | Nothing to do. Your plan manager approves invoices. |
| "Only care updates are shared with you — ask for full access to do this." | You are a family contact with care updates only. | Ask the participant to give you full access. |
| `invoice_not_found` | The invoice was removed or isn't on this participant's record. | Message your coordinator. |

### Rules behind it
- Only a self-managed plan can approve or query invoices in the app. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if public._mportal_funding(v.vclient) <> 'self_managed' then raise exception 'not_self_managed'; end if;"`
- An invoice can be approved or queried only while it is sent or overdue and not yet approved. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if i.status::text not in ('sent', 'overdue') or i.approved_at is not null then raise exception 'invoice_not_awaiting_approval'; end if;"`
- The list shows only invoices that have been sent, are overdue, paid or queried, newest first, up to 12. Settled invoices are cut to the latest 4. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"and inv.status::text in ('sent', 'overdue', 'paid', 'disputed')"` ; `src/pages/mobile/portal/ClientBudget.tsx` · `"settled.slice(0, 4)"`
- Weekly invoices are approved at the moment they are issued. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"approved_at = now(), approved_by = _actor,"`
- Approving records who approved it and when. Querying marks the invoice disputed and adds a note that you queried it. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"update public.invoices set approved_at = now(), approved_by = auth.uid(), updated_at = now() where id = i.id;"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"update public.invoices set status = 'disputed',"`
- The participant's coordinators are told, or the provider's managers and company admins when no coordinator is assigned. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"-- Notify the client's coordinators (or, with none assigned, the tenant's managers)."`
- When the coordinator resolves a query, the invoice goes back to sent and the participant side is told. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"It is ready for your approval again."`

### Not available
> Invoices from your provider's weekly billing are approved when they are issued, so they never wait for
> you. They stay hidden until your provider marks them sent, and then show **Approved** although you
> didn't approve them, with no **Approve** or **Query**. If one looks wrong, message your coordinator.
> (NEW-participant-family-41)

### Related
- [Check your budget or statements](#check-your-budget-or-statements)

## View, download or email a monthly statement

### What it's for
Get a month's statement of completed services to read in the app, save as a PDF, download as a
spreadsheet, or have emailed to you.

### Who can do this
- The participant, on any funding type.
- A family contact with full access. Contacts with care updates only can't open statements.

### Before you start
- The month has ended and had at least one completed service. The **Statements** list shows the last
  three such months.
- To have it emailed, your login needs an email address. The statement goes to the email you sign in with.

### Where
| You are | How to get there |
|---|---|
| Participant | Bottom tab **Budget** (or **Statements**) → **Statements** → **View** beside the month |
| Family contact with full access | Bottom tab **Budget** (or **Statements**) → **Statements** → **View** beside the month |

Page: `/m/p/statement/:month` (participant) · `/m/f/statement/:month` (family)

### Steps
1. Tap the **Budget** tab at the bottom of the screen (**Statements** on Support at Home). `→ /m/p/budget`
2. Under **Statements**, tap **View** beside the month you want. `→ /m/p/statement/:month`
3. Tap **Print or save as PDF**, **Download CSV** or **Email it to me**.

### What you see after
- The statement lists each completed service by date, with the worker and hours. On a plan-managed plan
  there are no amounts, and it ends with "Invoices for these services go to your plan manager."
  Otherwise each line shows its amount, or "not yet invoiced" ("not yet charged" on Support at Home),
  and a total.
- **Print or save as PDF** opens your device's print sheet, where you can choose to save a PDF.
  **Download CSV** saves a spreadsheet file and shows "{month} statement downloaded".
- **Email it to me** shows "On its way to {email}." when the email is queued. If your provider's email
  isn't set up, it shows "Request sent. Your provider’s email isn’t set up yet, so the care team will
  send the statement another way." Either way, the request is listed under **Your requests** on the
  **Documents** screen.
- On the **Statements** list, the **PDF**, **CSV** and **Email** buttons beside a month do the same
  without opening the statement.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No completed services this month." | No services were completed in that month. | Pick another month from the **Statements** list. |
| "Printing isn’t available on this device — download the statement instead." | Your device or browser wouldn't open the print sheet. | Tap **Download CSV** instead. |
| "You’ve already asked for this — it’s with the care team." | You asked for the same month to be emailed in the last 10 minutes. | Check your email, or wait 10 minutes and try again. |
| "Your login has no email address to send it to — ask your provider." | The login you use has no email address. | Ask your provider, or use **Print or save as PDF** or **Download CSV**. |
| "Pick a month from the last two years." | The month is in the future or more than two years ago. | Pick a month from the **Statements** list. |
| "There were no completed services that month, so there’s no statement." | Nothing was completed in that month, so there is nothing to email. | Pick another month. |
| `email_not_queued` | The statement email couldn't be queued. Your request stays with the care team, who are told to send it another way. | Use **Download CSV** or **Print or save as PDF** in the meantime. |
| `request_failed` | The request couldn't be filed. | Try again later, or message your coordinator. |
| "Couldn’t load {item}" | The app couldn't reach the server. | Check your connection, then tap **Try again**. |

### Rules behind it
- The Statements list offers the last three months with completed services, from the past 12 months, not counting this month. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"-- Statement months: the last three months with delivered services."`
- A statement lists the month's completed services, each at the amount billed for it. Plan-managed statements carry no amounts, on screen, in the file or in the email. — *Source:* `supabase/migrations/20260929040000_weekly_participant_invoices.sql` · `"public.shift_billed_amount(s.id) end)"` ; `src/lib/mobile-portal.ts` · `"const withAmount = funding !== "plan_managed";"`
- Statements are refused to family contacts with care updates only. — *Source:* `src/pages/mobile/portal/Statement.tsx` · `"mportal_statement refuses care-updates-only contacts"`
- Emailing needs a month in the last 24 months with completed services, an email on your login, and no request for the same month in the last 10 minutes. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"(date_trunc('month', v_today) - interval '24 months')::date"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"pr.created_at > now() - interval '10 minutes'"`
- When the email can't go automatically, the request stays open and the care team is told to send it another way. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"Send it another way, then close the request in Portal Requests."`
- The PDF is made by printing the statement from a hidden frame, so no pop-up window is needed. — *Source:* `src/lib/print-html.ts` · `"The page is loaded into a hidden frame and printed from there."`

### Not available
> When the statement email can't be queued, the app shows the code `email_not_queued` instead of its
> message "The statement couldn’t be emailed. Your request is with the care team, who will send it another
> way." The request still stays with the care team. (NEW-participant-family-42)

### Related
- [Check your budget or statements](#check-your-budget-or-statements)
- [Ask for a copy of a document](#ask-for-a-copy-of-a-document)

## Read your plan and goals

### What it's for
See the care plan your provider has approved, the goals the care team is working on with you, and
where your service agreement is up to.

### Who can do this
- The participant.
- A family contact, once the participant has chosen what to share with them. Contacts with care updates
  only see the plan and goals, but not the agreement's value or the link to read it.

### Before you start
- Nothing is needed. Until your provider has an approved plan on record, the screen says "No approved
  care plan is on record yet. Your coordinator will add it once it’s agreed."

### Where
| You are | How to get there |
|---|---|
| Participant | Tap **Participant** at the top right to open **Settings** → **Plan & goals**. Or, on **Home**, tap **Plan & goals** beside **Plan at a glance** (shown when the plan has funding categories) |
| Family contact | Tap **Family** at the top right to open **Settings** → **Plan & goals** |

Page: `/m/p/plan` (participant) · `/m/f/plan` (family)

### Steps
1. Tap the role tag at the top right (**Participant** or **Family**) to open **Settings**. `→ /m/me`
2. Tap **Plan & goals**. `→ /m/p/plan`
3. Read **Current plan**, **Goals** and **Service agreement**.

### What you see after
- **Current plan** shows "NDIS plan" or "Support at Home" (with the classification) and the plan dates.
- **Goals** lists each goal with a tag: **Achieved**, **Needs attention**, **Not started**,
  **In progress** or **Working on it**, and the progress and target date when recorded.
- **Service agreement** shows the agreement's version and whether it is signed or waiting for a
  signature, or "No service agreement has been sent yet."
- A family contact who hasn't been given a sharing choice yet sees "The plan is shared once {name} has
  chosen what to share with you."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No approved care plan is on record yet. Your coordinator will add it once it’s agreed." | No active, approved care plan is on record. | Ask your coordinator. |
| "No goals are recorded on the plan yet." | The current plan has no goals recorded. | Ask your coordinator to add your goals. |
| "Couldn’t load {item}" | The app couldn't reach the server. | Check your connection, then tap **Try again**. |

### Rules behind it
- The screen shows the participant's active care plan, the most recent first. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"where p.client_id = v.vclient and p.tenant_id = v.vtenant and p.status = 'active'"`
- A family contact sees the plan only after the participant has made the sharing choice. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"if not public._mportal_notes_shared(v.vrole, v.vfamily) then"`
- The agreement's value is left out for a plan-managed plan and for family contacts without full access. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"v_money := (v.vrole = 'participant' or v.vscope = 'full') and v_funding <> 'plan_managed';"`
- When there is a signed agreement, this screen shows it, even if a newer version is waiting for a signature. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"order by (a.status = 'signed') desc, a.version desc, a.created_at desc limit 1;"`

### Related
- [Sign your service agreement](#sign-your-service-agreement)

## Sign your service agreement

### What it's for
Read the service agreement your provider sent and sign it in the app by typing your full legal name.

### Who can do this
- The participant.
- A family contact with full access whom the provider has recorded as the participant's legal nominee
  (NDIS plan nominee, guardian, power of attorney or another legal representative). They sign on the
  participant's behalf with their own legal name.
- Other family contacts with full access can read the agreement but not sign it. Contacts with care
  updates only can't open it.

### Before you start
- Your provider has sent the agreement. On **Plan & goals**, the **Service agreement** section shows
  **Read and sign the agreement**. If an earlier version is already signed, it shows that version and
  the link says **Read the agreement** instead.
- Know your full legal name as your provider recorded it, not a preferred name. The box label shows it
  in brackets.

### Where
| You are | How to get there |
|---|---|
| Participant | Tap **Participant** at the top right → **Plan & goals** → **Read and sign the agreement** |
| Family contact recorded as legal nominee | Tap **Family** at the top right → **Plan & goals** → **Read the agreement** |

Page: `/m/p/agreement` (participant) · `/m/f/agreement` (family)

### Steps
1. Tap the role tag at the top right to open **Settings**, then tap **Plan & goals**. `→ /m/p/plan`
2. Under **Service agreement**, tap **Read and sign the agreement** (a legal nominee taps **Read the agreement**). `→ /m/p/agreement`
3. Read the **Term**, the supports and their prices, and the total agreed value. If anything is wrong, message your coordinator instead of signing.
4. In **Type your full legal name**, type your name exactly as it is shown in brackets. A legal nominee sees **Type your own full legal name** and types their own legal name.
5. Tick **I have read this service agreement and I agree to it.** (a legal nominee's box adds **on behalf of** and the participant's name).
6. Tap **Sign the agreement**.

### What you see after
- "Signed — your provider has been told" — the agreement is signed, and the participant's coordinators
  and the provider's managers and company admins are told.
- The card now shows **Signed** and "Signed in the app by {name} on {date}."
- When a legal nominee signs, the participant gets an update called "Your service agreement was signed".
- If you can't sign it yourself, the screen says "Waiting for {name} to sign it (or their legal nominee,
  if they have one)."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Type your full legal name." | The name box is empty or too short. | Type your full legal name. |
| "Type your full legal name as it is on the agreement: {name}." | The name you typed doesn't match the legal name on record. | Type the name exactly as shown. If it's wrong, ask your provider to fix it before you sign. |
| "Type your own full legal name as your provider recorded it: {name}." | You are signing as a legal nominee, and the name doesn't match the one your provider recorded for you. | Type that name exactly, or ask your provider to correct it. |
| "Tick the box to confirm you agree." | The confirmation box isn't ticked. | Tick the box, then tap **Sign the agreement**. |
| "Type your full legal name exactly as it is on the agreement — not a preferred name." | The server found the name doesn't match the legal name on record. | Type your legal name, not a preferred name. |
| "This agreement isn’t waiting for a signature any more." | It was signed already, or your provider withdrew or replaced it. | Go back to **Plan & goals** to see where it is up to. |
| "That agreement isn’t on your record." | The agreement doesn't belong to this participant. | Message your coordinator. |
| "Only the participant (or, for an agreement, their recorded legal nominee) can do this." | You are a family contact who isn't recorded as the legal nominee. | The participant signs, or the provider records the legal nominee first. |

### Rules behind it
- Only the participant, or a full-access family contact recorded as their legal nominee, can sign. — *Source:* `supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql` · `"if n.id is null then raise exception 'participant_only'; end if;"`
- The typed name is compared with the legal name only: the participant's name on record, never a preferred name, or the nominee's recorded legal name. — *Source:* `supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql` · `"-- Legal name only: the participant's clients.name (never preferred_name); a nominee's recorded"`
- Prices and the agreed value are shown to everyone who signs, plan-managed included. — *Source:* `supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql` · `"'money_shown', true, 'signer', v_signer,"`
- Signing keeps a fingerprint (hash) of exactly what was shown, with the IP address and browser when they are passed on. — *Source:* `supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql` · `"v_hash := encode(digest(convert_to(v_snap::text, 'UTF8'), 'sha256'::text), 'hex');"`
- Signing notifies the participant's coordinators, and the provider's managers and company admins every time, whether or not a coordinator is assigned. — *Source:* `supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql` · `"perform public._mportal_notify_managers(a.tenant_id, 'Service agreement signed — '"`
- The record of signing can't be changed afterwards. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"raise exception 'service_agreement_acceptances is append-only';"`
- Signing a changed agreement (a variation) replaces the earlier signed one. — *Source:* `supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql` · `"update public.service_agreements set status = 'superseded', updated_at = now() where id = a.parent_id and status = 'signed';"`
- The agreement screen shows the version waiting for a signature first. — *Source:* `supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql` · `"order by (a.status = 'sent') desc, a.version desc, a.created_at desc limit 1;"`

### Not available
> When an earlier version is already signed, **Plan & goals** shows that version as signed and doesn't
> ask you to sign the changed agreement your provider sent. Tap **Read the agreement** to open the version
> that is waiting for your signature. (NEW-participant-family-43)

### Related
- [Read your plan and goals](#read-your-plan-and-goals)
- [Ask for a copy of a document](#ask-for-a-copy-of-a-document)

## Open a document your provider shared

### What it's for
Open a document your provider has shared with you, such as a copy of your plan. Each document opens
through a link that works for five minutes.

### Who can do this
- The participant.
- A family contact with full access. Contacts with care updates only don't see **Documents** in
  Settings.

### Before you start
- Your provider has shared the document with you. Documents your provider files are not shared until
  a staff member shares them.

### Where
| You are | How to get there |
|---|---|
| Participant | Tap **Participant** at the top right to open **Settings** → **Documents** |
| Family contact with full access | Tap **Family** at the top right to open **Settings** → **Documents** |

Page: `/m/p/docs` (participant) · `/m/f/docs` (family)

### Steps
1. Tap the role tag at the top right to open **Settings**. `→ /m/me`
2. Tap **Documents**. `→ /m/p/docs`
3. Under **Shared with you**, tap **Open** beside the document.

### What you see after
- The button shows **Opening…**, then the document downloads to your device.
- If nothing has been shared yet, the screen says "Nothing has been shared yet. Ask for a copy below."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That document isn’t shared with you any more." | Your provider stopped sharing it, or it can't be shared. | Ask for a copy. |
| "The file couldn’t be opened right now — try again shortly." | The link couldn't be made. | Wait a moment, then tap **Open** again. |
| "Only care updates are shared with you — ask for full access to do this." | You are a family contact with care updates only. | Ask the participant to give you full access. |
| `access_check_failed` | The server couldn't check your access. | Try again later, or message your coordinator. |

### Rules behind it
- Only documents a staff member has shared with the participant are listed. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"d.shared_with_client and public._client_document_shareable(d)"`
- Family contacts without full access are not shown documents. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"if v.vrole = 'family' and v.vscope <> 'full' then"`
- The link lasts five minutes. — *Source:* `supabase/functions/mportal-document-url/index.ts` · `"const TTL_SECONDS = 300;"`
- Every time a document is opened, the provider's audit log records it. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"'client_document_opened_in_app'"`

### Related
- [Ask for a copy of a document](#ask-for-a-copy-of-a-document)

## Ask for a copy of a document

### What it's for
Ask your provider for a copy of your NDIS plan, service agreement, care plan or another document. The
care team shares it on the Documents screen.

### Who can do this
- The participant.
- A family contact with full access.

### Before you start
- If you need something other than a plan or agreement copy, know which document it is. You have to
  say so in the note.

### Where
| You are | How to get there |
|---|---|
| Participant | Tap **Participant** at the top right to open **Settings** → **Documents** → **Request a copy** |
| Family contact with full access | Tap **Family** at the top right to open **Settings** → **Documents** → **Request a copy** |

Page: `/m/p/docs` (participant) · `/m/f/docs` (family)

### Steps
1. Open **Documents** from **Settings**. `→ /m/p/docs`
2. Under **Request a copy**, tap **Ask for a document**.
3. Choose **NDIS plan copy**, **Service agreement copy**, **Care plan copy** or **Something else**.
4. Type a note in **Anything we should know? (optional)**. If you chose **Something else**, type which document you need in **Which document do you need?**.
5. Tap **Send**.

### What you see after
- "Sent — the care team will share it here" — your coordinators (or, with none assigned, the
  provider's managers and company admins) are told.
- The request shows under **Your requests** as **With the team**, then **Done**, **Approved** or
  **Not approved**, with the care team's note.
- When the care team shares the document, you get an update called "Your document is ready" and the
  document appears under **Shared with you**. If they decline or close the request, the update is
  "Your request was not approved" or "Your request is done".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Tell us which document you need." | You chose **Something else** but left the note empty. | Type which document you need. |
| "You’ve already asked for this — it’s with the care team." | You already have an open request for the same kind of document. | Wait for the care team. It shows under **Your requests**. |
| "Only care updates are shared with you — ask for full access to do this." | You are a family contact with care updates only. | Ask the participant for full access, or ask them to request it. |

### Rules behind it
- **Something else** needs a note, and a note is at most 1,000 characters. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"if _kind = 'other' and v_note is null then raise exception 'details_required'; end if;"` ; `src/pages/mobile/portal/Documents.tsx` · `"maxLength={1000}"`
- You can have one open request per kind of document. Requests for something else aren't limited. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"and _kind <> 'other') then"`
- The care team is told, and fulfils the request by sharing a filed document. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"Share the document from Portal Requests."` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"'Your document is ready'"`
- **Your requests** lists the latest 20 document and statement requests on the participant's record, including ones other people made. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"order by pr.created_at desc limit 20"`

### Related
- [Open a document your provider shared](#open-a-document-your-provider-shared)
- [View, download or email a monthly statement](#view-download-or-email-a-monthly-statement)
