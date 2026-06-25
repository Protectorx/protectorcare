
-- Agent Plans
CREATE TABLE public.agent_plans (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  goal TEXT NOT NULL,
  steps JSONB NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  progress INTEGER NOT NULL DEFAULT 0,
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT agent_plans_status_check CHECK (status IN ('pending', 'active', 'completed', 'failed', 'cancelled'))
);

-- Agent Messages (inter-agent communication)
CREATE TABLE public.agent_messages (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  from_agent_id UUID NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  to_agent_id UUID NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  message_type TEXT NOT NULL DEFAULT 'info',
  subject TEXT,
  payload JSONB NOT NULL DEFAULT '{}',
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_messages_type_check CHECK (message_type IN ('info', 'request', 'response', 'handoff', 'alert'))
);

-- Agent Memory (learning / pattern storage)
CREATE TABLE public.agent_memory (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  memory_type TEXT NOT NULL DEFAULT 'insight',
  category TEXT,
  content TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}',
  confidence NUMERIC(3,2) NOT NULL DEFAULT 0.5,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_memory_type_check CHECK (memory_type IN ('pattern', 'outcome', 'insight', 'rule'))
);

-- Agent Approvals (human-in-the-loop)
CREATE TABLE public.agent_approvals (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  plan_id UUID REFERENCES public.agent_plans(id),
  action_type TEXT NOT NULL,
  action_description TEXT NOT NULL,
  risk_level TEXT NOT NULL DEFAULT 'medium',
  payload JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by UUID REFERENCES auth.users(id),
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_approvals_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  CONSTRAINT agent_approvals_risk_check CHECK (risk_level IN ('low', 'medium', 'high', 'critical'))
);

-- Indexes
CREATE INDEX idx_agent_plans_agent ON public.agent_plans(agent_id);
CREATE INDEX idx_agent_plans_tenant ON public.agent_plans(tenant_id);
CREATE INDEX idx_agent_plans_status ON public.agent_plans(tenant_id, status);
CREATE INDEX idx_agent_messages_to ON public.agent_messages(to_agent_id, is_read);
CREATE INDEX idx_agent_messages_tenant ON public.agent_messages(tenant_id, created_at DESC);
CREATE INDEX idx_agent_memory_agent ON public.agent_memory(agent_id, memory_type);
CREATE INDEX idx_agent_memory_tenant ON public.agent_memory(tenant_id);
CREATE INDEX idx_agent_approvals_tenant ON public.agent_approvals(tenant_id, status);
CREATE INDEX idx_agent_approvals_agent ON public.agent_approvals(agent_id);

-- RLS: agent_plans
ALTER TABLE public.agent_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant users can view plans" ON public.agent_plans FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "System can insert plans" ON public.agent_plans FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "Admins can update plans" ON public.agent_plans FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin') OR public.has_role(auth.uid(), 'manager')));

-- RLS: agent_messages
ALTER TABLE public.agent_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant users can view messages" ON public.agent_messages FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "System can insert messages" ON public.agent_messages FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- RLS: agent_memory
ALTER TABLE public.agent_memory ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant users can view memory" ON public.agent_memory FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "System can insert memory" ON public.agent_memory FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "System can update memory" ON public.agent_memory FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

-- RLS: agent_approvals
ALTER TABLE public.agent_approvals ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant users can view approvals" ON public.agent_approvals FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "System can insert approvals" ON public.agent_approvals FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "Admins can update approvals" ON public.agent_approvals FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin') OR public.has_role(auth.uid(), 'manager')));

-- Add billing agent type
ALTER TABLE public.agents DROP CONSTRAINT agents_type_check;
ALTER TABLE public.agents ADD CONSTRAINT agents_type_check CHECK (type IN ('sales', 'buyer', 'compliance', 'support', 'billing'));

-- Enable realtime
ALTER PUBLICATION supabase_realtime ADD TABLE public.agent_messages;
ALTER PUBLICATION supabase_realtime ADD TABLE public.agent_approvals;
