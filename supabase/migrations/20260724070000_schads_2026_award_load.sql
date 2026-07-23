-- SCHADS 2026-27 award — Part B (schema + load). Replaces the bespoke placeholder pay scale with the
-- real Fair Work MA000100 rates (FWO Pay Guide, published 24 Jun 2026, effective first full pay period
-- on/after 1 Jul 2026), across five streams × two employment types.
--
-- Streams: sacs, crisis_accommodation, family_day_care, home_care_disability, home_care_aged.
--   (Home Care in the guide holds two distinct schemes — disability care (pay-pointed) and aged care
--    (named levels); different rates + level structures, so they are separate streams, not aliased.
--    Crisis Accom mirrors SACS L3–L6 rates but is kept as its own stream, also not aliased.)
-- Employment types: full_time_part_time, casual. CASUAL BASE ALREADY EMBEDS THE 25% LOADING
--   (casual base = FT base × 1.25), so casual penalty multipliers are de-rated: Sat (1.5+0.25)/1.25=1.40,
--   Sun 1.80, PH 2.20, afternoon loading 0.10, night 0.12, OT 1.40/1.80. The resolver MUST NOT re-apply
--   casual loading on casual-stream rates, and must read casual penalties from these columns.
--
-- SAFETY: the current resolver (getSchadsRate) is stream-blind — it keys on (tenant, level, pay_point,
-- is_active=true, effective_from). So the award rows are loaded DORMANT (is_active=false): live payroll
-- keeps resolving today's legacy_placeholder rows unchanged. Activation is per-tenant at cutover, after
-- the stream-aware resolver ships and each tenant's employee remap + pay dry-run is signed off.
--
-- source tag: 'award_default' (these, refreshed by the annual load job) | 'tenant_override' (above-award
-- EBA rates an operator sets — never touched by the annual job) | 'legacy' (the invented placeholder rows).
-- superseded_at: stamped per-tenant at cutover; kept (not deleted) so "what was actually paid" stays
-- reproducible for the back-pay reconciliation.
--
-- ENGINE BACKLOG (named, not silent omissions): permanent-night 30% loading; excursion / 24-hr-care /
-- sleepover-adjacent provisions; broken-shift 2-unpaid-breaks ($28.87) tier.

-- 1. Dimensions
ALTER TABLE public.schads_pay_rates
  ADD COLUMN IF NOT EXISTS stream          text,
  ADD COLUMN IF NOT EXISTS employment_type text,
  ADD COLUMN IF NOT EXISTS source          text NOT NULL DEFAULT 'award_default',
  ADD COLUMN IF NOT EXISTS superseded_at   timestamptz;

-- 2. Backfill the existing (invented placeholder) rows and keep them resolvable + is_active as-is.
UPDATE public.schads_pay_rates
   SET stream          = COALESCE(stream, 'legacy_placeholder'),
       employment_type = COALESCE(employment_type, 'full_time_part_time'),
       source          = 'legacy'
 WHERE stream IS NULL;

ALTER TABLE public.schads_pay_rates
  ALTER COLUMN stream SET NOT NULL,
  ALTER COLUMN employment_type SET NOT NULL;

-- 3. Constraints — widen uniqueness to include the new dimensions; enum guards.
ALTER TABLE public.schads_pay_rates
  DROP CONSTRAINT IF EXISTS schads_pay_rates_tenant_id_classification_level_pay_point_e_key;
ALTER TABLE public.schads_pay_rates
  ADD CONSTRAINT schads_pay_rates_uniq
    UNIQUE (tenant_id, stream, employment_type, classification_level, pay_point, effective_from);
ALTER TABLE public.schads_pay_rates
  DROP CONSTRAINT IF EXISTS schads_stream_chk,
  ADD  CONSTRAINT schads_stream_chk CHECK (stream IN
    ('sacs','crisis_accommodation','family_day_care','home_care_disability','home_care_aged','legacy_placeholder')),
  DROP CONSTRAINT IF EXISTS schads_emptype_chk,
  ADD  CONSTRAINT schads_emptype_chk CHECK (employment_type IN ('full_time_part_time','casual')),
  DROP CONSTRAINT IF EXISTS schads_source_chk,
  ADD  CONSTRAINT schads_source_chk CHECK (source IN ('award_default','tenant_override','legacy'));

