-- Residential aged care AN-ACC funding — versioned reference tables.
-- Nothing about the funding math is hardcoded in code: the AN-ACC price ($/NWAU/
-- day), the per-class NWAU weights (classes 1–13), and the Base Care Tariff NWAU
-- all load from here, effective-dated. Verified live source: health.gov.au
-- (AN-ACC price $295.64 from 1 Oct 2025).
--
-- National reference data (not tenant-scoped) — readable by any authenticated
-- user, writable by service_role only (loaded from the AN-ACC Funding Guide).

CREATE TABLE IF NOT EXISTS public.an_acc_rates (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from         date NOT NULL,
  effective_to           date,
  an_acc_price_per_nwau  numeric NOT NULL,       -- $ per NWAU per day
  base_care_tariff_nwau  numeric,                -- facility BCT NWAU (per resident/day); load from guide
  source                 text,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.an_acc_class_nwau (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rate_id        uuid NOT NULL REFERENCES public.an_acc_rates(id) ON DELETE CASCADE,
  classification integer NOT NULL CHECK (classification BETWEEN 1 AND 13),
  nwau_weight    numeric NOT NULL,
  UNIQUE (rate_id, classification)
);

CREATE INDEX IF NOT EXISTS idx_an_acc_rates_effective ON public.an_acc_rates (effective_from, effective_to);
CREATE INDEX IF NOT EXISTS idx_an_acc_class_nwau_rate ON public.an_acc_class_nwau (rate_id);

ALTER TABLE public.an_acc_rates      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.an_acc_class_nwau ENABLE ROW LEVEL SECURITY;

-- National reference data: any authenticated user may read; only service_role writes.
DROP POLICY IF EXISTS an_acc_rates_read ON public.an_acc_rates;
CREATE POLICY an_acc_rates_read ON public.an_acc_rates FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS an_acc_class_nwau_read ON public.an_acc_class_nwau;
CREATE POLICY an_acc_class_nwau_read ON public.an_acc_class_nwau FOR SELECT TO authenticated USING (true);

-- Seed the VERIFIED AN-ACC price (health.gov.au). Per-class NWAU weights + BCT
-- must be loaded from the official AN-ACC Funding Guide (gated PDF) — intentionally
-- NOT invented here.
INSERT INTO public.an_acc_rates (effective_from, effective_to, an_acc_price_per_nwau, base_care_tariff_nwau, source)
SELECT '2025-10-01'::date, NULL, 295.64, NULL, 'health.gov.au AN-ACC price 1 Oct 2025'
WHERE NOT EXISTS (SELECT 1 FROM public.an_acc_rates WHERE effective_from = '2025-10-01');

DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.an_acc_rates'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.an_acc_class_nwau'::regclass) THEN
    RAISE EXCEPTION 'an_acc reference tables must have RLS enabled';
  END IF;
END $$;
