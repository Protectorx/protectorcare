-- Quarterly Financial Report (QFR) for residential aged care — the provider financial + labour
-- return lodged to the Department via GPMS. This builds/snapshots/exports the report from the
-- platform's real data (revenue from aged-care claims, expenses, care hours by category from
-- care minutes, labour cost from payroll). Mirrors the claims pattern: draft → generated →
-- exported → submitted (STAGED). Live GPMS lodgement + the exact QFR data spec are not wired —
-- the export is a DRAFT to reconcile against the official Aged Care Financial Report spec.

CREATE TABLE IF NOT EXISTS public.qfr_reports (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  quarter_label      text NOT NULL,          -- e.g. '2026-Q1'
  period_start       date NOT NULL,
  period_end         date NOT NULL,
  status             text NOT NULL DEFAULT 'draft',   -- draft|generated|exported|submitted
  total_revenue      numeric,
  total_expenses     numeric,
  rn_hours           numeric,
  en_hours           numeric,
  pcw_hours          numeric,
  total_labour_cost  numeric,
  data               jsonb,                  -- full computed snapshot (line items + provenance)
  submitted_at       timestamptz,
  notes              text,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, quarter_label)
);
ALTER TABLE public.qfr_reports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS qfr_reports_rw ON public.qfr_reports;
CREATE POLICY qfr_reports_rw ON public.qfr_reports
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role)
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role)));

CREATE TABLE IF NOT EXISTS public.qfr_report_events (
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
CREATE INDEX IF NOT EXISTS qfr_report_events_report_idx ON public.qfr_report_events (report_id);
ALTER TABLE public.qfr_report_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS qfr_report_events_read ON public.qfr_report_events;
CREATE POLICY qfr_report_events_read ON public.qfr_report_events
  FOR SELECT TO authenticated USING (tenant_id = public.get_user_tenant_id(auth.uid()));
DROP POLICY IF EXISTS qfr_report_events_write ON public.qfr_report_events;
CREATE POLICY qfr_report_events_write ON public.qfr_report_events
  FOR INSERT TO authenticated WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

COMMENT ON TABLE public.qfr_reports IS
  'Quarterly Financial Report snapshots for GPMS. Aggregated from claims/expenses/care-minutes/payroll. Draft export + staged submission.';
