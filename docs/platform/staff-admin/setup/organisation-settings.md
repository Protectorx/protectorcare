---
title: Organisation settings
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: []
routes: [/settings?tab=company, /settings?tab=customize, /settings/integrations]
sources:
  - src/pages/Settings.tsx
  - src/components/AccountMenu.tsx
  - src/hooks/use-tenant-settings.ts
  - src/components/laya/LayaSettingsCard.tsx
  - src/lib/laya.ts
  - src/hooks/use-laya.ts
  - src/lib/migrate-mutation.ts
  - src/pages/Sales.tsx
  - src/pages/Finance.tsx
  - src/components/finance/CreateInvoiceDialog.tsx
  - supabase/functions/_shared/abn.ts
  - supabase/functions/_shared/payslip.ts
  - supabase/functions/laya-status/index.ts
  - supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql
  - supabase/migrations/20260308160316_c25f19a9-5894-4270-91e5-99b006f0592b.sql
  - supabase/migrations/20260926160000_payslip_complete.sql
  - supabase/migrations/20260811100000_phase0_classification_foundations.sql
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/migrations/20260929020200_qualification_expiry_reminders.sql
  - supabase/migrations/20260724210000_public_referral_intake.sql
  - supabase/migrations/20260807104000_shift_not_taken_path.sql
  - supabase/migrations/20260929020100_approval_requests_sla.sql
  - supabase/migrations/20260720000000_approval_sla_escalation.sql
  - supabase/migrations/20261019150000_laya_decisions.sql
  - supabase/migrations/20261001030000_tenant_email_domains.sql
  - supabase/migrations/20261029152000_external_ids_and_audit_ties.sql
  - src/pages/Approvals.tsx
covers: [company-details, customise-workspace, field-visibility, qualification-expiry-emails, approval-sla, laya-settings]
gaps: [GAP-008, GAP-022, GAP-100, NEW-staff-admin-setup-41, NEW-staff-admin-setup-42, NEW-staff-admin-setup-43]
status: current
last_verified: 444becf
---

# Organisation settings

The **Company** and **Customize** tabs of Settings hold the details and defaults that apply to your
whole organisation: the company name, legal entity name and ABN, the Laya decisions card, invoice
defaults, qualification expiry emails, how long approvals wait before they escalate, Field Visibility
and Module Defaults. Both tabs are shown only to company admins and platform admins. Check each task's
Not available section before you rely on a setting.

## Update your company name, legal entity name and ABN

### What it's for
Change the company name, legal entity name and ABN that ProtectorCare holds for your organisation.
Payslips print the legal entity name and ABN saved here.

### Who can do this
- Company admins. The Company tab is shown to company admins and platform admins, but the database lets only a company admin of your organisation change the company record.

### Before you start
- Have your 11-digit ABN to hand. The **ABN** box checks it against the ATO rule as you type.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Company** tab |
| Manager | No access. The Company tab is shown only to company admins and platform admins, so ask a company admin. |

