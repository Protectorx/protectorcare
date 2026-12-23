# Support at Home (SaH) claiming — Services Australia lodgement readiness

**Status: staged, not lodged.** Last verified against Services Australia / health.gov.au on **29 Jul 2026**.

This note records what the *official* Services Australia claiming process for Support at Home is, so the
in-app claim engine (`src/lib/agedcare-bulk-claim.ts`, `AgedCareClaimsTab.tsx`) can be finished the moment
the remaining external pieces land. It is deliberately honest about what is **confirmed** vs what Services
Australia has **not yet published**.

---

## The confirmed claiming model

Support at Home replaced Home Care Packages on **1 Nov 2025**. Claiming is **not** through the NDIA — it goes
to **Services Australia**, which holds each participant's funding account, validates the claim, and pays the
subsidy.

**Channel: the Aged Care Provider Portal (ACPP).**

1. The provider delivers a service against the participant's quarterly classification budget.
2. In the ACPP the provider raises an **invoice** for delivered services — entered **manually** or by
   **CSV upload**.
3. The portal runs validation. When every line shows **"No"** in the *"Requires information"* column, the
   invoice can be submitted.
4. On submit, the invoice shows **"Held"** — awaiting a **Services Australia delegate** to approve it.
5. Once approved it moves to **"Submitted invoices"** and is ready to **claim** → payment follows.

Reconciliation (paid / rejected + reason) comes back through the portal / payment outcome, which is what
`parseSahPaymentOutcomes()` consumes.

### Field set (confirmed by the SaH claims & payments business rules)

The data our engine already carries per claim line matches the business rules:

| Field | Source in our data | Rule |
|---|---|---|
| Service code | `sah_price_guide.service_code` (from the eKit reference data) | must be a valid SaH item |
| Service dates | `service_records.service_date` | delivery period |
| Quantity / unit | `service_records.hours` + item unit | > 0 |
| Unit price | capped at `sah_price_guide.price_cap` | **≤ the loaded SaH cap** (fail-closed) |
| Participant contribution | `sah_contribution_rates`, at the service date | means-tested; clinical supports (incl. personal care from 1 Oct 2026) = nil |
| Subsidy claimed | derived | **= total − participant contribution** |

Our `validateSahClaimRow()` enforces the price-cap (fail-closed: no loaded cap → invalid) and the
`subsidy = total − contribution` identity today.

---

## Contributions follow the service date (C02, verified 23 Dec 2026)

A line's participant contribution is worked out **on the server, at the date the service was delivered**, never at
the date the claim is built (`_sah_line_quote`, used by `sah_quote_service_records`, `sah_recheck_claims` and
`sah_reprice_draft_claims`; migration `20261223140100_sah_contribution_category_by_service_date.sql`):

- the tenant's price row and cap in force that day (service code first, then category);
- the contribution category that day: a price row's official **service type** (`sah_price_guide.service_type`,
  one of the 14 in `sah_service_types`) decides it through `sah_service_type_categories`; without a type, the row's
  own category is used;
- the participant's own means-test class and the tenant's rate for it that day (percent); **Clinical supports are
  always nil**, whatever rates are loaded;
- a price with no service type, stored in a category a service type moves into or out of on the service date, is
  not priced (`service_type_needed`): from 1 Oct 2026 an untyped Independence price may be personal care, and before
  then an untyped Clinical price may be. Set the service type on every price (the price guide screen lists the
  untyped ones, and the ones the update typed as personal care from their name, for an administrator to confirm);
- a line that cannot be priced (no cap, no unit price, unknown category, service type needed, no means-test class, no
  rate, dates across a change, above the cap, total not quantity x unit price) has **no** contribution (NULL) or fails
  validation; it is never claimed with a contribution of 0;
- export happens on the server (`sah_export_validated_claims`): each validated claim is locked and checked again at its
  service date, passing ones are marked exported and the claim file is built from the figures the server returns;
  a failing one goes back to draft with its reason.

**Personal care is a Clinical support from 1 October 2026.** Personal care delivered from 1 Oct 2026 carries no
participant contribution; personal care delivered before then keeps the Independence contribution even when it is
claimed later. Sources:
- *Personal care contribution change*, https://www.health.gov.au/support-at-home/personal-care-contributions
  (page last updated 21 Aug 2026);
- *Support at Home service list*, publication date 24 Sep 2026,
  https://www.health.gov.au/resources/publications/support-at-home-service-list (personal care: assistance with
  self-care and activities of daily living; assistance with the self-administration of medication; continence
  management (non-clinical)).

The claims screen flags claims **already exported, submitted or paid** whose contribution differs from the rules on
their service date. They are not changed by the app: correct them with Services Australia (invoice adjustment) and
refund any participant who paid too much.

---

## What is NOT yet published (the external blockers)

1. **The exact bulk-claim CSV column layout.** Services Australia has stated the **format of the CSV will be
   provided at a later date** — it is not publicly published yet. Our `SAH_CLAIM_COLUMNS` /
   `generateSahClaimCsv()` are therefore a clearly-labelled **DRAFT**. We do **not** invent an official
   layout. When the spec is released, map the draft columns to it — the data and validation are already in
   place, so only the column mapping changes.
2. **ACPP access / provider registration.** Live lodgement needs the provider onboarded to the Aged Care
   Provider Portal with the right credentials (analogous to NDIS PRODA registration).
3. **The SaH reference data.** The **"Transition to Support at Home eKit"** publishes the machine-readable
   reference/validation data — the lists of Support at Home services, items, wraparounds and health
   professional types (service codes), plus claim validation data. Load these into `sah_price_guide`
   (service codes + caps) so validation matches the portal's.

Until (1) and (2) land, the app builds → validates → exports a DRAFT CSV → **marks submitted (staged only)** →
reconciles an outcome file. Nothing is transmitted to Services Australia.

---

## To finish live lodgement (checklist)

- [ ] Obtain the official Services Australia SaH bulk-claim **CSV spec**; map `SAH_CLAIM_COLUMNS` +
      `generateSahClaimCsv()` to it (update the header note in `agedcare-bulk-claim.ts`).
- [ ] Load the **eKit reference data** (service/item codes + caps) into `sah_price_guide`.
- [ ] Complete **ACPP provider registration** + store credentials as secrets (never in the repo).
- [ ] Confirm whether lodgement is portal-upload (manual CSV) or an API; wire the submit path accordingly.
- [ ] Flip the staging banner in `AgedCareClaimsTab.tsx` off once a real submit path exists.

---

## Sources (verified 29 Jul 2026)

- Services Australia — *Claim for Support at Home services*:
  https://www.servicesaustralia.gov.au/claim-for-support-home-services
- Services Australia — *Support at Home invoicing and Home Care Account adjustments*:
  https://www.servicesaustralia.gov.au/support-home-invoicing-and-home-care-account-adjustments
- Dept of Health — *Support at Home User Guide: submitting claims to the Aged Care Provider Portal* (Apr 2025):
  https://www.health.gov.au/sites/default/files/2025-04/support-at-home-user-guide-submitting-claims-to-the-aged-care-provider-portal.pdf
- Dept of Health — *Support at Home program: claims and payments business rules guidance* (Aug 2025):
  https://www.health.gov.au/sites/default/files/2025-08/support-at-home-program-claims-and-payments-business-rules-guidance_0.pdf
- Services Australia — *Transition to Support at Home eKit* (reference/validation data).

> Note: the "will be provided at a later date" wording for the CSV format is the reason the file layout here
> stays a DRAFT. Re-check these sources before any go-live; the SaH program is still rolling out and details
> change.
