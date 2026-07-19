-- Restrictive practice authorisations (NDIS regulated RPs, esp. for SIL). Multi-step sign-off
-- (BSP -> clinical -> guardian -> filed) runs through the generic approval engine.
CREATE TABLE IF NOT EXISTS public.restrictive_practice_authorisations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  client_id      uuid,
  practice_type  text NOT NULL,
  description    text NOT NULL,
  bsp_reference  text,
  risk_level     text,
  frequency      text,
  authoriser     text,
  review_date    date,
  status         text NOT NULL DEFAULT 'draft',
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.restrictive_practice_authorisations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restrictive_practice_authorisations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rpa_staff_read ON public.restrictive_practice_authorisations;
CREATE POLICY rpa_staff_read ON public.restrictive_practice_authorisations FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
DROP POLICY IF EXISTS rpa_staff_write ON public.restrictive_practice_authorisations;
CREATE POLICY rpa_staff_write ON public.restrictive_practice_authorisations FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
CREATE INDEX IF NOT EXISTS rpa_client_idx ON public.restrictive_practice_authorisations (tenant_id, client_id, status);
