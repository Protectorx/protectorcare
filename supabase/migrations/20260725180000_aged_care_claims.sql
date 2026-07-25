-- Aged-care claiming pipeline (Support at Home) — the Services Australia analogue of the NDIS
-- bulk-claim. Mirrors ndis_claims / ndis_claim_events. Claims are built from delivered aged-care
-- services (service_records), validated against the loaded Support at Home price caps
-- (sah_price_guide) + participant contributions (sah_contribution_rates), exported as a claim
-- batch, and reconciled against the payment outcome. Live submission to Services Australia is
-- STAGED (like PRODA for NDIS) — needs the official channel + credentials + the exact claim
-- file spec confirmed before go-live.

CREATE TABLE IF NOT EXISTS public.aged_care_claims (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id                uuid REFERENCES public.clients(id) ON DELETE SET NULL,   -- the participant
  claim_reference          text,
  service_record_id        uuid,          -- source delivered service (service_records.id)
  service_code             text,          -- SaH service (matches sah_price_guide.service_code)
  service_category         text,
  service_date_from        date,
  service_date_to          date,
  quantity                 numeric,       -- hours / units delivered
  unit                     text,
  unit_price               numeric,       -- capped at the SaH price cap
  participant_contribution numeric DEFAULT 0,
  subsidy_amount           numeric,       -- government-funded portion = total - contribution
  total                    numeric,
  status                   text NOT NULL DEFAULT 'draft',   -- draft|validated|exported|submitted|paid|rejected|cancelled
  claim_batch_id           uuid,          -- groups an exported batch
  payment_status           text,
  payment_amount           numeric,
  reject_code              text,
  reject_reason            text,
  submitted_at             timestamptz,
  reconciled_at            timestamptz,
  notes                    text,
  created_by               uuid,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aged_care_claims_tenant_status_idx ON public.aged_care_claims (tenant_id, status);
CREATE INDEX IF NOT EXISTS aged_care_claims_batch_idx ON public.aged_care_claims (claim_batch_id) WHERE claim_batch_id IS NOT NULL;
-- Prevent double-claiming the same delivered service.
CREATE UNIQUE INDEX IF NOT EXISTS aged_care_claims_service_record_uidx
  ON public.aged_care_claims (service_record_id) WHERE service_record_id IS NOT NULL AND status <> 'cancelled';
ALTER TABLE public.aged_care_claims ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS aged_care_claims_rw ON public.aged_care_claims;
CREATE POLICY aged_care_claims_rw ON public.aged_care_claims
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role)
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role)));

CREATE TABLE IF NOT EXISTS public.aged_care_claim_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  claim_id        uuid,
  claim_reference text,
  from_status     text,
  to_status       text,
  event_type      text,
  detail          jsonb,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aged_care_claim_events_claim_idx ON public.aged_care_claim_events (claim_id);
ALTER TABLE public.aged_care_claim_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS aged_care_claim_events_read ON public.aged_care_claim_events;
CREATE POLICY aged_care_claim_events_read ON public.aged_care_claim_events
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
DROP POLICY IF EXISTS aged_care_claim_events_write ON public.aged_care_claim_events;
CREATE POLICY aged_care_claim_events_write ON public.aged_care_claim_events
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

COMMENT ON TABLE public.aged_care_claims IS
  'Support at Home claims (Services Australia). Built from service_records, validated vs sah_price_guide caps, exported + reconciled. Live submission staged.';
