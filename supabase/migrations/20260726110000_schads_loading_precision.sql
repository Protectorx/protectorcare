-- The SCHADS afternoon-shift loading is 12.5% (0.125), but evening_loading/night_loading were
-- numeric(4,2) — scale 2 — so 0.125 silently rounded to 0.13 (the prior migration's afternoon fix was
-- a no-op). Widen the loading columns to hold 3+ decimals, then apply the correct 0.125 for real.

ALTER TABLE public.schads_pay_rates
  ALTER COLUMN evening_loading TYPE numeric(6,4),
  ALTER COLUMN night_loading   TYPE numeric(6,4);

-- Afternoon-shift loading = 12.5% for FT/PT award rows in the reconciled streams (was 0.13).
UPDATE public.schads_pay_rates
   SET evening_loading = 0.125, updated_at = now()
 WHERE source = 'award_default'
   AND employment_type = 'full_time_part_time'
   AND stream IN ('sacs','home_care_disability','home_care_aged')
   AND evening_loading <> 0.125;
