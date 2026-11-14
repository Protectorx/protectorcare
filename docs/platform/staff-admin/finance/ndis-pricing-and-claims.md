---
title: NDIS pricing and claims
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
routes:
  - /client-management
  - /client-management?tab=pricing
  - /client-management?tab=ndis_claims
  - /client-management?tab=ndis_bookings
  - /client-management?tab=hcp_upload
sources:
  - src/pages/ClientManagement.tsx
  - src/App.tsx
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - src/components/client-management/NDISPriceGuide.tsx
  - supabase/functions/fetch-ndis-price-guide/index.ts
  - src/lib/edge-function-error.ts
  - src/components/client-management/NDISClaimsManager.tsx
  - src/lib/ndis-bulk-claim.ts
  - src/lib/ndis-claim-repo.ts
  - src/lib/client-pii.ts
  - src/components/registration/ClaimingGate.tsx
  - src/components/client-management/ClaimGateSettings.tsx
  - src/components/client-management/NDISServiceBookings.tsx
  - src/components/finance/HcpPriceUploader.tsx
  - supabase/functions/extract-hcp-prices/index.ts
  - src/lib/automations/agedcare-rate-resolver.ts
  - supabase/migrations/20260401050258_363b34ca-005f-43e4-a0d1-613df3207363.sql
  - supabase/migrations/20260403045438_9f1a40b8-474a-48c0-9788-0a071b78959f.sql
  - supabase/migrations/20260628001700_hcp_ndis_price_review_status.sql
  - supabase/migrations/20260705120000_ndis_bulk_claim_fields.sql
  - supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql
  - supabase/migrations/20260802100000_provider_register_lookup.sql
  - supabase/migrations/20260816140000_phase5_claiming_gates.sql
  - supabase/migrations/20260903100000_phaseA2_billing_claims_correctness.sql
  - supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql
  - supabase/migrations/20260927120000_care_plan_intake_chain.sql
  - supabase/migrations/20260929000100_audit_money_write_security.sql
  - docs/business-rules.md
covers: [add-prices, CLAIM-01, CLAIM-03]
gaps: [GAP-016, GAP-027, NEW-staff-admin-finance-21, NEW-staff-admin-finance-22, NEW-staff-admin-finance-23, NEW-staff-admin-finance-24, NEW-staff-admin-finance-25, NEW-staff-admin-finance-26, NEW-staff-admin-finance-27, NEW-staff-admin-finance-28, NEW-staff-admin-finance-210]
status: current
last_verified: 444becf
---

# NDIS pricing and claims

These tasks live in the **Admin & Billing** group of Client Management's own menu. The **Price Guide**
holds the NDIS support items and prices your organisation claims against. The **Claims** tab is where
NDIS claims are created, turned into invoices and exported as an NDIA bulk payment request file, which you
upload in myplace yourself; ProtectorCare doesn't send claims to the NDIA, and there is no direct PRODA
submission (GAP-027). **Bookings** links support items to a client's plan, and **HCP Price Upload** takes
an older Home Care Package price schedule. **Claims** and **Bookings** show only with **National
Disability** (marked **NDIS**) chosen in the selector at the top right of the page. With **Aged Care**
chosen, **Price Guide** opens the Support at Home price guide instead, which is described with the aged-care
claims.

Company admins open Client Management from the sidebar. Managers have no sidebar link to it, so they open
it from the search palette (GAP-016). Logins that belong to a subcontractor business don't see **Claims**,
**Bookings** or **HCP Price Upload**: subcontractors work under PRTCAS and don't claim (BR-1).

> Not available: the bulk claim file can't be exported at the moment. Every row fails with RegistrationNumber is required, because the file reads your registration number from a business profile this page can't fill in, so **Export** stays greyed out. Contact ProtectorCare support before you plan to send NDIS claims this way. (NEW-staff-admin-finance-21)

## Add an item to the NDIS price guide

### What it's for
Add one NDIS support item and its prices to your organisation's price guide. Claims, bookings and shift
pricing pick support items from this list.

### Who can do this
- Company admins, managers and platform admins. The Client Management page admits only these three roles,
  and the price guide table's write rules accept changes only from them.

### Before you start
- Choose **National Disability** in the selector at the top right. With **Aged Care** chosen, **Price Guide** shows the Support at Home price guide instead.
- Have the item number, name and prices from the NDIS Support Catalogue. To add many items at once, load the catalogue from a file instead.
- Fill in **Effective From** if claims for this item will go in a bulk claim file: the file's check skips items with no start date.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Price Guide** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Price Guide**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=pricing` · Tab: **Price Guide** (`?tab=pricing`)

### Steps
1. Open **Client Management**: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under **Navigation**. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Price Guide**. `→ /client-management?tab=pricing`
4. Click **Add Item**.
5. Type the **Item Number** and the **Item Name**. Both are required.
6. Fill in **Registration Group**, **Unit**, **National Price ($)**, **Remote Price ($)** and **Very Remote Price ($)**.
7. Set **Effective From**, and **Effective To** if the price ends on a known date.
8. Click **Add Item** at the bottom of the form.

### What you see after
- "Price guide item added" — the item appears in the table, in item-number order.
- The **Effective** column shows the start date and the end date, or "ongoing" when there is no end date.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `ndis_price_guide_tenant_item_unique` | Your price guide already has an item with that number. Each number can be listed once. | There is no edit button. To change the item, remove it, then add it again. |

