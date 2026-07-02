-- SECURITY FIX (CSO #1, CRITICAL): worker_mobile_issue_session was granted
-- EXECUTE to anon/authenticated in 20260503133340. That SECURITY DEFINER
-- function mints a valid 30-day worker-mobile session for ANY active employee
-- given only their UUID, with no PIN and no auth — a direct, unauthenticated
-- PostgREST path (/rest/v1/rpc/worker_mobile_issue_session) to worker identity
-- and NDIS participant PII (worker_mobile_get_today_shifts returns client name
-- + home address) and to anon writes.
--
-- The only legitimate caller is the worker-mobile-pin-verify edge function,
-- which invokes it with the SERVICE ROLE (bypasses grants) AFTER verifying the
-- PIN. So revoking the anon/authenticated grant breaks nothing legitimate.
--
-- The sibling worker_mobile_lookup_by_email was already revoked from anon in
-- 20260628000800; this function was missed by that pass.

REVOKE EXECUTE ON FUNCTION public.worker_mobile_issue_session(uuid, jsonb) FROM anon, authenticated;

-- Defense-in-depth assertion: fail the migration if the grant is somehow still
-- reachable by anon after this statement.
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.worker_mobile_issue_session(uuid, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'worker_mobile_issue_session is still EXECUTE-able by anon after REVOKE';
  END IF;
END $$;
