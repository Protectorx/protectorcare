-- 1. Archive stale pending events (older than 5 minutes) so they don't flood the agent on activation
WITH stale AS (
  DELETE FROM public.system_events
  WHERE status = 'pending'
    AND created_at < now() - interval '5 minutes'
  RETURNING id, tenant_id, event_name, source_module, source_user_id, payload, status, created_at
)
INSERT INTO public.system_events_archive
  (id, tenant_id, event_name, source_module, source_user_id, payload, status, created_at)
SELECT id, tenant_id, event_name, source_module, source_user_id, payload, 'archived_stale', created_at
FROM stale;

-- 2. Drop any prior version of the trigger (idempotent)
DROP TRIGGER IF EXISTS system_events_after_insert_trigger ON public.system_events;

-- 3. Attach the dispatcher trigger so every new event fires the agent-trigger edge function
CREATE TRIGGER system_events_after_insert_trigger
AFTER INSERT ON public.system_events
FOR EACH ROW
EXECUTE FUNCTION public.trigger_agent_on_event();