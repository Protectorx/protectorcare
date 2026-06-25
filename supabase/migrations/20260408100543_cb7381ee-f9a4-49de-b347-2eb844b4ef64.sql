
-- =============================================
-- PHASE 1: WORKFORCE & SHIFT CONTROL
-- =============================================

-- Add geofence coordinates to clients
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS latitude double precision,
  ADD COLUMN IF NOT EXISTS longitude double precision,
  ADD COLUMN IF NOT EXISTS geofence_radius_meters integer DEFAULT 100;

-- Shift alerts (missed check-in, geofence violation, escalation)
CREATE TABLE public.shift_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  shift_id uuid REFERENCES public.client_shifts(id) ON DELETE SET NULL,
  employee_id uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  alert_type text NOT NULL DEFAULT 'missed_checkin',
  severity text NOT NULL DEFAULT 'medium',
  status text NOT NULL DEFAULT 'open',
  title text NOT NULL,
  description text,
  gps_lat double precision,
  gps_lng double precision,
  resolved_at timestamptz,
  resolved_by uuid,
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_shift_alerts_tenant ON public.shift_alerts(tenant_id);
CREATE INDEX idx_shift_alerts_status ON public.shift_alerts(tenant_id, status);
CREATE INDEX idx_shift_alerts_shift ON public.shift_alerts(shift_id);

ALTER TABLE public.shift_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for shift_alerts" ON public.shift_alerts
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Geofence violation log
CREATE TABLE public.geofence_violations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  shift_id uuid REFERENCES public.client_shifts(id) ON DELETE SET NULL,
  employee_id uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  worker_lat double precision NOT NULL,
  worker_lng double precision NOT NULL,
  client_lat double precision,
  client_lng double precision,
  distance_meters double precision NOT NULL,
  allowed_radius_meters integer NOT NULL DEFAULT 100,
  action_taken text NOT NULL DEFAULT 'blocked',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_geofence_violations_tenant ON public.geofence_violations(tenant_id);
ALTER TABLE public.geofence_violations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for geofence_violations" ON public.geofence_violations
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- =============================================
-- PHASE 2: SMART MATCHING & ROSTERING
-- =============================================

-- Worker availability windows
CREATE TABLE public.worker_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  employee_id uuid REFERENCES public.employees(id) ON DELETE CASCADE NOT NULL,
  day_of_week integer NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL,
  is_recurring boolean DEFAULT true,
  effective_from date,
  effective_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_worker_avail_tenant ON public.worker_availability(tenant_id, employee_id);
ALTER TABLE public.worker_availability ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for worker_availability" ON public.worker_availability
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Worker-client exclusions
CREATE TABLE public.worker_exclusions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  employee_id uuid REFERENCES public.employees(id) ON DELETE CASCADE NOT NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE CASCADE NOT NULL,
  reason text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, employee_id, client_id)
);

