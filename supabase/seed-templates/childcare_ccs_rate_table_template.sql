-- ─────────────────────────────────────────────────────────────────────────────
-- CCS rate loader — add service types beyond CBC_BELOW_SCHOOL
-- ─────────────────────────────────────────────────────────────────────────────
-- childcare_ccs_rate_table is NATIONAL (no tenant_id) — CCS percentages and
-- hourly caps are set by Services Australia, not per provider.
--
-- Prod currently holds ONLY service_type = 'CBC_BELOW_SCHOOL'. enqueue-ccs-claims
-- now FAILS LOUD (skips with reason 'no_rate_band') for any session whose
-- service type has no rows — so OSHC / FDC / school-age care will not bill until
-- BOTH of the following are done:
--
--   1. Load the real rate rows below (income bands, ccs_percent, hourly_cap_cents,
--      effective_from) from the current Services Australia CCS schedule:
--      https://www.servicesaustralia.gov.au/child-care-subsidy
--      Every income bracket is a separate row (see the 637 CBC_BELOW_SCHOOL rows
--      already present for the shape). Values below are PLACEHOLDERS (0) — replace
--      them; do not run as-is.
--
--   2. Map the corresponding booking session_type -> service_type in
--      supabase/functions/enqueue-ccs-claims/index.ts (SESSION_TYPE_TO_SERVICE),
--      then redeploy that function. Service-type codes must match exactly.
--
-- Recognised/expected service_type codes:
--   CBC_BELOW_SCHOOL   Centre Based Care, below school age   (loaded)
--   CBC_SCHOOL_AGE     Centre Based Care, school age
--   OSHC               Outside School Hours Care
--   FDC                Family Day Care
--   IHC                In Home Care
--
-- Columns: service_type, effective_from, income_lower_cents, income_upper_cents
--          (NULL = no upper bound), ccs_percent, hourly_cap_cents, notes.

INSERT INTO public.childcare_ccs_rate_table
  (service_type, effective_from, income_lower_cents, income_upper_cents, ccs_percent, hourly_cap_cents, notes)
VALUES
  -- ── OSHC (example income-band shape — REPLACE with real figures) ──
  ('OSHC', DATE '2025-07-07',          0,   8300000, 0, 0, 'PLACEHOLDER - load real Services Australia OSHC rates'),
  ('OSHC', DATE '2025-07-07',    8300000,  53300000, 0, 0, 'PLACEHOLDER'),
  ('OSHC', DATE '2025-07-07',   53300000, NULL,      0, 0, 'PLACEHOLDER'),
  -- ── FDC ──
  ('FDC',  DATE '2025-07-07',          0,   8300000, 0, 0, 'PLACEHOLDER - load real FDC rates'),
  -- ── CBC school age ──
  ('CBC_SCHOOL_AGE', DATE '2025-07-07', 0,  8300000, 0, 0, 'PLACEHOLDER - load real school-age CBC rates')
ON CONFLICT DO NOTHING;
