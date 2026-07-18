-- Scheduled delivery of saved reports (report builder). A cron drains due schedules, runs the
-- saved report's query, and emails the result to the recipients.
CREATE TABLE IF NOT EXISTS public.report_schedules (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL,
  report_definition_id uuid NOT NULL,
  frequency            text NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  recipients           text[] NOT NULL,
  active               boolean NOT NULL DEFAULT true,
  last_run_at          timestamptz,
  next_run_at          date NOT NULL DEFAULT (now()::date),
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.report_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_schedules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rsch_staff_all ON public.report_schedules;
CREATE POLICY rsch_staff_all ON public.report_schedules FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
CREATE INDEX IF NOT EXISTS report_schedules_due_idx ON public.report_schedules (next_run_at) WHERE active;
