---
title: Participant statements
personas: [plan_manager]
roles: []
modules: []
routes: [/entity?s=statements]
sources:
  - src/components/entities/pm/PmStatementsSection.tsx
  - src/lib/pm-statement.ts
  - src/hooks/use-pm-gaps.ts
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - supabase/migrations/20260930010000_pm_gaps.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [PM-14]
gaps: [NEW-plan-manager-61, NEW-plan-manager-62, NEW-plan-manager-63, NEW-plan-manager-64]
status: current
last_verified: 444becf
---

# Participant statements

This page is for plan-management firms. The **Statements** section builds a plain-language, itemised
statement of a participant's plan for this quarter, last quarter or the whole plan so far. You check it
on screen, then email it to the participant, print it, save it as a PDF or download it as a CSV file.
Statements are never sent automatically or on a schedule: someone in your firm sends each one. The
email always goes to the address on the participant's record, which the provider that holds your
participants' records (Protector & Care) keeps, so you can't type a different address here. The
participant app doesn't show these statements.

## Build a participant statement

### What it's for
Put together a plain-language, itemised statement of a participant's plan for this quarter, last quarter or the whole plan so far.
You check it on screen before you email, print or download it.

### Who can do this
- Every active member of a plan-management firm: owners, admins and other members. The **Statements**
  section is shown to anyone in a plan-management firm.
- You see only the participants who have engaged your firm for plan management.

