
-- Add new compliance columns to shift_compliance_records
ALTER TABLE public.shift_compliance_records
  ADD COLUMN IF NOT EXISTS client_condition_start TEXT,
  ADD COLUMN IF NOT EXISTS client_condition_start_notes TEXT,
  ADD COLUMN IF NOT EXISTS client_condition_end TEXT,
  ADD COLUMN IF NOT EXISTS client_condition_end_notes TEXT,
  ADD COLUMN IF NOT EXISTS service_types JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS service_delivery_data JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS worker_signature TEXT,
  ADD COLUMN IF NOT EXISTS pre_shift_verified BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS duration_variance_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS handover_notes TEXT,
  ADD COLUMN IF NOT EXISTS immediate_risks_identified BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS immediate_risks_notes TEXT,
  ADD COLUMN IF NOT EXISTS incident_behavioural BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS incident_behavioural_desc TEXT,
  ADD COLUMN IF NOT EXISTS incident_medication BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS incident_medication_desc TEXT,
  ADD COLUMN IF NOT EXISTS incident_environmental BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS incident_environmental_desc TEXT,
  ADD COLUMN IF NOT EXISTS shift_variation TEXT,
  ADD COLUMN IF NOT EXISTS exit_tasks_summary TEXT,
  ADD COLUMN IF NOT EXISTS guardian_acknowledged BOOLEAN DEFAULT false;

-- Add pre_shift_completed_at to client_shifts
ALTER TABLE public.client_shifts
  ADD COLUMN IF NOT EXISTS pre_shift_completed_at TIMESTAMPTZ;

-- Create shift_service_entries table for per-service-type documentation
CREATE TABLE IF NOT EXISTS public.shift_service_entries (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  shift_id UUID NOT NULL REFERENCES public.client_shifts(id) ON DELETE CASCADE,
  compliance_record_id UUID REFERENCES public.shift_compliance_records(id) ON DELETE CASCADE,
  service_type TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.shift_service_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for shift_service_entries"
  ON public.shift_service_entries
  FOR ALL
  TO authenticated
  USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));
