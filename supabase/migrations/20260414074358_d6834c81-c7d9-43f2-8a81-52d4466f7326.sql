
-- 1. Dead Letter Queue table
CREATE TABLE IF NOT EXISTS public.dead_letter_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  event_name text,
  event_payload jsonb NOT NULL DEFAULT '{}',
  error text NOT NULL,
  source_agent_id uuid REFERENCES public.agents(id),
  retry_count int NOT NULL DEFAULT 0,
  max_retries int NOT NULL DEFAULT 5,
  status text NOT NULL DEFAULT 'pending',
  next_retry_at timestamptz,
  last_attempt_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.dead_letter_events ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'dead_letter_events' AND policyname = 'Tenant isolation for DLQ') THEN
    CREATE POLICY "Tenant isolation for DLQ" ON public.dead_letter_events
      FOR ALL TO authenticated
      USING (tenant_id = public.get_user_tenant_id(auth.uid()))
      WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dlq_status ON public.dead_letter_events(status) WHERE status IN ('pending', 'retrying');
CREATE INDEX IF NOT EXISTS idx_dlq_tenant ON public.dead_letter_events(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dlq_next_retry ON public.dead_letter_events(next_retry_at) WHERE status IN ('pending', 'retrying');

-- 2. Agent circuit breaker columns
ALTER TABLE public.agents
  ADD COLUMN IF NOT EXISTS is_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS error_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS error_rate float NOT NULL DEFAULT 0;

-- 3. Add missing columns to existing subscriptions table
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS monthly_limit numeric NOT NULL DEFAULT 50.00,
  ADD COLUMN IF NOT EXISTS current_usage numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS billing_cycle_start timestamptz NOT NULL DEFAULT date_trunc('month', now());

-- 4. DB function: check billing limit
CREATE OR REPLACE FUNCTION public.check_billing_limit(_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  sub record;
  usage_pct float;
BEGIN
  SELECT * INTO sub FROM public.subscriptions WHERE tenant_id = _tenant_id;
  IF NOT FOUND THEN
    INSERT INTO public.subscriptions (tenant_id) VALUES (_tenant_id)
    RETURNING * INTO sub;
  END IF;
  IF sub.billing_cycle_start < date_trunc('month', now()) THEN
    UPDATE public.subscriptions 
    SET current_usage = 0, billing_cycle_start = date_trunc('month', now()), status = 'active', updated_at = now()
    WHERE tenant_id = _tenant_id
    RETURNING * INTO sub;
  END IF;
  usage_pct := CASE WHEN sub.monthly_limit > 0 THEN (sub.current_usage / sub.monthly_limit) * 100 ELSE 0 END;
  RETURN jsonb_build_object(
    'allowed', sub.status != 'blocked' AND sub.current_usage < sub.monthly_limit,
    'status', sub.status,
    'current_usage', sub.current_usage,
    'monthly_limit', sub.monthly_limit,
    'usage_percent', round(usage_pct::numeric, 1),
    'plan', sub.plan
  );
END;
$$;

-- 5. DB function: increment usage
CREATE OR REPLACE FUNCTION public.increment_usage(_tenant_id uuid, _cost numeric)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  sub record;
  new_usage numeric;
  new_status text;
BEGIN
  SELECT * INTO sub FROM public.subscriptions WHERE tenant_id = _tenant_id;
  IF NOT FOUND THEN
    INSERT INTO public.subscriptions (tenant_id) VALUES (_tenant_id)
    RETURNING * INTO sub;
  END IF;
  new_usage := sub.current_usage + _cost;
  new_status := sub.status;
  IF new_usage >= sub.monthly_limit THEN
    new_status := 'blocked';
  ELSIF new_usage >= sub.monthly_limit * 0.8 THEN
    new_status := 'warning';
  END IF;
  UPDATE public.subscriptions
  SET current_usage = new_usage, status = new_status, updated_at = now()
  WHERE tenant_id = _tenant_id;
  RETURN jsonb_build_object('new_usage', new_usage, 'status', new_status, 'blocked', new_status = 'blocked');
END;
$$;

-- 6. DB function: agent circuit breaker
CREATE OR REPLACE FUNCTION public.agent_record_error(_agent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  ag record;
  total_actions bigint;
  new_rate float;
  should_pause boolean := false;
BEGIN
  SELECT * INTO ag FROM public.agents WHERE id = _agent_id;
  IF NOT FOUND THEN RETURN '{"error":"agent not found"}'::jsonb; END IF;
  SELECT COUNT(*) INTO total_actions FROM (
    SELECT 1 FROM public.agent_actions WHERE agent_id = _agent_id ORDER BY created_at DESC LIMIT 100
  ) sub;
  new_rate := CASE WHEN total_actions > 0 THEN (ag.error_count + 1)::float / GREATEST(total_actions, 1) ELSE 1.0 END;
  should_pause := new_rate > 0.3;
  UPDATE public.agents
  SET error_count = error_count + 1, error_rate = new_rate, is_paused = should_pause, updated_at = now()
  WHERE id = _agent_id;
  RETURN jsonb_build_object('error_count', ag.error_count + 1, 'error_rate', round(new_rate::numeric, 3), 'paused', should_pause);
END;
$$;
