-- Phase 0.5 — NDIS website gap-map: EXTEND existing tables (never duplicate).
-- Adds only the NDIS-website columns missing from the reuse targets, per
-- docs/ndis-website-plan-review.md. Reconciled against live columns 18 Jul 2026.
--
-- MONEY NOTE: the website plan mandates integer cents for NEW money paths. The
-- existing reused tables (budget_ledger.amount, funding_buckets.*_amount,
-- invoice_line_items.unit_price) use numeric dollars — NOT converted here (invasive,
-- breaks existing code). New money paths (reimbursements, calculator) use cents.
-- All ADDs are IF NOT EXISTS / guarded so this migration is idempotent.

BEGIN;

-- ── A. Enum types (guarded — CREATE TYPE has no IF NOT EXISTS) ────────────────
DO $$ BEGIN CREATE TYPE public.plan_management_type AS ENUM
  ('self_managed','plan_managed','ndia_managed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.ndis_support_category AS ENUM (
  'core_daily_activities','core_consumables','core_social_community','core_transport',
  'cb_support_coordination','cb_improved_daily_living','cb_improved_living_arrangements',
  'cb_increased_social_community','cb_finding_keeping_job','cb_improved_relationships',
  'cb_improved_health_wellbeing','cb_improved_learning','cb_improved_life_choices',
  'capital_assistive_technology','capital_home_modifications','capital_sda');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.nominee_type AS ENUM
  ('plan_nominee','correspondence_nominee','guardian','informal_support');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.ndis_reportable_incident_category AS ENUM
  ('death','serious_injury','abuse_or_neglect','unlawful_sexual_or_physical_contact',
   'sexual_misconduct','unauthorised_restrictive_practice');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.ndis_gst_treatment AS ENUM
  ('gst_free','taxable','out_of_scope');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── B. clients  (= participants) ─────────────────────────────────────────────
-- Reuse: ndis_number, date_of_birth, email, phone, address, plan_manager_* already exist.
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS plan_management_type public.plan_management_type;
-- NDIS number unique per tenant (partial — ignores the many null/aged-care rows).
CREATE UNIQUE INDEX IF NOT EXISTS clients_tenant_ndis_number_uidx
  ON public.clients (tenant_id, ndis_number) WHERE ndis_number IS NOT NULL;

-- ── C. care_plans  (= ndis_plans) ────────────────────────────────────────────
-- Reuse: plan_start_date, plan_end_date, status, uploaded_document_path (=plan_document_ref).
ALTER TABLE public.care_plans
  ADD COLUMN IF NOT EXISTS management_type public.plan_management_type;

-- ── D. client_consents  (= participant_consents; append-only) ────────────────
-- Reuse: consent_type, granted_at, revoked_at already exist.
ALTER TABLE public.client_consents
  ADD COLUMN IF NOT EXISTS consent_text_version text,
  ADD COLUMN IF NOT EXISTS ip inet;

-- ── E. client_contacts  (= nominees) ─────────────────────────────────────────
-- Reuse: name, email, phone, relationship already exist.
ALTER TABLE public.client_contacts
  ADD COLUMN IF NOT EXISTS nominee_type public.nominee_type,
  ADD COLUMN IF NOT EXISTS authority_evidence_ref text;

-- ── F. incidents  (= §6 reportable-incident workflow) ────────────────────────
-- Reuse: description, immediate_action_taken, status already exist. Keep incident_type
-- (freeform) intact; add the NDIS Commission reportable-workflow fields.
ALTER TABLE public.incidents
  ADD COLUMN IF NOT EXISTS reportable_category public.ndis_reportable_incident_category,
  ADD COLUMN IF NOT EXISTS occurred_at timestamptz,
  ADD COLUMN IF NOT EXISTS location text,
  ADD COLUMN IF NOT EXISTS in_connection_with_supports boolean,
  ADD COLUMN IF NOT EXISTS witnesses text,
  ADD COLUMN IF NOT EXISTS police_reported boolean,
  ADD COLUMN IF NOT EXISTS police_reference text,
  ADD COLUMN IF NOT EXISTS notifier_name text,
  ADD COLUMN IF NOT EXISTS notifier_role text,
  ADD COLUMN IF NOT EXISTS notifier_contact text,
  ADD COLUMN IF NOT EXISTS notification_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS notified_at timestamptz,
  ADD COLUMN IF NOT EXISTS commission_reference text;

