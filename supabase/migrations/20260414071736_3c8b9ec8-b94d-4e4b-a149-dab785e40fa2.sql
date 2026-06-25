
-- 1. Enable pg_net extension for HTTP calls from triggers
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- 2. Create trigger function that invokes agent-trigger edge function
CREATE OR REPLACE FUNCTION public.trigger_agent_on_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _depth int;
  _supabase_url text;
  _service_key text;
BEGIN
  -- Check event depth to prevent infinite loops
  _depth := COALESCE((NEW.payload->>'_depth')::int, 0);
  IF _depth > 3 THEN
    RAISE LOG '[AgentTrigger] Max depth exceeded for event %, skipping', NEW.event_name;
    RETURN NEW;
  END IF;

  -- Read secrets
  _supabase_url := current_setting('app.settings.supabase_url', true);
  _service_key := current_setting('app.settings.service_role_key', true);

  -- If settings not available, try from vault
  IF _supabase_url IS NULL THEN
    SELECT decrypted_secret INTO _supabase_url FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1;
  END IF;
  IF _service_key IS NULL THEN
    SELECT decrypted_secret INTO _service_key FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1;
  END IF;

  -- Only fire if we have config
  IF _supabase_url IS NOT NULL AND _service_key IS NOT NULL THEN
    PERFORM extensions.http_post(
      url := _supabase_url || '/functions/v1/agent-trigger',
      body := jsonb_build_object(
        'event_name', NEW.event_name,
        'payload', NEW.payload,
        'tenant_id', NEW.tenant_id,
        'source_module', NEW.source_module,
        'source_user_id', NEW.source_user_id,
        'event_id', NEW.id
      )::text,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || _service_key
      )::jsonb
    );
  END IF;

  RETURN NEW;
END;
$function$;

-- 3. Create the trigger on system_events
DROP TRIGGER IF EXISTS on_system_event_agent_trigger ON public.system_events;
CREATE TRIGGER on_system_event_agent_trigger
  AFTER INSERT ON public.system_events
  FOR EACH ROW
  EXECUTE FUNCTION public.trigger_agent_on_event();

-- 4. Create get_usage_summary function for accurate billing
CREATE OR REPLACE FUNCTION public.get_usage_summary(_tenant_id uuid)
RETURNS TABLE(agent_id uuid, total_cost numeric, action_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT 
    ul.agent_id::uuid,
    COALESCE(SUM(ul.cost), 0) as total_cost,
    COUNT(*) as action_count
  FROM public.agent_usage_logs ul
  WHERE ul.tenant_id = _tenant_id
  GROUP BY ul.agent_id
$function$;

-- 5. Create agent_pricing table
CREATE TABLE IF NOT EXISTS public.agent_pricing (
  action_type text PRIMARY KEY,
  cost numeric NOT NULL DEFAULT 0.02,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.agent_pricing ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone authenticated can view pricing"
  ON public.agent_pricing FOR SELECT
  TO authenticated
  USING (true);

-- Seed default pricing
INSERT INTO public.agent_pricing (action_type, cost) VALUES
  ('qualify_lead', 0.02),
  ('score_lead', 0.01),
  ('suggest_followup', 0.02),
  ('move_pipeline_stage', 0.02),
  ('recommend_service', 0.03),
  ('suggest_package', 0.03),
  ('flag_missing_document', 0.01),
  ('flag_expired_cert', 0.01),
  ('create_compliance_task', 0.02),
  ('trigger_audit', 0.05),
  ('escalate_risk', 0.03),
  ('categorise_ticket', 0.01),
  ('suggest_resolution', 0.02),
  ('assign_task', 0.01),
  ('generate_invoice', 0.05),
  ('reconcile_payment', 0.05),
  ('flag_overdue', 0.02),
  ('create_task', 0.01),
  ('send_notification', 0.01),
  ('default', 0.02)
ON CONFLICT (action_type) DO NOTHING;

-- 6. Create rate_limit_counters table
CREATE TABLE IF NOT EXISTS public.rate_limit_counters (
  key text NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  count int NOT NULL DEFAULT 1,
  window_start timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key, tenant_id)
);

ALTER TABLE public.rate_limit_counters ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for rate limits"
  ON public.rate_limit_counters FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Index for fast lookups
CREATE INDEX IF NOT EXISTS idx_rate_limit_window ON public.rate_limit_counters (key, tenant_id, window_start);
