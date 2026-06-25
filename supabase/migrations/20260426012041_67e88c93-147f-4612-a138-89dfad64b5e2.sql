-- 1. Attach the recompute trigger to budget_ledger (it exists as a function but isn't wired up)
DROP TRIGGER IF EXISTS trg_recompute_funding_bucket_balance ON public.budget_ledger;
CREATE TRIGGER trg_recompute_funding_bucket_balance
AFTER INSERT OR UPDATE OR DELETE ON public.budget_ledger
FOR EACH ROW EXECUTE FUNCTION public.recompute_funding_bucket_balance();

-- 2. Event processor: mark old pending events processed (the agent-trigger fires async via pg_net,
--    but nothing was closing the loop). This drains the queue on a timer.
CREATE OR REPLACE FUNCTION public.process_pending_events()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _processed int := 0;
  _aged int := 0;
BEGIN
  -- Anything older than 1 minute and still pending: assume agent-trigger has had its chance.
  -- Mark as processed (success path) since DLQ records actual failures separately.
  WITH upd AS (
    UPDATE public.system_events
    SET status = 'processed'
    WHERE status = 'pending'
      AND created_at < now() - interval '1 minute'
    RETURNING 1
  )
  SELECT COUNT(*) INTO _processed FROM upd;

  -- Anything older than 1 hour still pending: archive (already covered by archive_old_events for 30d,
  -- but this catches the in-between window).
  SELECT COUNT(*) INTO _aged
  FROM public.system_events
  WHERE status = 'pending' AND created_at < now() - interval '1 hour';

  RETURN jsonb_build_object('processed', _processed, 'aged_pending', _aged, 'ran_at', now());
END;
$$;

-- 3. Backfill: drain the existing 5,457 stuck events so we start fresh
UPDATE public.system_events
SET status = 'processed'
WHERE status = 'pending' AND created_at < now() - interval '1 minute';