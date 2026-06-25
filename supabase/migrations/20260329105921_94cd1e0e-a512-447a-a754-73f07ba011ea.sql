
-- =============================================
-- NDIS COMPLIANCE ENFORCEMENT ENGINE
-- =============================================

-- 1. Compliance checklist templates (per tenant)
CREATE TABLE public.compliance_checklists (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  name TEXT NOT NULL,
  description TEXT,
  is_default BOOLEAN DEFAULT false,
  is_active BOOLEAN DEFAULT true,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Individual checklist items (what must be completed)
CREATE TABLE public.compliance_checklist_items (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  checklist_id UUID NOT NULL REFERENCES public.compliance_checklists(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  label TEXT NOT NULL,
  description TEXT,
  item_type TEXT NOT NULL DEFAULT 'checkbox', -- checkbox, text, photo, signature, select
  is_mandatory BOOLEAN DEFAULT true,
  requires_photo BOOLEAN DEFAULT false,
  requires_notes BOOLEAN DEFAULT false,
  condition_trigger TEXT, -- e.g. 'incident' means only show if incident occurred
  sort_order INTEGER DEFAULT 0,
  options JSONB, -- for select type: ["option1", "option2"]
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Shift compliance records (per shift instance)
CREATE TABLE public.shift_compliance_records (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  shift_id UUID NOT NULL REFERENCES public.client_shifts(id) ON DELETE CASCADE,
  checklist_id UUID NOT NULL REFERENCES public.compliance_checklists(id),
  employee_id UUID NOT NULL REFERENCES public.employees(id),
  client_id UUID NOT NULL REFERENCES public.clients(id),
  status TEXT NOT NULL DEFAULT 'pending', -- pending, in_progress, completed, escalated
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  escalated_at TIMESTAMPTZ,
  escalation_reason TEXT,
  has_incident BOOLEAN DEFAULT false,
  incident_description TEXT,
  overall_notes TEXT,
  signature_data TEXT, -- base64 signature
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Individual item responses (what was actually filled)
CREATE TABLE public.shift_compliance_responses (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  compliance_record_id UUID NOT NULL REFERENCES public.shift_compliance_records(id) ON DELETE CASCADE,
  checklist_item_id UUID NOT NULL REFERENCES public.compliance_checklist_items(id),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  is_completed BOOLEAN DEFAULT false,
  text_value TEXT,
  photo_path TEXT,
  selected_option TEXT,
  completed_at TIMESTAMPTZ,
  completed_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Compliance escalations
CREATE TABLE public.compliance_escalations (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  shift_id UUID NOT NULL REFERENCES public.client_shifts(id),
  compliance_record_id UUID REFERENCES public.shift_compliance_records(id),
  employee_id UUID NOT NULL REFERENCES public.employees(id),
  escalation_type TEXT NOT NULL DEFAULT 'incomplete', -- incomplete, overdue, incident, override_request
  reason TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium', -- low, medium, high, critical
  status TEXT NOT NULL DEFAULT 'open', -- open, acknowledged, resolved
  notified_users JSONB DEFAULT '[]',
  resolved_by UUID,
  resolved_at TIMESTAMPTZ,
  resolution_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Shift notes (NDIS-specific structured notes)
CREATE TABLE public.shift_notes (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  shift_id UUID NOT NULL REFERENCES public.client_shifts(id) ON DELETE CASCADE,
  compliance_record_id UUID REFERENCES public.shift_compliance_records(id),
  employee_id UUID NOT NULL REFERENCES public.employees(id),
  client_id UUID NOT NULL REFERENCES public.clients(id),
  note_type TEXT NOT NULL DEFAULT 'general', -- general, care, incident, handover, medication, behaviour
  content TEXT NOT NULL,
  is_mandatory BOOLEAN DEFAULT false,
  photo_paths JSONB DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================
-- INDEXES
-- =============================================
CREATE INDEX idx_compliance_checklists_tenant ON public.compliance_checklists(tenant_id);
CREATE INDEX idx_compliance_checklist_items_checklist ON public.compliance_checklist_items(checklist_id);
CREATE INDEX idx_shift_compliance_records_shift ON public.shift_compliance_records(shift_id);
CREATE INDEX idx_shift_compliance_records_tenant_status ON public.shift_compliance_records(tenant_id, status);
CREATE INDEX idx_shift_compliance_responses_record ON public.shift_compliance_responses(compliance_record_id);
CREATE INDEX idx_compliance_escalations_tenant_status ON public.compliance_escalations(tenant_id, status);
CREATE INDEX idx_compliance_escalations_shift ON public.compliance_escalations(shift_id);
CREATE INDEX idx_shift_notes_shift ON public.shift_notes(shift_id);
CREATE INDEX idx_shift_notes_tenant ON public.shift_notes(tenant_id);

-- =============================================
-- RLS POLICIES
-- =============================================
ALTER TABLE public.compliance_checklists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_checklist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_compliance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_compliance_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_notes ENABLE ROW LEVEL SECURITY;

-- compliance_checklists
CREATE POLICY "Tenant isolation for compliance_checklists" ON public.compliance_checklists
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- compliance_checklist_items
CREATE POLICY "Tenant isolation for compliance_checklist_items" ON public.compliance_checklist_items
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- shift_compliance_records
CREATE POLICY "Tenant isolation for shift_compliance_records" ON public.shift_compliance_records
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- shift_compliance_responses
CREATE POLICY "Tenant isolation for shift_compliance_responses" ON public.shift_compliance_responses
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- compliance_escalations
CREATE POLICY "Tenant isolation for compliance_escalations" ON public.compliance_escalations
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- shift_notes
CREATE POLICY "Tenant isolation for shift_notes" ON public.shift_notes
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- =============================================
-- ADD compliance_status to client_shifts
-- =============================================
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS compliance_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS checklist_id UUID REFERENCES public.compliance_checklists(id);
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS completion_blocked BOOLEAN DEFAULT false;
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS block_reason TEXT;

-- Enable realtime for compliance escalations
ALTER PUBLICATION supabase_realtime ADD TABLE public.compliance_escalations;
ALTER PUBLICATION supabase_realtime ADD TABLE public.shift_compliance_records;
