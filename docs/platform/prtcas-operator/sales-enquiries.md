---
title: Sales enquiries
personas: [prtcas_operator]
roles: [platform_admin, company_admin]
modules: []
routes: [/admin/sales-enquiries]
sources:
  - src/components/AppSidebar.tsx
  - src/pages/admin/SalesEnquiries.tsx
  - src/lib/admin-design.ts
  - supabase/migrations/20261002010000_sales_enquiries.sql
  - src/lib/public-sales.ts
  - src/components/QueryError.tsx
  - src/components/NotificationCenter.tsx
  - src/App.tsx
  - supabase/migrations/20261028190000_help_handover.sql
  - supabase/functions/submit-demo-request/index.ts
  - src/components/landing/DemoRequestModal.tsx
  - src/pages/Pricing.tsx
  - src/hooks/use-plan-switch.ts
covers: [op-sales-enquiry]
gaps: [GAP-089]
status: current
last_verified: 444becf
---

# Sales enquiries

Every time a visitor sends the public **Book a Demo** form, or the Enterprise **Contact sales** form on the
Pricing page, the enquiry is stored as a lead in the PRTCAS workspace and every PRTCAS operator is notified.
The Sales enquiries page is where you work those enquiries: contact the person, record what happened, and
move the enquiry from New to Contacted, Qualified, and then Converted or Lost. The page doesn't contact
anyone for you. You email or call the person yourself, using the email address and phone number it shows.
The **Contact sales** buttons inside the app (on the plan pages) open an email to PRTCAS instead, so those
enquiries never appear here.

## Follow up a sales enquiry

### What it's for
Work a demo request or Contact-sales enquiry from the public website through to converted or lost, with notes.
Each change is saved on the enquiry and recorded in the audit log.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. The page is PRTCAS-only. A company admin of any other organisation who types its address lands on the dashboard, and the server refuses the list and every change for anyone who isn't a PRTCAS operator.
- A PRTCAS login that also holds the read-only auditor role can't change an enquiry or add a note.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**. The **Sales enquiries** link is hidden in the tenant-admin view. Expand the sidebar if you can't see **Signed in as**.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **Operations** → **Sales enquiries** |
| Company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **Operations** → **Sales enquiries** |
| Any PRTCAS operator, from a new enquiry | The bell (**Notifications**) → the **New demo request** or **New sales enquiry** notification. The page opens with that enquiry expanded. |

Page: `/admin/sales-enquiries`

### Steps
1. In the sidebar, under **Operations**, click **Sales enquiries**. `→ /admin/sales-enquiries`
2. Leave the **Open** filter selected to see the enquiries still being worked, or click **Converted / lost** or **All**.
3. On the enquiry's row, click **Open** to see **Email:**, **Phone:**, the visitor's message and any earlier notes.
4. Contact the person: click the email address to start an email, or the phone number to call.
5. To record what happened, type it in the **Note (optional) — e.g. called, demo booked for Tuesday** box.
6. Click the button for the next stage: **Mark contacted** on a **New** enquiry, **Qualified** on a **Contacted** one, or **Converted** on a **Qualified** one. Click **Lost** instead if the enquiry isn't going ahead.
7. To bring back a converted or lost enquiry, click **Converted / lost**, click **Open** on its row, then click **Reopen**. It goes back to **Contacted**.

