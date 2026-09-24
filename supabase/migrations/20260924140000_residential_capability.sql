-- Residential aged care becomes its own capability.
--
-- WHY: RN 24/7 on-site coverage, AN-ACC funding, care minutes and the Quality
-- Indicators (Star Ratings) are obligations of a RESIDENTIAL aged-care service
-- under the Aged Care Act / ACQSC. A Support at Home (in-home) provider carries
-- none of them, yet the whole set hung off `care.aged_care`, so a Support at Home
-- tenant was shown — and asked to report against — residential-only surfaces.
--
-- Residential is a MODE of aged care, not a fourth segment: `care.aged_care`
-- stays the segment switch, `care.aged_care_residential` turns the residential
-- obligations on top of it. It is seeded DISABLED for every existing aged-care
-- tenant — no tenant silently gains residential surfaces from this migration.

-- ── 1. Widen the capability CHECK ────────────────────────────────────────────
-- The constraint was written inline in CREATE TABLE (20260427131616), so Postgres
-- auto-named it tenant_capabilities_capability_check. Look it up by the column it
-- guards rather than by that generated name, so this migration survives a rename.
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'tenant_capabilities'
    AND c.contype  = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%capability%'
  LIMIT 1;

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.tenant_capabilities DROP CONSTRAINT %I', v_conname);
  END IF;

  ALTER TABLE public.tenant_capabilities
    ADD CONSTRAINT tenant_capabilities_capability_check
    CHECK (capability IN (
      'care.ndis',
      'care.aged_care',
      'care.aged_care_residential',
      'care.childcare'
    ));
END $$;

COMMENT ON COLUMN public.tenant_capabilities.capability IS
  'care.ndis | care.aged_care | care.aged_care_residential | care.childcare. '
  'care.aged_care_residential is a SUB-capability of care.aged_care (residential '
  'service: 24/7 RN coverage, AN-ACC funding, care minutes, Quality Indicators). '
  'It has no effect unless care.aged_care is also enabled. care.childcare is '
  'retained but the product is benched.';

-- ── 2. Seed a DISABLED row for every tenant that has care.aged_care ──────────
-- Idempotent: ON CONFLICT DO NOTHING on the (tenant_id, capability) unique key,
-- so a re-run never flips an operator's deliberate enable back off.
INSERT INTO public.tenant_capabilities (tenant_id, capability, enabled)
SELECT tc.tenant_id, 'care.aged_care_residential', false
FROM public.tenant_capabilities tc
WHERE tc.capability = 'care.aged_care'
ON CONFLICT (tenant_id, capability) DO NOTHING;
