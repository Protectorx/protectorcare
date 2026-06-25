
-- Add org lifecycle columns to tenants
ALTER TABLE public.tenants 
  ADD COLUMN IF NOT EXISTS org_status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS deletion_requested_by uuid,
  ADD COLUMN IF NOT EXISTS retention_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_tenants_org_status ON public.tenants (org_status);

-- Org deletion requests table
CREATE TABLE IF NOT EXISTS public.org_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL,
  password_verified boolean NOT NULL DEFAULT false,
  name_confirmed boolean NOT NULL DEFAULT false,
  confirmed boolean NOT NULL DEFAULT false,
  grace_period_ends timestamptz,
  status text NOT NULL DEFAULT 'pending',
  execution_trace_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.org_deletion_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can view own tenant deletion requests"
  ON public.org_deletion_requests FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.has_role(auth.uid(), 'company_admin'));

CREATE POLICY "Admins can create deletion requests"
  ON public.org_deletion_requests FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.has_role(auth.uid(), 'company_admin'));

CREATE POLICY "Admins can update own tenant deletion requests"
  ON public.org_deletion_requests FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.has_role(auth.uid(), 'company_admin'));
