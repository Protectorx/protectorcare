
-- Phase 1A: Failure + Recovery System

-- Add sync_status and compliance_status to client_shifts
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS sync_status text DEFAULT 'pending';
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS compliance_status text DEFAULT 'draft';

-- Create compliance_overrides table
CREATE TABLE public.compliance_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  shift_id uuid NOT NULL,
  override_type text NOT NULL,
  reason text NOT NULL,
  overridden_by uuid NOT NULL,
  override_used boolean DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.compliance_overrides ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for compliance_overrides"
  ON public.compliance_overrides FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Create system_escalations table
CREATE TABLE public.system_escalations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  escalation_type text NOT NULL,
  severity text NOT NULL DEFAULT 'medium',
  status text NOT NULL DEFAULT 'open',
  assigned_to uuid,
  resolved_at timestamptz,
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.system_escalations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for system_escalations"
  ON public.system_escalations FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Enable realtime for escalations
ALTER PUBLICATION supabase_realtime ADD TABLE public.system_escalations;