### Before you start
- The participant has engaged your firm for plan management, for example once Protector & Care confirms your [onboarding request](onboard-clients.md#onboard-a-plan-managed-client).

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace, on a computer | Left-hand rail → **Statements** (under the **Plan management** heading when your firm also does support coordination) |
| Member of a firm without its own workspace, on a phone | Pick **Statements** from the section list at the top of the screen |
| Member of a firm with its own workspace | Sidebar → **Plan management** → **Statements** |

Page: `/entity?s=statements`

### Steps
1. Open **Statements**. `→ /entity?s=statements`
2. Click the participant's name in the row of names at the top. The first name is selected to begin with.
3. Pick the period: the chip for this quarter, the chip for last quarter (each shows its months), or **Full plan to date**.
4. Click **Build statement**.

### What you see after
- The statement opens under the button, headed "{firm} · Participant statement" and "Statement — {name}", with the period's dates and "plain-language summary".
- Three short sections follow. **What was spent** gives each budget's invoices and total for the period. **Where your plan stands** says how much of the plan budget is used, how much of the plan year has passed, what remains and which budget is the most used. **Invoices handled for you** counts the invoices received, paid and still being processed.
- **Itemised** lists each invoice with its date, provider, invoice number, the budget it is **Charged to** (or **Not charged**), the amount and its status, which reads "Paid {date}" once a payment has been recorded against the invoice.
- With no invoices in the period, the statement says "Nothing was invoiced in this period." and "No invoices were received for you in this period.", and there is no **Itemised** table. With no budgets loaded, it says "No plan budgets are loaded for this participant yet."
- If you click another participant or another period, the statement closes. Click **Build statement** again.
- Your firm's logo heads the statement only when your firm runs its own ProtectorCare workspace that is verified and has a logo saved. Otherwise the statement shows your firm's name only.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No plan-managed participants yet." | No participant has engaged your firm for plan management yet. | Onboard the client first. They appear here once the engagement is active. |
| "Couldn’t load your participants: {message}" | The list of participants couldn't be loaded. | Refresh the page. If it keeps happening, contact ProtectorCare. |
| "Participant not found" | The participant's record has been removed by Protector & Care, which holds it. | Refresh the page. Contact Protector & Care if you think the record should still be there. |
| "Couldn't load your firm's logo ({message}) — the statement prints under the firm's name only." | The logo couldn't be loaded. The figures are still correct. | Carry on without the logo, or refresh the page to try again. |

### Rules behind it
- **Statements** is shown to every member of a plan-management firm, not only owners and admins. — *Source:* `src/lib/entity-sections.ts` · `"description: "Participant statements — plain-language, itemised, ready to send.", when: (c) => c.hasPM"`
- Only participants engaged with your firm for plan management are listed. — *Source:* `src/pages/EntityPortal.tsx` · `"const pmPicker = pickerParticipants(participants, "pm");"` ; `src/hooks/use-entity-participant.ts` · `"if (kind && r.service_kind !== kind) continue;"`
- This quarter runs from the first day of the current calendar quarter to today. Last quarter is the whole previous calendar quarter. — *Source:* `src/lib/pm-statement.ts` · `"This quarter, last quarter, and the whole plan to date"` ; `src/lib/pm-statement.ts` · `"{ key: "this", label: label(cur), from: iso(cur), to: iso(now) },"`
- **Full plan to date** starts on the earliest start date of the participant's current budgets. If none of them has a start date, it starts on 1 January this year. — *Source:* `src/components/entities/pm/PmStatementsSection.tsx` · `"starts at the plan start the platform holds (earliest live budget category)"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_from date := coalesce(_from, date_trunc('year', current_date)::date);"`
- An invoice is on the statement when its invoice date falls in the period. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"and i.issued_date between v_from and v_to"`
- **Where your plan stands** uses the participant's current budget balances, not just the period. What remains is the amount allocated, less what is spent and what is committed, across all current budgets. — *Source:* `src/lib/pm-statement.ts` · `"Where the plan stands — current balances against time elapsed."` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"'remaining', (select coalesce(sum(allocated_amount - spent_amount - committed_amount), 0) from cats),"`
- **Charged to** shows the budget an invoice was charged to in a payment run. Until the invoice is in a payment run that hasn't been cancelled, it shows **Not charged**. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"left join public.pm_payment_batch_items bi on bi.invoice_id = i.id and not bi.cancelled"`
- The statement on screen belongs to the participant and period it was built for, so changing either one closes it. — *Source:* `src/components/entities/pm/PmStatementsSection.tsx` · `"const showing = built && built.pid === selected && built.key === periodKey;"`
- A firm's logo is used only when the firm runs its own verified ProtectorCare organisation. — *Source:* `supabase/migrations/20261002050100_document_branding.sql` · `"its logo only when the firm runs its own verified ProtectorCare organisation"`

### Related
- [Send a participant statement](#send-a-participant-statement)
- [Print or download a participant statement](#print-or-download-a-participant-statement)
- Guide `pm-pay-providers` · [Pay providers with a payment run](remittance-and-provider-payments.md#pay-providers-with-a-payment-run) (how an invoice gets a budget in **Charged to**)

## Send a participant statement

### What it's for
Email a participant their plan statement at the address on their record, and keep a record of what was sent.
Any member of your firm can send it.

### Who can do this
- Every active member of an active plan-management firm. **Email to participant** is greyed out when your
  firm isn't active.
- The server checks again that you are an active member of the firm and that the participant has engaged
  your firm for plan management.

### Before you start
- The participant's record needs an email address. The provider that holds your participants' records (Protector & Care) keeps it, so ask Protector & Care to add or correct it.
- Build the statement first. **Email to participant** is under the statement.
- Early in the day, a period that ends today (this quarter, or **Full plan to date**) can't be emailed yet: until 10 am AEST (11 am AEDT, earlier in Adelaide and Perth) the server's date is still yesterday's (NEW-plan-manager-61). Last quarter can be emailed at any time.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace, on a computer | Left-hand rail → **Statements** (under the **Plan management** heading when your firm also does support coordination) |
| Member of a firm without its own workspace, on a phone | Pick **Statements** from the section list at the top of the screen |
| Member of a firm with its own workspace | Sidebar → **Plan management** → **Statements** |

Page: `/entity?s=statements`

### Steps
1. Open **Statements**. `→ /entity?s=statements`
2. Click the participant's name in the row of names at the top.
3. Pick the period: this quarter, last quarter or **Full plan to date**.
4. Click **Build statement** and check the statement.
5. Click **Email to participant**.
6. Check the new line at the top of the **Sent to** list at the bottom of the page.

### What you see after
- "Statement queued for email to {address}" — the statement is queued to the address on the participant's record. The button reads **Sending…** while that happens.
- A new line appears at the top of **Sent to**, with the period, the address, when it was sent, who sent it and "Queued". The status changes once the email service has sent it (see [Check what was sent to a participant](#check-what-was-sent-to-a-participant)).
- The participant gets an email with the subject "Your plan statement — {from} to {to}". It has the totals invoiced and paid in the period, what is left in each budget and the list of invoices, but no logo and no **Charged to** column.
- Under the buttons: "Emailed to the address on the participant’s record, and kept here as sent. The participant app doesn’t show plan-managed statements."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "There’s no email address on file for this participant. Ask the provider to add it to their record." | The participant's record has no email address, or what's there isn't a valid address. The provider that keeps the record is Protector & Care. | Ask Protector & Care to add the address to the participant's record, then send again. Meanwhile you can print the statement. |
| "Email to this participant’s address has bounced or been unsubscribed, so nothing was sent." | Email to this address bounced before, or the address was unsubscribed, so ProtectorCare won't send to it. | Ask the participant for another address and ask Protector & Care to update the record. Meanwhile, print the statement or save it as a PDF and give them that. |
| "This statement was emailed to the participant in the last 10 minutes — check “Sent to” before sending it again." | Someone in your firm emailed this participant the statement for the same dates less than 10 minutes ago. | Check **Sent to**. If it really needs to go again, wait 10 minutes. |
| "The statement period can’t end in the future." | The period ends today, but the server's date is still yesterday's. This happens until 10 am AEST (11 am AEDT, earlier in Adelaide and Perth) (NEW-plan-manager-61). | Send it later in the day, or send last quarter instead. |
| "The statement period isn’t valid." | The period starts after it ends. This happens with **Full plan to date** when all of the participant's budgets start after today. | Pick this quarter or last quarter instead. |
| "This participant hasn’t engaged your firm for plan management." | The participant's plan-management engagement with your firm has ended. | Refresh the page. If you think the engagement should still be active, contact ProtectorCare. |
| "Only your firm’s owners and admins can do this." | Despite the wording, any member can send statements: this means your membership of the firm is no longer active (NEW-plan-manager-64). | Ask your firm's owner or an admin to check your membership. |
| "Something went wrong — please try again." | The send failed for another reason. | Try again. If it keeps happening, contact ProtectorCare. |

### Rules behind it
- Any active member of the plan-management firm can send a statement, not only owners and admins, and only for a participant actively engaged with the firm for plan management. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"if not public._pm_is_member(_entity_id, v_uid) then raise exception 'not_authorised'; end if;"` ; `supabase/migrations/20260930010000_pm_gaps.sql` · `"and pe.service_kind = 'pm' and pe.status = 'active') then"`
- **Email to participant** is greyed out unless your firm's status is active. — *Source:* `src/pages/EntityPortal.tsx` · `"const pmMemberEntity = entities.find((e) => e.entity_type === "plan_management" && e.status === "active");"` ; `src/components/entities/pm/PmStatementsSection.tsx` · `"disabled={!entityId || send.isPending}"`
- The statement goes only to the email address on the participant's record. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"select cl.id, cl.name, cl.email, cl.tenant_id into v_client from public.clients cl"` ; `supabase/migrations/20260930010000_pm_gaps.sql` · `"then raise exception 'no_email_on_file'"`
- When Protector & Care confirms your onboarding request by creating a new record, the email address from your request is saved on that record. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"values (r.tenant_id, r.participant_name, r.email, r.phone, r.date_of_birth, 'ndis', 'active', 'plan_managed')"`
- An address on the suppression list (after a bounce or an unsubscribe) is refused before anything is queued. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"if exists (select 1 from public.suppressed_emails se where lower(se.email) = v_email) then raise exception 'email_suppressed'; end if;"`
- The 10-minute guard: your firm can't email the same participant a statement for the same start and end dates twice within 10 minutes, whoever sends it. A statement for different dates isn't blocked. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"and ss.period_from = _from and ss.period_to = _to and ss.sent_at > now() - interval '10 minutes') then"`
- The period must not end after the server's date, and the server's date is in UTC. This quarter and **Full plan to date** end on your own date, which is a day ahead of UTC early in the day. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"if _to > current_date then raise exception 'period_in_future'; end if;"` ; `src/lib/pm-statement.ts` · `"{ key: "plan", label: "Full plan to date", from: null, to: iso(now) },"` ; `supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql` · `"leaning on the DB session zone (UTC)"`
- The email is queued for ProtectorCare's email service, not sent straight away. Each send is saved with the address, who sent it and a copy of the statement's figures at that moment. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"perform public.enqueue_email('transactional_emails', jsonb_build_object("` ; `supabase/migrations/20260930010000_pm_gaps.sql` · `"insert into public.pm_statement_sends (id, entity_id, participant_id, tenant_id, period_from, period_to, sent_to_email, email_message_id, snapshot, sent_by)"`
- The email comes from your firm's name at a ProtectorCare no-reply address. It is filed under the organisation that holds the participant's record (Protector & Care), so when Protector & Care sends email from its own verified domain, the statement goes out from that domain under Protector & Care's name instead (NEW-plan-manager-62). — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"'from', coalesce(v_firm, 'Plan management') || ' <noreply@' || c_domain || '>',"` ; `supabase/migrations/20260930010000_pm_gaps.sql` · `"'tenant_id', v_client.tenant_id, 'queued_at', now()));"` ; `supabase/functions/process-email-queue/index.ts` · `"if (sender.mode === 'tenant' && sender.from_address) {"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"select coalesce(nullif(trim(d.from_name), ''), t.name) into v_name from public.tenants t where t.id = p_tenant_id;"`
- The email is built on the server when you send it: totals, what is left in each budget, and the invoices. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"is left across your plan budgets."` ; `supabase/migrations/20260930010000_pm_gaps.sql` · `"<h3>Invoices handled for you</h3>"`

### Not available
> The statement email doesn't always come from your firm. It is filed under the organisation that holds
> the participant's record (Protector & Care). When Protector & Care sends email from its own verified
> domain, the statement goes out under Protector & Care's name and address. Otherwise it comes from a
> no-reply address under your firm's name. Either way, replies don't reach your firm, although
> the email says "If anything here looks wrong, reply to your plan manager." Tell the participant how to
> reach you. (NEW-plan-manager-62)

### Related
- [Build a participant statement](#build-a-participant-statement)
- [Check what was sent to a participant](#check-what-was-sent-to-a-participant)
- [Print or download a participant statement](#print-or-download-a-participant-statement)

### Help guide
```help-guide
id: pm-send-statement
version: 1
keywords: [statement, participant statement, email statement, send statement, plan statement, resend statement, quarterly statement]
personas: [plan_manager]
entitySection: statements
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=statements
```

## Print or download a participant statement

### What it's for
Print a participant's statement, save it as a PDF, or download its invoice lines as a CSV file for a spreadsheet.
Nothing is sent to the participant and nothing is recorded in the **Sent to** list.

### Who can do this
- Every active member of a plan-management firm, for the participants who have engaged the firm for plan
  management.

### Before you start
- Build the statement first. The buttons are under it.
- Allow pop-ups for ProtectorCare in your browser. **Print / save as PDF** opens the statement in a new window, and nothing happens if pop-ups are blocked.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace, on a computer | Left-hand rail → **Statements** (under the **Plan management** heading when your firm also does support coordination) |
| Member of a firm without its own workspace, on a phone | Pick **Statements** from the section list at the top of the screen |
| Member of a firm with its own workspace | Sidebar → **Plan management** → **Statements** |

Page: `/entity?s=statements`

### Steps
1. Open **Statements**. `→ /entity?s=statements`
2. Click the participant's name, then pick the period.
3. Click **Build statement**.
4. To print it or save a PDF, click **Print / save as PDF**, then choose a printer, or choose to save as a PDF, in your browser's print window.
5. To get a spreadsheet file, click **Download CSV**.

### What you see after
- **Print / save as PDF** opens a new window with the statement as it is on screen, including your firm's logo when it shows, and then your browser's print window.
- **Download CSV** saves a file named after the participant and the period's dates. It starts with "Statement for" and "Period" lines, then has one row per invoice with **Date**, **Provider**, **Invoice**, **Charged to**, **Amount**, **Status** and **Paid** (the date paid).
- Neither button changes the **Sent to** list.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load your firm's logo ({message}) — the statement prints under the firm's name only." | The logo couldn't be loaded, so the printed copy has your firm's name but no logo. | Print without the logo, or refresh the page and build the statement again. |

### Rules behind it
- The printed copy is the statement shown on screen, opened in a new browser window. If the browser blocks the window, nothing happens. — *Source:* `src/components/entities/pm/PmStatementsSection.tsx` · `"const w = html ? window.open("", "_blank") : null;"` ; `src/components/entities/pm/PmStatementsSection.tsx` · `"if (!w || !html) return;"`
- The CSV has one row per invoice in the period, with the date it was paid in the last column. — *Source:* `src/components/entities/pm/PmStatementsSection.tsx` · `"["Date", "Provider", "Invoice", "Charged to", "Amount", "Status", "Paid"],"`
- Only emailing a statement creates a **Sent to** record. Printing and downloading happen in your browser. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"insert into public.pm_statement_sends (id, entity_id, participant_id"`

### Related
- [Build a participant statement](#build-a-participant-statement)
- [Send a participant statement](#send-a-participant-statement)

## Check what was sent to a participant

### What it's for
See every statement your firm has emailed to a participant, who sent it, and whether the email service has sent it yet.

### Who can do this
- Every active member of an active plan-management firm. The **Sent to** list is hidden when your firm
  isn't active.

### Before you start
Nothing is needed. The list shows statements emailed from the **Statements** section by anyone in your firm.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace, on a computer | Left-hand rail → **Statements** (under the **Plan management** heading when your firm also does support coordination) |
| Member of a firm without its own workspace, on a phone | Pick **Statements** from the section list at the top of the screen |
| Member of a firm with its own workspace | Sidebar → **Plan management** → **Statements** |

Page: `/entity?s=statements`

### Steps
1. Open **Statements**. `→ /entity?s=statements`
2. Click the participant's name in the row of names at the top.
3. Read the **Sent to** list at the bottom of the page. You don't need to build a statement first.

### What you see after
- Each line shows the period, the address it went to, when it was sent, who sent it and its status. The newest send is at the top.
- With nothing sent yet, the list says "No statements sent yet."
- The status comes from the email service's own log:

| Status | What it means |
|---|---|
| "Queued" | Waiting for the email service to send it. |
| "Queued — retrying" | The email service is sending too much at once and will try again shortly. |
| "Sent" | The email service has sent it. This is the last status a successful email gets. |
| "Not sent — address suppressed" | The address went on the suppression list after the statement was queued, so it wasn't sent. |
| "Failed to send" | The email service is retrying, or has given up. It tries up to 5 times, so this can still change to "Sent". After that, or once the email has waited too long in the queue, it stays "Failed to send": print the statement, or send it again. |

- "Sent" doesn't mean the email reached the participant's inbox. If it bounces later, the status here doesn't change, but the address goes on the suppression list and the next send is refused (NEW-plan-manager-63).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load sent statements: {message}" | The list couldn't be loaded. | Refresh the page. If it keeps happening, contact ProtectorCare. |

### Rules behind it
- The status is the latest entry in the email service's log for that email. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"(select l.status from public.email_send_log l where l.message_id = s.email_message_id order by l.created_at desc limit 1)"`
- The list shows only your firm's sends for the participant, newest first, up to 50. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"where s.entity_id = _entity_id and s.participant_id = _participant_id"` ; `supabase/migrations/20260930010000_pm_gaps.sql` · `"order by s.sent_at desc"` ; `supabase/migrations/20260930010000_pm_gaps.sql` · `"limit 50;"`
- The list appears only when a participant is selected and your firm is active. — *Source:* `src/components/entities/pm/PmStatementsSection.tsx` · `"{selected && entityId && ("`
- A failed attempt is tried again, up to 5 times. — *Source:* `supabase/functions/process-email-queue/index.ts` · `"// Non-429 errors: message stays invisible until VT expires, then retried"` ; `supabase/functions/process-email-queue/index.ts` · `"const MAX_RETRIES = 5"`
- After the last retry, or once the email has been queued too long, the email service gives up and logs it as dead-lettered, which also shows as "Failed to send" and never changes. — *Source:* `supabase/functions/process-email-queue/index.ts` · `"if (failedAttempts >= MAX_RETRIES) {"` ; `supabase/functions/process-email-queue/index.ts` · `"status: 'dlq',"` ; `src/hooks/use-pm-gaps.ts` · `"case "failed": case "dlq": return "Failed to send";"`
- A later bounce or spam complaint is logged under the email service's own message id, so it never changes the status shown here (NEW-plan-manager-63). It does put the address on the suppression list. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"values (p_ses_message_id, p_ses_message_id, 'ses-feedback', v_email, v_status, coalesce(p_metadata, '{}'::jsonb), v_tenant);"` ; `supabase/functions/ses-sns-events/index.ts` · `"a permanent bounce or a complaint adds each recipient to"`

### Related
- [Send a participant statement](#send-a-participant-statement)