### What you see after
- "Marked {status} — recorded in the audit log." — the enquiry's **Status** changes. A note you typed is saved under the enquiry, newest first, with your name and the time.
- The **New**, **Open** and **Closed** counts, and the number beside **Sales enquiries** in the sidebar, update. The sidebar number counts the website enquiries still at New.
- An enquiry you mark **Converted** or **Lost** leaves the **Open** list. Find it under **Converted / lost** or **All**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing to change." | The enquiry already has that status and you typed no note. This happens when another operator moved it while your page was open. | Reload the page to see its current status. |
| "Only PRTCAS operators can do that." | The server no longer counts your login as a PRTCAS operator. | Ask a PRTCAS platform admin to check your role. |
| "You don't have permission to do that." | Your login also holds the read-only auditor role, so it can't change enquiries. | Use a login without the auditor role. |
| `note_too_long` | The note is longer than 2,000 characters. Nothing was saved. | Shorten the note, then click the button again. |
| `enquiry_not_found` | The enquiry is no longer one of the website enquiries, for example because its lead was deleted. | Reload the page. |
| "Couldn't load {list}" | The list didn't load. This is a loading error, not an empty list. | Click **Try again**. |
| `no_platform_tenant` | Shown under the loading error when no organisation is flagged as the PRTCAS workspace, so there is nowhere for enquiries to be kept. | Report it to the people who run the platform. Website enquiries are refused until it is fixed. |

### Rules behind it
- A public enquiry becomes a lead in the PRTCAS workspace, and every PRTCAS operator gets an in-app notification that links to it. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"for v_uid in select * from public._prtcas_operator_ids() loop"` ; `supabase/migrations/20261002010000_sales_enquiries.sql` · `"'/admin/sales-enquiries?lead=' || v_lead::text"`
- Following the notification's link opens the page with that enquiry expanded, if it is in the list you are viewing. — *Source:* `src/pages/admin/SalesEnquiries.tsx` · `"useState<string | null>(params.get("lead"))"`
- The Pricing page's **Contact sales** form records Enterprise as the plan, so the **Type** column reads Contact sales · Enterprise. A **Book a Demo** enquiry reads Demo request. — *Source:* `src/pages/Pricing.tsx` · `"mode="contact_sales" plan="enterprise""` ; `src/lib/public-sales.ts` · `"source === "website_contact_sales" ? "Contact sales""`
- The in-app **Contact sales** buttons open an email to hello@prtcas.com.au, not this list. — *Source:* `src/hooks/use-plan-switch.ts` · `"mailto:hello@prtcas.com.au?subject=Enterprise%20plan%20enquiry"`
- A Contact-sales enquiry triggers no automatic email to the visitor. For a demo request the public form separately asks for an access email to be sent, and this page doesn't show whether it went. — *Source:* `src/components/landing/DemoRequestModal.tsx` · `"No demo-access email for a sales enquiry."`
- If no organisation is flagged as the PRTCAS workspace, the public form refuses the enquiry instead of storing one nobody can see. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"raise exception 'no_platform_tenant'"` ; `supabase/functions/submit-demo-request/index.ts` · `"We couldn't pass your request to our team."`
- Only PRTCAS operators can list or change enquiries, and a login with the auditor role can't change one. The page itself is wrapped in the PRTCAS-only route gate. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"perform public._require_prtcas();"` ; `supabase/migrations/20261002010000_sales_enquiries.sql` · `"if public.current_user_is_auditor() then raise exception 'not_authorised'"` ; `src/App.tsx` · `"<PrtcasOnly><SalesEnquiries /></PrtcasOnly>"`
- The buttons offer the next stage only, and **Reopen** sends a converted or lost enquiry back to Contacted, not New. — *Source:* `src/lib/public-sales.ts` · `"{ label: "Reopen", status: "contacted", variant: "outline" }"`
- A status button saves the note too when the box holds more than spaces. A note can be at most 2,000 characters. — *Source:* `src/pages/admin/SalesEnquiries.tsx` · `"withNote: note.trim().length > 0"` ; `supabase/migrations/20261002010000_sales_enquiries.sql` · `"length(v_note) > 2000"`
- Setting the status an enquiry already has, with no note, is refused. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"if l.status = _status and v_note is null then raise exception 'no_change'"`
- Each change writes an audit log entry with the old and new status and whether a note was added. The note's text isn't copied into the audit log. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"'sales_enquiry_status', 'lead', l.id"` ; `supabase/migrations/20261002010000_sales_enquiries.sql` · `"'note', v_note is not null"`
- The first operator to change an enquiry is recorded as its assignee on the lead. This page doesn't show the assignee. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"assigned_to = coalesce(assigned_to, v_uid)"`
- The list shows New enquiries first, then the rest newest first, up to the 300 most recent for the chosen filter. The counts cover every enquiry. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"order by (l.status <> 'new'), l.created_at desc"` ; `supabase/migrations/20261002010000_sales_enquiries.sql` · `"order by x.created_at desc limit 300"`
- The sidebar number counts website enquiries still at New, and only PRTCAS operators get it. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"where l.demo_request_id is not null and l.deleted_at is null and l.status = 'new') end,"`

