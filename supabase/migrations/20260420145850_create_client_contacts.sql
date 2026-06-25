-- ─────────────────────────────────────────────────────────────────────
-- BACKFILL: create client_contacts
--
-- Same pattern as care_plans, care_plan_goals: never created by any
-- migration, but referenced by later index migrations and described in
-- types.ts. Placed before migration 20260420145911 which indexes it.
-- ─────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.client_contacts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id      uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  name           text NOT NULL,
  relationship   text,
  email          text,
  phone          text,
  is_primary     boolean NOT NULL DEFAULT false,
  is_emergency   boolean NOT NULL DEFAULT false,
  is_demo_data   boolean NOT NULL DEFAULT false,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.client_contacts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for client_contacts"
  ON public.client_contacts
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_client_contacts_tenant ON public.client_contacts (tenant_id);
CREATE INDEX IF NOT EXISTS idx_client_contacts_client ON public.client_contacts (client_id);
