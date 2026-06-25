
-- 1. Add permission scopes to agents
ALTER TABLE public.agents 
  ADD COLUMN IF NOT EXISTS allowed_entities jsonb DEFAULT '["*"]'::jsonb,
  ADD COLUMN IF NOT EXISTS allowed_actions jsonb DEFAULT '["*"]'::jsonb;

-- 2. Add status + signature to system_events
DO $$ BEGIN
  ALTER TABLE public.system_events ADD COLUMN IF NOT EXISTS status text DEFAULT 'pending';
  ALTER TABLE public.system_events ADD COLUMN IF NOT EXISTS event_signature text;
EXCEPTION WHEN undefined_table THEN
  CREATE TABLE public.system_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    event_name text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb,
    source_module text,
    source_user_id uuid,
    status text DEFAULT 'pending',
    event_signature text,
    created_at timestamptz DEFAULT now()
  );
  ALTER TABLE public.system_events ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "Tenant isolation for system_events" ON public.system_events
    FOR ALL TO authenticated
    USING (tenant_id = public.get_user_tenant_id(auth.uid()))
    WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
END $$;

CREATE INDEX IF NOT EXISTS idx_system_events_status ON public.system_events(status);

-- 3. Idempotency key on agent_actions
ALTER TABLE public.agent_actions ADD COLUMN IF NOT EXISTS idempotency_key text;
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_actions_idempotency ON public.agent_actions(idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 4. Security logs table
CREATE TABLE IF NOT EXISTS public.security_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  event_type text NOT NULL,
  severity text DEFAULT 'warning',
  actor_id text,
  actor_type text DEFAULT 'user',
  action text,
  entity_type text,
  entity_id text,
  detail jsonb DEFAULT '{}'::jsonb,
  ip_address text,
  created_at timestamptz DEFAULT now()
);
ALTER TABLE public.security_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant can view own security logs" ON public.security_logs
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "Authenticated can insert security logs" ON public.security_logs
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS idx_security_logs_tenant ON public.security_logs(tenant_id, created_at DESC);

-- 5. System health metrics table
CREATE TABLE IF NOT EXISTS public.system_health_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  metric_name text NOT NULL,
  metric_value numeric DEFAULT 0,
  metadata jsonb DEFAULT '{}'::jsonb,
  recorded_at timestamptz DEFAULT now()
);
ALTER TABLE public.system_health_metrics ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant can view own health metrics" ON public.system_health_metrics
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS idx_health_metrics_tenant ON public.system_health_metrics(tenant_id, recorded_at DESC);

-- 6. Append-only enforcement on agent_usage_logs
DO $$ BEGIN
  DROP POLICY IF EXISTS "No updates on usage logs" ON public.agent_usage_logs;
  DROP POLICY IF EXISTS "No deletes on usage logs" ON public.agent_usage_logs;
EXCEPTION WHEN undefined_table THEN NULL;
END $$;

CREATE POLICY "No updates on usage logs" ON public.agent_usage_logs
  FOR UPDATE TO authenticated USING (false);
CREATE POLICY "No deletes on usage logs" ON public.agent_usage_logs
  FOR DELETE TO authenticated USING (false);

-- 7. Validate agent scope function
CREATE OR REPLACE FUNCTION public.validate_agent_scope(
  _agent_id uuid, _action_type text, _entity_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  ag record;
  action_allowed boolean := false;
  entity_allowed boolean := false;
BEGIN
  SELECT * INTO ag FROM public.agents WHERE id = _agent_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'agent_not_found');
  END IF;
  IF ag.is_paused THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'agent_paused');
  END IF;
  IF ag.status != 'active' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'agent_inactive');
  END IF;

  -- Check action scope
  IF ag.allowed_actions @> '["*"]'::jsonb THEN
    action_allowed := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(ag.allowed_actions) v WHERE v.value = _action_type
    ) INTO action_allowed;
  END IF;

  -- Check entity scope
  IF _entity_type IS NULL OR ag.allowed_entities @> '["*"]'::jsonb THEN
    entity_allowed := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(ag.allowed_entities) v WHERE v.value = _entity_type
    ) INTO entity_allowed;
  END IF;

  IF NOT action_allowed THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'action_not_permitted', 'action', _action_type);
  END IF;
  IF NOT entity_allowed THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'entity_not_permitted', 'entity', _entity_type);
  END IF;

  RETURN jsonb_build_object('allowed', true);
END;
$$;

-- 8. Calculate tenant billing function
CREATE OR REPLACE FUNCTION public.calculate_tenant_billing(_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  result jsonb;
  total numeric := 0;
  breakdown jsonb;
BEGIN
  SELECT 
    COALESCE(SUM(ul.cost), 0),
    COALESCE(jsonb_agg(jsonb_build_object(
      'agent_id', ul.agent_id,
      'action_type', ul.action_type,
      'total_cost', sub.agent_cost,
      'action_count', sub.action_count
    )), '[]'::jsonb)
  INTO total, breakdown
  FROM public.agent_usage_logs ul
  JOIN (
    SELECT agent_id, action_type, SUM(cost) as agent_cost, COUNT(*) as action_count
    FROM public.agent_usage_logs
    WHERE tenant_id = _tenant_id
    GROUP BY agent_id, action_type
  ) sub ON sub.agent_id = ul.agent_id AND sub.action_type = ul.action_type
  WHERE ul.tenant_id = _tenant_id;

  -- Deduplicate breakdown
  SELECT COALESCE(jsonb_agg(row_data), '[]'::jsonb) INTO breakdown
  FROM (
    SELECT DISTINCT jsonb_build_object(
      'agent_id', agent_id,
      'action_type', action_type,
      'total_cost', SUM(cost),
      'action_count', COUNT(*)
    ) as row_data
    FROM public.agent_usage_logs
    WHERE tenant_id = _tenant_id
    GROUP BY agent_id, action_type
  ) agg;

  SELECT COALESCE(SUM(cost), 0) INTO total FROM public.agent_usage_logs WHERE tenant_id = _tenant_id;

  RETURN jsonb_build_object(
    'tenant_id', _tenant_id,
    'total_cost', total,
    'breakdown', breakdown,
    'calculated_at', now()
  );
END;
$$;
