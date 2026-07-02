-- ─────────────────────────────────────────────────────────────────────────────
-- Support at Home (SaH) rate loader — provider price caps + participant
-- contribution percentages. Run 20260703000400_create_sah_price_guide.sql first.
-- ─────────────────────────────────────────────────────────────────────────────
-- SaH is tenant-scoped in this schema (each provider loads the published caps).
-- Replace :tenant_id and all PLACEHOLDER (0) figures with the real values from
-- the Support at Home price schedule before running. Do NOT run as-is.
--
-- Service categories: clinical_care | independence | everyday_living
--                     | assistive_technology | home_modifications
-- Means-test classes: full_pensioner | part_pensioner | self_funded
--                     | commonwealth_seniors | not_assessed

-- ── Provider price caps (what the provider may bill per unit) ──
INSERT INTO public.sah_price_guide
  (tenant_id, service_code, service_name, service_category, unit, price_cap, effective_from, review_status, source)
VALUES
  (:'tenant_id', 'PC_STD',  'Personal care - standard',           'independence',    'Hour', 0, DATE '2025-11-01', 'approved', 'SaH schedule PLACEHOLDER'),
  (:'tenant_id', 'DOM_STD', 'Domestic assistance - standard',     'everyday_living', 'Hour', 0, DATE '2025-11-01', 'approved', 'SaH schedule PLACEHOLDER'),
  (:'tenant_id', 'NURS',    'Clinical/nursing care',              'clinical_care',   'Hour', 0, DATE '2025-11-01', 'approved', 'SaH schedule PLACEHOLDER')
ON CONFLICT (tenant_id, service_code, effective_from) DO NOTHING;

-- ── Participant contribution % by category and means-test class ──
-- SaH: no participant contribution on clinical_care; higher on everyday_living.
INSERT INTO public.sah_contribution_rates
  (tenant_id, service_category, means_test_class, contribution_percent, effective_from)
VALUES
  (:'tenant_id', 'clinical_care',   'full_pensioner', 0,  DATE '2025-11-01'),
  (:'tenant_id', 'independence',    'full_pensioner', 0,  DATE '2025-11-01'),  -- REPLACE with real %
  (:'tenant_id', 'everyday_living', 'full_pensioner', 0,  DATE '2025-11-01'),  -- REPLACE with real %
  (:'tenant_id', 'independence',    'self_funded',    0,  DATE '2025-11-01'),  -- REPLACE with real %
  (:'tenant_id', 'everyday_living', 'self_funded',    0,  DATE '2025-11-01')   -- REPLACE with real %
ON CONFLICT (tenant_id, service_category, means_test_class, effective_from) DO NOTHING;
