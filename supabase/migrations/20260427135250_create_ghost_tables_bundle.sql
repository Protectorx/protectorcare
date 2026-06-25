-- ─────────────────────────────────────────────────────────────────────
-- BACKFILL: bundle of remaining ghost tables
--
-- Same pattern as care_plans, care_plan_goals, client_contacts: these
-- tables are referenced by later migrations and/or described in
-- src/integrations/supabase/types.ts, but no migration ever creates
-- them. Bundled together to avoid iterating on push errors one-by-one.
--
-- Schemas inferred from generated TypeScript types. Tenant-isolation
-- RLS pattern matches the rest of the project. The later migration
-- 20260427135302 does its own ADD COLUMN/DROP COLUMN/ADD CONSTRAINT
-- on most of these, so we only need the table to exist with the
-- non-renamed core columns; the later migration handles the rest.
-- ─────────────────────────────────────────────────────────────────────

-- ─── childcare_family_ccs_profiles ───────────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_family_ccs_profiles (
  id                              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  enrolment_id                    uuid NOT NULL,
  guardian_id                     uuid,
  income_year                     text NOT NULL,
  family_income_cents             numeric NOT NULL DEFAULT 0,
  activity_hours_per_fortnight    numeric NOT NULL DEFAULT 0,
  activity_test_band              text NOT NULL DEFAULT 'unset',
  cwa_reference                   text,
  cwa_signed_at                   timestamptz,
  status                          text NOT NULL DEFAULT 'active',
  deleted_at                      timestamptz,
  created_at                      timestamptz NOT NULL DEFAULT now(),
  updated_at                      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.childcare_family_ccs_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for childcare_family_ccs_profiles"
  ON public.childcare_family_ccs_profiles FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS idx_ccs_profiles_tenant ON public.childcare_family_ccs_profiles (tenant_id);
CREATE INDEX IF NOT EXISTS idx_ccs_profiles_enrolment ON public.childcare_family_ccs_profiles (enrolment_id);

-- ─── childcare_ccs_claim_queue ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_ccs_claim_queue (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  centre_id           uuid NOT NULL,
  enrolment_id        uuid NOT NULL,
  booking_id          uuid NOT NULL,
  attendance_id       uuid,
  week_start          date NOT NULL,
  hours_attended      numeric NOT NULL DEFAULT 0,
  absence_code        text,
  hourly_fee_cents    numeric NOT NULL DEFAULT 0,
  ccs_percent         numeric NOT NULL DEFAULT 0,
  ccs_subsidy_cents   numeric NOT NULL DEFAULT 0,
  parent_gap_cents    numeric NOT NULL DEFAULT 0,
  status              text NOT NULL DEFAULT 'pending',
  submitted_at        timestamptz,
  ccs_response        jsonb,
  ccs_error_code      text,
  ccs_error_message   text,
  retry_count         integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.childcare_ccs_claim_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for childcare_ccs_claim_queue"
  ON public.childcare_ccs_claim_queue FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS idx_ccs_queue_tenant ON public.childcare_ccs_claim_queue (tenant_id);
CREATE INDEX IF NOT EXISTS idx_ccs_queue_status ON public.childcare_ccs_claim_queue (tenant_id, status);

-- ─── childcare_daily_reports ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_daily_reports (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  enrolment_id       uuid NOT NULL,
  attendance_id      uuid,
  report_date        date NOT NULL,
  meals              jsonb NOT NULL DEFAULT '[]'::jsonb,
  sleeps             jsonb NOT NULL DEFAULT '[]'::jsonb,
  nappies            jsonb NOT NULL DEFAULT '[]'::jsonb,
  toileting          jsonb NOT NULL DEFAULT '[]'::jsonb,
  activities         jsonb NOT NULL DEFAULT '[]'::jsonb,
  mood               text,
  educator_notes     text,
  photo_urls         text NOT NULL DEFAULT '',
  status             text NOT NULL DEFAULT 'draft',
  published_at       timestamptz,
  published_by       text,
  parent_viewed_at   timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.childcare_daily_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for childcare_daily_reports"
  ON public.childcare_daily_reports FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS idx_daily_reports_tenant ON public.childcare_daily_reports (tenant_id);

-- ─── childcare_parent_dd_authorisations ──────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_parent_dd_authorisations (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  enrolment_id             uuid,
  guardian_id              uuid,
  account_holder_name      text NOT NULL,
  bsb                      text,
  account_last4            text,
  basiq_user_id            uuid,
  basiq_account_id         uuid,
  authorised_at            timestamptz NOT NULL DEFAULT now(),
  authorised_ip            text NOT NULL DEFAULT '',
  authorised_user_agent    text,
  status                   text NOT NULL DEFAULT 'active',
  revoked_at               timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.childcare_parent_dd_authorisations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for childcare_parent_dd_authorisations"
  ON public.childcare_parent_dd_authorisations FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS idx_dd_auth_tenant ON public.childcare_parent_dd_authorisations (tenant_id);

-- ─── tenant_ccss_credentials ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tenant_ccss_credentials (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id                uuid NOT NULL,
  software_id              uuid NOT NULL,
  environment              text NOT NULL DEFAULT 'production',
  key_fingerprint          text,
  key_expiry               date,
  public_key_jwk           jsonb,
  private_key_secret_id    uuid,
  last_authenticated_at    timestamptz,
  status                   text NOT NULL DEFAULT 'active',
  created_by               text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenant_ccss_credentials ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for tenant_ccss_credentials"
  ON public.tenant_ccss_credentials FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS idx_ccss_creds_tenant ON public.tenant_ccss_credentials (tenant_id);

-- ─── ndis_funding_categories (referenced only by types.ts) ──────────
CREATE TABLE IF NOT EXISTS public.ndis_funding_categories (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  care_plan_id          uuid NOT NULL REFERENCES public.care_plans(id) ON DELETE CASCADE,
  category_name         text NOT NULL,
  allocated_amount      numeric NOT NULL DEFAULT 0,
  spent_amount          numeric NOT NULL DEFAULT 0,
  alert_threshold_pct   numeric NOT NULL DEFAULT 80,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ndis_funding_categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for ndis_funding_categories"
  ON public.ndis_funding_categories FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS idx_funding_cats_tenant ON public.ndis_funding_categories (tenant_id);
CREATE INDEX IF NOT EXISTS idx_funding_cats_plan ON public.ndis_funding_categories (care_plan_id);

-- ─── childcare_ccs_activity_bands (reference table, no tenant) ──────
CREATE TABLE IF NOT EXISTS public.childcare_ccs_activity_bands (
  id                              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  band_code                       text NOT NULL UNIQUE,
  hours_lower                     numeric NOT NULL DEFAULT 0,
  hours_upper                     numeric,
  subsidised_hours_per_fortnight  numeric NOT NULL DEFAULT 0
);
ALTER TABLE public.childcare_ccs_activity_bands ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Read activity bands" ON public.childcare_ccs_activity_bands
  FOR SELECT TO authenticated USING (true);

-- ─── childcare_ccs_rate_table (reference table, no tenant) ──────────
CREATE TABLE IF NOT EXISTS public.childcare_ccs_rate_table (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_type          text NOT NULL,
  effective_from        date NOT NULL,
  income_lower_cents    numeric NOT NULL DEFAULT 0,
  income_upper_cents    numeric,
  ccs_percent           numeric NOT NULL DEFAULT 0,
  hourly_cap_cents      numeric NOT NULL DEFAULT 0,
  notes                 text
);
ALTER TABLE public.childcare_ccs_rate_table ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Read CCS rate table" ON public.childcare_ccs_rate_table
  FOR SELECT TO authenticated USING (true);
