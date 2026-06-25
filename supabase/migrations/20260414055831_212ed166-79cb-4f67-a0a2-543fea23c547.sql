
-- 1. module_sessions — centralized action log
CREATE TABLE public.module_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  module text NOT NULL,
  action text NOT NULL,
  entity_type text,
  entity_id text,
  data jsonb DEFAULT '{}',
  ip_address text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_module_sessions_tenant ON public.module_sessions(tenant_id, created_at DESC);
CREATE INDEX idx_module_sessions_entity ON public.module_sessions(tenant_id, entity_type, entity_id);
CREATE INDEX idx_module_sessions_user ON public.module_sessions(tenant_id, user_id);

ALTER TABLE public.module_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can insert sessions for own tenant"
  ON public.module_sessions FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Users can view own tenant sessions"
  ON public.module_sessions FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

-- 2. system_events — event bus
CREATE TABLE public.system_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  event_name text NOT NULL,
  payload jsonb DEFAULT '{}',
  source_module text,
  source_user_id uuid,
  processed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_system_events_tenant ON public.system_events(tenant_id, created_at DESC);
CREATE INDEX idx_system_events_unprocessed ON public.system_events(tenant_id, processed) WHERE processed = false;
CREATE INDEX idx_system_events_name ON public.system_events(tenant_id, event_name);

ALTER TABLE public.system_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can insert events for own tenant"
  ON public.system_events FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Users can view own tenant events"
  ON public.system_events FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Users can update own tenant events"
  ON public.system_events FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Enable realtime for event processing
ALTER PUBLICATION supabase_realtime ADD TABLE public.system_events;

-- 3. security_logs — anomaly detection
CREATE TYPE public.risk_level AS ENUM ('low', 'medium', 'high', 'critical');

CREATE TABLE public.security_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  user_id uuid,
  action text NOT NULL,
  risk_level public.risk_level NOT NULL DEFAULT 'low',
  reason text,
  metadata jsonb DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_security_logs_tenant ON public.security_logs(tenant_id, created_at DESC);
CREATE INDEX idx_security_logs_risk ON public.security_logs(tenant_id, risk_level);
CREATE INDEX idx_security_logs_user ON public.security_logs(tenant_id, user_id);

ALTER TABLE public.security_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can insert security logs"
  ON public.security_logs FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Admins can view tenant security logs"
  ON public.security_logs FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'platform_admin')
    )
  );

-- 4. agent_sessions — Sales Agent memory
CREATE TYPE public.agent_session_status AS ENUM ('active', 'paused', 'closed');

CREATE TABLE public.agent_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  user_id uuid NOT NULL,
  client_id uuid,
  context jsonb DEFAULT '{}',
  conversation jsonb[] DEFAULT '{}',
  status public.agent_session_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_agent_sessions_tenant ON public.agent_sessions(tenant_id, user_id);
CREATE INDEX idx_agent_sessions_client ON public.agent_sessions(tenant_id, client_id);

ALTER TABLE public.agent_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage own agent sessions"
  ON public.agent_sessions FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND user_id = auth.uid()
  )
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND user_id = auth.uid()
  );

-- 5. Extend crm_contacts for lead tracking
CREATE TYPE public.lead_status AS ENUM ('new', 'qualified', 'high_intent', 'converted');

ALTER TABLE public.crm_contacts
  ADD COLUMN IF NOT EXISTS lead_status public.lead_status DEFAULT 'new',
  ADD COLUMN IF NOT EXISTS lead_source text,
  ADD COLUMN IF NOT EXISTS lead_score integer DEFAULT 0;

CREATE INDEX idx_crm_contacts_lead ON public.crm_contacts(tenant_id, lead_status, lead_score DESC);