ALTER TABLE public.worker_exclusions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for worker_exclusions" ON public.worker_exclusions
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Shift bidding (sick leave replacement)
CREATE TABLE public.shift_bids (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  shift_id uuid REFERENCES public.client_shifts(id) ON DELETE CASCADE NOT NULL,
  original_employee_id uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  bidder_employee_id uuid REFERENCES public.employees(id) ON DELETE CASCADE NOT NULL,
  incentive_amount numeric(10,2) DEFAULT 0,
  distance_km numeric(10,2),
  match_score numeric(5,2),
  status text NOT NULL DEFAULT 'pending',
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_shift_bids_tenant ON public.shift_bids(tenant_id, shift_id);
ALTER TABLE public.shift_bids ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for shift_bids" ON public.shift_bids
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- =============================================
-- PHASE 3: BILLING & FUNDING AUTOMATION
-- =============================================

-- Coordinator session tracking
CREATE TABLE public.coordinator_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  user_id uuid NOT NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL NOT NULL,
  activity_type text NOT NULL DEFAULT 'profile_view',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  active_duration_seconds integer DEFAULT 0,
  idle_duration_seconds integer DEFAULT 0,
  is_billable boolean DEFAULT true,
  billing_processed boolean DEFAULT false,
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_coord_sessions_tenant ON public.coordinator_sessions(tenant_id, user_id);
CREATE INDEX idx_coord_sessions_client ON public.coordinator_sessions(client_id);
CREATE INDEX idx_coord_sessions_unbilled ON public.coordinator_sessions(tenant_id, billing_processed) WHERE billing_processed = false;

ALTER TABLE public.coordinator_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for coordinator_sessions" ON public.coordinator_sessions
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Coordinator billing entries
CREATE TABLE public.coordinator_billing_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  session_id uuid REFERENCES public.coordinator_sessions(id) ON DELETE SET NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL NOT NULL,
  user_id uuid NOT NULL,
  segment text NOT NULL DEFAULT 'ndis',
  support_item_number text,
  description text,
  duration_minutes numeric(10,2) NOT NULL,
  unit_price numeric(10,2),
  total_amount numeric(10,2),
  invoice_id uuid REFERENCES public.invoices(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft',
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_coord_billing_tenant ON public.coordinator_billing_entries(tenant_id);
CREATE INDEX idx_coord_billing_client ON public.coordinator_billing_entries(client_id);

ALTER TABLE public.coordinator_billing_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for coordinator_billing_entries" ON public.coordinator_billing_entries
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- KM reimbursements
CREATE TABLE public.km_reimbursements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  employee_id uuid REFERENCES public.employees(id) ON DELETE SET NULL NOT NULL,
  shift_id uuid REFERENCES public.client_shifts(id) ON DELETE SET NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  distance_km numeric(10,2) NOT NULL,
  rate_per_km numeric(5,2) NOT NULL DEFAULT 0.90,
  total_amount numeric(10,2) NOT NULL,
  added_to_payroll boolean DEFAULT false,
  added_to_client_billing boolean DEFAULT false,
  payroll_run_id uuid,
  invoice_id uuid REFERENCES public.invoices(id) ON DELETE SET NULL,
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_km_reimb_tenant ON public.km_reimbursements(tenant_id);
ALTER TABLE public.km_reimbursements ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for km_reimbursements" ON public.km_reimbursements
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Funding buckets (NDIS categories + HCP levels)
CREATE TABLE public.funding_buckets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE CASCADE NOT NULL,
  care_plan_id uuid REFERENCES public.care_plans(id) ON DELETE SET NULL,
  segment text NOT NULL DEFAULT 'ndis',
  category_name text NOT NULL,
  category_code text,
  allocated_amount numeric(12,2) NOT NULL DEFAULT 0,
  spent_amount numeric(12,2) NOT NULL DEFAULT 0,
  committed_amount numeric(12,2) NOT NULL DEFAULT 0,
  effective_from date,
  effective_until date,
  is_active boolean DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_funding_buckets_tenant ON public.funding_buckets(tenant_id, client_id);
CREATE INDEX idx_funding_buckets_plan ON public.funding_buckets(care_plan_id);

ALTER TABLE public.funding_buckets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for funding_buckets" ON public.funding_buckets
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- =============================================
-- PHASE 4: WORKER & CLIENT EXPERIENCE
-- =============================================

-- Worker support tickets
CREATE TABLE public.worker_support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  employee_id uuid REFERENCES public.employees(id) ON DELETE SET NULL NOT NULL,
  submitted_by uuid NOT NULL,
  category text NOT NULL DEFAULT 'general',
  priority text NOT NULL DEFAULT 'medium',
  subject text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'open',
  assigned_to uuid,
  resolved_at timestamptz,
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_worker_tickets_tenant ON public.worker_support_tickets(tenant_id);
CREATE INDEX idx_worker_tickets_status ON public.worker_support_tickets(tenant_id, status);

ALTER TABLE public.worker_support_tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for worker_support_tickets" ON public.worker_support_tickets
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Document compliance tracking
CREATE TABLE public.document_compliance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  employee_id uuid REFERENCES public.employees(id) ON DELETE CASCADE NOT NULL,
  document_type text NOT NULL,
  document_name text NOT NULL,
  issued_date date,
  expiry_date date,
  file_path text,
  status text NOT NULL DEFAULT 'valid',
  blocks_shifts boolean DEFAULT false,
  reminder_sent_at timestamptz,
  verified_by uuid,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_doc_compliance_tenant ON public.document_compliance(tenant_id, employee_id);
CREATE INDEX idx_doc_compliance_expiry ON public.document_compliance(expiry_date) WHERE status = 'valid';

ALTER TABLE public.document_compliance ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for document_compliance" ON public.document_compliance
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- =============================================
-- PHASE 5: AI
-- =============================================

-- Voice notes with translation
CREATE TABLE public.voice_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  user_id uuid NOT NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  shift_id uuid REFERENCES public.client_shifts(id) ON DELETE SET NULL,
  audio_file_path text,
  original_text text,
  original_language text DEFAULT 'en',
  translated_text text,
  translation_language text DEFAULT 'en',
  duration_seconds integer,
  status text NOT NULL DEFAULT 'processing',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_voice_notes_tenant ON public.voice_notes(tenant_id);
ALTER TABLE public.voice_notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for voice_notes" ON public.voice_notes
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- =============================================
-- PHASE 7: COMMUNICATIONS
-- =============================================

-- Message threads (can link to shift, client, team)
CREATE TABLE public.message_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  thread_type text NOT NULL DEFAULT 'direct',
  title text,
  shift_id uuid REFERENCES public.client_shifts(id) ON DELETE SET NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  is_encrypted boolean DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_msg_threads_tenant ON public.message_threads(tenant_id);
ALTER TABLE public.message_threads ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for message_threads" ON public.message_threads
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Thread participants
CREATE TABLE public.thread_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid REFERENCES public.message_threads(id) ON DELETE CASCADE NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL DEFAULT 'member',
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_read_at timestamptz,
  UNIQUE (thread_id, user_id)
);

CREATE INDEX idx_thread_participants_user ON public.thread_participants(user_id);
ALTER TABLE public.thread_participants ENABLE ROW LEVEL SECURITY;

-- Participants can see threads they belong to
CREATE POLICY "Users see own thread participations" ON public.thread_participants
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Secure messages
CREATE TABLE public.secure_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  thread_id uuid REFERENCES public.message_threads(id) ON DELETE CASCADE NOT NULL,
  sender_id uuid NOT NULL,
  encrypted_content text NOT NULL,
  content_type text NOT NULL DEFAULT 'text',
  metadata jsonb,
  is_read boolean DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_secure_msgs_thread ON public.secure_messages(thread_id, created_at);
CREATE INDEX idx_secure_msgs_tenant ON public.secure_messages(tenant_id);

ALTER TABLE public.secure_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for secure_messages" ON public.secure_messages
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- VoIP call logs
CREATE TABLE public.voip_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) NOT NULL,
  thread_id uuid REFERENCES public.message_threads(id) ON DELETE SET NULL,
  caller_id uuid NOT NULL,
  receiver_id uuid,
  call_type text NOT NULL DEFAULT 'audio',
  status text NOT NULL DEFAULT 'ringing',
  started_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  duration_seconds integer,
  recording_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_voip_calls_tenant ON public.voip_calls(tenant_id);
ALTER TABLE public.voip_calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation for voip_calls" ON public.voip_calls
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Enable realtime for messaging
ALTER PUBLICATION supabase_realtime ADD TABLE public.secure_messages;
ALTER PUBLICATION supabase_realtime ADD TABLE public.message_threads;
ALTER PUBLICATION supabase_realtime ADD TABLE public.shift_alerts;
ALTER PUBLICATION supabase_realtime ADD TABLE public.voip_calls;
