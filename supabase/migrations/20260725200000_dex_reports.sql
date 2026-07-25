-- DEX (DSS Data Exchange) report snapshots for aged-care / CHSP / Support at Home programs.
-- A snapshot aggregates the platform's service delivery into DEX's client / case / session shape
-- for a reporting period. Live DEX bulk upload (SIF XML) + the Data Exchange web-service channel
-- are NOT wired here — this stages a reconciled draft. Mirrors qfr_reports (same RLS shape).

CREATE TABLE IF NOT EXISTS public.dex_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  period_label  text NOT NULL,                 -- e.g. "Jul–Sep 2026"
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  status        text NOT NULL DEFAULT 'generated',  -- generated | exported | submitted
  client_count  integer NOT NULL DEFAULT 0,
  case_count    integer NOT NULL DEFAULT 0,
  session_count integer NOT NULL DEFAULT 0,
  session_hours numeric(12,2) NOT NULL DEFAULT 0,
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,  -- full DexSnapshot (clients + sessions + notes)
  submitted_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, period_label)
);
CREATE INDEX IF NOT EXISTS dex_reports_tenant_idx ON public.dex_reports (tenant_id, period_start DESC);
ALTER TABLE public.dex_reports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dex_reports_rw ON public.dex_reports;
CREATE POLICY dex_reports_rw ON public.dex_reports
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role)
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role)));

CREATE TABLE IF NOT EXISTS public.dex_report_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  report_id    uuid,
  from_status  text,
  to_status    text,
  event_type   text,
  detail       jsonb,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dex_report_events_report_idx ON public.dex_report_events (report_id);
ALTER TABLE public.dex_report_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dex_report_events_read ON public.dex_report_events;
CREATE POLICY dex_report_events_read ON public.dex_report_events
  FOR SELECT TO authenticated USING (tenant_id = public.get_user_tenant_id(auth.uid()));
DROP POLICY IF EXISTS dex_report_events_write ON public.dex_report_events;
CREATE POLICY dex_report_events_write ON public.dex_report_events
  FOR INSERT TO authenticated WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
