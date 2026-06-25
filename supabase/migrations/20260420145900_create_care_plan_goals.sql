-- ─────────────────────────────────────────────────────────────────────
-- BACKFILL: create care_plan_goals (another ghost table)
--
-- Same situation as care_plans: referenced by client_notes via FK and
-- described in types.ts, but no migration ever creates it.
-- Schema from src/integrations/supabase/types.ts.
-- Placed BEFORE migration 20260420145911 which tries to add an FK to it.
-- ─────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.care_plan_goals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  care_plan_id    uuid NOT NULL REFERENCES public.care_plans(id) ON DELETE CASCADE,
  goal_text       text NOT NULL,
  category        text NOT NULL DEFAULT 'general',
  status          text NOT NULL DEFAULT 'active',
  target_date     date,
  progress_notes  text,
  is_demo_data    boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.care_plan_goals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for care_plan_goals"
  ON public.care_plan_goals
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_care_plan_goals_tenant    ON public.care_plan_goals (tenant_id);
CREATE INDEX IF NOT EXISTS idx_care_plan_goals_plan      ON public.care_plan_goals (care_plan_id);
CREATE INDEX IF NOT EXISTS idx_care_plan_goals_status    ON public.care_plan_goals (tenant_id, status);
