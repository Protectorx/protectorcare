-- Add state column to agents for persistent context
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS state jsonb DEFAULT '{}'::jsonb;

-- Add current_step to agent_plans for planning continuity
ALTER TABLE public.agent_plans ADD COLUMN IF NOT EXISTS current_step integer DEFAULT 0;

-- Agent scoring system
CREATE TABLE IF NOT EXISTS public.agent_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  metric text NOT NULL,
  value numeric NOT NULL DEFAULT 0,
  context jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.agent_scores ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant users can view agent scores"
  ON public.agent_scores FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant users can insert agent scores"
  ON public.agent_scores FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX idx_agent_scores_agent ON public.agent_scores(agent_id, metric);
CREATE INDEX idx_agent_scores_tenant ON public.agent_scores(tenant_id);

-- Agent usage logs for monetisation
CREATE TABLE IF NOT EXISTS public.agent_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  action_type text NOT NULL,
  cost numeric NOT NULL DEFAULT 0,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.agent_usage_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant users can view usage logs"
  ON public.agent_usage_logs FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant users can insert usage logs"
  ON public.agent_usage_logs FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX idx_agent_usage_logs_agent ON public.agent_usage_logs(agent_id);
CREATE INDEX idx_agent_usage_logs_tenant ON public.agent_usage_logs(tenant_id, created_at);