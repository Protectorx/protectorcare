-- Phase 2: Incidents, Medications, eMAR
-- Phase 3: Rostering tables
-- Phase 5: Attendance enhancements
-- Phase 6: Family Portal & Comms

CREATE TABLE public.incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  shift_id uuid REFERENCES public.client_shifts(id),
  employee_id uuid REFERENCES public.employees(id),
  incident_type text NOT NULL DEFAULT 'other',
  severity text NOT NULL DEFAULT 'low',
  description text NOT NULL,
  immediate_action_taken text,
  reported_to text,
  reported_at timestamptz DEFAULT now(),
  follow_up_required boolean DEFAULT false,
  follow_up_notes text,
  status text NOT NULL DEFAULT 'open',
  resolution_date date,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.incidents ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for incidents" ON public.incidents
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE TABLE public.medications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  medication_name text NOT NULL,
  dosage text,
  frequency text,
  route text,
  prescriber text,
  start_date date,
  end_date date,
  instructions text,
  is_prn boolean DEFAULT false,
  is_active boolean DEFAULT true,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.medications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for medications" ON public.medications
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE TABLE public.emar_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  medication_id uuid NOT NULL REFERENCES public.medications(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  shift_id uuid REFERENCES public.client_shifts(id),
  employee_id uuid REFERENCES public.employees(id),
  scheduled_time timestamptz,
  administered_at timestamptz,
  status text NOT NULL DEFAULT 'pending',
  refusal_reason text,
  notes text,
  witness_employee_id uuid REFERENCES public.employees(id),
  created_at timestamptz DEFAULT now()
);
ALTER TABLE public.emar_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for emar_records" ON public.emar_records
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

ALTER TABLE public.client_attendance
  ADD COLUMN IF NOT EXISTS geofence_radius integer,
  ADD COLUMN IF NOT EXISTS geofence_lat double precision,
  ADD COLUMN IF NOT EXISTS geofence_lng double precision,
  ADD COLUMN IF NOT EXISTS is_within_geofence boolean,
  ADD COLUMN IF NOT EXISTS break_start timestamptz,
  ADD COLUMN IF NOT EXISTS break_end timestamptz,
  ADD COLUMN IF NOT EXISTS break_duration_minutes integer,
  ADD COLUMN IF NOT EXISTS client_signature_url text;

ALTER TABLE public.client_shifts
  ADD COLUMN IF NOT EXISTS mileage_km numeric,
  ADD COLUMN IF NOT EXISTS mileage_verified boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS allowances_json jsonb DEFAULT '{}';

CREATE TABLE public.roster_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  name text NOT NULL,
  recurrence_pattern text NOT NULL DEFAULT 'weekly',
  is_active boolean DEFAULT true,
  created_by uuid,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.roster_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for roster_templates" ON public.roster_templates
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE TABLE public.roster_template_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.roster_templates(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  client_id uuid REFERENCES public.clients(id),
  employee_id uuid REFERENCES public.employees(id),
  day_of_week integer NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  created_at timestamptz DEFAULT now()
);
ALTER TABLE public.roster_template_shifts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for roster_template_shifts" ON public.roster_template_shifts
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE TABLE public.shift_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  shift_id uuid NOT NULL REFERENCES public.client_shifts(id) ON DELETE CASCADE,
  offered_to_employee_id uuid NOT NULL REFERENCES public.employees(id),
  status text NOT NULL DEFAULT 'pending',
  offered_at timestamptz DEFAULT now(),
  responded_at timestamptz
);
ALTER TABLE public.shift_offers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for shift_offers" ON public.shift_offers
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE TABLE public.carer_skills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  skill_type text NOT NULL,
  certification_date date,
  expiry_date date,
  created_at timestamptz DEFAULT now()
);
ALTER TABLE public.carer_skills ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for carer_skills" ON public.carer_skills
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE TABLE public.family_portal_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  email text NOT NULL,
  name text NOT NULL,
  relationship text,
  access_token text,
  last_login timestamptz,
  is_active boolean DEFAULT true,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.family_portal_users ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for family_portal_users" ON public.family_portal_users
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE TABLE public.shift_change_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  shift_id uuid NOT NULL REFERENCES public.client_shifts(id) ON DELETE CASCADE,
  notification_type text NOT NULL,
  recipient_type text NOT NULL,
  recipient_id uuid,
  channel text NOT NULL DEFAULT 'in_app',
  sent_at timestamptz DEFAULT now(),
  message text
);
ALTER TABLE public.shift_change_notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for shift_change_notifications" ON public.shift_change_notifications
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));