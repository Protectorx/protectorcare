# Staff admin: finance

These pages are for company admins, managers and platform admins handling the money side of care:
turning completed shifts into weekly invoices, sending and correcting invoices, recording payments,
billing runs, the NDIS price guide and NDIS claims, Support at Home claims and budgets, NDIS funding
periods, subcontractor sign-offs and remittances, and the Reporting page. ProtectorCare doesn't lodge
claims with the NDIA or Services Australia: it drafts and checks them, and you send them yourself
(GAP-027). The NDIS bulk claim file can't be exported at the moment, because every row fails on
RegistrationNumber (NEW-staff-admin-finance-21).

Help persona: staff_admin. The guides on these pages are generated into
`src/lib/help/generated/staff-admin-finance.ts` by `npm run docs:guides -- staff-admin/finance`.

## Pages

| Page | What it covers |
|---|---|
| [Invoicing and payments](invoicing-and-payments.md) | Getting completed shifts onto weekly invoices, issuing weekly invoices, sending, disputing, correcting and re-issuing an invoice, status changes, adjustments and deleting, recording a payment or partial payment, billing runs, Costing & invoicing, Shift profitability, and the Xero export and accounting sync. |
| [NDIS pricing and claims](ndis-pricing-and-claims.md) | The NDIS price guide (adding, loading from a file, removing items), whether you can claim NDIS directly, creating a claim by hand, the bulk claim CSV for myplace and importing its results, turning draft claims into invoices, claim gates, NDIS service bookings, and the Home Care Package price upload. |
| [Support at Home claims and budgets](aged-care-claims-and-budgets.md) | Support at Home price caps and contribution rates, building and exporting staged Support at Home claims, importing payment results, national classification budgets, provisioning a participant's quarter, carryover, Budget Reports, and the draft QFR and DEX returns. |
| [NDIS funding periods](ndis-funding-periods.md) | Generating a plan's funding periods, rolling over what's left at the end of a period, and the Needs attention card. |
| [Subcontractor shifts and payments](subcontractor-shifts-and-payments.md) | The coordinator sign-off on a subcontractor's shift, signing or rejecting a delivery claim, paying a remittance or releasing its holds, billing coordination time, and restricting or releasing a payee. |
| [Reporting](reporting.md) | The key figures for a period, building, saving and scheduling a report, running or deleting a saved report, and changing or stopping a schedule. |

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by page:
the first digit is the page (1 invoicing-and-payments, 2 ndis-pricing-and-claims,
3 aged-care-claims-and-budgets, 4 ndis-funding-periods, 5 subcontractor-shifts-and-payments, 6 reporting)
and the rest counts within that page, so 110 is the tenth gap on page 1. Everything here was traced in the
repository's code at commit 444becf, not run against a live database. Entries marked *Security* need a fix
in the code, not only a docs note. A page mentions one only where its reader needs to know it to act
safely, in a Not available callout, and never says how it could be misused; otherwise the page just avoids
claiming the protection is complete. Entries marked *Not cited* are recorded here only.

### Invoicing and payments

- NEW-staff-admin-finance-11: The Finance **Invoices** tab loads only the 50 most recently created
  invoices, and the **Payments** tab only the 50 most recent payments. The totals at the top, **Export**,
  **Export to Xero** and the invoice list in the header **Record Payment** form cover only those 50, and
  nothing says the list is cut short. Evidence: `src/pages/Finance.tsx` invoices query
  `.order("created_at", { ascending: false })` with `.limit(50)`; payments query
  `.order("paid_at", { ascending: false }).limit(50)`.
- NEW-staff-admin-finance-12: The header **Record Payment** form accepts any amount of $0.01 or more with
  no balance check, so an invoice can be overpaid. **Partial Pay** checks the balance in the browser, but
  nothing checks on the server. Evidence: `src/pages/Finance.tsx` `amount: z.coerce.number().min(0.01),`;
  `check_invoice_paid` in `supabase/migrations/20260308152931_a17bda05-ab3a-488a-a611-cb5f6f8e9371.sql`
  only sets the status once payments cover the total.
