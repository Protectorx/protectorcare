-- Support at Home (SaH) pricing model.
-- SaH replaced the Home Care Packages (HCP) program from 2025-11-01. HCP was
-- level-based (a single subsidy rate per package level 1-4); SaH is
-- service-based: a national price cap per service, grouped into service
-- categories, with participant contributions that vary by category and the
-- participant's means-test classification.
--
-- This migration adds two tables that mirror the shape of the existing rate
-- tables (ndis_price_guide / hcp_price_guide), including the review_status
-- workflow used by AI extraction:
--   * sah_price_guide            — provider price caps per service (what the
--                                  provider may bill).
--   * sah_contribution_rates     — participant contribution % per service
--                                  category and means-test class.
--
-- NOTE: rows are NOT seeded here — the actual SaH price caps and contribution
-- percentages must be loaded from the published Support at Home schedule (see
-- docs/rate-data-loading.md). agedcare-finance.ts fails loud until they exist.

-- ── Provider price caps ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.sah_price_guide (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  service_code         text NOT NULL,
  service_name         text NOT NULL,
  -- clinical_care | independence | everyday_living | assistive_technology | home_modifications
  service_category     text NOT NULL,
  unit                 text NOT NULL DEFAULT 'Hour',
  price_cap            numeric NOT NULL DEFAULT 0,       -- national price cap per unit
  effective_from       date NOT NULL DEFAULT CURRENT_DATE,
  effective_to         date,
  is_active            boolean NOT NULL DEFAULT true,
  review_status        text NOT NULL DEFAULT 'approved', -- pending_review | approved | rejected
  source               text,
  source_document_path text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sah_price_guide_uniq UNIQUE (tenant_id, service_code, effective_from)
);

CREATE INDEX IF NOT EXISTS idx_sah_price_guide_lookup
  ON public.sah_price_guide (tenant_id, service_code, effective_from DESC)
  WHERE is_active;

ALTER TABLE public.sah_price_guide ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sah_price_guide_tenant_select" ON public.sah_price_guide
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "sah_price_guide_manager_write" ON public.sah_price_guide
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
         AND public.has_role(auth.uid(), 'company_admin'::app_role))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
         AND public.has_role(auth.uid(), 'company_admin'::app_role));

-- ── Participant contribution rates ───────────────────────────────────────────
-- SaH participant contributions are means-tested and differ by service
-- category (e.g. no contribution for clinical care; higher for everyday
-- living). Store the percentage per (category, means_test_class); the client's
-- means_test_class is resolved from their assessment.
CREATE TABLE IF NOT EXISTS public.sah_contribution_rates (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  service_category   text NOT NULL,
  -- full_pensioner | part_pensioner | self_funded | commonwealth_seniors | not_assessed
  means_test_class   text NOT NULL,
  contribution_percent numeric NOT NULL DEFAULT 0 CHECK (contribution_percent BETWEEN 0 AND 100),
  effective_from     date NOT NULL DEFAULT CURRENT_DATE,
  effective_to       date,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sah_contribution_uniq UNIQUE (tenant_id, service_category, means_test_class, effective_from)
);

ALTER TABLE public.sah_contribution_rates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sah_contribution_tenant_select" ON public.sah_contribution_rates
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "sah_contribution_manager_write" ON public.sah_contribution_rates
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
         AND public.has_role(auth.uid(), 'company_admin'::app_role))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
         AND public.has_role(auth.uid(), 'company_admin'::app_role));

-- Convenience resolver: the SaH provider price cap in effect for a service on a
-- given date. Returns NULL if no active, in-effect row exists (caller fails loud).
CREATE OR REPLACE FUNCTION public.sah_price_cap(_tenant_id uuid, _service_code text, _on_date date DEFAULT CURRENT_DATE)
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT price_cap
  FROM public.sah_price_guide
  WHERE tenant_id = _tenant_id
    AND service_code = _service_code
    AND is_active
    AND effective_from <= _on_date
    AND (effective_to IS NULL OR effective_to >= _on_date)
  ORDER BY effective_from DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.sah_price_cap(uuid, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sah_price_cap(uuid, text, date) TO authenticated, service_role;
