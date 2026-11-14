---
title: Invoices, remittance and accounting
personas: [provider]
roles: []
modules: []
routes: [/provider-portal/invoices, /provider-portal/remittance, /provider-portal/accounting, /provider-portal/shifts, /provider-portal/clients]
sources:
  - src/pages/subcontractor/SubInvoices.tsx
  - src/pages/subcontractor/SubRemittance.tsx
  - src/pages/subcontractor/SubAccounting.tsx
  - src/pages/subcontractor/SubcontractorShell.tsx
  - src/pages/subcontractor/SubShifts.tsx
  - src/pages/subcontractor/SubClients.tsx
  - src/pages/subcontractor/format.ts
  - src/hooks/use-subcontractor-workspace.ts
  - src/components/AppSidebar.tsx
  - supabase/migrations/20260928140000_subcontractor_design.sql
  - supabase/migrations/20261002020100_sub_accounting_remittance_sync.sql
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
  - supabase/migrations/20261002021100_subcontractor_space_money.sql
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/functions/accounting/connect.ts
  - supabase/functions/accounting/sync.ts
  - supabase/functions/accounting/disconnect.ts
  - supabase/functions/accounting-callback/index.ts
  - supabase/functions/_shared/accounting/owner.ts
  - supabase/functions/_shared/accounting/remittances.ts
  - supabase/functions/_shared/accounting/xero.ts
  - supabase/functions/_shared/accounting/quickbooks.ts
  - supabase/functions/_shared/accounting/myob.ts
covers: [PR-05, PR-10]
gaps: [GAP-070, NEW-provider-12, NEW-provider-51, NEW-provider-52]
status: current
last_verified: 444becf
---

# Invoices, remittance and accounting

