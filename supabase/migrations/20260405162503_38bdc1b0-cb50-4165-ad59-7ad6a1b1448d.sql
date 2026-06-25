
-- 1. Automation logs table for persistent failure tracking
CREATE TABLE IF NOT EXISTS public.automation_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  chain_name text NOT NULL,
  status text NOT NULL DEFAULT 'success',
  trigger_data jsonb,
  result_data jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.automation_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant members can view automation logs"
  ON public.automation_logs FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant members can insert automation logs"
  ON public.automation_logs FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX idx_automation_logs_tenant_created ON public.automation_logs(tenant_id, created_at DESC);
CREATE INDEX idx_automation_logs_status ON public.automation_logs(tenant_id, status);

-- 2. Invoice source deduplication (database-level enforcement)
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_source_dedup
  ON public.invoices(tenant_id, source_type, source_id)
  WHERE deleted_at IS NULL AND source_type IS NOT NULL AND source_id IS NOT NULL;

-- 3. Add requires_review column to incidents for mandatory review on critical/high severity
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS requires_review boolean NOT NULL DEFAULT false;
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS reviewed_by uuid;

-- Auto-set requires_review for high/critical incidents
CREATE OR REPLACE FUNCTION public.auto_flag_incident_review()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.severity IN ('critical', 'high') THEN
    NEW.requires_review := true;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_incident_auto_review
  BEFORE INSERT OR UPDATE OF severity ON public.incidents
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_flag_incident_review();

-- 4. RLS on auditor_assignments — enforce tenant isolation
CREATE POLICY "Tenant members can view auditor assignments"
  ON public.auditor_assignments FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant admins can manage auditor assignments"
  ON public.auditor_assignments FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant admins can update auditor assignments"
  ON public.auditor_assignments FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
