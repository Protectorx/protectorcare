
-- Fix 1: Enable pg_net extension and rewrite trigger
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- Rewrite trigger function to use net.http_post (pg_net)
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
  _request_id bigint;
BEGIN
  -- Check event depth to prevent infinite loops
  _depth := COALESCE((NEW.payload->>'_depth')::int, 0);
  IF _depth > 3 THEN
    RAISE LOG '[AgentTrigger] Max depth (%) exceeded for event %, skipping', _depth, NEW.event_name;
    RETURN NEW;
  END IF;

  -- Read secrets from vault
  SELECT decrypted_secret INTO _supabase_url FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1;
  SELECT decrypted_secret INTO _service_key FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1;

  -- Fallback to app settings
  IF _supabase_url IS NULL THEN
    _supabase_url := current_setting('app.settings.supabase_url', true);
  END IF;
  IF _service_key IS NULL THEN
    _service_key := current_setting('app.settings.service_role_key', true);
  END IF;

  -- Only fire if we have config
  IF _supabase_url IS NOT NULL AND _service_key IS NOT NULL THEN
    SELECT net.http_post(
      url := _supabase_url || '/functions/v1/agent-trigger',
      body := jsonb_build_object(
        'event_name', NEW.event_name,
        'payload', NEW.payload,
        'tenant_id', NEW.tenant_id,
        'source_module', NEW.source_module,
        'source_user_id', NEW.source_user_id,
        'event_id', NEW.id
      ),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || _service_key
      )
    ) INTO _request_id;
    
    RAISE LOG '[AgentTrigger] Dispatched event % (id=%) via pg_net request_id=%', NEW.event_name, NEW.id, _request_id;
  ELSE
    RAISE WARNING '[AgentTrigger] Missing supabase_url or service_role_key, cannot dispatch event %', NEW.event_name;
  END IF;

  RETURN NEW;
END;
$function$;

-- Create the trigger on system_events if not exists
DROP TRIGGER IF EXISTS on_system_event_agent_trigger ON public.system_events;
CREATE TRIGGER on_system_event_agent_trigger
  AFTER INSERT ON public.system_events
  FOR EACH ROW
  EXECUTE FUNCTION public.trigger_agent_on_event();

-- Fix 3: Make billing_snapshots immutable when locked
CREATE OR REPLACE FUNCTION public.protect_locked_billing_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.locked = true THEN
      RAISE EXCEPTION 'Cannot delete a locked billing snapshot (id=%)', OLD.id;
    END IF;
    RETURN OLD;
  END IF;
  
  IF TG_OP = 'UPDATE' THEN
    IF OLD.locked = true THEN
      RAISE EXCEPTION 'Cannot modify a locked billing snapshot (id=%)', OLD.id;
    END IF;
    RETURN NEW;
  END IF;
  
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS protect_billing_snapshot_immutability ON public.billing_snapshots;
CREATE TRIGGER protect_billing_snapshot_immutability
  BEFORE UPDATE OR DELETE ON public.billing_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_locked_billing_snapshot();

-- Fix 4: Unique index on idempotency_key to prevent duplicate billing at DB level
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_actions_idempotency_key 
  ON public.agent_actions(idempotency_key) 
  WHERE idempotency_key IS NOT NULL;

-- Fix 6: Atomic rate limit function
CREATE OR REPLACE FUNCTION public.atomic_rate_check(
  _key text,
  _tenant_id uuid,
  _window_seconds int DEFAULT 300,
  _max_count int DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _now timestamptz := now();
  _window_start timestamptz := _now - (_window_seconds || ' seconds')::interval;
  _current_count int;
BEGIN
  -- Reset expired windows and increment atomically
  INSERT INTO public.rate_limit_counters (key, tenant_id, count, window_start)
  VALUES (_key, _tenant_id, 1, _now)
  ON CONFLICT (key, tenant_id)
  DO UPDATE SET
    count = CASE 
      WHEN rate_limit_counters.window_start < _window_start THEN 1
      ELSE rate_limit_counters.count + 1
    END,
    window_start = CASE
      WHEN rate_limit_counters.window_start < _window_start THEN _now
      ELSE rate_limit_counters.window_start
    END
  RETURNING count INTO _current_count;

  RETURN jsonb_build_object(
    'allowed', _current_count <= _max_count,
    'count', _current_count,
    'limit', _max_count
  );
END;
$function$;