- NEW-staff-admin-finance-13: **For approval** on an invoice starts an approval request, but approving it
  never changes the invoice, which stays a draft. `startApproval` also swallows every error, so any failure
  shows "No invoice approval workflow configured — set one in Approvals → Workflows". Evidence:
  `src/lib/approval-engine.ts` (`catch { return null; }`); `act_on_approval` in
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` updates `approval_instances` only.
- NEW-staff-admin-finance-14: **Send** reports "Invoice sent via email & sms" even when the email or SMS
  function fails, because `supabase.functions.invoke` returns `{ error }` instead of throwing and the code
  doesn't check it. The invoice email also uses the idempotency key `invoice-<id>`, so pressing **Send**
  again, including after a weekly re-issue (same invoice id), never emails again, while the message still
  says it was sent. Evidence: `src/lib/cross-module-automation.ts` sendInvoiceToClient
  (`results.push("email");` after the invoke; `` idempotencyKey: `invoice-${invoiceId}` ``);
  `supabase/functions/send-transactional-email/index.ts` (returns early for a key already sent).
- NEW-staff-admin-finance-15: A weekly invoice's payer contact is the plan manager or, failing that, the
  support coordinator named on the care plan. A support coordinator is not a payer. When no contact of that
  name exists, one is created with the name only, so **Send** fails until someone adds an email or phone,
  and a care plan naming neither (for example a self-managed participant) gives the invoice no contact at
  all. Evidence: `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` bill_completed_shift
  (`coalesce(nullif(trim(cp.plan_manager), ''), nullif(trim(cp.support_coordinator), ''))`,
  `Auto-created from care plan billing contact (server-side billing)`).
- NEW-staff-admin-finance-16: Invoice adjustments (credit note, debit note, discount, write-off) are
  stand-alone records. They don't change the invoice total or the balance owing. Evidence:
  `src/components/finance/InvoiceAdjustmentLog.tsx` inserts into `invoice_adjustments`; no trigger on that
  table writes to `invoices` (the only trigger, `trg_person_refs_guard` in
  `supabase/migrations/20261029150000_cross_tenant_write_ties.sql`, guards `created_by`).
- NEW-staff-admin-finance-17: **Accounting sync** shows **Two-way sync active** when a provider is
  connected, but nothing syncs on a schedule: it runs only when someone clicks **Push + pull now**. A Xero
  PAID status pulled back sets the invoice to paid with no payment row on the **Payments** tab. Evidence:
  `src/components/finance/AccountingIntegrationDialog.tsx`; `supabase/functions/accounting/sync.ts` (no cron
  job in `supabase/migrations` calls it); `supabase/functions/_shared/accounting/xero.ts` `PAID: "paid"`.
- NEW-staff-admin-finance-18: Shift profitability counts every shift dated in the range, whatever its
  status (scheduled and cancelled included, up to 2,000), while Costing & invoicing counts only completed or
  approved shifts. Revenue and margin can therefore include shifts that were never worked. Evidence:
  `src/lib/shift-profit-data.ts` (the `client_shifts` query has no status filter);
  `src/pages/provider/Costing.tsx` `["completed", "approved"].includes`.
- NEW-staff-admin-finance-19: Company admins and platform admins have no link to Costing & invoicing
  (`/ops/costing`) or Shift profitability (`/finance/profitability`). Only the manager sidebar links them,
  and neither is a module, so neither is in Ctrl/Cmd+K. GAP-016's list doesn't name these two pages.
  Evidence: `src/lib/provider-workspace.ts` (PROVIDER_CARE_OPS, PROVIDER_EXTRA_LINKS);
  `src/components/AppSidebar.tsx` has no link; `src/components/CommandPalette.tsx` lists modules only.
- NEW-staff-admin-finance-110: UI wording drift: the **Collecting shifts** badge tooltip on the **Invoices**
  tab and the **Correct lines** dialog say "Shift invoices", but the tab is labelled **From Shifts**.
  Evidence: `src/pages/Finance.tsx` `Issue now under Shift invoices.`;
  `src/components/finance/WeeklyInvoiceRevisionDialogs.tsx` `bill it again from Shift invoices if needed.`

### NDIS pricing and claims

- NEW-staff-admin-finance-21: The bulk claim CSV takes RegistrationNumber and ABN from
  `compliance_business_profiles` filtered by `tenant_id`, but that table has no `tenant_id` column in the
  repository, its select policy is limited to the user's own email, and the query error is ignored. Every
  draft row therefore fails "RegistrationNumber is required" and nothing can be exported. The export never
  reads the verified number in `tenant_registrations`, and the page has nowhere to enter one. Evidence:
  `src/lib/ndis-claim-repo.ts` loadProviderProfile (`.from("compliance_business_profiles")`,
  `.eq("tenant_id", tenantId)`, error unchecked);
  `supabase/migrations/20260503121923_234cc67a-4547-4566-be37-0ead89b34144.sql` (no `tenant_id`; policy
  "Users view their own business profile"); `src/integrations/supabase/types.ts` (no `tenant_id`);
  `src/components/client-management/NDISClaimsManager.tsx` openBulk
  (`c.registration_number || provider.registrationNumber`); no migration writes
  `ndis_claims.registration_number`.
- NEW-staff-admin-finance-22: The bulk claim price check (loadCurrentPriceGuide) filters
  `.lte("effective_from", today)`, which leaves out rows with no `effective_from`. Items first added with
  **Upload CSV / XLSX** never get effective dates (the upsert leaves an existing item's dates alone), and
  **Add Item** leaves them optional with no column default, so those items show "SupportNumber … not found
  in the current NDIS price guide". The price guide has no edit action, so the only fix is to delete each item and add it again by hand. Evidence:
  `src/lib/ndis-claim-repo.ts`; `supabase/functions/fetch-ndis-price-guide/index.ts` (rows carry no
  `effective_from`); `supabase/migrations/20260401050258_363b34ca-005f-43e4-a0d1-613df3207363.sql`
  (`effective_from date`, no default); `src/components/client-management/NDISPriceGuide.tsx` (delete only).
- NEW-staff-admin-finance-23: **Sync from NDIA** never syncs. Called without a file, fetch-ndis-price-guide
  always answers `{ fallback: true }` with download instructions. The hand-written guide `add-prices`
  (`src/lib/help/guides.ts`) still calls it "the official price list". Evidence:
  `supabase/functions/fetch-ndis-price-guide/index.ts` ("The NDIA does not provide a public API…");
  `src/components/client-management/NDISPriceGuide.tsx` (fallback toast); `src/lib/help/guides.ts`
  (add-prices notes).
- NEW-staff-admin-finance-24: Exporting a bulk claim sets only `claim_reference` and
  `payment_status = 'pending'`. The claim stays a draft, so the next **Bulk Claim CSV** offers the same
  claims again under the same references, and they could be uploaded to myplace twice. Evidence:
  `src/components/client-management/NDISClaimsManager.tsx` exportBulkCsv (update without `status`) and
  openBulk (`c.status === "draft"`).
- NEW-staff-admin-finance-25: The service booking columns **Used** and **Utilisation**
  (`ndis_service_bookings.used_amount` / `used_hours`) are never written by anything, so they always show 0.
  Claims linked through `service_booking_id` don't add to them. Evidence: no writer of
  `used_amount`/`used_hours` for `ndis_service_bookings` in `supabase/migrations` or `src`;
  `src/components/client-management/NDISServiceBookings.tsx` only reads them.
- NEW-staff-admin-finance-26: The **HCP Price Upload** tab is shown to managers (the route admits manager),
  but extract-hcp-prices and approve/reject_pending_hcp_prices accept only company_admin or platform_admin.
  A manager gets "Upload failed" or "Approve failed" with `admin_role_required`, and the file is uploaded to
  storage before the role check, so it is left behind. The function's role lookup also uses
  `.maybeSingle()` over both admin roles, so a user holding both is refused too. Evidence:
  `src/components/finance/HcpPriceUploader.tsx` (storage upload before invoke);
  `supabase/functions/extract-hcp-prices/index.ts`;
  `supabase/migrations/20260628001700_hcp_ndis_price_review_status.sql`.
- NEW-staff-admin-finance-27: Price guide import failures show only "Edge Function returned a non-2xx
  status code". NDISPriceGuide throws the raw supabase-js error and doesn't use edgeFunctionMessage, so the
  reason (`csv_too_large`, missing columns, no valid rows, a database error) is never shown. Evidence:
  `src/components/client-management/NDISPriceGuide.tsx` (`if (error) throw error`);
  `src/lib/edge-function-error.ts`.
- NEW-staff-admin-finance-28: The HCP approval queue doesn't control pricing. The card says approved rows
  apply to claims, but the only reader (the agedcare-rate-resolver HCP fallback) selects `hcp_price_guide`
  by `hcp_level` with no `review_status`, `is_active` or effective-date filter, and extracted rows are
  inserted with `is_active: true` while still pending. The lookup also uses `.maybeSingle()`, so a level
  with more than one row gives no rate, and it adds `government_subsidy_rate` and `client_contribution`
  instead of using `price_per_unit`. Evidence: `src/lib/automations/agedcare-rate-resolver.ts`;
  `supabase/functions/extract-hcp-prices/index.ts` (`is_active: true`, `review_status: 'pending_review'`);
  `src/components/finance/HcpPriceUploader.tsx` (card copy).
- NEW-staff-admin-finance-29 (*Security*): fetch-ndis-price-guide doesn't check the caller's role and
  upserts with the service role, so any signed-in member of an organisation (an employee or viewer, for
  example) can call it directly and overwrite the price guide, bypassing the staff-only write policy on
  `ndis_price_guide`. Evidence: `supabase/functions/fetch-ndis-price-guide/index.ts` (checks only the user
  and `profile.tenant_id`); `supabase/migrations/20260929000100_audit_money_write_security.sql`
  (`ndis_price_guide` is in the staff tables). Not described on the page, which says only that the Price
  Guide screen and the table's write rules allow managers and admins.
- NEW-staff-admin-finance-210: The **Claim gates** dialog on the **Claims** tab opens for managers, but the
  `cgc_write` policy lets only company_admin and platform_admin save, so a manager's **Save** shows a raw
  row-level security error. Evidence: `src/components/client-management/ClaimGateSettings.tsx`;
  `supabase/migrations/20260816140000_phase5_claiming_gates.sql` (`cgc_write`).
- NEW-staff-admin-finance-211 (*Not cited*): **Import Outcome** splits each line with `line.split(",")`, so
  a quoted reject reason containing a comma shifts the columns, and a results row with no status and no
  reject code counts as paid. The page states both as rules. Evidence:
  `src/components/client-management/NDISClaimsManager.tsx` importOutcomes; `src/lib/ndis-bulk-claim.ts`
  parsePaymentOutcomes.

### Support at Home claims and budgets

- NEW-staff-admin-finance-31: Support at Home claims can't start. Aged-care service records are created as
  draft at shift completion, and nothing in the UI or the database moves them to approved or invoiced.
  **SaH Claims** builds only from approved or invoiced records, so **Build claims** stays at 0. Evidence:
  `src/lib/automations/agedcare-service-record.ts` (`status: "draft",`; `approveServiceRecord` has no
  caller); `src/components/client-management/AgedCareClaimsTab.tsx` `.in("status", ["approved", "invoiced"])`;
  no writer of those statuses in `supabase/migrations` or `supabase/functions`.
- NEW-staff-admin-finance-32: Support at Home quarter dates are a day early in Australian browsers. The
  quarter start is computed in local time and converted with `toISOString`, so it is the previous day (for
  example 2026-06-30 for the July quarter), and the quarter is provisioned from 30 June to 29 September.
  Carryover's from-date (three months earlier, computed the same way) misses the date last quarter was
  provisioned with in the April, July and October quarters, so carryover fails with "No SaH service budget
  found for the … quarter". Evidence: `src/pages/SahBudgets.tsx` currentQuarterStart() and addMonths()
  (checked with node in Australia/Sydney and Australia/Perth);
  `supabase/migrations/20261029130000_two_person_identity.sql` sah_carryover matches `effective_from`
  exactly.
- NEW-staff-admin-finance-33: Support at Home carryover is not idempotent. Each click on **Carry over last
  quarter's unspent into this one** adds the carried amount to this quarter's services allocation again;
  nothing records or checks an earlier carryover. Evidence:
  `supabase/migrations/20261029130000_two_person_identity.sql`
  `UPDATE public.funding_buckets SET allocated_amount = allocated_amount + v_carry` (no guard).
- NEW-staff-admin-finance-34: The Support at Home price guide and contribution rates show add, edit and
  retire to managers and platform admins, but row-level security lets only company_admin write. A manager's
  edit or retire shows "Price cap updated" or "Price cap retired" while nothing changes (the update matches
  no rows), and a manager's add shows the raw security error. Evidence:
  `src/components/client-management/SahPriceGuideTab.tsx` ADMIN_ROLES;
  `supabase/migrations/20260703000400_create_sah_price_guide.sql` (`sah_price_guide_manager_write`,
  `sah_contribution_manager_write`, company_admin only).
- NEW-staff-admin-finance-35: A Support at Home claim's participant contribution ignores the participant's
  means-test class: it takes the first active contribution rate for the service category and applies it to
  every participant. Evidence: `src/components/client-management/AgedCareClaimsTab.tsx` contribByCategory
  (`if (key && !m.has(key))`); the table is keyed by service category and means-test class.
- NEW-staff-admin-finance-36: Service-type matching makes official Support at Home service codes
  unusable. Shift completion writes `service_records.service_type` as `personal_care` or
  `community_access`, and claims match caps by service code, then category, equal to that string, so a cap
  entered under an official code never matches. Evidence: `src/lib/automations/agedcare-service-record.ts`
  (`"community_access" : "personal_care"`); `AgedCareClaimsTab.tsx` matchPriceItem.
- NEW-staff-admin-finance-37: **SaH Claims** has no edit or cancel action. A draft that fails validation
  (after a cap is lowered, or with 0 hours) stays a draft for good and keeps its service record's claim
  slot. Evidence: `src/components/client-management/AgedCareClaimsTab.tsx` (no cancel or update action);
  unique index `aged_care_claims_service_record_uidx`.
- NEW-staff-admin-finance-38: Provisioning a quarter that is already provisioned returns
  `already_provisioned`, but the page still shows "Quarter provisioned (from …)", and a different
  classification is silently ignored. Evidence:
  `supabase/migrations/20261029130000_two_person_identity.sql`
  `RETURN jsonb_build_object('already_provisioned', true, ...)`; `src/pages/SahBudgets.tsx` onSuccess toast.
- NEW-staff-admin-finance-39: QFR revenue counts aged-care claims in every status except cancelled, so
  drafts and claims never submitted count as revenue. DEX sessions count draft service records. Evidence:
  `src/components/client-management/QfrReportTab.tsx` `.neq("status", "cancelled")`;
  `src/components/client-management/DexReportTab.tsx` (the `service_records` query has no status filter).
- NEW-staff-admin-finance-310: QFR (GPMS) and DEX lodgement are not wired. The screens say so ("Live GPMS
  lodgement is not wired." and "Live DEX lodgement is not wired."), but the register has no entry: GAP-027
  covers PRODA and Support at Home only. Evidence: `src/components/client-management/QfrReportTab.tsx` and
  `src/components/client-management/DexReportTab.tsx` banners.
- NEW-staff-admin-finance-311 (*Not cited*): The Support at Home outcome import splits each line at every
  comma, so a quoted value containing a comma shifts the columns. The page states it as a rule and in
  Before you start. Evidence: `src/components/client-management/AgedCareClaimsTab.tsx`
  `const cells = line.split(",");`.

### NDIS funding periods

- NEW-staff-admin-finance-41: The **Needs attention** card on `/funding-periods` never lists a period. The
  page calls `funding_periods_at_risk` with `{ _on: null }`; an explicit null replaces the default
  `current_date`, so `_on between fp.period_start and fp.period_end` is never true and the function always
  returns an empty list. The card always shows 0 and "No current period is overspent or burning faster than
  time.", even when a period is overspent. The Costing & invoicing funding card has the same fault and always
  says the funding periods are on track. Fix: leave out `_on`, or pass today's date. Evidence:
  `src/pages/FundingPeriods.tsx` `dbRpc<Status[]>("funding_periods_at_risk", { _on: null })`;
  `src/pages/provider/Costing.tsx` (same call);
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  (`funding_periods_at_risk(_on date DEFAULT CURRENT_DATE)`).
- NEW-staff-admin-finance-42: A plan's funding periods can't be edited, removed or generated again in the
  app. generate_funding_periods returns `periods_already_exist` once a plan has any periods, and no screen
  writes `funding_periods` otherwise, so released amounts stay as generated even if the plan's buckets or
  dates change. The Ops Inbox action **Check the plan dates / regenerate periods** only opens
  `/funding-periods`, where regenerating is impossible. Evidence:
  `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql`
  (`'reason', 'periods_already_exist'`); `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql`;
  `src/pages/OpsInbox.tsx` `check_plan: () => "/funding-periods"`.
- NEW-staff-admin-finance-43: **Defined periods** loads at most 200 `funding_periods` rows, latest start
  first, and the list of plans without periods is worked out from those same 200 rows. In a larger
  organisation, especially with monthly cadence, older ended periods drop off the list and can't be rolled
  over from the page, and a plan whose periods all fall outside the 200 is offered under **Generate
  periods**, where generating only says "This plan already has periods." Evidence:
  `src/pages/FundingPeriods.tsx` `.order("period_start", { ascending: false }).limit(200)`.
- NEW-staff-admin-finance-44: **Detect cadence** (and the card copy about monthly cadence where the plan
  carries SIL, SDA or plan-management money) only matches funding bucket names and codes containing sil,
  sda, supported independent, specialist disability accommodation or plan manage. The buckets ProtectorCare
  creates for an NDIS plan are Core Supports, Capacity Building, Capital Supports and Coordination of
  Supports, so detection picks quarterly for those plans; it can also pick monthly when an unrelated name
  contains "sil". Evidence: `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql`
  (cadence block); `src/lib/budget-consumption.ts` CATEGORY_NAMES; `src/lib/funding-engine.ts`.

### Subcontractor shifts and payments

- NEW-staff-admin-finance-51: Restricting a payee doesn't stop subcontractor remittances to that business
  being requested or marked paid in **Billing Ops**: only plan-manager payment batch lines are blocked. The
  **Restricted payments** header can be read as covering every payment. Evidence:
  `supabase/migrations/20260928130000_admin_prtcas_design.sql` (the trigger is only on
  `pm_payment_batch_items`); `request_remittance_payment` in
  `supabase/migrations/20261002050000_tier2_dual_approval.sql` and `mark_remittance_paid` in
  `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` never call
  `payee_is_restricted`.
- NEW-staff-admin-finance-52: Coordination **Approve & bill** is several writes from the browser, not one
  atomic step. The budget debit and the draft NDIS claim fail silently (console warning only) and
  "Coordination time billed" still shows; nothing is debited when there is no Coordination bucket. If the
  entry can't be marked billed after the invoice is created, it stays a draft, and approving again makes a
  second invoice. Evidence: `src/lib/coordination-billing.ts` ("Coordination budget debit failed
  (non-fatal)", "Coordination NDIS claim draft failed (non-fatal)", "was created but the entry could not be
  marked billed").
- NEW-staff-admin-finance-53: The coordination invoice carries no participant or recipient: `invoices` has
  no client column, and approveCoordinationBilling sets neither `contact_id` nor `reference`; only
  `source_type`/`source_id` point back to the entry. Evidence: `src/lib/coordination-billing.ts` (invoices
  insert); `src/integrations/supabase/types.ts` (invoices Row).
- NEW-staff-admin-finance-54: Unpriced coordination entries (**No rate**) are stuck. The price is fixed
  once when the time is logged (the `ndis_price_cap` national price, 0 if missing), and no screen can
  re-price or remove the entry. Evidence: `src/hooks/use-coordinator-session.ts`
  createDraftCoordinationEntry; `src/pages/BillingOps.tsx` (disabled **No rate** button).
- NEW-staff-admin-finance-55: **Billing Ops** remittance rows show the subcontractor only as **Provider**
  and the first 8 characters of its provider id, never its name. The name appears only under **Awaiting
  payment** on **Subcontractor Claims**. Evidence: `src/pages/BillingOps.tsx`
  `Provider {shortId(r.provider_id)}`.
- NEW-staff-admin-finance-56: The funder-payment gate (`require_funder_payment_before_remittance`) is off
  by default, no screen turns it on, and nothing in `src` calls `record_funder_payment`, so remittances can
  be marked paid before the funder has paid. Evidence:
  `supabase/migrations/20260816140000_phase5_claiming_gates.sql`
  (`require_funder_payment_before_remittance boolean not null default false`); no `src` use of
  `record_funder_payment` or `funder_paid_at`.
- NEW-staff-admin-finance-57 (*Security*): **Release holds** makes held money payable with no MFA and no
  second approver, and a platform admin's release isn't limited to its own organisation, unlike the paying
  functions, which are own-organisation only. The page warns about the missing MFA and second approver in a
  Not available callout, and states the platform-admin scope under Rules behind it. Evidence:
  `supabase/migrations/20260929000100_audit_money_write_security.sql` release_contractor_faults
  (`(v_platform or tenant_id = v_tenant)`, no `_is_aal2` check).

### Reporting

- NEW-staff-admin-finance-61: The **Report Builder** reads at most 100 rows, in no set order, and works out
  **Group By** totals from those rows only. The scheduled email reads up to 500 rows, so its totals can
  differ from the screen, and nothing warns that the result is cut short. Evidence:
  `src/components/ReportBuilder.tsx` `.eq("tenant_id", tenantId).limit(100)` (no order);
  `supabase/functions/run-scheduled-reports/index.ts` `.limit(500)`.
- NEW-staff-admin-finance-62: **Aggregate** **Count** groups nothing unless a **Column** was picked earlier
  under **Sum** or **Average**: the column picker is hidden for Count, but the grouping needs a column.
  **Leads** and **Helpdesk Tickets** have no number column to pick. The scheduled email behaves the same.
  Evidence: `src/components/ReportBuilder.tsx`
  `if (!groupBy || aggType === "none" || !aggColumn || reportData.length === 0) return null;`;
  run-scheduled-reports aggregate() has the same `!cfg.aggColumn` check.
- NEW-staff-admin-finance-63 (*Security*, privacy): A report saved with no columns picked emails every
  column of the table on its schedule, because the function selects `*` with the service role instead of
  the builder's listed columns. For **Employees** that includes address, emergency contact, BSB, bank
  account name, super fields and the masked or encrypted bank columns, sent as HTML to any address typed
  under recipients, with no domain limit. The page warns about it. Evidence:
  `supabase/functions/run-scheduled-reports/index.ts`
  `(cfg.selectedCols && cfg.selectedCols.length ? cfg.selectedCols : ["*"])` with the service-role client;
  employees columns in `src/integrations/supabase/types.ts`.
- NEW-staff-admin-finance-64: The **Helpdesk Tickets** data source lists a `ticket_number` column
  (**Ticket #**) that `public.tickets` doesn't have: no migration creates it and it isn't in the generated
  types. A run with no columns picked, or with **Ticket #** picked, fails, and because the error is
  swallowed the screen shows "No results found. Adjust filters and try again." A saved schedule that
  includes **Ticket #** fails and is skipped every day. Evidence: `src/components/ReportBuilder.tsx`
  `{ key: "ticket_number", label: "Ticket #", type: "text" }`; no `ticket_number` in the tickets Row of
  `src/integrations/supabase/types.ts` or in `supabase/migrations`.
- NEW-staff-admin-finance-65: **PDF** export in the Report Builder never produces a printable report.
  printPdf opens the window with `noopener,noreferrer`, and then `window.open` returns null, so the
  function returns before it writes the report. Evidence: `src/lib/report-export.ts`
  `const w = window.open("", "_blank", "noopener,noreferrer");` then `if (!w) return;`.
- NEW-staff-admin-finance-66: Scheduled report delivery can't be seen in the app: last run, next run and
  email outcome are never shown (`last_run_at` and `next_run_at` aren't read by the UI). A schedule that
  can't run (a deleted saved report, a report saved before 2026-07-19 with no `table` in its
  `query_config`, or a query error) is skipped every day with no message and its `next_run_at` never
  moves. Editing a schedule doesn't reset `next_run_at`, and "Scheduled" (or "Schedule removed") shows
  even if the save or delete was refused, because the write's error isn't checked; "Couldn't schedule"
  only ever appears for the recipient check. Evidence: `supabase/functions/run-scheduled-reports/index.ts`
  (`skipped: "no_table"`); `src/pages/Reporting.tsx` scheduleMutation (insert/update error unchecked) and
  unscheduleMutation (delete error unchecked);
  `report_schedules` has no foreign key to `report_definitions`
  (`supabase/migrations/20260719280000_report_schedules.sql`).
- NEW-staff-admin-finance-67: Chart **Export** on the Reporting page shows "Exported" even when the chart is
  empty and no file downloads. Evidence: `src/pages/Reporting.tsx` downloadCSV (`if (!data.length) return;`)
  while handleExport always shows the toast.

### Notes on existing register entries

- GAP-008 says Field Visibility affects only Finance. In the code it affects nothing: `src/pages/Finance.tsx`
  takes `isFieldHidden` from useTenantSettings but never calls it, and no other file in `src` uses it. These
  pages don't mention Field Visibility.
- GAP-016's list of missing sidebar links doesn't name Costing & invoicing or Shift profitability for
  company admins and platform admins; see NEW-staff-admin-finance-19.
