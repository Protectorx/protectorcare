-- Drop existing trigger if present (idempotent)
DROP TRIGGER IF EXISTS system_events_after_insert_trigger ON public.system_events;

-- Attach the AFTER INSERT trigger that dispatches events to agent-trigger edge function
CREATE TRIGGER system_events_after_insert_trigger
AFTER INSERT ON public.system_events
FOR EACH ROW
EXECUTE FUNCTION public.trigger_agent_on_event();