### Rules behind it
- The price guide table's write rules accept additions, changes and deletions only from managers, company admins and platform admins, and the Price Guide screen is on a page only they can open. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"'ndis_claims', 'ndis_price_guide',"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"else 'public.is_tenant_staff(auth.uid())' end;"`
- Each support item number appears once in an organisation's price guide. — *Source:* `supabase/migrations/20260403045438_9f1a40b8-474a-48c0-9788-0a071b78959f.sql` · `"UNIQUE (tenant_id, support_item_number)"`
- **Add Item** at the bottom of the form stays greyed out until **Item Number** and **Item Name** are filled in. — *Source:* `src/components/client-management/NDISPriceGuide.tsx` · `"disabled={!form.support_item_number || !form.support_item_name || createMut.isPending}"`
- A price box left empty is saved as $0.00. — *Source:* `src/components/client-management/NDISPriceGuide.tsx` · `"price_national: Number(form.price_national) || 0,"`
- The **Unit** box starts as Hour. A claim you create by hand is split at a funding-period boundary only when its item's unit is H, so Hour items are never split. — *Source:* `src/components/client-management/NDISPriceGuide.tsx` · `"unit: "Hour","` ; `src/components/client-management/NDISClaimsManager.tsx` · `"const isHourly = (priceRow?.unit ?? "H") === "H";"`
- The bulk claim check counts an item only when its start date is today or earlier and its end date is empty or today or later. — *Source:* `src/lib/ndis-claim-repo.ts` · `".lte("effective_from", today)"`

### Not available
> An item saved without an **Effective From** date is skipped by the bulk claim check, and an item's dates can't be changed once it is saved. To add a date, remove the item and add it again. (NEW-staff-admin-finance-22)