Page: `/settings?tab=company` · Tab: **Company** (`?tab=company`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Company** tab. `→ /settings?tab=company`
3. In **Company Settings**, change **Company Name** if it needs changing.
4. Type the name registered with the ABR in **Legal entity name**, if it differs from your company name.
5. Type your 11-digit ABN in **ABN**.
6. Click **Save**.

### What you see after
- "Company details updated" — the new details are saved. Spaces in the ABN are removed before it is saved, and an empty **Legal entity name** or **ABN** box clears that detail.
- **Slug** and **Plan** are shown on the same card but can't be changed here: "Slug cannot be changed after creation".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That ABN fails the ATO check — look at the digits again." | The digits in the **ABN** box don't pass the ATO's ABN check. This shows under the box as you type. | Check the number against your ABN record and type it again. |
| "That ABN isn't valid — check the 11 digits." | You clicked **Save** while the ABN fails the check. Nothing was saved. | Correct the ABN, or clear the box, then click **Save** again. |
| "Failed to update company" | The save was refused or didn't reach the server. | Try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- An ABN must be 11 digits that pass the ATO's weighted check, and it can't start with 0. The browser checks it before saving, and the database checks it again. — *Source:* `supabase/functions/_shared/abn.ts` · `"export const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19] as const;"` ; `supabase/migrations/20260926160000_payslip_complete.sql` · `"check (abn is null or public.is_valid_abn(abn))"`
- Only a company admin of the organisation can change the organisation's record. — *Source:* `supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql` · `"Company admins can update their tenant"`
- Payslips take the employer's legal name and ABN from this record. — *Source:* `supabase/functions/_shared/payslip.ts` · `"employerAbn: tenant?.abn ?? null"`
- On a payslip, a legal entity name that differs from the company name is printed with "trading as" and the company name; with no legal entity name, the company name is printed. A payslip with no ABN saved says "ABN not recorded". — *Source:* `supabase/functions/_shared/payslip.ts` · `"(trading as ${d.tenantName})"` ; `supabase/functions/_shared/payslip.ts` · `"ABN not recorded"`
- Spaces are stripped from the ABN, and an empty legal name is saved as blank. — *Source:* `src/pages/Settings.tsx` · `"legal_name: legalName.trim() || null"`
- **Save** doesn't check that a row was actually changed: it reports success unless the database returns an error. — *Source:* `src/lib/migrate-mutation.ts` · `"if (error) throw error;"` ; `src/pages/Settings.tsx` · `"toast.success("Company details updated");"`

### Not available
> If you're a platform admin without the company admin role, **Save** changes nothing, yet "Company details updated" still appears: the database only lets a company admin change the company record, and a refused change isn't reported as an error. Ask a company admin to make the change. (NEW-staff-admin-setup-42)

### Related
- Guide `update-company-details` (the hand-written in-app guide for this task)
- [Turn on Laya decisions](#turn-on-laya-decisions)

## Set invoice prefix, currency, payment terms and tax rate

### What it's for
Set the defaults that fill in a new invoice you create on the Finance page: the invoice number prefix,
the payment terms and the tax rate. The same card holds the prefix for new sales order numbers and the
currency shown beside amounts.

### Who can do this
- Company admins and platform admins — the Customize tab is shown only to them, and the database lets only them save workspace settings.

### Before you start
- Your workspace settings must load first. If they can't be loaded, a message at the top of the tab says changes are blocked until they load.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Customize** tab |
| Manager | No access. The Customize tab is shown only to company admins and platform admins, so ask a company admin. |

Page: `/settings?tab=customize` · Tab: **Customize** (`?tab=customize`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Customize** tab. `→ /settings?tab=customize`
3. In **Number Formats & Prefixes**, type the start of your invoice numbers in **Invoice Prefix**.
4. Type the start of your sales order numbers in **Order Prefix**.
5. Check that **Currency** shows **AUD**, and choose **AUD** if it doesn't.
6. Type the number of days until an invoice is due in **Payment Terms (days)**.
7. Type the tax rate for new invoice lines in **Default Tax Rate (%)**.
8. Click anywhere outside the box to save your last change.

### What you see after
- "Saving..." shows at the bottom of the tab while a change is saved. No other message appears when it works.
- Each box saves as soon as you click outside it, and **Currency** saves as soon as you choose. An empty **Invoice Prefix** saves as INV, an empty **Order Prefix** saves as SO, and an empty or 0 **Payment Terms (days)** saves as 30.
- On the Finance page, **New Invoice** opens **Create Invoice** with an invoice number made from your prefix (for example INV-0001), a due date that many days after today, and your tax rate on each new line. You can change any of them before you save the invoice.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your settings haven't loaded yet — nothing was saved. Refresh and try again." | Your workspace settings hadn't loaded when you changed a box, so nothing was saved. | Refresh the page and make the change again. |

### Rules behind it
- The prefix, payment terms and tax rate fill in an invoice you create by hand on the Finance page. You can change them on the invoice itself. — *Source:* `src/components/finance/CreateInvoiceDialog.tsx` · `"invoiceNumber: generateNumber(settings.invoice_prefix, invoiceCount)"` ; `src/components/finance/CreateInvoiceDialog.tsx` · `"due.setDate(due.getDate() + settings.default_payment_terms_days)"`
- Invoices the server makes from completed shifts don't use your invoice prefix. They are numbered with the prefix of their funding type: NDIS for NDIS work and SAH for Support at Home. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"coalesce(v_cfg->>'invoice_prefix', 'NDIS')"` ; `supabase/migrations/20260811100000_phase0_classification_foundations.sql` · `"'services_australia', 'SAH'"`
- The order prefix fills in the order number of a new sales order on the Sales page. — *Source:* `src/pages/Sales.tsx` · `"generateNumber(settings.order_prefix, orders.length)"`
- A payment term of 0 days, or an empty box, is saved as 30 days. — *Source:* `src/pages/Settings.tsx` · `"default_payment_terms_days: Number(e.target.value) || 30"`
- Currency only changes how amounts are formatted on screen. No amount is converted. — *Source:* `src/hooks/use-tenant-settings.ts` · `"const formatCurrency = (value: number) =>"`
- The **Currency** and **Date Format** lists take their starting choice once, when the tab opens, so they don't update if your saved settings arrive later. — *Source:* `src/pages/Settings.tsx` · `"defaultValue={settings.currency}"` ; `src/pages/Settings.tsx` · `"defaultValue={settings.date_format}"`
- The whole settings record is written back on every change, so nothing is saved until your real settings have loaded. — *Source:* `src/hooks/use-tenant-settings.ts` · `"if (!isSuccess) throw new Error"`
- Only company admins and platform admins of your organisation can save workspace settings. — *Source:* `supabase/migrations/20260308160316_c25f19a9-5894-4270-91e5-99b006f0592b.sql` · `"Company admins can manage tenant settings"`

### Not available
> Changing **Currency** changes only the currency shown beside amounts on pages such as Finance and Expenses. No amount is converted and billing is in Australian dollars, so keep it on **AUD**. (GAP-022)

> **Date Format** and the **Module Defaults** card (**Default Deal Stage**, **Default Project Status** and **Default Task Priority**) are saved, but no page reads them yet, so changing them has no effect: dates keep their usual format everywhere. (NEW-staff-admin-setup-41)

> The Module Defaults are meant for the Sales & CRM and Projects modules, which have no guides yet. (GAP-100)

> If the Customize tab opens before your saved settings have loaded (for example when you go straight to it from a link), the **Currency**, **Date Format** and **Module Defaults** lists can show the default choices instead of what is saved. Open another tab, then come back to **Customize** to see the saved choices before you change anything. (NEW-staff-admin-setup-43)

### Related
- [Hide or show fields with Field Visibility](#hide-or-show-fields-with-field-visibility)
- [Update your company name, legal entity name and ABN](#update-your-company-name-legal-entity-name-and-abn)

### Help guide
```help-guide
id: customise-prefixes-tax
version: 1
keywords: [invoice number, prefix, currency, gst, tax, payment terms, date format]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings?tab=customize
```

## Hide or show fields with Field Visibility

### What it's for
Field Visibility lists some fields of the Finance, Sales, HR, Inventory and CRM modules and lets you
mark each one hidden or shown. Read Not available below before you rely on it.

### Who can do this
- Company admins and platform admins — the Customize tab is shown only to them, and the database lets only them save workspace settings.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Customize** tab |
| Manager | No access. The Customize tab is shown only to company admins and platform admins, so ask a company admin. |

Page: `/settings?tab=customize` · Tab: **Customize** (`?tab=customize`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Customize** tab. `→ /settings?tab=customize`
3. In **Field Visibility**, find the module's row, for example **Finance**.
4. Click a field to mark it hidden. A hidden field is shown faded and struck through.
5. Click a hidden field again to mark it shown.

### What you see after
- "{field} is now hidden" or "{field} is now visible" — the message names the field as it is stored, with an underscore (for example tax_amount).
- The message appears as soon as you click, before the change is saved. If the save fails, an error message follows and the change isn't kept.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your settings haven't loaded yet — nothing was saved. Refresh and try again." | Your workspace settings hadn't loaded when you clicked, so nothing was saved. | Refresh the page and click the field again. |

### Rules behind it
- The success message is shown straight after the click, without waiting for the save. — *Source:* `src/pages/Settings.tsx` · `"toast.success(hidden ? "`
- Your choices are kept per module in your workspace settings, which only company admins and platform admins can save. — *Source:* `src/hooks/use-tenant-settings.ts` · `"hidden_fields: Record<string, string[]>;"` ; `supabase/migrations/20260308160316_c25f19a9-5894-4270-91e5-99b006f0592b.sql` · `"Company admins can manage tenant settings"`

### Not available
> No page hides a field you mark hidden here. The Finance page loads the setting but doesn't use it, and the Sales, HR, Inventory and CRM pages never read it, so every field stays on screen. (GAP-008)

### Related
- [Set invoice prefix, currency, payment terms and tax rate](#set-invoice-prefix-currency-payment-terms-and-tax-rate)

## Email workers about expiring qualifications

### What it's for
Add an email to the reminders workers get when one of their qualifications is about to expire. The
in-app reminders run every day whether or not you switch this on.

### Who can do this
- Company admins and platform admins — the Customize tab is shown only to them, and the database lets only them save workspace settings.

### Before you start
- Check on **Integrations status** that outbound email is live. The reminder emails go through the platform email queue.
- Make sure workers have an email address on their employee record. A worker with no valid email address gets no reminder email.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Customize** tab |
| Manager | No access. The Customize tab is shown only to company admins and platform admins, so ask a company admin. |

Page: `/settings?tab=customize` · Tab: **Customize** (`?tab=customize`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Customize** tab. `→ /settings?tab=customize`
3. In **Qualification Expiry Reminders**, turn on **Email workers too**.

### What you see after
- "Expiry emails on" — from the next daily run, each new worker reminder is also emailed to the worker. It comes from your own email domain if you have set one up and it is verified, otherwise from your organisation's name at the ProtectorCare no-reply address. A reminder that already went out in-app isn't emailed again.
- "Expiry emails off" — shown when you turn the switch off. Emails stop; the in-app reminders carry on.
- Workers get an in-app reminder 90, 30 and 7 days before a qualification expires and on the day, if they have a login. Managers and admins are told in-app from 30 days.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your settings haven't loaded yet — nothing was saved. Refresh and try again." | Your workspace settings hadn't loaded when you used the switch, so nothing was saved. | Refresh the page and turn the switch on again. |

### Rules behind it
- The reminder job runs once a day. — *Source:* `supabase/migrations/20260724210000_public_referral_intake.sql` · `"Schedule qualification-expiry-reminders"`
- It looks at every qualification with an expiry date in the next 90 days or up to 7 days ago, for active employees. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"and eq.expiry_date between p_today - 7 and p_today + 90"`
- Each reminder level goes out once per expiry date, and a missed day catches up on the next run. A renewed qualification with a new expiry date starts again. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"unique (qualification_id, expiry_date, tier)"`
- The worker's in-app reminder needs a login linked to their employee record. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"v_worker := q.user_id is not null;"`
- Managers, company admins and platform admins of your organisation get an in-app notice from the 30-day level on. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"if v_tier <= 30 then"` ; `supabase/migrations/20260807104000_shift_not_taken_path.sql` · `"ur.role in ('manager'::app_role, 'company_admin'::app_role, 'platform_admin'::app_role)"`
- An email is queued only when this switch is on and the worker's email address looks valid; otherwise the reminder is logged as not emailed. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"v_status := 'not_opted_in'"` ; `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"v_status := 'no_email'"`
- A queued email is sent from your own email domain when it is verified and not paused; otherwise it goes from the platform no-reply address under your organisation's name. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"'mode', 'tenant', 'reason', 'verified'"` ; `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"coalesce(v_tenant_name, 'ProtectorCare') || ' <noreply@' || c_domain || '>'"`
- The switch is greyed out while your settings can't be loaded or a save is in progress. — *Source:* `src/pages/Settings.tsx` · `"disabled={!!settingsError || updateSettings.isPending}"`

### Related
- [Set how long approvals have before they escalate](#set-how-long-approvals-have-before-they-escalate)
- [Check which integrations are live](integrations.md#check-which-integrations-are-live)
- [Send email from your own domain](integrations.md#send-email-from-your-own-domain)

### Help guide
```help-guide
id: qualification-expiry-emails
version: 1
keywords: [expiry, reminder, qualification, email workers, renew]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings?tab=customize
```

## Set how long approvals have before they escalate

### What it's for
Choose how many hours a request on the Approvals and Requests pages can wait before it is overdue.
Overdue requests are escalated, and the people who can approve them are reminded.

### Who can do this
- Company admins and platform admins — the Customize tab is shown only to them, and the database lets only them save workspace settings.

### Before you start
- Your workspace settings must load first. If they can't be loaded, the hours box is greyed out.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Customize** tab |
| Manager | No access. The Customize tab is shown only to company admins and platform admins, so ask a company admin. |

Page: `/settings?tab=customize` · Tab: **Customize** (`?tab=customize`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Customize** tab. `→ /settings?tab=customize`
3. In **Approval response time**, type the number of hours in the box before **hours (default 48)**.
4. Click anywhere outside the box to save it.

### What you see after
- "Approvals escalate after {hours} h" — requests raised from now on, on the **Requests** tab of Approvals and on the Requests page, are due that many hours after they are raised. Requests already waiting keep their due time.
- An approval under **My approvals** follows its workflow step's own time limit when the step has one. When it doesn't, the new number applies straight away, counted from when the approval was raised.
- If the number is the one already saved, nothing is saved again and no message appears.
- Overdue requests are checked every 6 hours, and the people who can approve them are reminded at most once a day.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter between 1 and 9,999 hours." | The box is empty, or the number is below 1 or above 9,999. | Type a whole number from 1 to 9,999, then click outside the box. |
| "Your settings haven't loaded yet — nothing was saved. Refresh and try again." | Your workspace settings hadn't finished loading when you saved. | Refresh the page and type the hours again. |

### Rules behind it
- A request's due time is set once, when it is raised, from the response time in force at that moment. — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"if new.due_at is null then"`
- If no response time has been saved, requests are due 48 hours after they are raised. — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"where ts.tenant_id = _tenant), 48);"`
- A number with a decimal part is rounded down to whole hours before it is saved. — *Source:* `src/pages/Settings.tsx` · `"Math.floor(Number(e.target.value))"`
- The overdue check runs every 6 hours, and a request is reminded about at most once every 24 hours. — *Source:* `supabase/migrations/20260720000000_approval_sla_escalation.sql` · `"'0 */6 * * *'"` ; `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"ar.last_reminder_at < now() - interval '24 hours'"`
- For a request, managers and company admins are reminded when it is overdue, never the person who raised it. A worker's access request goes to company admins, or to managers when there is no company admin. — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"if r.request_type = 'worker_access' then"`
- For a request, from the third reminder on the notice is titled "Approval escalation" instead of "Approval overdue". — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"case when r.reminder_count >= 2 then 'Approval escalation' else 'Approval overdue' end"`
- A workflow approval takes its due time from its first step's own time limit when the step sets one. Without one, the response time saved here is used, counted from when the approval was raised and read again at every check. — *Source:* `supabase/migrations/20261029152000_external_ids_and_audit_ties.sql` · `"v_sla := NULLIF(v_steps->0->>'sla_hours','')::int;"` ; `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"coalesce(i.sla_deadline, i.created_at + make_interval(hours => public._approval_sla_hours(i.tenant_id))) as deadline"`
- For a workflow approval, the people holding the step's approver role are reminded, and company admins are also told once it is more than 48 hours overdue. — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"v_escalate := v_hours > 48;"`

### Related
- [Email workers about expiring qualifications](#email-workers-about-expiring-qualifications)

### Help guide
```help-guide
id: approval-response-time
version: 1
keywords: [approval, escalate, sla, overdue, hours]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings?tab=customize
```

## Turn on Laya decisions

### What it's for
Switch on Laya, which flags possible urgency, safety concerns and unreported incidents for a person to
decide. Laya only adds attention: it never lowers a priority, lodges or skips an incident, or verifies
a document. Its model has not been trained on care text, so the card asks you to start in Shadow mode.

### Who can do this
- Company admins and platform admins — the Company tab is shown only to them, and the server refuses Laya changes from anyone else.

### Before you start
- Your organisation is on the Enterprise plan, with the AI Assistant module switched on. AI Assistant is an Enterprise add-on, and Laya sends nothing while it is off.
- The **Connection** line on the card must say **Healthy**. ProtectorCare sets up the Laya server; if it says **Not configured**, contact ProtectorCare support.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Company** tab → **Laya decisions** card |
| Manager | No access. The Company tab is shown only to company admins and platform admins, so ask a company admin. |

Page: `/settings?tab=company` · Tab: **Company** (`?tab=company`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Company** tab. `→ /settings?tab=company`
3. On the **Laya decisions** card, check that the line under **Connection** says **Healthy**. Click **Re-check** to ask the server again.
4. Click **Test a decision** if you want to see the server answer one fixed test question.
5. Turn on the **Laya on** switch.
6. In **Mode**, choose **Shadow — record only**.
7. Turn on the switch for each check you want, for example **Helpdesk triage** or **Incident check on shift notes**.
8. Click **Save**.

### What you see after
- "Laya settings saved" — the badge beside **Laya decisions** changes to **On — Shadow**.
- In Shadow mode Laya records what it would have flagged under **Last 30 days**, without showing anyone or sending notifications. When its results match your team's own decisions, choose **Suggest — show staff, notify** and click **Save**: staff then see badges on Helpdesk, Live Chat and the review queue, and managers are told about possible urgency, safety concerns and incidents.
- "Last changed {when} by {name}." shows beside **Save**, and every change is recorded in your organisation's audit log.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Not configured. {detail} A platform administrator sets this up (docs/laya-hosting.md); until then Laya cannot be switched on." | No Laya server has been set up yet, so **Laya on** stays greyed out. | Contact ProtectorCare support. |
| "Unreachable. {host} ({region}): {reason}. Nothing is being checked while it is down — every assessment is recorded as failed." | The Laya server didn't answer its health check. | Click **Re-check** later. If it stays unreachable, contact ProtectorCare support. |
| "Misconfigured. {host} ({region}): {problem}" | The Laya server answers, but isn't serving the model it should, so Laya can't be switched on. | Contact ProtectorCare support. |
| "Needs a healthy connection{ and the AI Assistant module} first." | **Laya on** stays greyed out until the connection is healthy (and, when the message says so, the AI Assistant module is on). | Fix what the message names, then click **Re-check**. |
| "The AI Assistant module (your organisation's AI setting) is off. Laya sends nothing while it is off." | Your organisation's AI Assistant module is switched off. | On the Enterprise plan, a company admin switches on AI Assistant in App Store, then comes back. On any other plan, Laya needs the Enterprise plan: contact ProtectorCare sales. |
| "Switch on the AI Assistant module (your organisation's AI setting) before turning Laya on." | The server refused to switch Laya on because the AI Assistant module is off. | On the Enterprise plan, a company admin switches on AI Assistant in App Store, then you click **Save** again. On any other plan, Laya needs the Enterprise plan: contact ProtectorCare sales. |
| "Test decision failed: {reason}" | The test question got no good answer from the Laya server. | Click **Re-check**. If the test keeps failing, contact ProtectorCare support. |
| "0.05 – 0.95" | A box under **Thresholds** holds a number outside 0.05 to 0.95, so **Save** stays greyed out. | Type a number from 0.05 to 0.95, or clear the box to use the default. |

### Rules behind it
- Laya checks a record only when Laya is on, the AI Assistant module is on, and that check's own switch is on. — *Source:* `supabase/migrations/20261019150000_laya_decisions.sql` · `"Laya is switched off for this organisation"` ; `supabase/migrations/20261019150000_laya_decisions.sql` · `"Laya is not switched on for this feature"`
- The card lets you switch Laya on only while the connection is healthy and the AI Assistant module is on. You can always switch it off. — *Source:* `src/components/laya/LayaSettingsCard.tsx` · `"const canTurnOn = healthy && s.ai_module_enabled;"`
- The server refuses to switch Laya on while the AI Assistant module is off. — *Source:* `supabase/migrations/20261019150000_laya_decisions.sql` · `"raise exception 'ai_module_off'"`
- The AI Assistant module is an Enterprise add-on: only the Enterprise plan includes it, and the database refuses to switch on a module your plan doesn't include. — *Source:* `supabase/migrations/20260907160000_phaseD2_sil_module_entitlement.sql` · `"'ai','agents','sales-agent',"` ; `supabase/migrations/20260814100000_guard_billing_columns_and_module_entitlement.sql` · `"is_enabled is not true or public.module_entitled_for_tenant(tenant_id, module_id)"`
- Only a company admin or platform admin of your organisation can change Laya settings, and every change is written to the audit log. — *Source:* `supabase/migrations/20261019150000_laya_decisions.sql` · `"if not public._laya_is_admin(v_tenant) then raise exception 'not_authorised'"` ; `supabase/migrations/20261019150000_laya_decisions.sql` · `"'laya_settings_updated'"`
- Each threshold must be from 0.05 to 0.95. A blank box uses the default. — *Source:* `src/components/laya/LayaSettingsCard.tsx` · `"n < 0.05 || n > 0.95"`
- **Agent events** can't be switched on: nothing on the platform sends the events it listens for, and the server refuses it. — *Source:* `src/lib/laya.ts` · `"Not wired yet: nothing on the platform sends the events this agent listens for."` ; `supabase/migrations/20261019150000_laya_decisions.sql` · `"raise exception 'feature_not_available'"`
- **Test a decision** asks one fixed question about no one, and only company admins and platform admins can run it. — *Source:* `supabase/functions/laya-status/index.ts` · `"Only a company admin can run a test decision."`

### Not available
> There is no guide yet for the Laya review queue that the **Review queue** link opens. (GAP-100)

### Related
- [Switch a module on or off](modules-and-care-segments.md#switch-a-module-on-or-off)
- [Update your company name, legal entity name and ABN](#update-your-company-name-legal-entity-name-and-abn)

### Help guide
```help-guide
id: laya-decisions
version: 1
keywords: [laya, urgency, safety flag, shadow, suggest]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings?tab=company
```
