-- Residential aged-care 24/7 Registered Nurse (RN) coverage. Providers must have at least one RN
-- on-site 24 hours/day, 7 days/week (with limited approved rural/remote exemptions). This reuses the
-- existing rostering (client_shifts + employees) — coverage is computed from RN-staffed shifts.
--
-- (1) Mark which employees are Registered Nurses (drives coverage). (2) Record any approved
-- exemption windows. No new rostering surface — RN shifts are ordinary client_shifts.

ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS is_registered_nurse boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.employees.is_registered_nurse IS
  'Marks a Registered Nurse — their rostered client_shifts count toward the residential 24/7 RN coverage requirement.';

CREATE TABLE IF NOT EXISTS public.rn_coverage_exemptions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  effective_from date NOT NULL,
  effective_to   date,
  reason         text NOT NULL,        -- e.g. approved rural/remote exemption reference
  approved_by    uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rn_coverage_exemptions_tenant_idx ON public.rn_coverage_exemptions (tenant_id, effective_from DESC);
ALTER TABLE public.rn_coverage_exemptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rn_coverage_exemptions_rw ON public.rn_coverage_exemptions;
CREATE POLICY rn_coverage_exemptions_rw ON public.rn_coverage_exemptions
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role)
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role)));
COMMENT ON TABLE public.rn_coverage_exemptions IS
  'Approved windows where the 24/7 RN requirement is exempted (e.g. rural/remote). Coverage view shows Exempt for covered dates.';
