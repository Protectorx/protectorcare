-- ─────────────────────────────────────────────────────────────────────
-- Rate-source subscriptions + daily check log
-- ─────────────────────────────────────────────────────────────────────
-- Goal: when the NDIA / Fair Work / Services Australia publish a new
-- price/rate catalogue, the system fetches it, drops the result into
-- pending_review on the relevant tenant's existing review queue, and
-- notifies admin. The admin still approves before claims start using
-- it — same pattern as care_plans + hcp_price_guide.
--
-- This migration sets up the tracking tables. The actual fetcher
-- (edge function) and the daily cron job land in separate migrations
-- so each piece is reversible.
--
-- Sources we support today:
--   ndis_papl        - NDIS Pricing Arrangements & Price Limits CSV
--   schads_award     - Fair Work SCHADS Award MA000100 (yearly review)
--   ccs_caps         - Services Australia Child Care Subsidy caps
--   hcp_subsidy      - Aged Care HCP government-subsidy schedule
-- ─────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.rate_update_subscriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  source          text NOT NULL CHECK (source IN ('ndis_papl','schads_award','ccs_caps','hcp_subsidy')),
  is_active       boolean NOT NULL DEFAULT true,
  last_known_version  text,
  last_checked_at     timestamptz,
  last_imported_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source)
);

ALTER TABLE public.rate_update_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant members see own subscriptions"
  ON public.rate_update_subscriptions FOR SELECT
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Company admins manage own subscriptions"
  ON public.rate_update_subscriptions FOR ALL
  TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND public.has_role(auth.uid(), 'company_admin')
  )
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND public.has_role(auth.uid(), 'company_admin')
  );

CREATE TABLE IF NOT EXISTS public.rate_update_check_log (
  id              bigserial PRIMARY KEY,
  source          text NOT NULL,
  tenant_id       uuid REFERENCES public.tenants(id) ON DELETE CASCADE,
  checked_at      timestamptz NOT NULL DEFAULT now(),
  outcome         text NOT NULL CHECK (outcome IN ('no_change','new_version_detected','fetch_failed','import_failed','import_pending_review')),
  detected_version text,
  detail          jsonb
);

CREATE INDEX IF NOT EXISTS idx_rate_update_log_source_time
  ON public.rate_update_check_log (source, checked_at DESC);

ALTER TABLE public.rate_update_check_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant members see own log"
  ON public.rate_update_check_log FOR SELECT
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR tenant_id IS NULL);

CREATE OR REPLACE FUNCTION public.tg_auto_subscribe_rate_sources()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NEW.enabled IS NOT TRUE THEN RETURN NEW; END IF;
  IF NEW.capability = 'care.ndis' THEN
    INSERT INTO public.rate_update_subscriptions (tenant_id, source)
    VALUES (NEW.tenant_id, 'ndis_papl')
    ON CONFLICT (tenant_id, source) DO NOTHING;
  ELSIF NEW.capability = 'care.aged_care' THEN
    INSERT INTO public.rate_update_subscriptions (tenant_id, source)
    VALUES (NEW.tenant_id, 'hcp_subsidy')
    ON CONFLICT (tenant_id, source) DO NOTHING;
  ELSIF NEW.capability = 'care.childcare' THEN
    INSERT INTO public.rate_update_subscriptions (tenant_id, source)
    VALUES (NEW.tenant_id, 'ccs_caps')
    ON CONFLICT (tenant_id, source) DO NOTHING;
  END IF;
  IF NEW.capability IN ('care.ndis','care.aged_care') THEN
    INSERT INTO public.rate_update_subscriptions (tenant_id, source)
    VALUES (NEW.tenant_id, 'schads_award')
    ON CONFLICT (tenant_id, source) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_subscribe_rate_sources ON public.tenant_capabilities;
CREATE TRIGGER trg_auto_subscribe_rate_sources
  AFTER INSERT OR UPDATE OF enabled ON public.tenant_capabilities
  FOR EACH ROW EXECUTE FUNCTION public.tg_auto_subscribe_rate_sources();

INSERT INTO public.rate_update_subscriptions (tenant_id, source)
SELECT DISTINCT tc.tenant_id,
  CASE tc.capability
    WHEN 'care.ndis'       THEN 'ndis_papl'
    WHEN 'care.aged_care'  THEN 'hcp_subsidy'
    WHEN 'care.childcare'  THEN 'ccs_caps'
  END AS source
FROM public.tenant_capabilities tc
WHERE tc.enabled = true
  AND tc.capability IN ('care.ndis','care.aged_care','care.childcare')
ON CONFLICT (tenant_id, source) DO NOTHING;

INSERT INTO public.rate_update_subscriptions (tenant_id, source)
SELECT DISTINCT tc.tenant_id, 'schads_award'
FROM public.tenant_capabilities tc
WHERE tc.enabled = true
  AND tc.capability IN ('care.ndis','care.aged_care')
ON CONFLICT (tenant_id, source) DO NOTHING;
