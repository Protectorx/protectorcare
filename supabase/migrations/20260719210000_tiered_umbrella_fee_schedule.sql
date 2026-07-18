-- Tiered umbrella platform fee: per-service-type schedule + complex/RP levy flag.
-- tenants.umbrella_fee_schedule (jsonb): optional per-tier overrides, e.g.
--   {"direct":0.17,"sil":0.20,"sleepover":0.20,"group":0.20,"coordination":0.15}
-- When absent, src/lib/umbrella-fee.ts DEFAULT schedule applies (legacy
-- tenants.umbrella_fee_percent still overrides the 'direct' tier).
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS umbrella_fee_schedule jsonb;

-- clients.is_complex: complex / restrictive-practice participant → +2% QA levy on umbrella fees.
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS is_complex boolean NOT NULL DEFAULT false;

-- Record which tier a remittance was billed at (audit / dispute trail).
ALTER TABLE public.provider_remittances
  ADD COLUMN IF NOT EXISTS fee_tier text;
