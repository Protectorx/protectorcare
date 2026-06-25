-- ─────────────────────────────────────────────────────────────────────
-- Create the care_plans table.
--
-- Background: this table is referenced by ndis_service_bookings, indexed
-- and ALTERed by several later migrations, and described in
-- src/integrations/supabase/types.ts — but no migration ever actually
-- creates it. Lovable's live preview DB had it (created manually in the
-- dashboard) and the missing CREATE TABLE was never captured in a
-- migration. This file backfills that gap so the migration set is
-- self-contained and can be applied from scratch to a clean project.
-- ─────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.care_plans (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id                uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  plan_type                text NOT NULL DEFAULT 'ndis',
  segment                  text NOT NULL DEFAULT 'ndis',
  status                   text NOT NULL DEFAULT 'active',
  plan_start_date          date NOT NULL DEFAULT CURRENT_DATE,
  plan_end_date            date NOT NULL DEFAULT (CURRENT_DATE + INTERVAL '1 year'),
  total_budget             numeric NOT NULL DEFAULT 0,
  ndis_number              text,
  plan_manager             text,
  support_coordinator      text,
  hcp_level                integer,
  uploaded_document_path   text,
  ai_extracted_data        jsonb,
  extracted_at             timestamptz,
  extraction_status        text,
  extraction_confidence    numeric,
  notes                    text,
  is_demo_data             boolean NOT NULL DEFAULT false,
  created_by               uuid,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.care_plans ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for care_plans"
  ON public.care_plans
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_care_plans_tenant ON public.care_plans (tenant_id);
CREATE INDEX IF NOT EXISTS idx_care_plans_client ON public.care_plans (client_id);
CREATE INDEX IF NOT EXISTS idx_care_plans_status ON public.care_plans (tenant_id, status);
