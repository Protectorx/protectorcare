-- Australian public holiday calendar (shared reference data, not tenant-scoped — holidays are
-- jurisdiction-wide law). jurisdiction = 'NATIONAL' or a state code (NSW/VIC/QLD/SA/WA/TAS/NT/ACT).
-- Feeds the SCHADS public-holiday penalty (schads-engine getDayType) and leave-day counting.
CREATE TABLE IF NOT EXISTS public.public_holidays (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  jurisdiction  text NOT NULL,        -- NATIONAL | NSW | VIC | QLD | SA | WA | TAS | NT | ACT
  holiday_date  date NOT NULL,
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (jurisdiction, holiday_date, name)
);
ALTER TABLE public.public_holidays ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ph_read ON public.public_holidays;
CREATE POLICY ph_read ON public.public_holidays FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS ph_admin_write ON public.public_holidays;
CREATE POLICY ph_admin_write ON public.public_holidays FOR ALL TO authenticated
  USING (public.has_role(auth.uid(),'platform_admin'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(),'platform_admin'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role));
CREATE INDEX IF NOT EXISTS public_holidays_lookup_idx ON public.public_holidays (jurisdiction, holiday_date);

-- Seed the nationally-observed 2026 holidays (stable dates; Easter 2026 = 5 Apr). State-specific
-- holidays (King's Birthday, Labour Day, Easter Saturday/Sunday, regional days) and future years
-- must be added from the official source (australia.gov.au / state government sites).
INSERT INTO public.public_holidays (jurisdiction, holiday_date, name) VALUES
  ('NATIONAL','2026-01-01','New Year''s Day'),
  ('NATIONAL','2026-01-26','Australia Day'),
  ('NATIONAL','2026-04-03','Good Friday'),
  ('NATIONAL','2026-04-06','Easter Monday'),
  ('NATIONAL','2026-04-25','Anzac Day'),
  ('NATIONAL','2026-12-25','Christmas Day'),
  ('NATIONAL','2026-12-26','Boxing Day')
ON CONFLICT (jurisdiction, holiday_date, name) DO NOTHING;
