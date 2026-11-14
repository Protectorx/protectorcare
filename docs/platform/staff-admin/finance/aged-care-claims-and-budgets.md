---
title: Support at Home claims and budgets
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
routes:
  - /client-management
  - /client-management?tab=pricing
  - /client-management?tab=aged_care_claims
  - /client-management?tab=budget_reports
  - /client-management?tab=qfr
  - /client-management?tab=dex
  - /settings/sah-budgets
sources:
  - src/pages/ClientManagement.tsx
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - src/contexts/ActiveSegmentContext.tsx
  - src/components/client-management/AgedCareClaimsTab.tsx
  - src/lib/agedcare-bulk-claim.ts
  - src/components/registration/ClaimingGate.tsx
  - src/components/client-management/SahPriceGuideTab.tsx
  - src/pages/SahBudgets.tsx
  - src/components/BudgetReports.tsx
  - src/components/client-management/QfrReportTab.tsx
  - src/components/client-management/DexReportTab.tsx
  - src/lib/qfr.ts
  - src/lib/dex.ts
  - src/lib/automations/agedcare-service-record.ts
  - src/lib/form-feedback.ts
  - src/App.tsx
  - supabase/migrations/20260725180000_aged_care_claims.sql
  - supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql
  - supabase/migrations/20260703000400_create_sah_price_guide.sql
  - supabase/migrations/20260929000100_audit_money_write_security.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260728170000_funding_ledger_net_committed.sql
  - supabase/migrations/20260725190000_qfr_reports.sql
  - supabase/migrations/20260725200000_dex_reports.sql
  - docs/agedcare-sah-claiming.md
covers: [CLAIM-02, FUND-01]
gaps: [GAP-027, NEW-staff-admin-finance-31, NEW-staff-admin-finance-32, NEW-staff-admin-finance-33, NEW-staff-admin-finance-34, NEW-staff-admin-finance-35, NEW-staff-admin-finance-36, NEW-staff-admin-finance-37, NEW-staff-admin-finance-38, NEW-staff-admin-finance-39, NEW-staff-admin-finance-310]
status: current
last_verified: 444becf
---

# Support at Home claims and budgets

This page covers the aged-care money screens: the Support at Home price guide, Support at Home claims
(build, validate, export, mark submitted, import payment results), quarterly Support at Home budgets
(provision a quarter and carry over unspent funds), Budget Reports, and the draft QFR and DEX returns.
Most of these screens sit in Client Management's **Aged Care** view. [SaH](../../_glossary.md#sah) is
short for Support at Home. The Support at Home rules described here (the care-management reserve and
the carryover cap) are quoted from the code; a domain reviewer still has to confirm that they match
the program rules (owner decision D8).

> Not available: ProtectorCare doesn't send anything to Services Australia. Support at Home claims are
> staged here: you build, check and export them, then enter them in the Aged Care Provider Portal
> yourself. (GAP-027)

## Enter Support at Home price caps and contribution rates

### What it's for
Record the official Support at Home price cap for each service you deliver, and the participant
contribution percentages, so that claims can be priced and checked. Claims fail validation for any
service that has no cap.

### Who can do this
- Company admins. The database accepts new, changed or retired caps and rates only from a company admin of your organisation.
- Managers and platform admins see the same buttons, but their changes aren't saved (see Rules behind it).

### Before you start
- Have the official Support at Home figures from health.gov.au to hand. The page asks you to transcribe them exactly.
- Switch Client Management to **Aged Care**. In the NDIS view, **Price Guide** opens the NDIS price guide instead.
- Aged Care is switched on as a care segment for your organisation (a company admin does this in **Care Services**). Otherwise the selector goes back to NDIS.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then choose **Aged Care** in the selector at the top right and open **Admin & Billing** → **Price Guide** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then go on as above |

Page: `/client-management?tab=pricing` · Tab: **Price Guide** (`?tab=pricing`), in the **Aged Care** view

### Steps
1. Open Client Management and choose **Aged Care** in the selector at the top right.
2. In the menu on the left, open **Admin & Billing** and click **Price Guide**. `→ /client-management?tab=pricing`
3. On the **Service price caps** tab, click **Add service**.
4. Type the **Service code** and the **Service name**, and choose the **Category** and the **Unit**.
5. Enter the **Price cap ($)** and the **Effective from** date, plus **Effective to** if the cap has an end date, and note where the figure came from in **Source**.
6. Click **Add service**.
7. Open the **Participant contributions** tab and click **Add rate**.
8. Choose the **Service category**, type the **Means-test class**, and enter the **Contribution (%)** and the **Effective from** date.
9. Click **Add rate**.