### Related
- Guide `add-prices` (the hand-written in-app guide for this task)
- [Load the NDIS Support Catalogue from a file](#load-the-ndis-support-catalogue-from-a-file)
- [Remove an item from the NDIS price guide](#remove-an-item-from-the-ndis-price-guide)

## Load the NDIS Support Catalogue from a file

### What it's for
Import many NDIS support items and prices at once from the NDIS Support Catalogue, as a CSV or Excel file.
**Sync from NDIA** doesn't fetch prices itself: it tells you where to download the catalogue so you can
upload it.

### Who can do this
- Company admins, managers and platform admins. The Client Management page admits only these three roles.

### Before you start
- Download the NDIS Support Catalogue from ndis.gov.au/providers/pricing-arrangements, the address the app gives you.
- Use a CSV, XLSX or XLS file of at most 5 MB and 50,000 rows. From an Excel file only the first sheet is read.
- The file needs a support item number column and a support item name column. Price columns for national, remote and very remote are read when they are there.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Price Guide** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Price Guide**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=pricing` · Tab: **Price Guide** (`?tab=pricing`)

### Steps
1. Open **Client Management**: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under **Navigation**. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Price Guide**. `→ /client-management?tab=pricing`
4. Click **Upload CSV / XLSX**.
5. Choose the catalogue file. The upload starts straight away.

### What you see after
- "Successfully imported {n} NDIS price guide items" — the items are in your price guide. An item already listed with the same number is replaced by the file's name, group, unit and prices.
- Items new to your price guide have no **Effective From** or **Effective To** date. Items already listed keep the dates they had.
- If you click **Sync from NDIA** instead, you see "Download the NDIS Support Catalogue CSV from ndis.gov.au/providers/pricing-arrangements, then use 'Upload CSV' to import." and nothing is imported. The button the message calls Upload CSV is **Upload CSV / XLSX**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The import was refused or stopped. The file is over 5 MB or 50,000 rows, has no data rows, has no support item number or name column, or the save failed. The screen doesn't say which. Items are saved 500 at a time, so when the save fails part-way through a large file, the items saved before the failure stay in your price guide. | Check you chose the catalogue itself (for Excel, with the catalogue on the first sheet). Check the price guide list before you upload again, because some items may already be saved. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- **Sync from NDIA** never downloads anything: the NDIA has no public price API, so it only returns the download address. — *Source:* `supabase/functions/fetch-ndis-price-guide/index.ts` · `"The NDIA does not provide a public API."`
- The import needs a column for the support item number and one for its name; prices come from the national, remote and very remote columns. — *Source:* `supabase/functions/fetch-ndis-price-guide/index.ts` · `"Could not identify required columns (Support Item Number, Support Item Name)"`
- Files over 5 MB or 50,000 rows are refused. — *Source:* `supabase/functions/fetch-ndis-price-guide/index.ts` · `"const MAX_CSV_BYTES = 5 * 1024 * 1024;"` ; `supabase/functions/fetch-ndis-price-guide/index.ts` · `"const MAX_CSV_ROWS = 50_000;"`
- An item number already in your price guide is overwritten, not added twice. If the file lists a number more than once, the last row wins. — *Source:* `supabase/functions/fetch-ndis-price-guide/index.ts` · `"onConflict: "tenant_id,support_item_number""` ; `supabase/functions/fetch-ndis-price-guide/index.ts` · `"Deduplicate rows by support_item_number (last occurrence wins)"`
- A row with no unit is saved with the unit Hour, and a price that can't be read is saved as 0. — *Source:* `supabase/functions/fetch-ndis-price-guide/index.ts` · `"cols[colMap.unit]?.trim() || "Hour""` ; `supabase/functions/fetch-ndis-price-guide/index.ts` · `"return isNaN(n) ? 0 : n;"`
- The import doesn't write start or end dates. A newly imported item has none, so the bulk claim check doesn't count it, and an item already listed keeps the dates it had. — *Source:* `src/lib/ndis-claim-repo.ts` · `".lte("effective_from", today)"` ; `supabase/functions/fetch-ndis-price-guide/index.ts` · `"onConflict: "tenant_id,support_item_number""`
- Items are saved in batches of 500. When a batch fails, the import stops there, and the batches saved before it stay saved. — *Source:* `supabase/functions/fetch-ndis-price-guide/index.ts` · `"const batchSize = 500;"` ; `supabase/functions/fetch-ndis-price-guide/index.ts` · `"imported_so_far: inserted"`
- A cell that starts like a spreadsheet formula is saved with a leading quote, so it can't run as a formula if the list is exported again. — *Source:* `supabase/functions/fetch-ndis-price-guide/index.ts` · `"prefix every offending cell with a"`

### Not available
> **Sync from NDIA** reads as if it fetches the official price list, but it never downloads anything. It only tells you where to get the file, so always finish with **Upload CSV / XLSX**. (NEW-staff-admin-finance-23)

> Items added to your price guide from a file have no **Effective From** date, so the bulk claim check doesn't find them. Each one has to be removed and added again with a date before its claims can be exported. (NEW-staff-admin-finance-22)

> When an import is refused, the screen shows only "Edge Function returned a non-2xx status code", never the reason. (NEW-staff-admin-finance-27)

### Related
- Guide `add-prices`
- [Add an item to the NDIS price guide](#add-an-item-to-the-ndis-price-guide)
- [Send NDIS claims to myplace with a bulk claim CSV](#send-ndis-claims-to-myplace-with-a-bulk-claim-csv)

## Remove an item from the NDIS price guide

### What it's for
Delete a support item from your organisation's NDIS price guide. Use it to drop an item you no longer
claim, or before adding an item again with different details.

### Who can do this
- Company admins, managers and platform admins. The database accepts deletions only from these roles.

### Before you start
- Deleting is permanent. Claim checks and shift pricing that use the item stop finding it until you add it again.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Price Guide** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Price Guide**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=pricing` · Tab: **Price Guide** (`?tab=pricing`)

### Steps
1. Open **Client Management**: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under **Navigation**. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Price Guide**. `→ /client-management?tab=pricing`
4. Find the item. Type its number or name in the search box to narrow the list.
5. Click the red bin icon at the end of its row.
6. Click **Delete item** to confirm.

### What you see after
- "Item removed" — the item is gone from the table.

### If something goes wrong
The delete has no error messages of its own. If the item is still listed after you confirm, refresh the
page and try again.

### Rules behind it
- Deleting removes the row from the price guide for good; it is not a soft delete. — *Source:* `src/components/client-management/NDISPriceGuide.tsx` · `"await migrateMutation("ndis_price_guide", "delete", {}, { id });"`
- Only managers, company admins and platform admins can delete price guide items. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"create policy staff_write_delete on public.%I as restrictive for delete to authenticated using (%s)"`

### Related
- [Add an item to the NDIS price guide](#add-an-item-to-the-ndis-price-guide)

## Check whether you can claim NDIS directly

### What it's for
Read the banner at the top of the Claims tab to see whether your organisation can create and submit NDIS
claims itself. Until your registration is verified, the claim buttons stay greyed out.

### Who can do this
- Anyone who can open the **Claims** tab: company admins, managers and platform admins, except logins that belong to a subcontractor business.

### Before you start
Nothing is needed.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Claims** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Claims**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=ndis_claims` · Tab: **Claims** (`?tab=ndis_claims`)

### Steps
1. Open **Client Management**: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under **Navigation**. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Claims**. `→ /client-management?tab=ndis_claims`
4. Read the banner above the **Draft**, **Submitted**, **Paid** and **Total Claims** boxes.

### What you see after
- No banner — your NDIS registration is verified, and **Bulk Claim CSV** and the submit button work.
- "Checking registration…" — the tab is still looking up your registration.
- "Your {program} registration is pending Protector & Care verification." — you declared a registration number, but it isn't verified yet. You can't claim NDIS directly until it is; services are claimed through your umbrella provider meanwhile.
- "Your organisation isn't {program}-registered — you can't claim {program} directly." — your organisation is declared as working under an umbrella provider, which claims for the services you deliver.
- "Registration not declared for {program}." — nobody has declared yet whether your organisation is registered. The banner links to **Admin → Registration**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Registration not declared for {program}." | Your organisation hasn't said whether it is a registered NDIS provider or works under an umbrella. | A company admin declares it with the **Admin → Registration** link. That page opens only for company admins and platform admins, so managers need to ask one. |
| "This isn't available to subcontractors — ProtectorCare (the registered provider) manages claiming, plan budgets and participant assignment." | Your login belongs to a partner business, such as a subcontractor, or the check of that couldn't finish. Subcontractors work under PRTCAS and don't claim. | If you aren't with a partner business, refresh the page. Otherwise PRTCAS claims for the work you deliver. |

### Rules behind it
- Only a registered declaration that Protector & Care has verified lets an organisation claim directly. — *Source:* `supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql` · `"AND status = 'registered' AND verified_at IS NOT NULL"`
- With no declaration at all, the check fails closed: you can't claim directly. — *Source:* `supabase/migrations/20260802100000_provider_register_lookup.sql` · `"'can_claim_directly', false, 'verification_pending', false"`
- The rule is enforced in the database too: a new NDIS claim from an organisation that isn't verified is refused when it is saved. — *Source:* `supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql` · `"CREATE TRIGGER trg_ndis_claims_registration BEFORE INSERT ON public.ndis_claims"`
- **Bulk Claim CSV** and the submit button read the same status. **Generate Invoice** and **New Claim** don't, but a new claim is still refused by the database. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"draftClaims.length === 0 || !canClaimNdis"` ; `src/components/client-management/NDISClaimsManager.tsx` · `"disabled={bulkSubmitMut.isPending || !canClaimNdis}"`
- The **Admin → Registration** link opens the Admin page, which admits only company admins and platform admins. — *Source:* `src/App.tsx` · `"<Route path="/admin" element={<ModuleRoute moduleId="admin" roles={["platform_admin", "company_admin"]}>"`
- Logins that belong to a partner business don't get the claiming tabs; while that check is loading or has failed, the tabs are hidden too. — *Source:* `src/pages/ClientManagement.tsx` · `"const isSubcontractor = entitiesLoading || entitiesError || (myEntities?.length ?? 0) > 0;"`
- Care-provider subcontractors are not registered and operate only under PRTCAS. — *Source:* `docs/business-rules.md` · `"BR-1 — Care-provider subcontractors are non-registered and operate under PRTCAS"`

### Related
- [Create an NDIS claim by hand](#create-an-ndis-claim-by-hand)
- [BR-1](../../_glossary.md#br-1) and [PRTCAS](../../_glossary.md#prtcas) in the glossary

## Create an NDIS claim by hand

### What it's for
Record an NDIS claim line yourself, for a support that didn't come through a completed shift. The claim is
saved as a draft.

### Who can do this
- Company admins, managers and platform admins whose organisation's NDIS registration is verified. The
  database refuses a new claim from any other organisation.

### Before you start
- Your organisation's NDIS registration is declared and verified by Protector & Care. Otherwise the claim is refused when you save it.
- The support item is in your **Price Guide**: **Support Item** lists only items there.
- For a cancellation, have the reason code ready: **CANC — cancellation** needs a **Cancellation reason**.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Claims** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Claims**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=ndis_claims` · Tab: **Claims** (`?tab=ndis_claims`)

### Steps
1. Open **Client Management**: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under **Navigation**. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Claims**. `→ /client-management?tab=ndis_claims`
4. Click **New Claim**.
5. Choose the **Client**. If the client has an active service booking, choose it in **Service Booking**; this box appears only then.
6. Choose the **Support Item**. **Unit Price ($)** fills in with the item's national price.
7. Set **Service from** and **Service to**. Both start as today.
8. Type the **Quantity (hours/units)**, and change **Unit Price ($)** if needed.
9. If this isn't a standard claim, choose the **Claim type**. For **CANC — cancellation**, also choose the **Cancellation reason**.
10. Click **Create Claim**.

### What you see after
- "Claim created" — a draft claim appears at the top of the list.
- "Claim split into {n} lines at the funding-period boundary" — the dates crossed from one funding period of the client's plan into the next, so one draft was created per period, each with its share of the quantity.
- If the client lives in a SIL home and you chose a daily-living item, a warning starting "This participant is a current SIL resident." appears in the form. It doesn't stop you saving.
- Under the default price cap setting, a price above the published cap is saved and recorded rather than refused.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "A cancellation claim needs its reason code (NSDH/NSDF/NSDT/NSDO)" | You chose **CANC — cancellation** but no **Cancellation reason**. | Choose the reason, then click **Create Claim** again. |
| "This organisation is not a verified {program} provider — {program} claims must be lodged through your umbrella provider, not directly." | Your NDIS registration isn't verified, so the database refused the claim. The program shows as `ndis`. | Check the banner at the top of the tab. Your umbrella provider claims for these services until your registration is verified. |
| "Price cap exceeded: {item} is capped at {cap} for {date} but this claim is priced at {price}. Reprice the line or claim it as a quoted support." | Your organisation refuses claims above the published cap, and this unit price is higher. | Lower the **Unit Price ($)** to the cap or below, or ask a company admin about the claim gates. |
| "No published price cap found for {item} on {date}, and this organisation requires every claim to be cap-verified." | Your organisation's claim gates are set to strict, and no published cap exists for this item on that date. | Check the item number and dates, or ask a company admin about the claim gates. |
| "Outside the claim window: the support was delivered {days} days ago and the window is {window} days (statutory {statutory} days under Act No. 66 of 2026{note})." | The service date is older than the claim window allows. | The claim can't be created. Check **Service from**. |
| "This claim spans a funding period boundary: delivery runs {from} to {to} but the period ends {end}. Split the claim at the boundary so each tranche is charged for its own days." | The dates cross into the client's next funding period, and the item's unit isn't H (for example Hour, the unit new price guide items start with), so the form didn't split it. | Create two claims, one ending on the period's last day and one starting the day after. |

### Rules behind it
- A new NDIS claim is refused unless the organisation is a registered and verified NDIS provider. — *Source:* `supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql` · `"This organisation is not a verified % provider"`
- Claims can be created and changed only by managers, company admins and platform admins. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"'ndis_claims', 'ndis_price_guide',"`
- By default a price above the cap is recorded, not refused. Only the enforce and strict settings refuse it. — *Source:* `supabase/migrations/20260903100000_phaseA2_billing_claims_correctness.sql` · `"c.price_cap_mode := 'warn';"` ; `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"if cfg.price_cap_mode in ('enforce', 'strict') then"`
- The database checks the price against the national cap from the published NDIA catalogue, whatever the client's location. — *Source:* `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"v_geo text := 'national';"`
- The claim window is 730 days for supports delivered before 1 December 2026 and 90 days from then, by delivery date. An organisation can narrow it but never widen it. These statutory figures are quoted from the code and still need a domain reviewer's check (owner decision D8). — *Source:* `supabase/migrations/20260903100000_phaseA2_billing_claims_correctness.sql` · `"select case when _delivered >= date '2026-12-01' then 90 else 730 end;"` ; `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"v_window := least(cfg.claim_window_days, v_statutory);"`
- A claim that crosses a funding-period boundary is refused. Only when the item's unit is exactly H does the form split it at the boundary first, sharing the quantity by days. An item whose unit is Hour, the unit **Add Item** and the file import start with, isn't split. — *Source:* `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"This claim spans a funding period boundary"` ; `src/components/client-management/NDISClaimsManager.tsx` · `"const isHourly = (priceRow?.unit ?? "H") === "H";"` ; `src/components/client-management/NDISPriceGuide.tsx` · `"unit: "Hour","` ; `supabase/functions/fetch-ndis-price-guide/index.ts` · `"cols[colMap.unit]?.trim() || "Hour""`
- The total is the quantity times the unit price. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"const total = Number(form.quantity) * Number(form.unit_price);"`
- **Create Claim** stays greyed out until a client, support item, quantity and unit price are filled in. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"disabled={!form.client_id || !form.support_item_number || !form.quantity || !form.unit_price || createMut.isPending}"`

### Related
- [Check whether you can claim NDIS directly](#check-whether-you-can-claim-ndis-directly)
- [Set your organisation's claim gates](#set-your-organisations-claim-gates)
- [Send NDIS claims to myplace with a bulk claim CSV](#send-ndis-claims-to-myplace-with-a-bulk-claim-csv)

## Send NDIS claims to myplace with a bulk claim CSV

### What it's for
Export your draft NDIS claims as an NDIA bulk payment request file and upload it in myplace yourself.
When myplace has processed it, import the results so each claim shows paid or rejected.

### Who can do this
- Company admins, managers and platform admins whose organisation's NDIS registration is verified.
  **Bulk Claim CSV** stays greyed out for everyone else.
- Logins that belong to a subcontractor business don't see the **Claims** tab.

### Before you start
- Your organisation's NDIS registration is declared and verified by Protector & Care. Until then **Bulk Claim CSV** is greyed out.
- Export the claims while they are still drafts. Submitted claims are left out of the file, so export before you submit.
- Each support item on the claims is in your **Price Guide** with an **Effective From** date of today or earlier.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Claims** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Claims**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=ndis_claims` · Tab: **Claims** (`?tab=ndis_claims`)

### Steps
1. Open **Client Management**: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under **Navigation**. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Claims**. `→ /client-management?tab=ndis_claims`
4. Click **Bulk Claim CSV**.
5. In **Bulk Payment Request — review & export**, read the **Status** column. Rows marked **valid** go in the file; rows with errors are left out.
6. Click the **Export** button at the bottom. Its label shows how many valid rows go in the file, and the file downloads.
7. Sign in to myplace and upload the downloaded file there.
8. To invoice the exported claims, tick them in the list and click the **Submit** button that appears above it.
9. When myplace gives you the payment results as a CSV file, click **Import Outcome** and choose that file.

### What you see after
- In the review, each row with a problem lists its errors as the field name, a colon and the message. Only rows marked **valid** are exported.
- "Exported {n} claim line(s) to NDIA CSV" — the file has downloaded. Each exported claim keeps its claim reference, which matches the results later. The claims stay drafts until you submit them or import their results.
- "Reconciled {n} outcome(s)" — the results are in. Paid claims show paid and rejected claims show rejected.
- "Reconciled {n} outcome(s): {r} rejected across {g} cause(s)" — some claims were rejected. The message names the largest cause and a suggested fix, and the rejections are also raised as one card per cause in the ops inbox.
- "{m} reference(s) not found" at the end of the message — some result rows didn't match any of your claims, for example because the file belongs to another provider. Those rows are skipped.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{field} is required" | A value the NDIA file needs is empty; the field name comes first. RegistrationNumber is currently missing on every row: the file takes your registration number from a business profile, not from your verified registration, and this page has nowhere to enter it (NEW-staff-admin-finance-21). | For RegistrationNumber, contact ProtectorCare support. For other fields, create a corrected claim with **New Claim**. |
| "Registration not declared for {program}." | The banner at the top of the tab: your organisation hasn't said whether it is a registered NDIS provider or works under an umbrella provider, so **Bulk Claim CSV** is greyed out. | A company admin declares it with the **Admin → Registration** link in the banner. Managers can't open that page, so ask a company admin. |
| "Your {program} registration is pending Protector & Care verification." | You declared a registration number, but it isn't verified yet. Until it is, you can't claim NDIS directly, and your umbrella provider claims for your services. | Wait for the verification. If it is taking too long, contact ProtectorCare support. |
| "Your organisation isn't {program}-registered — you can't claim {program} directly." | Your organisation is declared as working under an umbrella provider, which claims for the NDIS services you deliver. | Nothing to export here. If your organisation is now registered, a company admin changes the declaration with **Admin → Registration**. |
| "NDISNumber is missing — the participant has no NDIS number on record" | The client's record has no NDIS number. | Add the NDIS number to the client's record, then click **Bulk Claim CSV** again. |
| "NDISNumber must be 9 digits starting with 43" | The NDIS number on the client's record isn't in the NDIA's format. | Correct it on the client's record, then click **Bulk Claim CSV** again. |
| "SupportNumber {item} not found in the current NDIS price guide" | The item isn't in your **Price Guide** with an **Effective From** date of today or earlier, or its **Effective To** date has passed. Items loaded from a file have no dates. | Remove the item on **Price Guide** and add it again with **Add Item**, filling in **Effective From**. |
| "UnitPrice {price} exceeds the price cap {cap} for {item}" | The claim's unit price is higher than the item's **National Price ($)** in your price guide. | Check the item's price on **Price Guide**. Claims can't be edited on this tab, so create a corrected claim with **New Claim** if the claim is wrong. |
| "Couldn't read participants' NDIS numbers: {error}" | The review couldn't read the clients' NDIS numbers. | Refresh the page and try again. If it keeps happening, contact ProtectorCare support. |
| "Only draft claims can be {action}: {claims}" | When you submitted, some ticked claims were no longer drafts. Nothing was changed. | Refresh the page, then tick only draft claims. |
| "Outcome file has no data rows" | The results file you chose is empty apart from its heading row. | Check that you downloaded the right file from myplace. |

### Rules behind it
- Only draft claims go in the file. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"const drafts = claims.filter((c: any) => c.status === "draft");"`
- Exporting saves each claim's reference and marks its payment as pending, but leaves the claim a draft, so it is offered again the next time you click **Bulk Claim CSV**. Check myplace before you upload a second file. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"payment_status: "pending","`
- A claim reference is CLM- and the start of the claim's id, and it is unique within your organisation. — *Source:* `src/lib/ndis-claim-repo.ts` · `"Deterministic claim reference when one isn't set yet"` ; `supabase/migrations/20260705120000_ndis_bulk_claim_fields.sql` · `"CREATE UNIQUE INDEX IF NOT EXISTS uq_ndis_claims_tenant_claim_ref"`
- The file has the NDIA template's columns in the NDIA's order, hours written as hours and minutes, and a name of bpr- and the date, because the NDIA refuses names over 20 characters. — *Source:* `src/lib/ndis-bulk-claim.ts` · `"NDIA template columns, in exact left-to-right order"` ; `src/components/client-management/NDISClaimsManager.tsx` · `"NDIA rejects filenames over 20 characters"`
- The review runs in your browser. It checks each unit price against the item's national price in your own price guide. — *Source:* `src/lib/ndis-bulk-claim.ts` · `"const cap = capForRegion(entry, row.region ?? "national");"`
- The registration number and ABN for the file come from a business profile record, not from the number declared on the Registration tab. — *Source:* `src/lib/ndis-claim-repo.ts` · `".select("ndis_provider_no, abn")"`
- Importing results matches each row to a claim by its claim reference. A row with a reject code, or a status that mentions reject, error, fail or decline, is rejected; a status that mentions part is a partial payment; any other row is paid. — *Source:* `src/lib/ndis-bulk-claim.ts` · `"paymentStatus = "rejected""` ; `src/lib/ndis-bulk-claim.ts` · `"else paymentStatus = "paid";"`
- Each line of the results file is split at every comma, so a value that itself contains a comma can be misread. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"const cells = line.split(",");"`
- Submitting creates the invoices and marks the claims submitted in one step on the server; if anything is refused, no claim changes. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"raise exception 'Only draft claims can be %: %'"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"update public.ndis_claims set status = 'submitted', submitted_at = now(), updated_at = now()"`

### Not available
> Exporting the file doesn't work at the moment. The file's registration number isn't taken from your verified registration: it is read from a business profile that this page can't fill in. So every row fails with RegistrationNumber required, **Export** stays greyed out and nothing can be exported. Contact ProtectorCare support. (NEW-staff-admin-finance-21)

> Exporting doesn't mark the claims as sent. They stay drafts and are offered again, with the same claim references, the next time you click **Bulk Claim CSV**. Check myplace before you upload another file so the same claims aren't sent twice. (NEW-staff-admin-finance-24)

> ProtectorCare can't send claims to the NDIA itself, through PRODA or otherwise. The **Claims** tab says "Lodge via Bulk Claim CSV in myplace — direct PRODA submission isn't available yet." The bulk claim file is for you to upload in myplace yourself, once it can be exported. (GAP-027)

### Related
- [Turn draft NDIS claims into invoices](#turn-draft-ndis-claims-into-invoices)
- [Add an item to the NDIS price guide](#add-an-item-to-the-ndis-price-guide)
- [myplace](../../_glossary.md#myplace) and [PRODA](../../_glossary.md#proda) in the glossary

### Help guide
```help-guide
id: ndis-bulk-claim
version: 1
keywords: [claim, ndis claim, bulk claim, myplace, proda, submit claims, bulk payment request, ndia csv, import outcome, claim rejected, registration, registration not declared, "can't claim", claim directly, registration number]
roles: [platform_admin, company_admin, manager]
modules: []
surface: desktop
route: /client-management?tab=ndis_claims
lead: "Exporting the bulk claim file doesn't work at the moment: every row fails with RegistrationNumber required, so Export stays greyed out. Contact ProtectorCare support. There is no direct PRODA submission either."
```

## Turn draft NDIS claims into invoices

### What it's for
Create invoices from draft NDIS claims, one per client. **Submit** also marks the claims submitted;
**Generate Invoice** leaves them as drafts.

### Who can do this
- Company admins, managers and platform admins. The server refuses anyone else.
- The **Submit** button needs a verified NDIS registration; **Generate Invoice** doesn't.

### Before you start
- Only draft claims have a tick box.
- If you'll also send these claims in a bulk claim file, export them first: once submitted, they are left out of the file.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Claims** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Claims**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=ndis_claims` · Tab: **Claims** (`?tab=ndis_claims`)

### Steps
1. Open **Client Management**: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under **Navigation**. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Claims**. `→ /client-management?tab=ndis_claims`
4. Tick the draft claims you want to invoice.
5. Click the **Submit** button that appears above the list (its label shows how many claims you ticked), or click **Generate Invoice**.

### What you see after
- "{n} claim(s) submitted → {m} new invoice(s)" — after **Submit**. The new invoice numbers are listed, the claims show submitted, and **View Invoices** opens Finance.
- "({n} already on an invoice)" at the end of that message — some claims were already billed on a shift invoice. They are marked submitted and linked to that invoice, not invoiced again.
- "{n} invoice(s) generated from {m} claim(s)" — after **Generate Invoice**. The claims stay drafts.
- The new invoices are draft invoices, due 14 days after the day they are created, with no GST.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "These claims are already invoiced: {claims}" | You clicked **Generate Invoice**, and at least one ticked claim is already on an invoice. Nothing was changed. | Untick the listed claims and try again, or click **Submit**, which links them to their invoice. |
| "Only draft claims can be {action}: {claims}" | Some ticked claims are no longer drafts, for example because someone else submitted them. Nothing was changed. | Refresh the page and tick only draft claims. |
| "Some selected claims were not found in your organisation" | The list is out of date or a claim was removed. | Refresh the page and try again. |

### Rules behind it
- Only managers, company admins and platform admins can invoice or submit NDIS claims. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"Only managers and admins can invoice or submit NDIS claims"`
- Only draft claims can be invoiced or submitted, and any refusal leaves every ticked claim as it was. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"raise exception 'Only draft claims can be %: %'"`
- The claims are grouped into one invoice per client. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"group by c.client_id"`
- **Submit** links claims that are already on an invoice instead of invoicing them again; **Generate Invoice** refuses them. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"where c.id = any(v_ids) and i.id is null"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"raise exception 'These claims are already invoiced: %', v_bad;"`
- Each new invoice is a draft with no GST, due 14 days later, numbered in your NDIS invoice series. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"values (v_tenant, v_num, r.total, 0, r.total, 'draft', current_date + 14,"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"v_num := public.next_invoice_number(v_tenant, 'NDIS');"`
- **Submit** is greyed out until your NDIS registration is verified. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"disabled={bulkSubmitMut.isPending || !canClaimNdis}"`

### Related
- [Send NDIS claims to myplace with a bulk claim CSV](#send-ndis-claims-to-myplace-with-a-bulk-claim-csv)
- [Check whether you can claim NDIS directly](#check-whether-you-can-claim-ndis-directly)

## Set your organisation's claim gates

### What it's for
Choose whether NDIS claims priced above the published cap are refused, narrow the claim window, and require
attendance for shift-linked claims. The settings apply to every new claim, however it is created.

### Who can do this
- Company admins and platform admins. Managers can open the dialog, but the database refuses their save.

### Before you start
- Know what your organisation's policy is. Under the default, a price above the cap is recorded, not refused, and only the statutory claim window applies.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Claims** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Claims**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=ndis_claims` · Tab: **Claims** (`?tab=ndis_claims`)

### Steps
1. Open **Client Management** from the sidebar. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Claims**. `→ /client-management?tab=ndis_claims`
4. Click **Claim gates**.
5. Choose the **Price cap mode**: **Off — no cap checking**, **Warn (default) — record breaches, never block**, **Enforce — refuse claims above the cap** or **Strict — also refuse when no cap is published**.
6. In **Claim window narrowing (days)**, type 0 to use the statutory window only, or a smaller number of days.
7. Tick **Require an attendance record before a shift-linked claim** if a claim from a shift must have attendance behind it.
8. Click **Save**.

### What you see after
- "Claim gates updated" — new claims are checked against the settings from now on. A claim already saved is checked against the price cap again only if its price, item or start date changes.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| A row-level security message naming `claim_gate_config` | You aren't a company admin or platform admin, so the save was refused. | Ask a company admin to change the settings. |
| A check constraint message naming `cgc_window_ck` | The number of days is more than 3,650. | Type a smaller number. |

### Rules behind it
- Only company admins and platform admins can change the claim gates. — *Source:* `supabase/migrations/20260816140000_phase5_claiming_gates.sql` · `"create policy cgc_write on public.claim_gate_config for all to authenticated"` ; `supabase/migrations/20260816140000_phase5_claiming_gates.sql` · `"and (public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin')))"`
- Until anyone saves, an organisation uses warn and no narrowing. — *Source:* `supabase/migrations/20260903100000_phaseA2_billing_claims_correctness.sql` · `"c.price_cap_mode := 'warn';"` ; `supabase/migrations/20260903100000_phaseA2_billing_claims_correctness.sql` · `"c.claim_window_days := 0;"`
- The statutory window always applies; your number can only make it shorter. The figures (730 days, or 90 days for supports delivered from 1 December 2026) are quoted from the code and still need a domain reviewer's check (owner decision D8). — *Source:* `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"v_window := least(cfg.claim_window_days, v_statutory);"` ; `src/components/client-management/ClaimGateSettings.tsx` · `"0 = statutory window only (730 days; 90 for supports delivered from 1 Dec 2026)."`
- The window can be narrowed to at most 3,650 days, and a negative number is saved as 0. — *Source:* `supabase/migrations/20260816140000_phase5_claiming_gates.sql` · `"check (claim_window_days between 0 and 3650)"` ; `src/components/client-management/ClaimGateSettings.tsx` · `"const days = Math.max(0, Number(form.claim_window_days) || 0);"`
- The price cap is checked when a claim is created and again whenever its unit price, support item or start date changes. — *Source:* `supabase/migrations/20260816140000_phase5_claiming_gates.sql` · `"before insert or update of unit_price, support_item_number, supports_delivered_from"`
- The attendance requirement applies only to new claims linked to a shift. — *Source:* `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"if tg_op = 'INSERT' and cfg.require_attendance and new.shift_id is not null then"`
- The gates are checked on the claim itself, so shift billing, subcontractor claims and claims made by hand all pass the same checks. The claim window is checked only when a claim is created. — *Source:* `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"enforced on the CLAIM ROW so "` ; `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"if tg_op = 'INSERT' then"`

### Not available
> Managers see **Claim gates** and can change the settings in it, but **Save** shows a database error, because only company admins and platform admins can save. (NEW-staff-admin-finance-210)

### Related
- [Create an NDIS claim by hand](#create-an-ndis-claim-by-hand)

## Add an NDIS service booking

### What it's for
Link an NDIS support item to a client, and to one of their active care plans, for a date range with an
allocated budget. Active bookings can be picked when you create a claim for that client.

### Who can do this
- Company admins, managers and platform admins, except logins that belong to a subcontractor business.

### Before you start
- The support item is in your **Price Guide**: **Support Item** lists only items there.
- Approving an NDIS care plan already creates a booking for each of its supports that has an item number, so check the list first.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **Bookings** |
| Manager | Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page's menu **Admin & Billing** → **Bookings**. There is no sidebar link (GAP-016) |

Page: `/client-management?tab=ndis_bookings` · Tab: **Bookings** (`?tab=ndis_bookings`)

### Steps
1. Open **Client Management**: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under **Navigation**. `→ /client-management`
2. In the selector at the top right, choose **National Disability**.
3. In the page's own menu, expand **Admin & Billing** and click **Bookings**. `→ /client-management?tab=ndis_bookings`
4. Click **New Booking**.
5. Choose the **Client**. If the client has an active care plan, choose it in **Care Plan**; this box appears only then.
6. Choose the **Support Item**.
7. Set the **Start Date** and **End Date**.
8. Type the **Allocated Hours** and the **Allocated Amount ($)**.
9. Click **Create Booking**.

### What you see after
- "Service booking created" — the booking appears in the list with the status active.
- **Used** and **Utilisation** start at zero.

### If something goes wrong
The form has no error messages of its own. **Create Booking** stays greyed out until a client, support item,
start date and end date are chosen.

### Rules behind it
- **Create Booking** needs a client, a support item and both dates. — *Source:* `src/components/client-management/NDISServiceBookings.tsx` · `"disabled={!form.client_id || !form.support_item_number || !form.start_date || !form.end_date || createMut.isPending}"`
- A booking's used hours and amount start at 0. — *Source:* `supabase/migrations/20260401050258_363b34ca-005f-43e4-a0d1-613df3207363.sql` · `"used_amount numeric DEFAULT 0,"`
- Approving an NDIS care plan creates an active booking for each support with an item number, unless that plan already has one for the item. — *Source:* `supabase/migrations/20260927120000_care_plan_intake_chain.sql` · `"insert into public.ndis_service_bookings"`
- **New Claim** offers only the chosen client's active bookings. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `".select("id, support_item_number, client_id").eq("status", "active")"`

### Not available
> **Used** and **Utilisation** never move: nothing in ProtectorCare adds claims or shifts to a booking, so they stay at zero. (NEW-staff-admin-finance-25)

### Related
- [Create an NDIS claim by hand](#create-an-ndis-claim-by-hand)

## Upload a Home Care Package price schedule

### What it's for
Have AI read your Home Care Package price schedule from a file, then approve or reject the rows it found.
This is for older HCP price lists; current aged-care prices go in the Support at Home price guide.

### Who can do this
- Company admins and platform admins. Managers can open the tab, but the server refuses their extraction,
  approval and rejection.
- Logins that belong to a subcontractor business don't see the tab.

### Before you start
- Home Care Packages were replaced by Support at Home on 1 November 2025. For current aged-care prices, choose **Aged Care** at the top right and use **Price Guide** instead.
- Have the schedule as a PDF, DOCX, CSV or TXT file. Only the first 20,000 characters of its text are read, and at most 500 rows are kept.
- A scanned PDF with no text in it can't be read.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page's menu **Admin & Billing** → **HCP Price Upload** |
| Manager | Managers can open the tab (Ctrl+K or Cmd+K → **Client Management** under **Navigation**), but can't extract or approve prices |

Page: `/client-management?tab=hcp_upload` · Tab: **HCP Price Upload** (`?tab=hcp_upload`)

### Steps
1. Open **Client Management** from the sidebar. `→ /client-management`
2. In the page's own menu, expand **Admin & Billing** and click **HCP Price Upload**. `→ /client-management?tab=hcp_upload`
3. Click **Upload schedule**.
4. Set the **Default effective-from date**. It is used for rows whose file gives no start date.
5. Choose the file.
6. Click **Extract** and wait while the AI reads the schedule.
7. In **Pending review**, tick the rows that are right, or click **Select all**.
8. Click **Approve & activate**. To reject the ticked rows instead, type at least 3 characters in the rejection notes box and click **Reject**.

### What you see after
- "Extracted {n} price rows" — the rows are listed under **Pending review**, waiting for you.
- "Approved {n} prices." — the rows leave the queue and are marked active.
- "Rejected {n} prices — feedback saved for next extraction." — the rows are dismissed, and your notes are given to the AI next time it reads a schedule for your organisation.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `admin_role_required` | Shown under Upload failed or Approve failed: only company admins and platform admins can extract or approve HCP prices. | Ask a company admin. |
| "Upload a PDF, DOCX, CSV, or TXT file." | The file is another type. | Save the schedule as one of those types and try again. |
| "Could not read text from the file." | The file has almost no readable text, for example a scanned PDF. | Use a PDF with selectable text, or a DOCX or CSV copy. |
| `no_rows_extracted` | The AI found no price rows in the file. | Try a clearer copy of the schedule. |
| "Too many attempts — wait a few minutes and try again." | Too many AI requests in a short time. | Wait a few minutes, then click **Extract** again. |
| `ai_credits_exhausted` | The AI service your organisation uses has run out of credit. | Contact ProtectorCare support, or top up your own AI connection if you use one. |

### Rules behind it
- Extraction, approval and rejection are for company admins and platform admins only. — *Source:* `supabase/functions/extract-hcp-prices/index.ts` · `"if (!role) return json(403, { error: "admin_role_required" });"` ; `supabase/migrations/20260628001700_hcp_ndis_price_review_status.sql` · `"RAISE EXCEPTION 'admin_role_required' USING ERRCODE='42501';"`
- The file is saved to your organisation's files before the AI reads it, so it is kept even when extraction fails. — *Source:* `src/components/finance/HcpPriceUploader.tsx` · `"/hcp-prices/"`
- Extracted rows are saved as pending review. — *Source:* `supabase/functions/extract-hcp-prices/index.ts` · `"review_status: "pending_review","`
- Approving changes only your organisation's pending rows to active; rejecting needs notes of at least 3 characters and dismisses them. — *Source:* `supabase/migrations/20260628001700_hcp_ndis_price_review_status.sql` · `"SET review_status = 'active', updated_at = now()"` ; `supabase/migrations/20260628001700_hcp_ndis_price_review_status.sql` · `"IF _notes IS NULL OR length(trim(_notes)) < 3 THEN"`
- Only the first 20,000 characters are sent, and at most 500 rows are kept. — *Source:* `supabase/functions/extract-hcp-prices/index.ts` · `"const MAX_TEXT_CHARS = 20_000;"` ; `supabase/functions/extract-hcp-prices/index.ts` · `"const MAX_ROWS_PER_BATCH = 500;"`
- Support at Home replaced HCP on 1 November 2025. Aged-care rates come from the Support at Home price guide first; HCP rows are only a fallback, looked up by the care plan's HCP level, and that lookup doesn't check whether a row was approved. — *Source:* `src/pages/ClientManagement.tsx` · `"Aged care runs on Support at Home (replaced HCP 1 Nov 2025)"` ; `src/lib/automations/agedcare-rate-resolver.ts` · `"// 2) Legacy HCP fallback (by care-plan level)."` ; `src/lib/automations/agedcare-rate-resolver.ts` · `".eq("hcp_level", opts.hcpLevel)"`

### Not available
> The tab opens for managers, but only company admins and platform admins can extract, approve or reject. A manager's file is still saved to your organisation's files before the refusal. (NEW-staff-admin-finance-26)

> Approving doesn't decide which HCP prices are used. The card says approved rows apply to claims, but the HCP fallback looks a price up by level without checking whether the row was approved. (NEW-staff-admin-finance-28)

### Related
- [HCP](../../_glossary.md#hcp) in the glossary
- [Add an item to the NDIS price guide](#add-an-item-to-the-ndis-price-guide)

### Help guide
```help-guide
id: hcp-price-upload
version: 1
keywords: [hcp, home care package, price schedule, hcp prices, upload schedule, extract prices, pending review, approve prices]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /client-management?tab=hcp_upload
```
