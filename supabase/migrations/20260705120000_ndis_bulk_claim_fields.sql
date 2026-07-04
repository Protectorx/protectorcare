-- NDIS bulk payment request (claim upload) — extend ndis_claims with the exact
-- NDIA Bulk Payment Request template fields + payment reconciliation, and add a
-- state-transition log. Column set follows the NDIA bulk upload template
-- (RegistrationNumber, NDISNumber, SupportsDeliveredFrom/To, SupportNumber,
-- ClaimReference, Quantity, Hours, UnitPrice, GSTCode, AuthorisedBy,
-- ParticipantApproved, InKindFundingProgram, ClaimType, CancellationReason, ABN).
-- Price caps + item codes are NOT stored here — they load from the versioned
-- ndis_price_guide reference table at validation time.

ALTER TABLE public.ndis_claims
  ADD COLUMN IF NOT EXISTS registration_number    text,
  ADD COLUMN IF NOT EXISTS ndis_number            text,
  ADD COLUMN IF NOT EXISTS supports_delivered_from date,
  ADD COLUMN IF NOT EXISTS supports_delivered_to   date,
  ADD COLUMN IF NOT EXISTS hours                  numeric,
  ADD COLUMN IF NOT EXISTS gst_code               text,
  ADD COLUMN IF NOT EXISTS authorised_by          text,
  ADD COLUMN IF NOT EXISTS participant_approved    text,
  ADD COLUMN IF NOT EXISTS in_kind_funding_program text,
  ADD COLUMN IF NOT EXISTS claim_type             text,
  ADD COLUMN IF NOT EXISTS cancellation_reason     text,
  ADD COLUMN IF NOT EXISTS abn                    text,
  -- reconciliation of the per-row payment outcome (parsed back onto ClaimReference)
  ADD COLUMN IF NOT EXISTS payment_status         text,   -- pending | paid | rejected | partial
  ADD COLUMN IF NOT EXISTS payment_amount         numeric,
  ADD COLUMN IF NOT EXISTS reject_code            text,
  ADD COLUMN IF NOT EXISTS reject_reason          text,
  ADD COLUMN IF NOT EXISTS reconciled_at          timestamptz;

-- ClaimReference is the unique dedup/reconciliation key per tenant.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ndis_claims_tenant_claim_ref
  ON public.ndis_claims (tenant_id, claim_reference)
  WHERE claim_reference IS NOT NULL;

-- State-transition log: every claim status change (draft → validated → submitted →
-- paid/rejected) is recorded for audit + reconciliation traceability.
CREATE TABLE IF NOT EXISTS public.ndis_claim_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  claim_id        uuid,
  claim_reference text,
  from_status     text,
  to_status       text NOT NULL,
  event_type      text NOT NULL,               -- created | validated | exported | submitted | payment_outcome
  detail          jsonb,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ndis_claim_events_claim ON public.ndis_claim_events (tenant_id, claim_id);
CREATE INDEX IF NOT EXISTS idx_ndis_claim_events_ref   ON public.ndis_claim_events (tenant_id, claim_reference);

ALTER TABLE public.ndis_claim_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ndis_claim_events_select ON public.ndis_claim_events;
CREATE POLICY ndis_claim_events_select ON public.ndis_claim_events
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

DROP POLICY IF EXISTS ndis_claim_events_insert ON public.ndis_claim_events;
CREATE POLICY ndis_claim_events_insert ON public.ndis_claim_events
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Assert RLS is on (mirrors the repo's assertion-guarded hardening style).
DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ndis_claim_events'::regclass) THEN
    RAISE EXCEPTION 'ndis_claim_events must have RLS enabled';
  END IF;
END $$;
