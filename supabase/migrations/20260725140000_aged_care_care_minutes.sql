-- Aged-care Care Minutes (residential AN-ACC compliance). Providers must deliver mandated care
-- minutes per resident per day (RN minutes + total care minutes), set sector-wide/casemix by the
-- Dept of Health & Aged Care and reported quarterly. This adds the TRACKING structure only.
--
-- FAIL-CLOSED by design: the targets table ships EMPTY. Actual-vs-target compliance is only shown
-- once an operator loads the official targets (health.gov.au care-minute targets) — the UI never
-- invents a target. Logging actual minutes works immediately.

-- ── Targets (operator loads official figures; casemix-adjusted per AN-ACC class, optional) ──
CREATE TABLE IF NOT EXISTS public.care_minute_targets (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  effective_from         date NOT NULL,
  effective_to           date,
  an_acc_class           smallint,                    -- NULL = sector-wide baseline; 1-13 = casemix-adjusted
  rn_minutes_target      numeric(6,1) NOT NULL,       -- registered-nurse minutes / resident / day
  total_minutes_target   numeric(6,1) NOT NULL,       -- total care minutes / resident / day
  source                 text,                        -- e.g. 'health.gov.au care-minute-targets 2025-26'
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS care_minute_targets_tenant_eff_idx
  ON public.care_minute_targets (tenant_id, effective_from DESC);
ALTER TABLE public.care_minute_targets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS care_minute_targets_rw ON public.care_minute_targets;
CREATE POLICY care_minute_targets_rw ON public.care_minute_targets
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role)
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role)));

-- ── Actual minutes delivered, per resident per day, split by care-worker class ──
CREATE TABLE IF NOT EXISTS public.care_minute_entries (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id     uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,   -- the resident
  entry_date    date NOT NULL,
  rn_minutes    numeric(6,1) NOT NULL DEFAULT 0,   -- registered nurse
  en_minutes    numeric(6,1) NOT NULL DEFAULT 0,   -- enrolled nurse
  pcw_minutes   numeric(6,1) NOT NULL DEFAULT 0,   -- personal care worker
  notes         text,
  recorded_by   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, entry_date)
);
CREATE INDEX IF NOT EXISTS care_minute_entries_tenant_date_idx
  ON public.care_minute_entries (tenant_id, entry_date DESC);
ALTER TABLE public.care_minute_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS care_minute_entries_rw ON public.care_minute_entries;
CREATE POLICY care_minute_entries_rw ON public.care_minute_entries
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

COMMENT ON TABLE public.care_minute_targets IS
  'Official mandated care-minute targets (RN + total) per resident/day. Ships empty — operator loads from health.gov.au; never invented.';
COMMENT ON TABLE public.care_minute_entries IS
  'Actual care minutes delivered per resident per day (RN/EN/PCW). Total = rn+en+pcw. Compared to care_minute_targets when targets are loaded.';
