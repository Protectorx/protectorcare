-- Capture sleepover / broken-shift on the shift so payroll can pay the (already Fair-Work-verified)
-- SCHADS allowances stored on schads_pay_rates. NOT NULL + DEFAULT false → safe for existing rows and
-- all existing writers (they simply get false). Read by generateSchadsPayrollRun via client_attendance.shift_id.
ALTER TABLE public.client_shifts
  ADD COLUMN IF NOT EXISTS is_sleepover    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_broken_shift boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.client_shifts.is_sleepover IS 'Sleepover shift → SCHADS sleepover allowance paid via payroll (schads_pay_rates.sleepover_allowance).';
COMMENT ON COLUMN public.client_shifts.is_broken_shift IS 'Broken shift → SCHADS broken-shift allowance paid via payroll (schads_pay_rates.broken_shift_allowance).';
