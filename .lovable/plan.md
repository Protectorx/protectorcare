# Personalized Compliance Document Downloads

Adds a pre-checkout flow that captures email + an optional "pre-filled" choice. If pre-filled is selected, we collect business details and an optional logo, then auto-fill them into PDFs at download time. Otherwise users get blank template PDFs (current behaviour). Invoices and download links are emailed to the provided address.

## Flow

```text
[Email entry] → [Choose: Template only | Pre-filled with my details]
                          │
                          ├── Template → Paddle checkout → Email: invoice + download links → Blank PDFs
                          │
                          └── Pre-filled → Business details form (+ optional logo upload)
                                          → Paddle checkout
                                          → Email: invoice + download links
                                          → PDFs auto-filled with business name, ABN, address,
                                             phone, website, contact person, and logo on cover/footer
```

## Database

New table `compliance_business_profiles` (keyed by email, one row per customer):

- `email` (pk-ish, unique), `prefill_enabled` (bool)
- `business_name`, `trading_name`, `abn`, `acn`, `ndis_provider_no`
- `address_line1`, `address_line2`, `suburb`, `state`, `postcode`
- `phone`, `email_contact`, `website`, `contact_person`, `contact_role`
- `logo_path` (Storage path in new private bucket `compliance-logos`)
- `created_at`, `updated_at`

Storage bucket `compliance-logos` (private). RLS: only service role reads/writes; clients upload via signed-upload URL issued by an edge function after email verification.

Add `invoice_email` column to existing purchase records so the Paddle webhook knows where to send invoice + download link emails (falls back to checkout email).

## Frontend changes

- `src/components/BusinessDetailsForm.tsx` — zod-validated form (business name, ABN, address, phone, website, contact). Logo dropzone (PNG/JPG/SVG ≤ 2MB).
- `src/components/PrefillToggle.tsx` — checkbox: "Pre-fill these documents with my business details and logo" + helper text explaining the difference.
- `src/hooks/useBusinessProfile.ts` — load/save profile by email via new edge function.
- `src/pages/ComplianceDocs.tsx` — new pre-checkout dialog:
  1. Email (required, validated)
  2. Prefill checkbox
  3. If checked: business details form + logo upload (saved before opening Paddle)
  4. Open Paddle with `customData.prefill = true/false`
- `src/pages/ComplianceDocsSuccess.tsx` — if `prefill=true` and profile incomplete, prompt to complete it before enabling downloads.

## Edge functions

- `compliance-business-profile` (new) — `GET`/`POST` profile by email; issues signed upload URL for logo. Validates with zod. Service-role writes.
- `compliance-doc-download` (rewrite) — fetches stored PDF, and:
  - If purchase row has `prefill = true` and profile exists: use `pdf-lib` to (a) fill AcroForm fields, (b) replace `{{TOKENS}}` on text layer where present, (c) stamp a branded cover page (logo + business block), (d) add a footer overlay (business name + ABN + page numbers) on every page.
  - Otherwise: return signed URL to original blank template (current behaviour).
  - Returns 409 if `prefill=true` but profile missing → UI prompts completion.
- `payments-webhook` (extend) — on successful purchase, enqueue an email via existing `send-transactional-email` containing the Paddle invoice link and per-document download links. Stores `invoice_email` and `prefill` flag on the purchase row.

## Email delivery

Uses existing Lovable Email infrastructure (queue + `send-transactional-email`). Two new templates in `supabase/functions/_shared/transactional-email-templates/`:

- `compliance-purchase-receipt.tsx` — invoice link + list of download links + note on prefill status
- `compliance-prefill-reminder.tsx` — sent if checkout completed with prefill but profile not finished

Registered in `registry.ts`.

## Token / form-field convention used in PDFs

PDFs are filled by either method, in this order of preference:

1. AcroForm field names: `business_name`, `abn`, `acn`, `ndis_provider_no`, `address`, `phone`, `email`, `website`, `contact_person`, `contact_role`, `logo`
2. Text tokens: `{{BUSINESS_NAME}}`, `{{ABN}}`, `{{ADDRESS}}`, `{{PHONE}}`, `{{WEBSITE}}`, `{{CONTACT_PERSON}}`, `{{DATE}}`

If neither exists in a given PDF, the cover page + footer overlay still personalize the document.

## Validation & security

- Email: zod email, max 255
- ABN: 11 digits (allow spaces, strip)
- Phone: AU format, max 20
- Website: URL, max 255; sanitized before use
- Logo: MIME-sniffed server-side (PNG/JPEG/SVG only), ≤ 2MB, stored in private bucket
- All writes via service-role edge functions; RLS denies direct client writes
- Profile lookup gated by purchase ownership (email must match a paid `compliance_purchase`)

## Out of scope

- No login required; profile stays keyed to email
- No editing of generated PDFs and word docs after download
- Logo is single-image only (no multi-brand)