### What you see after
- "Price cap added" — the cap appears in the table as **Active**. To correct one, click the pencil icon on its row, change the values and click **Save changes** ("Price cap updated").
- "Contribution rate added" — the rate appears on **Participant contributions** as **Active**. Editing works the same way ("Contribution rate updated").
- The bin icon on a row retires it: "Price cap retired" or "Contribution rate retired". The row stays in the table, marked **Retired**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load Support at Home price caps." | The caps couldn't be read. | Refresh the page. If it keeps happening, contact ProtectorCare support. |
| "Couldn't load participant contribution rates." | The rates couldn't be read. | Refresh the page. If it keeps happening, contact ProtectorCare support. |
| "Couldn't save price cap" | The save failed without a reason. | Try again. If it keeps happening, contact ProtectorCare support. |
| "Couldn't save contribution rate" | The save failed without a reason. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Only a company admin of your organisation can add, change or retire caps and rates. Anyone else who adds one sees the database's refusal; anyone else who edits or retires one sees the success message, but nothing changes. — *Source:* `supabase/migrations/20260703000400_create_sah_price_guide.sql` · `"AND public.has_role(auth.uid(), 'company_admin'::app_role))"` ; `src/components/client-management/SahPriceGuideTab.tsx` · `"const ADMIN_ROLES = ["company_admin", "platform_admin", "manager"] as const;"`
- A service code can have only one cap per **Effective from** date. — *Source:* `supabase/migrations/20260703000400_create_sah_price_guide.sql` · `"CONSTRAINT sah_price_guide_uniq UNIQUE (tenant_id, service_code, effective_from)"`
- A blank **Price cap ($)** is saved as $0.00, and a blank **Effective from** is saved as today. — *Source:* `src/components/client-management/SahPriceGuideTab.tsx` · `"return Number.isFinite(n) && n >= 0 ? n : 0;"` ; `src/components/client-management/SahPriceGuideTab.tsx` · `"effective_from: form.effective_from || today,"`
- Retiring a cap or rate marks it inactive and ends it today; it is never deleted. Every add, change and retirement is written to the audit log. — *Source:* `src/components/client-management/SahPriceGuideTab.tsx` · `"update({ is_active: false, effective_to: today, updated_at: new Date().toISOString() })"` ; `src/components/client-management/SahPriceGuideTab.tsx` · `"logAuditAction(tenant?.id, user?.id, "retired", "sah_price_guide", id, null, { is_active: false, effective_to: today });"`
- Claims use only caps and rates that are active and already in effect today. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `".eq("tenant_id", tenantId!).eq("is_active", true)"`
- **Price Guide** shows the Support at Home caps only in the Aged Care view. — *Source:* `src/pages/ClientManagement.tsx` · `"case "pricing": return legacySegment === "ndis" ? <NDISPriceGuide /> : <SahPriceGuideTab />;"`
- The Aged Care view stays open only while Aged Care is one of your organisation's care segments; otherwise the page goes back to the first segment you have. — *Source:* `src/contexts/ActiveSegmentContext.tsx` · `"if (!activeSegment || !availableSegments.includes(activeSegment)) {"`

### Not available
> Managers and platform admins see **Add service**, **Add rate** and the edit and retire icons, but only a company admin's changes are saved. A manager's edit or retirement shows "Price cap updated" or "Price cap retired" while nothing changes, and a manager's addition shows the database's refusal. (NEW-staff-admin-finance-34)

> Claims use the first active contribution rate for a service category for every participant, whatever their **Means-test class**. (NEW-staff-admin-finance-35)