-- 4. Load the real award rows — DORMANT (is_active=false), for every tenant that already has SCHADS data.
INSERT INTO public.schads_pay_rates
  (tenant_id, stream, employment_type, classification_level, pay_point, description,
   base_hourly_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier,
   evening_loading, night_loading, overtime_first_2h_multiplier, overtime_after_2h_multiplier,
   sleepover_allowance, broken_shift_allowance, is_active, source, effective_from, effective_to)
SELECT t.tenant_id, v.stream, v.employment_type, v.level, v.pay_point, v.description, v.rate,
   CASE v.employment_type WHEN 'casual' THEN 1.40  ELSE 1.50  END,
   CASE v.employment_type WHEN 'casual' THEN 1.80  ELSE 2.00  END,
   CASE v.employment_type WHEN 'casual' THEN 2.20  ELSE 2.50  END,
   CASE v.employment_type WHEN 'casual' THEN 0.10  ELSE 0.125 END,
   CASE v.employment_type WHEN 'casual' THEN 0.12  ELSE 0.15  END,
   CASE v.employment_type WHEN 'casual' THEN 1.40  ELSE 1.50  END,
   CASE v.employment_type WHEN 'casual' THEN 1.80  ELSE 2.00  END,
   62.87, 21.81, false, 'award_default', DATE '2026-07-01', DATE '2027-06-30'