### Not available
> Two refusals show a raw code instead of a sentence: `note_too_long` when a note is over 2,000 characters, and `enquiry_not_found` when the enquiry no longer exists. Shorten the note, or reload the page. (GAP-089)

### Related
- [Add a note to an enquiry without changing its status](#add-a-note-to-an-enquiry-without-changing-its-status)

### Help guide
```help-guide
id: op-sales-enquiry
version: 1
keywords: [demo request, sales, enquiry, enquiries, sales enquiries, lead, contact sales, book a demo]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/sales-enquiries
```

## Add a note to an enquiry without changing its status

### What it's for
Record a call, an email or a booked demo on an enquiry while leaving it at the stage it is at.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. A login that also holds the read-only auditor role can't add notes.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**, so the **Sales enquiries** link shows.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **Operations** → **Sales enquiries** |
| Company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **Operations** → **Sales enquiries** |

Page: `/admin/sales-enquiries`

### Steps
1. In the sidebar, under **Operations**, click **Sales enquiries**. `→ /admin/sales-enquiries`
2. On the enquiry's row, click **Open**.
3. Type the note in the **Note (optional) — e.g. called, demo booked for Tuesday** box.
4. Click **Add note only**.

### What you see after
- "Marked {status} — recorded in the audit log." — the message names the status the enquiry already has. Only the note is added, at the top of the enquiry's notes with your name and the time.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `note_too_long` | The note is longer than 2,000 characters. Nothing was saved. | Shorten the note, then click **Add note only** again. |
| `enquiry_not_found` | The enquiry is no longer one of the website enquiries, for example because its lead was deleted. | Reload the page. |
| "Only PRTCAS operators can do that." | The server no longer counts your login as a PRTCAS operator. | Ask a PRTCAS platform admin to check your role. |
| "You don't have permission to do that." | Your login also holds the read-only auditor role. | Use a login without the auditor role. |

### Rules behind it
- **Add note only** appears only once the note box holds more than spaces. It keeps the enquiry's current status. — *Source:* `src/pages/admin/SalesEnquiries.tsx` · `"{note.trim() && <Button"` ; `src/pages/admin/SalesEnquiries.tsx` · `"status: r.status, withNote: true"`
- Leading and trailing spaces are removed before the note is saved, and a note can be at most 2,000 characters. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"v_note text := nullif(btrim(coalesce(_note, '')), '')"` ; `supabase/migrations/20261002010000_sales_enquiries.sql` · `"length(v_note) > 2000"`
- Notes are listed newest first, with the author's name, or PRTCAS when the author has no name on file. — *Source:* `supabase/migrations/20261002010000_sales_enquiries.sql` · `"order by n.created_at desc"` ; `src/pages/admin/SalesEnquiries.tsx` · `"n.author ?? "PRTCAS""`
- Opening another enquiry, or closing this one, clears the note box. — *Source:* `src/pages/admin/SalesEnquiries.tsx` · `"setOpenId(open ? null : r.id); setNote("");"`

### Not available
> A note over 2,000 characters, or a note on an enquiry that no longer exists, is refused with the raw code `note_too_long` or `enquiry_not_found` instead of a sentence. (GAP-089)

### Related
- [Follow up a sales enquiry](#follow-up-a-sales-enquiry)
