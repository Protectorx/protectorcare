-- ─────────────────────────────────────────────────────────────────────
-- Drop duplicate system_events agent-dispatch trigger
-- ─────────────────────────────────────────────────────────────────────
-- Migrations 20260414071736 and 20260414115616 each create a trigger
-- named `on_system_event_agent_trigger` (preceded by DROP IF EXISTS of
-- the same name). Later migrations 20260427040607 and 20260427073415
-- introduce `system_events_dispatch_agent` but only `DROP IF EXISTS`
-- the new name -- they never drop the old one.
--
-- Both triggers fire AFTER INSERT FOR EACH ROW and both call
-- public.trigger_agent_on_event(). End result on the live DB: every
-- system_events row dispatches the agent pipeline TWICE, which
-- duplicates every downstream side-effect — billing events, AI usage
-- accounting, SMS/email sends, NDIS claim submissions.
--
-- Fix: explicitly drop the legacy trigger; keep dispatch only on
-- system_events_dispatch_agent. Idempotent.
-- ─────────────────────────────────────────────────────────────────────

DROP TRIGGER IF EXISTS on_system_event_agent_trigger ON public.system_events;

-- Defensive: also drop any other historical names that may have been
-- attached during development. No-op if they aren't present.
DROP TRIGGER IF EXISTS system_events_after_insert_trigger ON public.system_events;

-- Verify exactly one dispatch trigger remains. Hard fail if not — the
-- whole point of this migration is to remove the duplicate, so any
-- other count is a deployment problem we want surfaced immediately.
DO $$
DECLARE
  trigger_count int;
BEGIN
  SELECT COUNT(*) INTO trigger_count
  FROM information_schema.triggers
  WHERE event_object_schema = 'public'
    AND event_object_table  = 'system_events'
    AND action_statement ILIKE '%trigger_agent_on_event%';

  IF trigger_count <> 1 THEN
    RAISE EXCEPTION
      'Expected exactly 1 agent-dispatch trigger on system_events, found %',
      trigger_count;
  END IF;
END $$;