### Related
- [Build and export Support at Home claims (staged)](#build-and-export-support-at-home-claims-staged)

## Build and export Support at Home claims (staged)

### What it's for
Turn delivered aged-care services into Support at Home claims, check them against your price caps,
and export them as a file. Nothing is sent to Services Australia: you enter the claims in the Aged Care
Provider Portal yourself.

### Who can do this
- Managers, company admins and platform admins. Only they see the action buttons, and the database accepts claim changes only from these roles.
- Your organisation must be a verified registered aged-care provider to build claims. Organisations that aren't registered have their services claimed through their umbrella provider; for care-provider subcontractors that is PRTCAS (BR-1).

### Before you start
- Your organisation's aged-care registration is declared and verified by PRTCAS. Until then **Build claims** stays greyed out and a banner says why.
- A company admin has entered the Support at Home price caps for the services you deliver (**Price Guide** in the Aged Care view). A claim with no matching cap is built but fails validation.
- The services are on service records marked approved or invoiced. Completing an aged-care shift creates its service record as a draft, and no screen in ProtectorCare approves service records.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then choose **Aged Care** in the selector at the top right and open **Admin & Billing** → **SaH Claims** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then go on as above |

Page: `/client-management?tab=aged_care_claims` · Tab: **SaH Claims** (`?tab=aged_care_claims`)

### Steps
1. Open Client Management and choose **Aged Care** in the selector at the top right.
2. In the menu on the left, open **Admin & Billing** and click **SaH Claims**. `→ /client-management?tab=aged_care_claims`
3. Click **Build claims**. The number in brackets is how many approved or invoiced service records aren't claimed yet.
4. In **Build Support at Home claims**, tick the service records to claim. The box in the header row ticks them all.
5. Click **Build** at the bottom of the dialog.
6. Click **Validate drafts** and read the **Result** column. Drafts with errors stay as drafts.
7. Click **Mark {n} validated**.
8. Click **Export CSV**. Your browser downloads the claim file.
9. Once you have entered the exported claims in the Aged Care Provider Portal, click **Mark submitted (staged)**.

### What you see after
- "{n} draft claim(s) built" — the new claims appear in the table as draft, each with a reference starting SAH-. The message adds "{n} already claimed (skipped)" or "{n} with no loaded SaH cap (will fail validation)" when that applies.
- "{n} claim(s) validated" — the drafts that passed move to validated.
- "Exported {n} claim line(s) to SaH bulk CSV (DRAFT format)" — the file `sah-bulk-claim-{date}.csv` downloads, and those claims move to exported.
- After **Mark submitted (staged)**, every exported claim moves to submitted (see Not available).
- The cards at the top show the total and the number of claims in each status: **Draft**, **Validated**, **Exported**, **Submitted** and **Paid**. The buttons above the table filter it by status.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Registration not declared for {program}." | Your organisation hasn't said whether it is a registered aged-care provider, so **Build claims** is greyed out. | A company admin declares it in **Admin → Registration**. |
| "Your {program} registration is pending Protector & Care verification." | Your registration is declared but PRTCAS hasn't verified it yet. Until it does, your services are claimed through your umbrella provider. | Wait for PRTCAS to verify it, or contact ProtectorCare support. |
| "Your organisation isn't {program}-registered — you can't claim {program} directly." | Your organisation is declared as not registered for aged care. | Complete shifts as usual: your umbrella provider claims them. |
| "Build claims ({n})" | The button shows 0 and is greyed out: no service record marked approved or invoiced is waiting to be claimed. Completing an aged-care shift saves its service record as a draft, and no screen approves it. | Contact ProtectorCare support. |
| "No current Support at Home price caps are loaded for this organisation." | No price cap is active and in effect today, so every claim will fail validation. | Ask a company admin to enter the caps (see [Enter Support at Home price caps and contribution rates](#enter-support-at-home-price-caps-and-contribution-rates)). |
| "No Support at Home price cap loaded for service {code}" | No active cap has that exact service code. | Ask a company admin to add a cap with that **Service code**, then click **Validate drafts** again. |
| "UnitPrice ${price} exceeds the SaH cap ${cap}" | The cap for that service was lowered after the claim was built. | Contact ProtectorCare support: claims can't be edited or cancelled on this screen. |
| "Quantity must be greater than 0" | The service record has no hours. | Contact ProtectorCare support: claims can't be edited or cancelled on this screen. |
| "No validated claims pass re-validation — reload the SaH price guide" | Since you validated them, the caps for those services were retired, ended or lowered. | Check the caps on **Price Guide**, then export again. |
| "Could not build claims" | Saving the claims failed without a reason. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Only an organisation that is a verified registered aged-care provider can build claims: the database refuses a new claim from any other organisation. — *Source:* `supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql` · `"status = 'registered' AND verified_at IS NOT NULL"` ; `supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql` · `"CREATE TRIGGER trg_aged_care_claims_registration BEFORE INSERT ON public.aged_care_claims"`
- Only managers, company admins and platform admins can create or change claims. — *Source:* `supabase/migrations/20260725180000_aged_care_claims.sql` · `"AND (public.has_role(auth.uid(),'manager'::app_role)"` ; `src/components/client-management/AgedCareClaimsTab.tsx` · `"const isAdmin = hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager");"`
- A delivered service can be on only one claim that isn't cancelled. A record that is already claimed is skipped when you build. — *Source:* `supabase/migrations/20260725180000_aged_care_claims.sql` · `"ON public.aged_care_claims (service_record_id) WHERE service_record_id IS NOT NULL AND status <> 'cancelled'"`
- The build list offers only service records marked approved or invoiced. Completing an aged-care shift creates its service record as a draft. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `".in("status", ["approved", "invoiced"])"` ; `src/lib/automations/agedcare-service-record.ts` · `"status: "draft","`
- A service record is matched to a price cap by its service type: first a cap whose service code is the same, then one whose category is. Shift completion records the service type as personal_care or community_access. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `"|| priceGuide.find((p: any) => String(p.service_category ?? "").trim().toLowerCase() === st)"` ; `src/lib/automations/agedcare-service-record.ts` · `"service_type: shiftRecord?.notes?.includes("community") ? "community_access" : "personal_care","`
- The unit price is the service record's rate, capped at the matched price cap, and the total is quantity × unit price. The participant contribution is the total × the contribution rate for the service category, and the subsidy is the total less the contribution. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `"const unitPrice = cap != null ? Math.min(rate, cap) : rate;"` ; `supabase/migrations/20260725180000_aged_care_claims.sql` · `"-- government-funded portion = total - contribution"`
- The contribution rate used is the first active rate found for the service category. The participant's means-test class isn't taken into account. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `"if (key && !m.has(key)) m.set(key, normalisePct(r.contribution_percent));"` ; `supabase/migrations/20260703000400_create_sah_price_guide.sql` · `"CONSTRAINT sah_contribution_uniq UNIQUE (tenant_id, service_category, means_test_class, effective_from)"`
- Validation fails closed: a claim needs a reference, a service code, valid dates, a quantity and unit price above 0, a loaded cap that the unit price doesn't exceed, and a subsidy equal to the total less the contribution. — *Source:* `src/lib/agedcare-bulk-claim.ts` · `"// FAIL-CLOSED price-cap check: the service MUST have a loaded SaH cap"` ; `src/lib/agedcare-bulk-claim.ts` · `"SubsidyClaimed should equal Total − ParticipantContribution"`
- Export checks every validated claim again against today's caps. A claim that no longer passes stays validated and is left out of the file. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `"// Fail-closed re-check: never export a row that no longer validates (e.g. price guide changed)."`
- The exported file uses a draft column layout, because Services Australia hasn't published the bulk-claim file format. — *Source:* `src/lib/agedcare-bulk-claim.ts` · `"// DRAFT column set — reconcile against the official Services Australia SaH bulk-claim spec."` ; `docs/agedcare-sah-claiming.md` · `"it is not publicly published yet"`
- More than 5,000 drafts are refused as one batch. — *Source:* `src/lib/agedcare-bulk-claim.ts` · `"export const MAX_BULK_ROWS = 5000;"`
- There is no edit or cancel on this screen: a draft that fails validation stays a draft. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `"// 2. Validate → flip the VALID drafts to 'validated'. Invalid drafts stay draft (surfaced)."`

### Not available
> Claims can't be built today. **Build claims** offers only service records marked approved or invoiced, but completing an aged-care shift saves its service record as a draft and nothing in ProtectorCare approves it, so **Build claims** stays at 0. Contact ProtectorCare support. (NEW-staff-admin-finance-31)

> A claim is matched to a price cap by the service record's service type, which shift completion records as personal_care or community_access, so a cap entered under an official Support at Home service code never matches. A draft that fails validation can't be edited or cancelled. (NEW-staff-admin-finance-36, NEW-staff-admin-finance-37)

> ProtectorCare doesn't lodge Support at Home claims. **Mark submitted (staged)** only records the change here, and its message reads "{n} claim(s) marked submitted (staged — not lodged to Services Australia)". Enter the claims in the Aged Care Provider Portal yourself. The exported file has a draft column layout because Services Australia hasn't published the bulk-claim format, so it may not upload there as it is. (GAP-027)

### Related
- [Record payment results from an outcome file](#record-payment-results-from-an-outcome-file)
- [Enter Support at Home price caps and contribution rates](#enter-support-at-home-price-caps-and-contribution-rates)
- Guide `ndis-bulk-claim` (the NDIS equivalent)

### Help guide
```help-guide
id: sah-claims
version: 1
keywords: [support at home, sah, aged care claim, sah claims, staged, build claims, validate claims, export claims, mark submitted, services australia]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /client-management?tab=aged_care_claims
lead: Claims can't be built yet, because nothing in ProtectorCare approves the service records they are built from. ProtectorCare also doesn't send Support at Home claims to Services Australia; you enter them in the Aged Care Provider Portal yourself.
```

## Record payment results from an outcome file

### What it's for
Mark Support at Home claims paid or rejected by importing a CSV file of payment results. Each row is
matched to a claim by its reference.

### Who can do this
- Managers, company admins and platform admins. Only they see **Import outcome**.

### Before you start
- Have a CSV file with a header row and one row per claim. It needs a claim reference column (ClaimReference, Reference or ClaimRef) and a status column (PaymentStatus, Status or Outcome).
- It can also have the amount paid (PaidAmount, AmountPaid, Payment or Paid), a reject code (RejectCode, ReasonCode or ErrorCode) and a reason (RejectReason, Reason or Message).
- Use the claim references shown in the **Reference** column, and don't put commas inside a value.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then choose **Aged Care** and open **Admin & Billing** → **SaH Claims** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then go on as above |

Page: `/client-management?tab=aged_care_claims` · Tab: **SaH Claims** (`?tab=aged_care_claims`)

### Steps
1. Open Client Management, choose **Aged Care**, then open **Admin & Billing** → **SaH Claims**. `→ /client-management?tab=aged_care_claims`
2. Click **Import outcome**.
3. Choose the CSV file.

### What you see after
- "Reconciled {n} outcome(s)" — each matched claim takes the result. A status of paid moves it to paid; rejected moves it to rejected, with the reject code and reason in the **Payment** column. Any other status is shown in **Payment**, and the claim keeps its status.
- The message adds "{n} reference(s) not found" when rows in the file match no claim in your organisation.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Outcome file has no data rows" | The file is empty or has only a header row. | Check the file and choose it again. |
| "No claim references found in the outcome file" | No column is recognised as the claim reference, or that column is empty. | Name the column ClaimReference, Reference or ClaimRef, and fill it in. |
| "Outcome import failed" | The file couldn't be read. | Check that it is a CSV text file and try again. |

### Rules behind it
- Each row is matched to a claim in your organisation by its reference, whatever the claim's status. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `".eq("tenant_id", tenantId).eq("claim_reference", o.claimReference).maybeSingle();"`
- Column names are matched ignoring capitals, spaces and punctuation. — *Source:* `src/lib/agedcare-bulk-claim.ts` · `"rk.toLowerCase().replace(/[^a-z0-9]/g, "") === k"`
- A row with a reject code and no status counts as rejected. Only paid and rejected change a claim's status, which is one of draft, validated, exported, submitted, paid, rejected or cancelled. — *Source:* `src/lib/agedcare-bulk-claim.ts` · `"paymentStatus: status || (code ? "rejected" : ""),"` ; `supabase/migrations/20260725180000_aged_care_claims.sql` · `"-- draft|validated|exported|submitted|paid|rejected|cancelled"`
- The file is split at every comma, so a value with a comma in it (even in quotes) lands in the wrong column. — *Source:* `src/components/client-management/AgedCareClaimsTab.tsx` · `"const cells = line.split(",");"`

### Not available
> ProtectorCare doesn't fetch payment results from Services Australia. The outcome file is one you provide, with the columns listed under Before you start. (GAP-027)

### Related
- [Build and export Support at Home claims (staged)](#build-and-export-support-at-home-claims-staged)

## Load the national Support at Home classification budgets

### What it's for
Enter the quarterly budget for each Support at Home classification (1 to 8), so that organisations can
provision their participants' quarters. These are national figures shared by every organisation.

### Who can do this
- Platform admins only. The form is shown only to them, and the database refuses anyone else.
- Company admins and managers see the loaded figures in **Classification budgets**, but no form.

### Before you start
- Have the current amounts from the Department of Health "Support at Home classifications and budgets" publication on health.gov.au.

### Where
| You are | How to get there |
|---|---|
| Platform admin | There is no menu link. Type `/settings/sah-budgets` after the ProtectorCare address. |

Page: `/settings/sah-budgets`

### Steps
1. Open the **Support at Home budgets** page. `→ /settings/sah-budgets`
2. In **Classification budgets**, choose the class in **Class (1-8)**.
3. Enter the **Effective from** date, the **Quarterly budget ($)** and the **Care mgmt %**.
4. Click **Load**.

### What you see after
- A message confirms the classification budget is loaded, and it appears in the table with its **Care mgmt %**.
- The card title counts the rows loaded, for example "Classification budgets ({n}/8 loaded)".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Platform admin only — these are national figures shared by all organisations." | Your login isn't a platform admin. | Ask ProtectorCare support to load the figures. |
| "{field} is required" | A box is empty. | Fill in **Effective from**, **Quarterly budget ($)** and **Care mgmt %**. |

### Rules behind it
- Only platform admins can load classification budgets. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"not authorised: Support at Home classification budgets are national reference data (platform admin only)"` ; `src/pages/SahBudgets.tsx` · `"const isAdmin = roles.includes("platform_admin");"`
- The class must be 1 to 8 and the quarterly budget above 0. Loading the same class and **Effective from** date again replaces the amount and percentage. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"if _classification not between 1 and 8 then raise exception 'classification must be 1..8'; end if;"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"on conflict (classification, effective_from)"`
- A blank care-management percentage is stored as 10. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"coalesce(_care_management_pct, 10)"`

### Related
- [Provision a Support at Home quarter budget](#provision-a-support-at-home-quarter-budget)

## Provision a Support at Home quarter budget

### What it's for
Create this quarter's Support at Home budget for one participant, from their classification. It splits
the quarterly budget into a care-management reserve and a services budget.

### Who can do this
- Managers, company admins and platform admins. The page admits only these roles, and the database checks that you are staff of the participant's organisation.

### Before you start
- The participant is a client in the aged-care segment. Only those clients are listed.
- The national budget for the participant's classification is loaded. Check **Classification budgets** at the top of the page.
- Know the participant's classification (1 to 8). The page doesn't fill it in from their record.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or platform admin | There is no menu link. Use the help guide's Take me there link, or type `/settings/sah-budgets` after the ProtectorCare address. In the Aged Care view, Budget Reports also shows **Provision a Support at Home quarter budget** while no allocation is on file. |

Page: `/settings/sah-budgets`

### Steps
1. Open the **Support at Home budgets** page. `→ /settings/sah-budgets`
2. Under **Participant quarter budget**, choose the participant in **Aged-care participant**.
3. Choose the participant's **Classification**.
4. Click **Provision this quarter**.

### What you see after
- "Quarter provisioned (from {date})" — two buckets appear in the table, one for services and one for care management, with **Allocated**, **Spent**, **Committed**, **Available** and **Quarter**.
- The date in brackets on the button and in the message is the date the page uses as the quarter's start.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No Support at Home budget is loaded for classification {n} effective by {date}." | No national budget for that classification is in effect for this quarter, so **Provision this quarter** is greyed out. | Check the classification. If it is right, ask ProtectorCare support to load the national figure. |
| "No classification budgets loaded — provisioning is blocked until they are loaded." | No national budgets are loaded at all. | Contact ProtectorCare support. |
| "Couldn't load classification budgets: {error}" | The national budgets couldn't be read, so provisioning is blocked. | Refresh the page. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- The care-management reserve is the quarterly budget × the classification's care-management percentage (10% when none is stored), and the services budget is the rest. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"SELECT quarterly_budget, COALESCE(care_management_pct, 10) INTO v_qbudget, v_cmpct"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_care := round(v_qbudget * v_cmpct / 100.0, 2);"`
- The national budget used is the newest one for that classification that took effect on or before the quarter's start. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"WHERE classification = _classification AND effective_from <= _quarter_start"`
- The quarter runs for three months from its start date. Provisioning retires the participant's previous Support at Home buckets, so only the new quarter's buckets are active. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_qend := (_quarter_start + INTERVAL '3 months' - INTERVAL '1 day')::date;"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"-- Retire the prior quarter's SaH buckets so the active buckets are this quarter's."`
- If the quarter is already provisioned, nothing is created or changed, even if you chose a different classification. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"RETURN jsonb_build_object('already_provisioned', true, 'quarter_start', _quarter_start);"`
- The buckets are linked to the participant's active aged-care care plan, if there is one, and each provisioning is written to the audit log. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"WHERE client_id = _client_id AND segment = 'aged_care' AND status = 'active'"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"VALUES (v_tenant, v_uid, 'sah_quarter_provisioned', 'clients', _client_id,"`
- The quarter's start date is worked out in your browser and then converted to UTC. In Australian time zones that makes it the last day of the previous quarter (for example 30 June for the July quarter). — *Source:* `src/pages/SahBudgets.tsx` · `"return new Date(now.getFullYear(), qStartMonth, 1).toISOString().slice(0, 10);"`
- Only managers, company admins and platform admins of the participant's organisation can provision. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF v_tenant IS NULL OR v_tenant IS DISTINCT FROM public.get_user_tenant_id(v_uid) THEN RAISE EXCEPTION 'client not in your organisation'; END IF;"` ; `src/App.tsx` · `"<Route path="/settings/sah-budgets" element={<ModuleRoute roles={["company_admin", "platform_admin", "manager"]}><SahBudgets /></ModuleRoute>} />"`

### Not available
> The page works out the quarter's start in your browser, so in Australian time zones it is the day before the quarter starts (for example 30 June for the July quarter), and the budget ends the day before the quarter ends. (NEW-staff-admin-finance-32)

> If the participant already has this quarter provisioned, nothing changes, even if you chose a different classification, but the message still says "Quarter provisioned". (NEW-staff-admin-finance-38)

### Related
- [Carry over last quarter's unspent funds](#carry-over-last-quarters-unspent-funds)
- [Load the national Support at Home classification budgets](#load-the-national-support-at-home-classification-budgets)
- [Check budget use in Budget Reports](#check-budget-use-in-budget-reports)

### Help guide
```help-guide
id: sah-quarter-budget
version: 1
keywords: [sah budget, quarter budget, provision quarter, support at home budget, classification, care management]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /settings/sah-budgets
```

## Carry over last quarter's unspent funds

### What it's for
Move a participant's unspent Support at Home services funds from last quarter into this quarter, up
to the carryover cap. Anything over the cap is forfeited.

### Who can do this
- Managers, company admins and platform admins of the participant's organisation.

### Before you start
- Provision this quarter for the participant first.
- Run it once per quarter for each participant. Each click adds the carryover again.
- Last quarter must have been provisioned with the start date that this page works out for it, three months before this quarter's start date.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or platform admin | There is no menu link. Use the help guide's Take me there link, or type `/settings/sah-budgets` after the ProtectorCare address. |

Page: `/settings/sah-budgets`

### Steps
1. Open the **Support at Home budgets** page. `→ /settings/sah-budgets`
2. Under **Participant quarter budget**, choose the participant in **Aged-care participant**.
3. Click **Carry over last quarter's unspent into this one**.

### What you see after
- "Carried over {amount}" — the amount is added to **Allocated** for this quarter's services bucket.
- When some of the unspent amount is over the cap, the message ends "({amount} forfeited over the cap)".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Provision the {date} quarter (provision_sah_quarter_budget) before running carryover" | This quarter isn't provisioned for the participant yet. | Click **Provision this quarter** first, then carry over. |
| "No SaH service budget found for the {date} quarter" | No services budget for this participant starts on that date. Either last quarter wasn't provisioned, or it was provisioned with a different start date. | Check the **Quarter** column. If last quarter was provisioned, contact ProtectorCare support. |

### Rules behind it
- The unspent amount is last quarter's services allocation less what was spent and committed, never below 0. The care-management bucket isn't carried over. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_unspent := GREATEST(0, v_alloc - COALESCE(v_spent,0) - COALESCE(v_committed,0));"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _from_quarter_start;"`
- The cap is $1,000 or 10% of last quarter's budget (services plus care management), whichever is larger. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_cap := GREATEST(1000, round(v_qbudget * 0.10, 2));"`
- The carried amount is added to this quarter's services allocation. Nothing records that a carryover has already run, so a second click adds it again. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"UPDATE public.funding_buckets SET allocated_amount = allocated_amount + v_carry, updated_at = now()"`
- Last quarter's start date is worked out as three months before this quarter's start date, in your browser, then converted to UTC. In Australian time zones this can be a different day from the one last quarter was provisioned with. — *Source:* `src/pages/SahBudgets.tsx` · `"const from = addMonths(qStart, -3);"` ; `src/pages/SahBudgets.tsx` · `"return d.toISOString().slice(0, 10);"`
- Each carryover is written to the audit log with the unspent amount, the cap, the amount carried and the amount forfeited. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'unspent', v_unspent, 'cap', v_cap, 'carried_over', v_carry, 'forfeited', GREATEST(0, v_unspent - v_carry)));"`

### Not available
> Carryover fails in three quarters out of four. In Australian time zones, the date the page works out for last quarter's start differs from the one last quarter was provisioned with in the April, July and October quarters, so you see "No SaH service budget found for the {date} quarter". (NEW-staff-admin-finance-32)

> Nothing records that a carryover has run, so each click adds the carried amount to this quarter again. (NEW-staff-admin-finance-33)

### Related
- [Provision a Support at Home quarter budget](#provision-a-support-at-home-quarter-budget)

### Help guide
```help-guide
id: sah-carryover
version: 1
keywords: [carryover, carry over, unspent, sah carryover, carryover cap, forfeited, support at home budget, quarter budget]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /settings/sah-budgets
lead: In Australian time zones carryover fails in the April, July and October quarters. Each click adds the amount again, so click it once and check Allocated afterwards.
```

## Check budget use in Budget Reports

### What it's for
See how much of each funding budget is allocated, committed, spent and still available, for all
clients or one, with a burn-down and the budgets drifting furthest from plan.

### Who can do this
- Managers, company admins and platform admins. The tab is hidden from subcontractor members.

### Before you start
- The client has funding buckets: from an uploaded care plan or, for Support at Home, a provisioned quarter.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** → **Admin & Billing** → **Budget Reports** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then open **Admin & Billing** → **Budget Reports** |

Page: `/client-management?tab=budget_reports` · Tab: **Budget Reports** (`?tab=budget_reports`), in the NDIS and Aged Care views

### Steps
1. Open Client Management, then open **Admin & Billing** and click **Budget Reports**. `→ /client-management?tab=budget_reports`
2. In **Client**, keep **All clients** or choose one client.
3. Read the tiles, the charts and **Top variances**.
4. To list every bucket in **Top variances**, click **Show all {n} buckets**.

### What you see after
- Tiles for **Allocated**, **Spent**, **Committed** (held at roster, released on invoice), **Available** (marked over-committed when below 0) and **Runway**.
- **Allocated vs committed vs spent** by support category, and a **Burn-down** of the remaining balance with a pace badge: **Over pace**, **Under pace**, **On pace** or **Plan not started**.
- **Top variances** lists each bucket's **Expected to date** and **Variance**, with a status of **Overspent**, **Over pace**, **Under pace**, **On pace** or **No plan dates**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No funding plans yet" | No funding buckets exist for your clients (or "No funding plan for {client}" for the client you chose). | Upload a care plan, or for Support at Home click **Provision a Support at Home quarter budget**. |
| "No allocation on file" | Funding buckets exist but none has an allocated amount. | Re-upload the plan or set the allocation on the Care Plans tab (**Open Care Plans**). |
| "No budget movement yet" | Nothing has been rostered or invoiced against these budgets, so there is no burn-down. | Roster a shift against the budget (**Roster a shift**). |
| "Could not load funding buckets: {error}" | The budgets couldn't be read. | Refresh the page. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Spent is the total of the budget ledger's debits, and committed is its commits less what has been spent (never below 0). The database recalculates both whenever the ledger changes. — *Source:* `supabase/migrations/20260728170000_funding_ledger_net_committed.sql` · `"committed_amount = GREATEST(0, _committed - _spent),  -- a debit releases its earlier commit"`
- Only active buckets are counted. For Support at Home that means the current quarter's buckets, because provisioning a quarter retires the previous one's. — *Source:* `src/components/BudgetReports.tsx` · `".eq("tenant_id", tenant!.id).eq("is_active", true);"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"UPDATE public.funding_buckets SET is_active = false, updated_at = now()"`
- The burn-down period is the care plan's dates, else the buckets' effective dates, else the last 90 days. — *Source:* `src/components/BudgetReports.tsx` · `"resolvePeriod(buckets, plans, { start: addDays(today, -90), end: today })"`
- The report changes nothing; it only reads. — *Source:* `src/components/BudgetReports.tsx` · `"Nothing here writes money."`
- Subcontractor members can't open the tab. — *Source:* `src/pages/ClientManagement.tsx` · `""ndis_claims", "ndis_bookings", "budget_reports", "pm_sc_providers", "participant_services","`

### Related
- [Provision a Support at Home quarter budget](#provision-a-support-at-home-quarter-budget)

## Prepare a Quarterly Financial Report (QFR) draft

### What it's for
Total a quarter's aged-care claims revenue, expenses, care hours and payroll cost, save a snapshot and
download a draft CSV. It doesn't send anything to GPMS.

### Who can do this
- Managers, company admins and platform admins. Only they see the buttons, and the database accepts snapshots only from these roles.

### Before you start
- Switch Client Management to **Aged Care**. The **QFR (GPMS)** tab is shown only in the Aged Care view.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then choose **Aged Care** and open **Admin & Billing** → **QFR (GPMS)** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then go on as above |

Page: `/client-management?tab=qfr` · Tab: **QFR (GPMS)** (`?tab=qfr`)

### Steps
1. Open Client Management, choose **Aged Care**, then open **Admin & Billing** → **QFR (GPMS)**. `→ /client-management?tab=qfr`
2. In the selector at the top right, choose the quarter. It starts on the last completed quarter.
3. Check **Revenue (aged-care claims)**, **Expenses**, **Net result** and the care hours.
4. Click **Generate snapshot** (**Regenerate snapshot** if this quarter already has one).
5. Click **Export draft CSV**.
6. Once the return has been submitted outside ProtectorCare, click **Mark submitted (staged)** to record it.

### What you see after
- "QFR snapshot generated" — the quarter's status badge appears next to the heading.
- **Export draft CSV** downloads `QFR-{quarter}.csv`, and a generated snapshot is marked exported.
- "Marked submitted (staged)" — the snapshot is recorded as submitted. The banner says "Live GPMS lodgement is not wired."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No aged-care claims in this period — revenue shows 0." | No Support at Home claims have a service date in that quarter. | Check the quarter, or build the claims first. |
| "No payroll runs in this period — labour cost shows 0." | No payroll run falls inside the quarter. | Check the quarter. |
| "Couldn't generate" | The snapshot couldn't be saved. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Revenue is the total of the quarter's aged-care claims in every status except cancelled, drafts included. — *Source:* `src/components/client-management/QfrReportTab.tsx` · `"dbUntyped.from("aged_care_claims").select("total").eq("tenant_id", tenantId!).neq("status", "cancelled")"`
- Labour cost is the gross pay of payroll runs whose period lies inside the quarter. Labour cost isn't split between RN, EN and PCW. — *Source:* `src/components/client-management/QfrReportTab.tsx` · `"dbUntyped.from("payroll_runs").select("total_gross")"` ; `src/components/client-management/QfrReportTab.tsx` · `"Per-category labour COST (RN/EN/PCW split) isn't attributed yet"`
- Quarters are calendar quarters, and the last six are offered. — *Source:* `src/lib/qfr.ts` · `"NB: quarters here are CALENDAR quarters (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec)."`
- Each quarter has one snapshot; regenerating replaces it. Only managers, company admins and platform admins can save one. — *Source:* `supabase/migrations/20260725190000_qfr_reports.sql` · `"UNIQUE (tenant_id, quarter_label)"` ; `supabase/migrations/20260725190000_qfr_reports.sql` · `"AND (public.has_role(auth.uid(),'manager'::app_role)"`
- Exporting before you generate a snapshot downloads the figures without recording anything. — *Source:* `src/components/client-management/QfrReportTab.tsx` · `"if (existing && existing.status === "generated") {"`

### Not available
> Revenue counts every aged-care claim that isn't cancelled, so drafts and claims never submitted count as revenue. (NEW-staff-admin-finance-39)

> Nothing is sent to GPMS. The banner says "Live GPMS lodgement is not wired." Submit the return outside ProtectorCare. (NEW-staff-admin-finance-310)

### Related
- [Prepare a DEX data extract draft](#prepare-a-dex-data-extract-draft)

## Prepare a DEX data extract draft

### What it's for
Count a period's aged-care clients, cases and sessions for the DSS Data Exchange, save a snapshot and
download a draft CSV. It doesn't send anything to the Data Exchange.

### Who can do this
- Managers, company admins and platform admins. Only they see the buttons, and the database accepts snapshots only from these roles.

### Before you start
- Switch Client Management to **Aged Care**. The **DEX Reporting** tab is shown only in the Aged Care view.
- The period has sessions. They come from aged-care service records, which are created when an aged-care shift is completed.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then choose **Aged Care** and open **Admin & Billing** → **DEX Reporting** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then go on as above |

Page: `/client-management?tab=dex` · Tab: **DEX Reporting** (`?tab=dex`)

### Steps
1. Open Client Management, choose **Aged Care**, then open **Admin & Billing** → **DEX Reporting**. `→ /client-management?tab=dex`
2. In the selector at the top right, choose the quarter. It starts on the last completed quarter.
3. Check **Clients**, **Cases**, **Sessions**, **Total hours** and **Sessions by service type**.
4. Click **Generate snapshot** (**Regenerate snapshot** if this period already has one).
5. Click **Export draft CSV**.
6. Once the period has been reported outside ProtectorCare, click **Mark submitted (staged)** to record it.

### What you see after
- "DEX snapshot generated" — the period's status badge appears next to the heading.
- **Export draft CSV** downloads `DEX-{quarter}.csv`, and a generated snapshot is marked exported.
- "Marked submitted (staged)" — the snapshot is recorded as submitted. The banner says "Live DEX lodgement is not wired."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing to snapshot for {period}." | The period has no sessions, so **Generate snapshot** and **Export draft CSV** are greyed out. | Choose another quarter, or check the period's shifts. |
| "{n} service record(s) skipped — missing client or service date (DEX requires both)." | Some service records have no client or no date. | Contact ProtectorCare support about those records. |
| "{n} client(s) have no date of birth on file — DEX requires DOB or a birth-date-estimate flag." | Some clients in the extract have no date of birth. | Add each client's date of birth on their client record. |
| "Couldn't generate" | The snapshot couldn't be saved. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Sessions are every service record in the period, whatever its status. Records without a client or a date are left out and counted. — *Source:* `src/components/client-management/DexReportTab.tsx` · `"dbUntyped.from("service_records").select("id, client_id, service_date, service_type, hours")"` ; `src/lib/dex.ts` · `"service record(s) skipped — missing client or service date (DEX requires both)."`
- Each client counts as one case, and gender, Indigenous status, country of birth and main language aren't captured yet. — *Source:* `src/lib/dex.ts` · `"Cases are modelled one-per-client"` ; `src/lib/dex.ts` · `"Gender, Indigenous status, country of birth and main language aren't captured on the client record yet"`
- A period with no sessions can't be snapshotted or exported. — *Source:* `src/components/client-management/DexReportTab.tsx` · `"disabled={generate.isPending || isEmptyPeriod}"`
- Each period has one snapshot; regenerating replaces it. Only managers, company admins and platform admins can save one. — *Source:* `supabase/migrations/20260725200000_dex_reports.sql` · `"UNIQUE (tenant_id, period_label)"` ; `supabase/migrations/20260725200000_dex_reports.sql` · `"AND (public.has_role(auth.uid(),'manager'::app_role)"`

### Not available
> Sessions count every service record in the period, drafts included. (NEW-staff-admin-finance-39)

> Nothing is sent to the Data Exchange. The banner says "Live DEX lodgement is not wired." Report the period outside ProtectorCare. (NEW-staff-admin-finance-310)

### Related
- [Prepare a Quarterly Financial Report (QFR) draft](#prepare-a-quarterly-financial-report-qfr-draft)
