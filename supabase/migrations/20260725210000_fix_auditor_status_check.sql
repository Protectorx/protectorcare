-- FIX: auditor_assignments.status CHECK omitted 'requested' and 'expired', but the column DEFAULTs
-- to 'requested', the RLS request policy (tenants_request_auditor) requires status='requested', and
-- auditor_begin_session() sets status='expired' on lapse. As shipped, a tenant "Raise Audit Request"
-- and the 48h auto-expiry both hit a constraint violation — the whole approval-gated auditor flow
-- was non-functional. Widen the constraint to the full lifecycle:
--   requested → active → (expired | revoked | completed)

ALTER TABLE public.auditor_assignments DROP CONSTRAINT IF EXISTS auditor_assignments_status_check;
ALTER TABLE public.auditor_assignments
  ADD CONSTRAINT auditor_assignments_status_check
  CHECK (status = ANY (ARRAY['requested'::text, 'active'::text, 'expired'::text, 'revoked'::text, 'completed'::text]));
