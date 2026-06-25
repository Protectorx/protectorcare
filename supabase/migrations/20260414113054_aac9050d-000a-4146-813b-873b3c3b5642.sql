
-- 1. Billing Snapshots table
CREATE TABLE public.billing_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  period_start timestamp with time zone NOT NULL,
  period_end timestamp with time zone NOT NULL,
  total_amount numeric NOT NULL DEFAULT 0,
  breakdown jsonb NOT NULL DEFAULT '[]'::jsonb,
  locked boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.billing_snapshots ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant members can view billing snapshots"
  ON public.billing_snapshots FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

CREATE POLICY "Service can insert billing snapshots"
  ON public.billing_snapshots FOR INSERT TO authenticated
  WITH CHECK (tenant_id IN (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

CREATE INDEX idx_billing_snapshots_tenant ON public.billing_snapshots(tenant_id, period_start);

-- 2. System Alerts table
CREATE TABLE public.system_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  alert_type text NOT NULL,
  severity text NOT NULL DEFAULT 'warning',
  message text NOT NULL,
  metadata jsonb DEFAULT '{}'::jsonb,
  resolved boolean NOT NULL DEFAULT false,
  resolved_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.system_alerts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant members can view system alerts"
  ON public.system_alerts FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

CREATE POLICY "Service can insert system alerts"
  ON public.system_alerts FOR INSERT TO authenticated
  WITH CHECK (tenant_id IN (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

CREATE POLICY "Tenant members can update system alerts"
  ON public.system_alerts FOR UPDATE TO authenticated
  USING (tenant_id IN (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

CREATE INDEX idx_system_alerts_tenant ON public.system_alerts(tenant_id, resolved, created_at DESC);

-- 3. Add execution_trace_id to key tables
ALTER TABLE public.system_events ADD COLUMN IF NOT EXISTS execution_trace_id uuid;
ALTER TABLE public.agent_actions ADD COLUMN IF NOT EXISTS execution_trace_id uuid;
ALTER TABLE public.agent_plans ADD COLUMN IF NOT EXISTS execution_trace_id uuid;
ALTER TABLE public.security_logs ADD COLUMN IF NOT EXISTS execution_trace_id uuid;
ALTER TABLE public.module_sessions ADD COLUMN IF NOT EXISTS execution_trace_id uuid;

CREATE INDEX idx_system_events_trace ON public.system_events(execution_trace_id) WHERE execution_trace_id IS NOT NULL;
CREATE INDEX idx_agent_actions_trace ON public.agent_actions(execution_trace_id) WHERE execution_trace_id IS NOT NULL;

-- 4. Generate billing snapshot function
CREATE OR REPLACE FUNCTION public.generate_billing_snapshot(
  _tenant_id uuid,
  _period_start timestamp with time zone,
  _period_end timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_id uuid;
  snap_total numeric;
  snap_breakdown jsonb;
  snap_id uuid;
BEGIN
  -- Check for existing locked snapshot in this period
  SELECT id INTO existing_id FROM public.billing_snapshots
  WHERE tenant_id = _tenant_id AND period_start = _period_start AND period_end = _period_end AND locked = true;
  IF FOUND THEN
    RETURN jsonb_build_object('error', 'snapshot_already_locked', 'id', existing_id);
  END IF;

  -- Aggregate usage for the period
  SELECT COALESCE(SUM(cost), 0) INTO snap_total
  FROM public.agent_usage_logs
  WHERE tenant_id = _tenant_id AND created_at >= _period_start AND created_at < _period_end;

  SELECT COALESCE(jsonb_agg(row_data), '[]'::jsonb) INTO snap_breakdown
  FROM (
    SELECT jsonb_build_object(
      'agent_id', agent_id, 'action_type', action_type,
      'total_cost', SUM(cost), 'action_count', COUNT(*)
    ) as row_data
    FROM public.agent_usage_logs
    WHERE tenant_id = _tenant_id AND created_at >= _period_start AND created_at < _period_end
    GROUP BY agent_id, action_type
  ) agg;

  INSERT INTO public.billing_snapshots (tenant_id, period_start, period_end, total_amount, breakdown, locked)
  VALUES (_tenant_id, _period_start, _period_end, snap_total, snap_breakdown, true)
  RETURNING id INTO snap_id;

  RETURN jsonb_build_object('id', snap_id, 'total_amount', snap_total, 'locked', true);
END;
$$;

-- 5. Evaluate system health function
CREATE OR REPLACE FUNCTION public.evaluate_system_health(_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  dlq_count int;
  failed_events int;
  total_events int;
  failure_rate float;
  daily_cost numeric;
  avg_daily_cost numeric;
  alerts_created int := 0;
BEGIN
  -- DLQ size
  SELECT COUNT(*) INTO dlq_count FROM public.dead_letter_events
  WHERE tenant_id = _tenant_id AND status IN ('pending', 'retrying');

  IF dlq_count > 50 THEN
    INSERT INTO public.system_alerts (tenant_id, alert_type, severity, message, metadata)
    VALUES (_tenant_id, 'dlq_overflow', 'critical',
      'Dead letter queue has ' || dlq_count || ' unresolved events',
      jsonb_build_object('count', dlq_count));
    alerts_created := alerts_created + 1;
  END IF;

  -- Failure rate (last 24h)
  SELECT COUNT(*) FILTER (WHERE status = 'failed'), COUNT(*)
  INTO failed_events, total_events
  FROM public.system_events
  WHERE tenant_id = _tenant_id AND created_at > now() - interval '24 hours';

  failure_rate := CASE WHEN total_events > 0 THEN failed_events::float / total_events ELSE 0 END;

  IF failure_rate > 0.05 AND total_events > 10 THEN
    INSERT INTO public.system_alerts (tenant_id, alert_type, severity, message, metadata)
    VALUES (_tenant_id, 'high_failure_rate', 'critical',
      'Event failure rate is ' || round((failure_rate * 100)::numeric, 1) || '%',
      jsonb_build_object('failure_rate', round(failure_rate::numeric, 3), 'failed', failed_events, 'total', total_events));
    alerts_created := alerts_created + 1;
  END IF;

  -- Cost spike (today vs 7-day average)
  SELECT COALESCE(SUM(cost), 0) INTO daily_cost FROM public.agent_usage_logs
  WHERE tenant_id = _tenant_id AND created_at > date_trunc('day', now());

  SELECT COALESCE(SUM(cost) / NULLIF(EXTRACT(day FROM now() - MIN(created_at)), 0), 0) INTO avg_daily_cost
  FROM public.agent_usage_logs
  WHERE tenant_id = _tenant_id AND created_at > now() - interval '7 days';

  IF avg_daily_cost > 0 AND daily_cost > avg_daily_cost * 2 THEN
    INSERT INTO public.system_alerts (tenant_id, alert_type, severity, message, metadata)
    VALUES (_tenant_id, 'cost_spike', 'warning',
      'Daily cost $' || round(daily_cost::numeric, 2) || ' is 2x+ above average $' || round(avg_daily_cost::numeric, 2),
      jsonb_build_object('daily_cost', daily_cost, 'avg_daily_cost', avg_daily_cost));
    alerts_created := alerts_created + 1;
  END IF;

  RETURN jsonb_build_object(
    'dlq_count', dlq_count, 'failure_rate', round(failure_rate::numeric, 3),
    'daily_cost', daily_cost, 'avg_daily_cost', avg_daily_cost,
    'alerts_created', alerts_created
  );
END;
$$;
