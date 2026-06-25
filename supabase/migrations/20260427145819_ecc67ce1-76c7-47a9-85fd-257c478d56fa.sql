-- Mark shifts created bypassing the regulatory hard-block.
ALTER TABLE public.client_shifts
  ADD COLUMN IF NOT EXISTS regulatory_override boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_client_shifts_override
  ON public.client_shifts(tenant_id, created_at DESC)
  WHERE regulatory_override = true;