These pages are where you get paid for the visits your workers deliver. You bill PRTCAS only, never
clients, plan managers or the NDIA ([BR-1](../_glossary.md#br-1)). Each completed visit is added to that
month's draft invoice to PRTCAS by itself. You submit the draft, PRTCAS reviews each visit and pays you
for the ones it approves, less its retention, and each payment shows under **Remittance**. You pay your
own workers and expenses: nothing here runs payroll. You can also connect your own Xero, QuickBooks
Online or MYOB Business file so the invoices and payments post to your books. The invoice and remittance
pages work the same way in a [PRTCAS space](../_glossary.md#subcontractor-space) (no organisation of your
own) and in a legacy workspace (your own organisation, from before spaces). The way in differs, and so
does whose accounting connection you manage.

## Submit your monthly invoice to PRTCAS

### What it's for
Send the month's auto-built invoice to PRTCAS so it can review and pay the visits on it.
Visits without a geofence-verified check-in are held back, not billed.

### Who can do this
- Owners and admins of a PRTCAS space. The server works out which business you manage and refuses an
  invoice that isn't that business's.
- In a legacy workspace: company admins and managers of your organisation.
- Your field workers can't open this page. They are sent back to the portal overview.

### Before you start
- The invoice's **Status** must be **Draft — auto-built**. That means at least one visit on it has a geofence-verified check-in.
- You don't add visits yourself. When a visit for one of your clients is completed, it is added to the draft for the month it took place in.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the row of links under your business name (marked **PRTCAS space**) at the top, click **Invoices to PRTCAS** |
| Owner or admin of a legacy workspace | Sidebar → **Finance** → **Invoices to PRTCAS** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/invoices` in your browser. |

Page: `/provider-portal/invoices`

### Steps
1. Open **Invoices to PRTCAS**. `→ /provider-portal/invoices`
2. Find the row whose **Status** is **Draft — auto-built**.
3. Check the **Lines** column. The number is the visits that will be billed. A note under it counts any visits without a verified check-in, which won't be billed.
4. Click **Submit to PRTCAS** on that row.

### What you see after
- "Submitted — PRTCAS reviews, claims the payer, and remits {amount} to your bank" — the row's status changes to **Submitted to PRTCAS**, and PRTCAS's managers get a notification to review it.
- If some visits had no verified check-in, the message also says how many were held back. They move to a new draft for the same month, shown as **Held — no verified check-in**, and aren't billed as they stand.
- When PRTCAS has reviewed every visit, the status changes to **Approved — remittance pending**, then to "Paid {date}" once every billable visit on the invoice is paid. If PRTCAS rejects every visit, it shows **Rejected by PRTCAS**.
- The amount in the message is worked out from the rates set when the visits were rostered. If none of the visits has a rate, it says "the balance" instead.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing to submit — none of these visits has a geofence-verified check-in yet." | None of the visits on this draft has a verified check-in, so there is nothing PRTCAS can bill. | See [Find out why a visit is held back](#find-out-why-a-visit-is-held-back). |
| "This invoice was already submitted to PRTCAS." | Someone in your business submitted it already, for example in another tab. | Reload the page. The row shows where the invoice is up to. |
| "Only your organisation's owners and managers can do this." | Your login doesn't manage this business, or the invoice belongs to another business. | Ask your business's owner to submit it. |
| "Something went wrong — please try again." | The submission failed for another reason. | Try again. If it keeps failing, message PRTCAS from **Messages**. |
| "No invoices yet. When a visit for one of your clients is completed, it’s added to this month’s draft automatically." | None of your clients' visits has been completed yet, so there is no draft. | Wait until a visit is completed. Check its progress on **Shifts & schedule**. |
| "Couldn't load this section. Please try again shortly." | The invoice list didn't load. | Reload the page after a moment. |

### Rules behind it
- Only a draft can be submitted, and only by someone who manages the business the invoice belongs to. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"if inv.status <> 'draft' then raise exception 'already_submitted'; end if;"` ; `supabase/migrations/20260928140000_subcontractor_design.sql` · `"if inv.id is null or v_entity is null or inv.entity_id <> v_entity then raise exception 'not_authorised'; end if;"`
- A space is managed by its active owners and admins. A legacy workspace is also managed by its own company admins and managers. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"or (b.own_tenant_id is null and b.space_activated_at is not null"`
- On submit, the visits with a verified check-in go to PRTCAS for review. The others move to the month's new draft and are never billed as they stand. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"move to the month's new draft and are never billed as they stand"`
- PRTCAS's managers and company admins get a notification that the invoice was submitted. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"'Subcontractor invoice submitted'"`
- After you submit, every visit is signed off by two different people before it is billed and paid. You don't sign anything. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"every subcontractor delivery is signed by two"`
- A visit always goes on the draft for the month it took place in. When that month's invoice has been submitted, a new draft for the same month is started, with the next INV-SC number. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"The month's open (draft) invoice for an entity, created with the next INV-SC number."`
- In a legacy workspace's sidebar, the number beside **Invoices to PRTCAS** counts the drafts you can submit. — *Source:* `src/hooks/use-subcontractor-workspace.ts` · `"filter((x) => invoiceState(x).canSubmit).length"`

### Related
- Guide `provider-remittance` · [See what PRTCAS paid you](#see-what-prtcas-paid-you)
- [Find out why a visit is held back](#find-out-why-a-visit-is-held-back)
- [Read the amounts on an invoice row](#read-the-amounts-on-an-invoice-row)

### Help guide
```help-guide
id: provider-submit-invoice
version: 1
keywords: [invoice, submit, prtcas, held, geofence, submit an invoice, submit invoice, invoice to prtcas, monthly invoice, held back, draft invoice]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/invoices
```

## Find out why a visit is held back

### What it's for
Work out why a completed visit can't be billed on your invoice to PRTCAS.
A visit is billable only when its check-in was recorded inside the client's service area.

### Who can do this
- Owners and admins of a PRTCAS space, and company admins and managers of a legacy workspace. The same
  people who can submit the invoice.

### Before you start
- The visit must be completed. Visits that haven't happened yet show "Will bill on completion" on the shifts page.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the row of links under your business name at the top, click **Invoices to PRTCAS**, then **Shifts & schedule** |
| Owner or admin of a legacy workspace | Sidebar → **Finance** → **Invoices to PRTCAS**, then the **Shifts & schedule** link in the sidebar |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/invoices`, then `/provider-portal/shifts`, in your browser. |

Page: `/provider-portal/invoices`, then `/provider-portal/shifts`

### Steps
1. Open **Invoices to PRTCAS**. `→ /provider-portal/invoices`
2. In the **Lines** column, look for the note "{n} without a verified check-in — not billable" under the number of visits.
3. Open **Shifts & schedule**. `→ /provider-portal/shifts`
4. Find the visit in the list and read its **Geofence** column.
5. Read its **Invoice line** column.

### What you see after
- **Verified** — the check-in was inside the client's service area. The visit is billable.
- **Outside geofence** — the check-in was recorded outside the area. The visit is held back.
- **Not verifiable** — the client has no service location yet, or no position was recorded at check-in. The visit is held back.
- **No check-in** — nobody checked in to the visit. It is held back.
- A held visit's **Invoice line** shows "Not billable — no geofence-verified check-in". A billable one shows its amount and the invoice number.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No service location yet — visits can't be geofence-verified or billed until PRTCAS sets it." | This shows on **My clients**: PRTCAS hasn't set where this client's visits take place, so no check-in can be verified. | Message PRTCAS from **Messages** and ask it to set the client's service location. |
| "No visits in the last 60 days or scheduled ahead." | The shifts page lists only visits from the last 60 days and those booked ahead, and you have none. Older visits aren't shown. | Use the invoice's **Lines** column for older visits. |
| "Couldn't load this section. Please try again shortly." | The list didn't load. | Reload the page after a moment. |

### Rules behind it
- On a draft, only visits whose check-in is inside the client's service area are billable. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"(c.status = 'draft' and public._sub_visit_geofence(c.shift_id) = 'verified') as verified_draft"`
- The check is always measured from the position recorded at check-in. The app's own "within geofence" flag is never trusted for billing, because your own staff can change it. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"Always measured from the recorded coordinates"` ; `supabase/migrations/20260928140000_subcontractor_design.sql` · `"so it is never trusted for billing"`
- The client's service area is 100 metres around the location PRTCAS set, unless PRTCAS set another radius. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"coalesce(cl.geofence_radius_meters, 100) as radius"`
- When the client or the check-in has no position, the visit can't be verified. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"return 'no_location';"`
- If a visit has more than one check-in, the latest one counts. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"order by att.check_in desc limit 1;"`
- The check is worked out again each time the page loads. So a visit held only because the client had no service location becomes billable once PRTCAS sets the location, if the recorded check-in falls inside it. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"select cl.latitude, cl.longitude, coalesce(cl.geofence_radius_meters, 100) as radius into c"`
- The shifts page lists visits from the last 60 days and everything booked ahead. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"and s.shift_date >= current_date - 60"`

### Related
- [Submit your monthly invoice to PRTCAS](#submit-your-monthly-invoice-to-prtcas)

## Read the amounts on an invoice row

### What it's for
Understand the value, the retention and what you receive on each invoice to PRTCAS.
Amounts start as estimates and are replaced by PRTCAS's priced amounts as it approves each visit.

### Who can do this
- Owners and admins of a PRTCAS space, and company admins and managers of a legacy workspace.

### Before you start
There is nothing to set up first. A row shows a dash where none of its billable visits has an amount yet.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the row of links under your business name at the top, click **Invoices to PRTCAS** |
| Owner or admin of a legacy workspace | Sidebar → **Finance** → **Invoices to PRTCAS** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/invoices` in your browser. |

Page: `/provider-portal/invoices`

### Steps
1. Open **Invoices to PRTCAS**. `→ /provider-portal/invoices`
2. Read **Value**: the total for the visits that can be billed on that invoice.
3. Read the retained column next to it: the amount PRTCAS keeps from that value.
4. Read **You receive**: what PRTCAS pays you for those visits.

### What you see after
- "est." after a value means it is still an estimate from the rate set when the visit was rostered. PRTCAS confirms the amount when it approves each visit, and its priced amount then replaces the estimate.
- When a visit was rostered without a rate, a note under the table says "Visits rostered without a rate are priced by PRTCAS on approval."
- On a draft, the amounts count only visits with a verified check-in. Once the invoice is submitted, they count every visit PRTCAS hasn't rejected.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{n} rejected by PRTCAS" | PRTCAS rejected that many visits on the invoice. They aren't counted in the amounts and won't be paid. | Message PRTCAS from **Messages** to ask why. |
| "Couldn't load this section. Please try again shortly." | The invoice list didn't load. | Reload the page after a moment. |

### Rules behind it
- **Value** is PRTCAS's priced amount for each visit it has priced, and the estimate for the rest. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"sum(coalesce(b.gross_amount, b.est_amount)) filter (where b.billable)"`
- The retained amount is the fee on PRTCAS's payment record for each priced visit. Until a visit is priced, it is worked out from the estimate. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"sum(coalesce(b.platform_fee_amount, round(b.est_amount * v_frac, 2))) filter (where b.billable)"`
- **You receive** is the payment PRTCAS records for each priced visit, or the estimate less the retention. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"sum(coalesce(b.remittance_amount, b.est_amount - round(b.est_amount * v_frac, 2))) filter (where b.billable)"`
- A visit's estimate is the shift's cost estimate, or else its rostered rate times its hours. — *Source:* `supabase/migrations/20261002021100_subcontractor_space_money.sql` · `"v_est := round(new.unit_price * v_hours, 2)"`
- A draft counts only verified visits; a submitted invoice counts every visit that isn't rejected. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"case when l.cst = 'draft' then l.verified_draft else l.cst <> 'rejected' end as billable"`

### Not available
> The page text and the retained column's heading give a percentage for PRTCAS's retention. Go by the amount shown on each row. (GAP-070)

### Related
- [Submit your monthly invoice to PRTCAS](#submit-your-monthly-invoice-to-prtcas)
- [See what PRTCAS paid you](#see-what-prtcas-paid-you)

## See what PRTCAS paid you

### What it's for
See each payment PRTCAS has made against your invoices, and how much of it was paid into your bank.
There is one row per invoice once at least one visit on it is paid.

### Who can do this
- Owners and admins of a PRTCAS space, and company admins and managers of a legacy workspace.
- Your field workers can't open this page. They are sent back to the portal overview.

### Before you start
- PRTCAS must have paid at least one visit on an invoice you submitted. Until then the page is empty.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the row of links under your business name at the top, click **Remittance** |
| Owner or admin of a legacy workspace | Sidebar → **Finance** → **Remittance** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/remittance` in your browser. |

Page: `/provider-portal/remittance`

### Steps
1. Open **Remittance**. `→ /provider-portal/remittance`
2. Find the invoice by its number in the **Reference** column.
3. Read **Paid to you**: what PRTCAS paid into your bank for that invoice.
4. Compare **Invoice value** with the retained column to see what PRTCAS kept.

### What you see after
- Once every billable visit on the invoice is paid, **Date** shows the payment date and the invoice's status on **Invoices to PRTCAS** changes to "Paid {date}".
- While only some visits are paid, **Date** shows **Part paid**, the reference adds "{paid} of {billable} visits paid", and **Invoice value** and the retained column show a dash. **Paid to you** shows what has been paid so far.
- The line under the page title names your business and, when PRTCAS has your bank account on record, the last four digits of the account number (with the BSB, if recorded).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No remittances yet. When PRTCAS is paid for visits you've delivered, your share appears here." | No visit on any of your invoices has been paid yet. | Check where each invoice is up to on **Invoices to PRTCAS**. |
| "Couldn't load this section. Please try again shortly." | The list didn't load. | Reload the page after a moment. |

### Rules behind it
- A row appears for each invoice that has at least one paid visit. — *Source:* `src/pages/subcontractor/SubRemittance.tsx` · `"filter((i) => i.paid_lines > 0)"`
- The payment date is shown only when every billable visit on the invoice is paid. It is the date of the latest of those payments. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"then max(b.ppaid) filter (where b.billable) end"`
- **Paid to you** adds up the payments PRTCAS has marked as paid for the invoice's visits. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"sum(b.remittance_amount) filter (where b.billable and b.pst = 'paid')"`
- Only the last four digits of your bank account number are ever shown. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"right(pgp_sym_decrypt(b.bank_account_number_enc, public._pii_key()), 4)"`

### Not available
> The page text and the retained column's heading give a percentage for PRTCAS's retention. Go by the amounts shown on each row. (GAP-070)

### Related
- Guide `provider-submit-invoice` · [Submit your monthly invoice to PRTCAS](#submit-your-monthly-invoice-to-prtcas)
- Guide `provider-connect-accounting` · [Connect Xero, QuickBooks or MYOB](#connect-xero-quickbooks-or-myob)

### Help guide
```help-guide
id: provider-remittance
version: 1
keywords: [remittance, payment, paid, retained, retention, get paid, fee, paid to you, part paid, what prtcas paid, payment from prtcas]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/remittance
```

## Connect Xero, QuickBooks or MYOB

### What it's for
Link your Xero, QuickBooks Online or MYOB Business file so your invoices to PRTCAS and PRTCAS's payments post to your books.
You connect once, choose two accounts, then sync whenever you like.

### Who can do this
- Owners and admins of a PRTCAS space. The connection belongs to your business, not to PRTCAS.
- In a legacy workspace: company admins and managers. There it is your organisation's own connection,
  the same one the Finance page uses, and **Sync now** also sends your organisation's own invoices.

### Before you start
- Have your sign-in for **Xero**, **QuickBooks Online** or **MYOB Business** ready. You finish connecting on their site.
- Find two accounts in your chart of accounts: the bank account PRTCAS pays into, and an expense account for the retention.
- For Xero, use the account code or AccountID (the bank account needs a code, or use its AccountID). For QuickBooks, use the account number or the exact account name. For MYOB, use the account ID, for example 1-1110.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the row of links under your business name at the top, click **Accounting** |
| Owner or admin of a legacy workspace | Sidebar → **Finance** → **Accounting integrations** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/accounting` in your browser. |

Page: `/provider-portal/accounting`

### Steps
1. Open **Accounting integrations** (the link is **Accounting** in a PRTCAS space). `→ /provider-portal/accounting`
2. On the card for your software (**Xero**, **QuickBooks Online** or **MYOB Business**), click **Connect**.
3. Sign in to your accounting software and allow the connection. You come back to this page afterwards.
4. In **Bank account PRTCAS pays into**, enter the bank account as your software names it (see the hint under the boxes).
5. In the next box, the expense account for the retention, enter that account the same way.
6. Click **Save accounts**.
7. Click **Sync now**.

### What you see after
- "{provider} connected" — the card shows **Connected** and your organisation's name. The two account boxes and the list of items to sync appear under it.
- "Accounts saved — remittances post on the next sync" — payments waiting for accounts post the next time you sync.
- "Synced — {summary}" — the summary counts the invoices and remittances posted. If anything didn't post or is waiting on you, it says "Synced with problems — {summary}; {problems}. See the list below." instead.
- Invoices to PRTCAS post whether or not the account boxes are filled in. Payments wait until they are. The card also shows when you last synced.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{provider} connection failed — please try again" | The provider's sign-in came back to this page with an error. | Click **Connect** again and finish signing in. |
| "That provider isn't available yet — PRTCAS is still registering the app with them." | PRTCAS hasn't finished setting ProtectorCare up with that provider. | Try again later, or use another provider. |
| "Couldn't reach the accounting provider — please try again." | The connect or sync request failed, for example because your login can't manage this connection. | Try again. If it keeps failing, message PRTCAS from **Messages**. |
| "Last error: {error}" | Shown on the card: the last connection or sync attempt failed, and the text says why. If the token refresh failed, the card shows **Not connected** once you reload the page. | Click **Connect** to connect again, then **Sync now**. |
| "Couldn't load your account choices. Please try again shortly." | The saved account boxes didn't load. | Reload the page after a moment. |
| "Something went wrong — please try again." | **Save accounts** didn't save the two accounts. | Check each box holds an account as your software names it, then click **Save accounts** again. |

### Rules behind it
- In a PRTCAS space, the connection is your business's own, managed by its active owners and admins. In a legacy workspace it is your organisation's, managed by its company admins, managers and platform admins. — *Source:* `supabase/functions/_shared/accounting/owner.ts` · `".eq("user_id", userId).eq("active", true).in("role", ["owner", "admin"]);"` ; `supabase/functions/_shared/accounting/owner.ts` · `"["company_admin", "platform_admin", "manager"].includes(r.role)"`
- Your accounting sign-in tokens are kept on the server, one connection per provider. — *Source:* `src/pages/subcontractor/SubAccounting.tsx` · `"tokens server-side"`
- A provider PRTCAS hasn't set up yet can't be connected or synced. — *Source:* `supabase/functions/accounting/connect.ts` · `"app credentials are not set."`
- If you cancel on the provider's screen, or the sign-in fails before ProtectorCare can match it to your business, the browser is sent to the Finance page instead of this one, so no result appears here and the card still shows **Not connected**. A PRTCAS space has no Finance page, so it sees no message at all. — *Source:* `supabase/functions/accounting-callback/index.ts` · `"let page = "/finance?tab=invoices&";"` ; `supabase/functions/accounting-callback/index.ts` · `"if (u.searchParams.get("error") || !code || !state) return back("", "error");"`
- A payment posts only when the bank account is set, and also the retention account whenever something was retained. — *Source:* `supabase/functions/_shared/accounting/remittances.ts` · `"if (!bank || (retentionAmt > 0 && !retention)) {"`
- The account boxes are read only when payments are posted, so invoices to PRTCAS post without them. — *Source:* `supabase/functions/accounting/sync.ts` · `"post as draft sales invoices once PRTCAS has priced every visit on them"` ; `supabase/functions/accounting/sync.ts` · `"await admin.rpc("accounting_owner_mapping", { _owner: owner.ownerId, _provider: adapter.provider });"`
- Saving the accounts puts every payment that was waiting for them back in line for the next sync. — *Source:* `supabase/migrations/20261002021100_subcontractor_space_money.sql` · `"update public.subcontractor_remittance_syncs s set status = 'pending', last_error = null, updated_at = now()"`
- Each account box takes up to 80 characters. — *Source:* `src/pages/subcontractor/SubAccounting.tsx` · `"maxLength={80}"`
- In a legacy workspace, **Sync now** also sends your organisation's own invoices. A space has only its invoices to PRTCAS. — *Source:* `supabase/functions/accounting/sync.ts` · `"A space has no tenant invoices of its own"`

### Not available
> The second account box and the card text give a percentage for PRTCAS's retention, and so does the description of the retention entry posted to Xero, QuickBooks or MYOB. The amount posted is the retention on each PRTCAS payment. (GAP-070)

> The hint under the account boxes says "Nothing is posted until both are set.", but invoices to PRTCAS post without them, and a payment with nothing retained needs only the bank account. (NEW-provider-52)

> If you cancel on your accounting software's screen, or its sign-in fails, you are sent to the Finance page instead of back here. In a legacy workspace that page may say the connection failed. A PRTCAS space has no Finance page and sees no message. Open the accounting page again: the card still shows **Not connected**, so click **Connect** to try again. (NEW-provider-51)

### Related
- [Check what has reached your books](#check-what-has-reached-your-books)
- [Disconnect your accounting software](#disconnect-your-accounting-software)

### Help guide
```help-guide
id: provider-connect-accounting
version: 1
keywords: [xero, quickbooks, myob, accounting, accounting software, connect xero, sync now, bank account, retention account, map accounts]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/accounting
```

## Check what has reached your books

### What it's for
See which invoices to PRTCAS and which PRTCAS payments have posted to your accounting software, and fix the ones that didn't.

### Who can do this
- Owners and admins of a PRTCAS space, and company admins and managers of a legacy workspace.

### Before you start
- Your software must show **Connected** on its card. The list of items appears only under a connected card.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the row of links under your business name at the top, click **Accounting** |
| Owner or admin of a legacy workspace | Sidebar → **Finance** → **Accounting integrations** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/accounting` in your browser. |

Page: `/provider-portal/accounting`

### Steps
1. Open **Accounting integrations**. `→ /provider-portal/accounting`
2. Under the card for your connected software, find the invoice or payment in the **Item** column.
3. Read its **Status**, and the line under it if there is one.
4. If the status is **Choose accounts**, fill in both account boxes and click **Save accounts**.
5. Click **Sync now**.

### What you see after
- **In your books** — the invoice has posted. **Payment and retention posted** — the payment has posted against its invoice.
- **Waiting for PRTCAS pricing** — the invoice posts once PRTCAS has priced every visit on it. **Waiting for its invoice** — the payment posts after its invoice has posted.
- **Posts on next sync** — nothing is wrong; click **Sync now**.
- **In another system** — the invoice was posted to a different accounting provider you connected.
- **Choose accounts** — the payment needs the bank account, and the retention account whenever something was retained.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Didn't post" | Your accounting software didn't accept the item. The line under it says why. In Xero, a payment can't post against an invoice that is still a draft. | Fix what the line says in your accounting software (in Xero, approve the invoice), then click **Sync now**. |
| "This visit was adjusted after payment — record it in your books by hand" | Shown under **Record by hand**: PRTCAS changed the amount for a visit after paying it, so the payment can't post on its own. | Enter the payment in your accounting software yourself. |
| "Nothing to sync yet. Submitted invoices and PRTCAS remittances appear here." | You haven't submitted an invoice yet, and nothing has been paid. | Submit an invoice first. |

### Rules behind it
- An invoice posts only when no visit on it is still in review. It is dated the day you submitted it and is due 14 days later. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"(si.submitted_at::date + 14)"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"x.sub_invoice_id = si.id and x.status = 'pending_review')"`
- In Xero, your invoices to PRTCAS arrive as drafts, and Xero refuses a payment against a draft. Approve each invoice in Xero so its payment can post. — *Source:* `supabase/functions/_shared/accounting/xero.ts` · `"invoices pushed as ACCREC DRAFT"` ; `supabase/functions/_shared/accounting/xero.ts` · `"Xero refuses payments on DRAFT invoices"`
- In QuickBooks, the retention posts as a credit memo on a service item named PRTCAS retention, coded to your expense account. — *Source:* `supabase/functions/_shared/accounting/quickbooks.ts` · `"The retention as a credit memo on the "PRTCAS retention" item"`
- A payment posts only after its invoice is in the same accounting software. — *Source:* `supabase/migrations/20261002020100_sub_accounting_remittance_sync.sql` · `"'Posts after its invoice '"`
- A payment for a visit that was adjusted after payment is never posted automatically. — *Source:* `supabase/functions/_shared/accounting/remittances.ts` · `"visit adjusted after payment"`
- Each payment posts once, however many times you sync. — *Source:* `supabase/functions/accounting/sync.ts` · `"One idempotency key per remittance"`
- One sync sends up to 25 invoices and 25 payments. Click **Sync now** again for the rest. — *Source:* `supabase/functions/accounting/sync.ts` · `"const PUSH_CAP = 25, PULL_CAP = 50;"`

### Related
- Guide `provider-connect-accounting` · [Connect Xero, QuickBooks or MYOB](#connect-xero-quickbooks-or-myob)

## Disconnect your accounting software

### What it's for
Stop ProtectorCare posting to your Xero, QuickBooks Online or MYOB Business file.
What has already posted stays in your books.

### Who can do this
- Owners and admins of a PRTCAS space, and company admins and managers of a legacy workspace. In a
  legacy workspace this disconnects your organisation's connection, which the Finance page uses too.

### Before you start
- The card must show **Connected**. **Disconnect** appears only on a connected card.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the row of links under your business name at the top, click **Accounting** |
| Owner or admin of a legacy workspace | Sidebar → **Finance** → **Accounting integrations** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/accounting` in your browser. |

Page: `/provider-portal/accounting`

### Steps
1. Open **Accounting integrations**. `→ /provider-portal/accounting`
2. On the card for your software, click **Disconnect**.

### What you see after
- "Disconnected — posting stops; history kept" — the card shows **Not connected** and a **Connect** button.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't reach the accounting provider — please try again." | The request failed. | Try again. |

### Rules behind it
- Disconnecting deletes the stored sign-in tokens and marks the connection disconnected. — *Source:* `supabase/functions/accounting/disconnect.ts` · `"access_token: null, refresh_token: null, token_expires_at: null,"`
- Nothing syncs until you connect again. — *Source:* `supabase/functions/accounting/sync.ts` · `"return json({ error: "not_connected" }, 400);"`

### Related
- [Connect Xero, QuickBooks or MYOB](#connect-xero-quickbooks-or-myob)