-- ── G. funding_buckets  (= plan_budgets; ledger-linked budget primitive) ─────
-- Reuse: allocated/spent/committed_amount, category_code, effective_from/until exist.
ALTER TABLE public.funding_buckets
  ADD COLUMN IF NOT EXISTS support_category public.ndis_support_category,
  ADD COLUMN IF NOT EXISTS is_stated_support boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_quoted boolean NOT NULL DEFAULT false;

-- ── H. budget_ledger  (= plan_budget_ledger; drawdown primitive) ─────────────
-- Reuse: entry_type (=direction), amount, source_type, source_id, created_at exist.
-- Add the idempotency guard the plan requires (prevents double-drawdown).
ALTER TABLE public.budget_ledger
  ADD COLUMN IF NOT EXISTS idempotency_key text;
CREATE UNIQUE INDEX IF NOT EXISTS budget_ledger_idempotency_key_uidx
  ON public.budget_ledger (idempotency_key) WHERE idempotency_key IS NOT NULL;

-- ── I. ndis_price_guide  (= ndis_support_items) ──────────────────────────────
-- Reuse: support_item_number, support_item_name, unit, price_national/remote/very_remote,
-- effective_from/to already provide point-in-time regional caps.
ALTER TABLE public.ndis_price_guide
  ADD COLUMN IF NOT EXISTS support_category public.ndis_support_category,
  ADD COLUMN IF NOT EXISTS gst_treatment public.ndis_gst_treatment;

-- ── J. invoice_line_items ────────────────────────────────────────────────────
-- Reuse: service_date, quantity, unit_price, subtotal, tax_rate exist. Add the
-- support_item_number needed for rate ≤ price-limit validation on the service date.
ALTER TABLE public.invoice_line_items
  ADD COLUMN IF NOT EXISTS support_item_number text,
  ADD COLUMN IF NOT EXISTS unit text,
  ADD COLUMN IF NOT EXISTS gst_treatment public.ndis_gst_treatment;

-- ── K. ndis_support_category_rules  (NEW — flexibility rules as data, §1.1) ──
-- Global reference (no tenant_id). Calculator AND claim validation read the SAME source.
CREATE TABLE IF NOT EXISTS public.ndis_support_category_rules (
  category          public.ndis_support_category PRIMARY KEY,
  budget_group      text NOT NULL,             -- core | capacity_building | capital
  is_flexible       boolean NOT NULL,          -- flexible with others in its group
  is_stated_locked  boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ndis_support_category_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ndis_support_category_rules FORCE ROW LEVEL SECURITY;
-- Global NDIS reference data (not tenant-scoped): broad read is intentional. The
-- plan's "no USING(true)" rule targets TENANT tables; reference tables are the
-- documented exception (CI pg_policies check should allowlist them). No write policy —
-- seeded by migration; changes go through service_role only.
DROP POLICY IF EXISTS "ndis_category_rules_read" ON public.ndis_support_category_rules;
CREATE POLICY "ndis_category_rules_read" ON public.ndis_support_category_rules
  FOR SELECT TO anon, authenticated USING (true);

INSERT INTO public.ndis_support_category_rules (category, budget_group, is_flexible, is_stated_locked) VALUES
  ('core_daily_activities','core',true,false),
  ('core_consumables','core',true,false),
  ('core_social_community','core',true,false),
  ('core_transport','core',true,false),
  ('cb_support_coordination','capacity_building',false,false),
  ('cb_improved_daily_living','capacity_building',false,false),
  ('cb_improved_living_arrangements','capacity_building',false,false),
  ('cb_increased_social_community','capacity_building',false,false),
  ('cb_finding_keeping_job','capacity_building',false,false),
  ('cb_improved_relationships','capacity_building',false,false),
  ('cb_improved_health_wellbeing','capacity_building',false,false),
  ('cb_improved_learning','capacity_building',false,false),
  ('cb_improved_life_choices','capacity_building',false,false),
  ('capital_assistive_technology','capital',false,true),
  ('capital_home_modifications','capital',false,true),
  ('capital_sda','capital',false,true)
ON CONFLICT (category) DO NOTHING;

COMMIT;

-- STILL NEW (separate create-migration, not extends): form_submissions,
-- submission_events, feedback_submissions (form-engine intake) + reimbursements
-- (integer cents) + the `ndis` schema `providers`/allocation entity. Those are
-- P1/provider-portal scope, not gap-map extends.
