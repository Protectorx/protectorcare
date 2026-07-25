-- Aged-care resident details extension. A "resident" is a client (segment='aged_care'); this holds
-- the residential-care attributes that don't belong on the shared clients table — notably the
-- persisted AN-ACC classification (1-13) that the Residential Funding tab uses to compute the daily
-- subsidy (previously an unpersisted inline pick). One row per resident.
CREATE TABLE IF NOT EXISTS public.resident_details (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id             uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  an_acc_classification smallint,          -- 1-13; drives the AN-ACC daily subsidy
  admission_date        date,
  room                  text,
  acat_date             date,              -- Aged Care Assessment Team assessment date
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id)
);
CREATE INDEX IF NOT EXISTS resident_details_tenant_idx ON public.resident_details (tenant_id);
ALTER TABLE public.resident_details ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS resident_details_rw ON public.resident_details;
CREATE POLICY resident_details_rw ON public.resident_details
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
COMMENT ON TABLE public.resident_details IS
  'Residential aged-care attributes per resident (client). an_acc_classification drives the AN-ACC daily subsidy in the Residential Funding tab.';
