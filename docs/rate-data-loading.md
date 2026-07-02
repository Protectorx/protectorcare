# Rate-data loading & Support-at-Home model

Billing now **fails loud** when a rate is missing (no more $50 placeholder), so these
tables must be populated with **real published figures** before billing that segment.
Never load placeholder rates into prod.

Templates live in `supabase/seed-templates/`. Prod project ref: `vdvjthiuabourrnhmgjr`.

---

## 1. NDIS price guide (`ndis_price_guide`) — CSV import

The NDIA has **no API**; it publishes a CSV catalogue.

1. Download the current **NDIS Support Catalogue** CSV from
   <https://www.ndis.gov.au/providers/pricing-arrangements>.
2. In the app: **Finance → NDIS Price Guide → Upload CSV**. This calls the
   `fetch-ndis-price-guide` edge function, which fuzzy-matches the NDIA column
   names automatically (Support Item Number/Name, Registration Group, Unit,
   ACT/NSW or National price, Remote, Very Remote) and upserts on
   `(tenant_id, support_item_number)`. You do **not** need to reshape the file.
3. Hand-built imports: use `seed-templates/ndis_price_guide_template.csv`
   (required cols: Support Item Number, Support Item Name).

Verify: `select count(*), max(effective_from) from ndis_price_guide;`
Billing reads the per-shift `unit_price` snapshotted from this guide at shift creation.

---

## 2. CCS rates (`childcare_ccs_rate_table`) — national, SQL insert

The table is **national** (no `tenant_id`). Prod holds only `CBC_BELOW_SCHOOL`.
`enqueue-ccs-claims` now skips (`no_rate_band`) any session type with no rows.

To enable OSHC / FDC / school-age billing — **two steps**:

1. **Load the rows** from the Services Australia CCS schedule
   (<https://www.servicesaustralia.gov.au/child-care-subsidy>) using
   `seed-templates/childcare_ccs_rate_table_template.sql` (replace all
   PLACEHOLDER `0`s; every income bracket is its own row — see the existing 637
   `CBC_BELOW_SCHOOL` rows for the shape). Service-type codes:
   `CBC_BELOW_SCHOOL`, `CBC_SCHOOL_AGE`, `OSHC`, `FDC`, `IHC`.
2. **Map session → service type** in
   `supabase/functions/enqueue-ccs-claims/index.ts` (`SESSION_TYPE_TO_SERVICE`),
   then redeploy: `supabase functions deploy enqueue-ccs-claims --project-ref vdvjthiuabourrnhmgjr`.

`enqueue-ccs-claims` already picks the row whose `effective_from` is the latest
one **on or before** the booking date, so future-dated rates never apply early.

---

## 3. Support at Home (SaH) — model + loading

SaH replaced Home Care Packages from **2025-11-01**. HCP was level-based (one
subsidy per package level); SaH is **service-based**: a national price cap per
service, grouped into categories, with means-tested participant contributions.

### Schema (migration `20260703000400_create_sah_price_guide.sql` — apply it)
- **`sah_price_guide`** — provider price caps: `service_code`, `service_name`,
  `service_category` (clinical_care | independence | everyday_living |
  assistive_technology | home_modifications), `unit`, `price_cap`,
  `effective_from/to`, `is_active`. Tenant-scoped, RLS + admin-write.
- **`sah_contribution_rates`** — participant contribution `%` per
  `(service_category, means_test_class)`.
- **`sah_price_cap(tenant, service_code, on_date)`** — resolver returning the
  in-effect cap (NULL if none → caller fails loud).

Load with `seed-templates/sah_price_guide_template.sql` (real caps +
contribution %s from the SaH schedule).

### Remaining code wiring (do after the rates + these fields exist)
`agedcare-finance.ts` / `agedcare-service-record.ts` still read the legacy
`hcp_price_guide` and fail loud when empty. To move aged-care billing onto SaH:
1. Add a **`sah_service_code`** to the aged-care shift (or derive it from the
   care plan's service), and a **`means_test_class`** to the client.
2. Replace the HCP lookup with:
   `provider_charge = sah_price_cap(tenant, shift.sah_service_code, shift_date)`;
   `participant_contribution = provider_charge * contribution_percent(category, client.means_test_class)`.
3. Keep the existing fail-loud guard (skip + toast + audit `invoice_skipped_no_rate`)
   when either lookup is null.

This last step needs the two new fields + real rates, so it's deliberately left
as a follow-up rather than a blind rewire. Until then aged-care billing correctly
refuses to invoice rather than bill a wrong amount.

---

## Verify what's loaded
```sql
select 'ndis' t, count(*) rows, max(effective_from) latest from ndis_price_guide
union all select 'ccs', count(*), max(effective_from) from childcare_ccs_rate_table
union all select 'sah_price', count(*), max(effective_from) from sah_price_guide
union all select 'sah_contrib', count(*), max(effective_from) from sah_contribution_rates;
```
