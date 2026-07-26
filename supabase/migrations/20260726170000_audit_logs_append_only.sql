-- Make public.audit_logs tamper-evident / append-only (ISO A.8.15).
-- Finding (26 Jul audit): usign_audit_events + submission_events are trigger-locked append-only, but
-- the GENERAL audit_logs table had no immutability trigger AND `authenticated` held UPDATE/DELETE — so
-- the primary audit trail was mutable. This locks it to the same standard.
--
-- Verified safe: no code path UPDATEs or DELETEs audit_logs (only INSERTs from audit triggers /
-- definer functions; archive_old_events purges system_events, not audit_logs). INSERT + SELECT grants
-- are preserved so audit writers and staff reads keep working. STAGED — apply when ready.

-- Dedicated immutability guard (correct message; mirrors usign_audit_immutable).
CREATE OR REPLACE FUNCTION public.audit_logs_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (attempted %)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$function$;

-- Hard-block UPDATE/DELETE regardless of any grant or RLS policy — this is the real guarantee.
DROP TRIGGER IF EXISTS audit_logs_no_mutate ON public.audit_logs;
CREATE TRIGGER audit_logs_no_mutate
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.audit_logs_immutable();

-- Grant hygiene (defense-in-depth). Keep INSERT (audit triggers/functions write here) + SELECT (staff
-- read their tenant's log via RLS). Remove mutation + table-level privileges. anon needs nothing here.
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM authenticated;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.audit_logs FROM anon;
