-- SCHADS 2026-27 award — Part A: correct the two dollar allowances on the currently-effective
-- (2026-07-01) pay rows to the real Fair Work MA000100 values. The existing rows carried
-- sleepover $61.50 / broken-shift $19.57, which are NOT the award figures. The award (FWO Pay Guide
-- published 24 Jun 2026, effective first full pay period on/after 1 Jul 2026):
--   Sleepover allowance         $62.87 per sleepover
--   Broken shift allowance      $21.81 per broken shift (1 unpaid break)
-- Scope: 2026-07-01 rows only (the 2025-07-01 rows are the historical baseline for what pre-July pay
-- was priced on and must stay untouched for the back-pay reconciliation). Base hourly rates are NOT
-- changed here — the existing base scale is a bespoke placeholder, replaced faithfully in Part B.
-- Guarded on the current values so it is idempotent and a no-op on any DB without these rows.

UPDATE public.schads_pay_rates
   SET sleepover_allowance   = 62.87,
       broken_shift_allowance = 21.81,
       updated_at = now()
 WHERE effective_from = '2026-07-01'
   AND sleepover_allowance   = 61.50
   AND broken_shift_allowance = 19.57;