FROM (SELECT DISTINCT tenant_id FROM public.schads_pay_rates) t
CROSS JOIN (VALUES
  ('sacs','full_time_part_time',1,1,'Level 1 - pay point 1',27.55),
  ('sacs','full_time_part_time',1,2,'Level 1 - pay point 2',28.44),
  ('sacs','full_time_part_time',1,3,'Level 1 - pay point 3',29.45),
  ('sacs','full_time_part_time',2,1,'Level 2 - pay point 1',36.22),
  ('sacs','full_time_part_time',2,2,'Level 2 - pay point 2',37.36),
  ('sacs','full_time_part_time',2,3,'Level 2 - pay point 3',38.5),
  ('sacs','full_time_part_time',2,4,'Level 2 - pay point 4',39.53),
  ('sacs','full_time_part_time',3,1,'Level 3 - pay point 1',40.49),
  ('sacs','full_time_part_time',3,2,'Level 3 - pay point 2',41.66),
  ('sacs','full_time_part_time',3,3,'Level 3 - pay point 3',42.55),
  ('sacs','full_time_part_time',3,4,'Level 3 - pay point 4',43.42),
  ('sacs','full_time_part_time',4,1,'Level 4 - pay point 1',46.7),
  ('sacs','full_time_part_time',4,2,'Level 4 - pay point 2',47.92),
  ('sacs','full_time_part_time',4,3,'Level 4 - pay point 3',49.16),
  ('sacs','full_time_part_time',4,4,'Level 4 - pay point 4',50.25),
  ('sacs','full_time_part_time',5,1,'Level 5 - pay point 1',53.43),
  ('sacs','full_time_part_time',5,2,'Level 5 - pay point 2',54.58),
  ('sacs','full_time_part_time',5,3,'Level 5 - pay point 3',55.85),
  ('sacs','full_time_part_time',6,1,'Level 6 - pay point 1',58.37),
  ('sacs','full_time_part_time',6,2,'Level 6 - pay point 2',59.66),
  ('sacs','full_time_part_time',6,3,'Level 6 - pay point 3',60.95),
  ('sacs','full_time_part_time',7,1,'Level 7 - pay point 1',63.13),
  ('sacs','full_time_part_time',7,2,'Level 7 - pay point 2',64.46),
  ('sacs','full_time_part_time',7,3,'Level 7 - pay point 3',65.77),
  ('sacs','full_time_part_time',8,1,'Level 8 - pay point 1',68.49),
  ('sacs','full_time_part_time',8,2,'Level 8 - pay point 2',69.84),
  ('sacs','full_time_part_time',8,3,'Level 8 - pay point 3',71.19),
  ('sacs','casual',1,1,'Level 1 - pay point 1',34.44),
  ('sacs','casual',1,2,'Level 1 - pay point 2',35.55),
  ('sacs','casual',1,3,'Level 1 - pay point 3',36.81),
  ('sacs','casual',2,1,'Level 2 - pay point 1',45.28),
  ('sacs','casual',2,2,'Level 2 - pay point 2',46.7),
  ('sacs','casual',2,3,'Level 2 - pay point 3',48.13),
  ('sacs','casual',2,4,'Level 2 - pay point 4',49.41),
  ('sacs','casual',3,1,'Level 3 - pay point 1',50.61),
  ('sacs','casual',3,2,'Level 3 - pay point 2',52.08),
  ('sacs','casual',3,3,'Level 3 - pay point 3',53.19),
  ('sacs','casual',3,4,'Level 3 - pay point 4',54.28),
  ('sacs','casual',4,1,'Level 4 - pay point 1',58.38),
  ('sacs','casual',4,2,'Level 4 - pay point 2',59.9),
  ('sacs','casual',4,3,'Level 4 - pay point 3',61.45),
  ('sacs','casual',4,4,'Level 4 - pay point 4',62.81),
  ('sacs','casual',5,1,'Level 5 - pay point 1',66.79),
  ('sacs','casual',5,2,'Level 5 - pay point 2',68.23),
  ('sacs','casual',5,3,'Level 5 - pay point 3',69.81),
  ('sacs','casual',6,1,'Level 6 - pay point 1',72.96),
  ('sacs','casual',6,2,'Level 6 - pay point 2',74.58),
  ('sacs','casual',6,3,'Level 6 - pay point 3',76.19),
  ('sacs','casual',7,1,'Level 7 - pay point 1',78.91),
  ('sacs','casual',7,2,'Level 7 - pay point 2',80.58),
  ('sacs','casual',7,3,'Level 7 - pay point 3',82.21),
  ('sacs','casual',8,1,'Level 8 - pay point 1',85.61),
  ('sacs','casual',8,2,'Level 8 - pay point 2',87.3),
  ('sacs','casual',8,3,'Level 8 - pay point 3',88.99),
  ('crisis_accommodation','full_time_part_time',1,1,'Level 1 - pay point 1',40.49),
  ('crisis_accommodation','full_time_part_time',1,2,'Level 1 - pay point 2',41.66),
  ('crisis_accommodation','full_time_part_time',1,3,'Level 1 - pay point 3',42.55),
  ('crisis_accommodation','full_time_part_time',1,4,'Level 1 - pay point 4',43.42),
  ('crisis_accommodation','full_time_part_time',2,1,'Level 2 - pay point 1',46.7),
  ('crisis_accommodation','full_time_part_time',2,2,'Level 2 - pay point 2',47.92),
  ('crisis_accommodation','full_time_part_time',2,3,'Level 2 - pay point 3',49.16),
  ('crisis_accommodation','full_time_part_time',2,4,'Level 2 - pay point 4',50.25),
  ('crisis_accommodation','full_time_part_time',3,1,'Level 3 - pay point 1',53.43),
  ('crisis_accommodation','full_time_part_time',3,2,'Level 3 - pay point 2',54.58),
  ('crisis_accommodation','full_time_part_time',3,3,'Level 3 - pay point 3',55.85),
  ('crisis_accommodation','full_time_part_time',4,1,'Level 4 - pay point 1',58.37),
  ('crisis_accommodation','full_time_part_time',4,2,'Level 4 - pay point 2',59.66),
  ('crisis_accommodation','full_time_part_time',4,3,'Level 4 - pay point 3',60.95),
  ('crisis_accommodation','casual',1,1,'Level 1 - pay point 1',50.61),
  ('crisis_accommodation','casual',1,2,'Level 1 - pay point 2',52.08),
  ('crisis_accommodation','casual',1,3,'Level 1 - pay point 3',53.19),
  ('crisis_accommodation','casual',1,4,'Level 1 - pay point 4',54.28),
  ('crisis_accommodation','casual',2,1,'Level 2 - pay point 1',58.38),
  ('crisis_accommodation','casual',2,2,'Level 2 - pay point 2',59.9),
  ('crisis_accommodation','casual',2,3,'Level 2 - pay point 3',61.45),
  ('crisis_accommodation','casual',2,4,'Level 2 - pay point 4',62.81),
  ('crisis_accommodation','casual',3,1,'Level 3 - pay point 1',66.79),
  ('crisis_accommodation','casual',3,2,'Level 3 - pay point 2',68.23),
  ('crisis_accommodation','casual',3,3,'Level 3 - pay point 3',69.81),
  ('crisis_accommodation','casual',4,1,'Level 4 - pay point 1',72.96),
  ('crisis_accommodation','casual',4,2,'Level 4 - pay point 2',74.58),
  ('crisis_accommodation','casual',4,3,'Level 4 - pay point 3',76.19),
  ('family_day_care','full_time_part_time',1,1,'Level 1 - pay point 1',27.58),
  ('family_day_care','full_time_part_time',1,2,'Level 1 - pay point 2',28.47),
  ('family_day_care','full_time_part_time',1,3,'Level 1 - pay point 3',29.5),
  ('family_day_care','full_time_part_time',1,4,'Level 1 - pay point 4',30.49),
  ('family_day_care','full_time_part_time',2,1,'Level 2 - pay point 1',31.36),
  ('family_day_care','full_time_part_time',2,2,'Level 2 - pay point 2',32.38),
  ('family_day_care','full_time_part_time',2,3,'Level 2 - pay point 3',33.41),
  ('family_day_care','full_time_part_time',2,4,'Level 2 - pay point 4',34.2),
  ('family_day_care','full_time_part_time',3,1,'Level 3 - pay point 1',35.07),
  ('family_day_care','full_time_part_time',3,2,'Level 3 - pay point 2',36.16),
  ('family_day_care','full_time_part_time',3,3,'Level 3 - pay point 3',37.28),
  ('family_day_care','full_time_part_time',3,4,'Level 3 - pay point 4',38.3),
  ('family_day_care','full_time_part_time',4,1,'Level 4 - pay point 1',39.41),
  ('family_day_care','full_time_part_time',4,2,'Level 4 - pay point 2',39.83),
  ('family_day_care','full_time_part_time',4,3,'Level 4 - pay point 3',40.76),
  ('family_day_care','full_time_part_time',4,4,'Level 4 - pay point 4',41.43),
  ('family_day_care','full_time_part_time',5,1,'Level 5 - pay point 1',44.4),
  ('family_day_care','full_time_part_time',5,2,'Level 5 - pay point 2',45.62),
  ('family_day_care','full_time_part_time',5,3,'Level 5 - pay point 3',46.87),
  ('family_day_care','full_time_part_time',5,4,'Level 5 - pay point 4',48.09),
  ('family_day_care','casual',1,1,'Level 1 - pay point 1',34.48),
  ('family_day_care','casual',1,2,'Level 1 - pay point 2',35.59),
  ('family_day_care','casual',1,3,'Level 1 - pay point 3',36.88),
  ('family_day_care','casual',1,4,'Level 1 - pay point 4',38.11),
  ('family_day_care','casual',2,1,'Level 2 - pay point 1',39.2),
  ('family_day_care','casual',2,2,'Level 2 - pay point 2',40.48),
  ('family_day_care','casual',2,3,'Level 2 - pay point 3',41.76),
  ('family_day_care','casual',2,4,'Level 2 - pay point 4',42.75),
  ('family_day_care','casual',3,1,'Level 3 - pay point 1',43.84),
  ('family_day_care','casual',3,2,'Level 3 - pay point 2',45.2),
  ('family_day_care','casual',3,3,'Level 3 - pay point 3',46.6),
  ('family_day_care','casual',3,4,'Level 3 - pay point 4',47.88),
  ('family_day_care','casual',4,1,'Level 4 - pay point 1',49.26),
  ('family_day_care','casual',4,2,'Level 4 - pay point 2',49.79),
  ('family_day_care','casual',4,3,'Level 4 - pay point 3',50.95),
  ('family_day_care','casual',4,4,'Level 4 - pay point 4',51.79),
  ('family_day_care','casual',5,1,'Level 5 - pay point 1',55.5),
  ('family_day_care','casual',5,2,'Level 5 - pay point 2',57.03),
  ('family_day_care','casual',5,3,'Level 5 - pay point 3',58.59),
  ('family_day_care','casual',5,4,'Level 5 - pay point 4',60.11),
  ('home_care_disability','full_time_part_time',1,1,'Disability care - Level 1 - pay point 1',27.28),
  ('home_care_disability','full_time_part_time',2,1,'Disability care - Level 2 - pay point 1',28.86),
  ('home_care_disability','full_time_part_time',2,2,'Disability care - Level 2 - pay point 2',29.06),
  ('home_care_disability','full_time_part_time',3,1,'Disability care - Level 3 - pay point 1',29.45),
  ('home_care_disability','full_time_part_time',3,2,'Disability care - Level 3 - pay point 2',30.36),
  ('home_care_disability','full_time_part_time',4,1,'Disability care - Level 4 - pay point 1',32.13),
  ('home_care_disability','full_time_part_time',4,2,'Disability care - Level 4 - pay point 2',32.77),
  ('home_care_disability','full_time_part_time',5,1,'Disability care - Level 5 - pay point 1',34.45),
  ('home_care_disability','full_time_part_time',5,2,'Disability care - Level 5 - pay point 2',35.81),
  ('home_care_aged','full_time_part_time',1,1,'Aged care - Level 1 - Introductory',32.61),
  ('home_care_aged','full_time_part_time',2,1,'Aged care - Level 2 - Home carer',34.42),
  ('home_care_aged','full_time_part_time',3,1,'Aged care - Level 3 - Qualified',36.23),
  ('home_care_aged','full_time_part_time',4,1,'Aged care - Level 4 - Senior',37.68),
  ('home_care_aged','full_time_part_time',5,1,'Aged care - Level 5 - Specialist',39.13),
  ('home_care_aged','full_time_part_time',6,1,'Aged care - Level 6 - Team leader',40.58),
  ('home_care_disability','casual',1,1,'Disability care - Level 1 - pay point 1',34.1),
  ('home_care_disability','casual',2,1,'Disability care - Level 2 - pay point 1',36.08),
  ('home_care_disability','casual',2,2,'Disability care - Level 2 - pay point 2',36.33),
  ('home_care_disability','casual',3,1,'Disability care - Level 3 - pay point 1',36.81),
  ('home_care_disability','casual',3,2,'Disability care - Level 3 - pay point 2',37.95),
  ('home_care_disability','casual',4,1,'Disability care - Level 4 - pay point 1',40.16),
  ('home_care_disability','casual',4,2,'Disability care - Level 4 - pay point 2',40.96),
  ('home_care_disability','casual',5,1,'Disability care - Level 5 - pay point 1',43.06),
  ('home_care_disability','casual',5,2,'Disability care - Level 5 - pay point 2',44.76),
  ('home_care_aged','casual',1,1,'Aged care - Level 1 - Introductory',40.76),
  ('home_care_aged','casual',2,1,'Aged care - Level 2 - Home carer',43.03),
  ('home_care_aged','casual',3,1,'Aged care - Level 3 - Qualified',45.29),
  ('home_care_aged','casual',4,1,'Aged care - Level 4 - Senior',47.1),
  ('home_care_aged','casual',5,1,'Aged care - Level 5 - Specialist',48.91),
  ('home_care_aged','casual',6,1,'Aged care - Level 6 - Team leader',50.73)
) AS v(stream, employment_type, level, pay_point, description, rate)
ON CONFLICT ON CONSTRAINT schads_pay_rates_uniq DO NOTHING;
