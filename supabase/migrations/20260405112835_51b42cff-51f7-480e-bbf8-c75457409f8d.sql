
-- Phase 2: Incident lifecycle + Australian compliance

-- Add lifecycle columns to incidents
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS assigned_to uuid REFERENCES public.employees(id);
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS investigation_notes text;
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS resolution_notes text;

-- Create client_consents table
CREATE TABLE public.client_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  consent_type text NOT NULL,
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.client_consents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for client_consents"
  ON public.client_consents FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Validation trigger: block resolving without resolution_notes and assigned_to
CREATE OR REPLACE FUNCTION public.validate_incident_resolution()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.status = 'resolved' THEN
    IF NEW.assigned_to IS NULL THEN
      RAISE EXCEPTION 'Incident must be assigned before resolving';
    END IF;
    IF NEW.resolution_notes IS NULL OR length(trim(NEW.resolution_notes)) < 20 THEN
      RAISE EXCEPTION 'Resolution notes must be at least 20 characters';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_validate_incident_resolution
  BEFORE UPDATE ON public.incidents
  FOR EACH ROW
  WHEN (NEW.status = 'resolved' AND OLD.status != 'resolved')
  EXECUTE FUNCTION public.validate_incident_resolution();
