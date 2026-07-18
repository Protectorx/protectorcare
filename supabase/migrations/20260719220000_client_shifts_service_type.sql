-- Deterministic umbrella fee-tier tag on each shift, set from the care plan's support item
-- at roster time (see src/lib/umbrella-fee.ts classifyFeeTier). When present, F7 remittance
-- uses this directly instead of re-classifying from the item number/notes.
-- Values: direct | sil | sleepover | group | coordination.
ALTER TABLE public.client_shifts
  ADD COLUMN IF NOT EXISTS service_type text;
