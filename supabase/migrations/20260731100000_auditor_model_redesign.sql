-- Auditor model redesign (operator directive 2026-07-31):
--   * No tenant self-service request. PRTCAS mints a dedicated auditor login in the admin panel
--     (create-auditor edge fn) and hands the credentials to the auditor.
--   * Auditor leaves notes per audit SECTION and ad-hoc on individual records; the provider responds
--     (action/reflect) and the auditor reviews — a two-way thread (public.audit_notes).
--   * Access is PURELY RESULT-GATED (no 48h window): the auditor submits pass/fail, PRTCAS confirms,
--     and confirmation terminates access (drops the tenant stamp). PRTCAS can still revoke anytime.

-- ── 1. auditor_assignments: overall-result columns + widened status set ──────────────────────────
ALTER TABLE public.auditor_assignments
  ADD COLUMN IF NOT EXISTS result               text,
  ADD COLUMN IF NOT EXISTS result_notes         text,
  ADD COLUMN IF NOT EXISTS result_submitted_at  timestamptz,
  ADD COLUMN IF NOT EXISTS result_submitted_by  uuid,
  ADD COLUMN IF NOT EXISTS result_confirmed_at  timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_by         uuid;

ALTER TABLE public.auditor_assignments DROP CONSTRAINT IF EXISTS auditor_assignments_status_check;
ALTER TABLE public.auditor_assignments ADD CONSTRAINT auditor_assignments_status_check
  CHECK (status = ANY (ARRAY['requested','active','result_submitted','expired','revoked','completed']));

ALTER TABLE public.auditor_assignments DROP CONSTRAINT IF EXISTS auditor_assignments_result_check;
ALTER TABLE public.auditor_assignments ADD CONSTRAINT auditor_assignments_result_check
  CHECK (result IS NULL OR result = ANY (ARRAY['pass','fail']));

-- Retire the tenant self-request path: tenants can no longer INSERT a 'requested' assignment.
DROP POLICY IF EXISTS tenants_request_auditor ON public.auditor_assignments;

-- ── 2. audit_notes: section + ad-hoc notes with a provider-response loop ──────────────────────────
CREATE TABLE IF NOT EXISTS public.audit_notes (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id           uuid NOT NULL REFERENCES public.auditor_assignments(id) ON DELETE CASCADE,
  tenant_id               uuid NOT NULL,              -- audited tenant (denormalised for RLS)
  section_key             text NOT NULL,              -- fixed section key, or 'record' for ad-hoc notes
  target_type             text,                       -- ad-hoc: 'shift'|'employee'|'incident'; null for section notes
  target_id               uuid,
  finding                 text NOT NULL DEFAULT 'observation'
                            CHECK (finding IN ('compliant','issue','observation')),
  auditor_note            text NOT NULL,
  created_by              uuid NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  provider_response       text,
  provider_response_status text CHECK (provider_response_status IS NULL
                            OR provider_response_status IN ('actioned','reflected','disputed')),
  provider_response_by    uuid,
  provider_response_at    timestamptz,
  auditor_reviewed_at     timestamptz
);
ALTER TABLE public.audit_notes ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_audit_notes_assignment ON public.audit_notes(assignment_id);
CREATE INDEX IF NOT EXISTS idx_audit_notes_tenant ON public.audit_notes(tenant_id);

-- Reads: the assigned auditor sees their own notes; provider managers/admins see their tenant's notes.
-- All WRITES go through the SECURITY DEFINER RPCs below (no write policies → default deny).
DROP POLICY IF EXISTS audit_notes_auditor_read ON public.audit_notes;
CREATE POLICY audit_notes_auditor_read ON public.audit_notes FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM public.auditor_assignments a
               WHERE a.id = audit_notes.assignment_id AND a.auditor_user_id = auth.uid()));

DROP POLICY IF EXISTS audit_notes_provider_read ON public.audit_notes;
CREATE POLICY audit_notes_provider_read ON public.audit_notes FOR SELECT TO authenticated
USING (tenant_id = public.get_user_tenant_id(auth.uid())
   AND (public.has_role(auth.uid(),'manager'::app_role)
     OR public.has_role(auth.uid(),'company_admin'::app_role)
     OR public.has_role(auth.uid(),'platform_admin'::app_role)));

-- ── 3. Auditor write RPCs (definer; gated on a live assignment) ───────────────────────────────────

-- Resolve the caller's live auditor assignment for a tenant (active or result_submitted).
CREATE OR REPLACE FUNCTION public._auditor_live_assignment()
RETURNS public.auditor_assignments
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
  SELECT * FROM public.auditor_assignments
   WHERE auditor_user_id = auth.uid() AND status IN ('active','result_submitted')
   ORDER BY assigned_at DESC NULLS LAST LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public._auditor_live_assignment() FROM PUBLIC, anon, authenticated;

-- Create or edit an auditor note (section note when _target_type is null; ad-hoc otherwise).
CREATE OR REPLACE FUNCTION public.auditor_upsert_note(
  _note_id uuid, _section_key text, _finding text, _auditor_note text,
  _target_type text DEFAULT NULL, _target_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE a public.auditor_assignments; _id uuid;
BEGIN
  a := public._auditor_live_assignment();
  IF a.id IS NULL THEN RAISE EXCEPTION 'no live audit assignment'; END IF;
  IF a.status <> 'active' THEN RAISE EXCEPTION 'audit result already submitted — notes are locked'; END IF;
  IF COALESCE(btrim(_auditor_note),'') = '' THEN RAISE EXCEPTION 'note text required'; END IF;
  IF _finding NOT IN ('compliant','issue','observation') THEN RAISE EXCEPTION 'invalid finding'; END IF;

  IF _note_id IS NULL THEN
    INSERT INTO public.audit_notes (assignment_id, tenant_id, section_key, target_type, target_id, finding, auditor_note, created_by)
    VALUES (a.id, a.tenant_id, _section_key, _target_type, _target_id, _finding, _auditor_note, auth.uid())
    RETURNING id INTO _id;
  ELSE
    UPDATE public.audit_notes
       SET finding = _finding, auditor_note = _auditor_note,
           section_key = _section_key, target_type = _target_type, target_id = _target_id,
           updated_at = now()
     WHERE id = _note_id AND assignment_id = a.id AND created_by = auth.uid()
    RETURNING id INTO _id;
    IF _id IS NULL THEN RAISE EXCEPTION 'note not found or not yours'; END IF;
  END IF;
  RETURN _id;
END; $$;
REVOKE ALL ON FUNCTION public.auditor_upsert_note(uuid,text,text,text,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auditor_upsert_note(uuid,text,text,text,text,uuid) TO authenticated;

-- Auditor marks a note reviewed after reading the provider's response (closes the loop).
CREATE OR REPLACE FUNCTION public.auditor_mark_note_reviewed(_note_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE a public.auditor_assignments;
BEGIN
  a := public._auditor_live_assignment();
  IF a.id IS NULL THEN RAISE EXCEPTION 'no live audit assignment'; END IF;
  UPDATE public.audit_notes SET auditor_reviewed_at = now(), updated_at = now()
   WHERE id = _note_id AND assignment_id = a.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'note not found'; END IF;
END; $$;
REVOKE ALL ON FUNCTION public.auditor_mark_note_reviewed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auditor_mark_note_reviewed(uuid) TO authenticated;

-- Provider (audited tenant manager/admin) responds to an auditor note.
CREATE OR REPLACE FUNCTION public.provider_respond_audit_note(_note_id uuid, _response text, _response_status text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_tenant uuid; v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _response_status NOT IN ('actioned','reflected','disputed') THEN RAISE EXCEPTION 'invalid response status'; END IF;
  IF COALESCE(btrim(_response),'') = '' THEN RAISE EXCEPTION 'response text required'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.audit_notes WHERE id = _note_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'note not found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = v_tenant
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role)
        OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  UPDATE public.audit_notes
     SET provider_response = _response, provider_response_status = _response_status,
         provider_response_by = v_uid, provider_response_at = now(),
         auditor_reviewed_at = NULL,      -- a fresh response reopens it for the auditor to review
         updated_at = now()
   WHERE id = _note_id;
END; $$;
REVOKE ALL ON FUNCTION public.provider_respond_audit_note(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provider_respond_audit_note(uuid,text,text) TO authenticated;

-- Auditor submits the overall pass/fail → status 'result_submitted' (locks note editing; access stays
-- open so they can still see provider responses until PRTCAS confirms).
CREATE OR REPLACE FUNCTION public.auditor_submit_result(_result text, _notes text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE a public.auditor_assignments;
BEGIN
  a := public._auditor_live_assignment();
  IF a.id IS NULL THEN RAISE EXCEPTION 'no live audit assignment'; END IF;
  IF a.status <> 'active' THEN RAISE EXCEPTION 'result already submitted'; END IF;
  IF _result NOT IN ('pass','fail') THEN RAISE EXCEPTION 'result must be pass or fail'; END IF;
  UPDATE public.auditor_assignments
     SET status = 'result_submitted', result = _result, result_notes = _notes,
         result_submitted_at = now(), result_submitted_by = auth.uid()
   WHERE id = a.id;
END; $$;
REVOKE ALL ON FUNCTION public.auditor_submit_result(text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auditor_submit_result(text,text) TO authenticated;

-- ── 4. PRTCAS (platform_admin) RPCs: confirm result / revoke → terminate access ──────────────────

CREATE OR REPLACE FUNCTION public.prtcas_confirm_audit_result(_assignment_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE a public.auditor_assignments;
BEGIN
  IF NOT public.has_role(auth.uid(),'platform_admin'::app_role) THEN RAISE EXCEPTION 'not authorised'; END IF;
  SELECT * INTO a FROM public.auditor_assignments WHERE id = _assignment_id;
  IF a.id IS NULL THEN RAISE EXCEPTION 'assignment not found'; END IF;
  IF a.status <> 'result_submitted' THEN RAISE EXCEPTION 'no submitted result to confirm'; END IF;
  UPDATE public.auditor_assignments
     SET status = 'completed', result_confirmed_at = now(), confirmed_by = auth.uid()
   WHERE id = _assignment_id;
  -- Terminate access: drop the tenant stamp so tenant RLS no longer grants reads. The 'auditor' role is
  -- kept as the account's identity (routes it to /auditor, blocks the onboarding self-promotion trap).
  UPDATE public.profiles SET tenant_id = NULL, updated_at = now() WHERE id = a.auditor_user_id;
END; $$;
REVOKE ALL ON FUNCTION public.prtcas_confirm_audit_result(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prtcas_confirm_audit_result(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.prtcas_revoke_auditor(_assignment_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE a public.auditor_assignments;
BEGIN
  IF NOT public.has_role(auth.uid(),'platform_admin'::app_role) THEN RAISE EXCEPTION 'not authorised'; END IF;
  SELECT * INTO a FROM public.auditor_assignments WHERE id = _assignment_id;
  IF a.id IS NULL THEN RAISE EXCEPTION 'assignment not found'; END IF;
  UPDATE public.auditor_assignments SET status = 'revoked' WHERE id = _assignment_id;
  UPDATE public.profiles SET tenant_id = NULL, updated_at = now() WHERE id = a.auditor_user_id;
END; $$;
REVOKE ALL ON FUNCTION public.prtcas_revoke_auditor(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prtcas_revoke_auditor(uuid) TO authenticated;

-- PRTCAS admin console feeds (platform_admin only).
CREATE OR REPLACE FUNCTION public.prtcas_list_auditor_assignments()
RETURNS TABLE(id uuid, auditor_user_id uuid, auditor_email text, auditor_name text, tenant_id uuid,
              tenant_name text, status text, result text, result_notes text, assigned_at timestamptz,
              result_submitted_at timestamptz, result_confirmed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog','auth'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(),'platform_admin'::app_role) THEN RAISE EXCEPTION 'not authorised'; END IF;
  RETURN QUERY
    SELECT aa.id, aa.auditor_user_id, u.email::text, p.full_name, aa.tenant_id, t.name,
           aa.status, aa.result, aa.result_notes, aa.assigned_at, aa.result_submitted_at, aa.result_confirmed_at
    FROM public.auditor_assignments aa
    LEFT JOIN auth.users u ON u.id = aa.auditor_user_id
    LEFT JOIN public.profiles p ON p.id = aa.auditor_user_id
    LEFT JOIN public.tenants t ON t.id = aa.tenant_id
    ORDER BY aa.created_at DESC;
END; $$;
REVOKE ALL ON FUNCTION public.prtcas_list_auditor_assignments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prtcas_list_auditor_assignments() TO authenticated;

CREATE OR REPLACE FUNCTION public.prtcas_list_auditable_tenants()
RETURNS TABLE(id uuid, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(),'platform_admin'::app_role) THEN RAISE EXCEPTION 'not authorised'; END IF;
  RETURN QUERY SELECT t.id, t.name FROM public.tenants t
    WHERE COALESCE(t.org_status,'active') <> 'pending_deletion'
    ORDER BY t.name;
END; $$;
REVOKE ALL ON FUNCTION public.prtcas_list_auditable_tenants() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prtcas_list_auditable_tenants() TO authenticated;

-- ── 5. auditor_begin_session: purely result-gated (no 48h window) ────────────────────────────────
CREATE OR REPLACE FUNCTION public.auditor_begin_session()
RETURNS TABLE(assignment_id uuid, first_signed_in_at timestamptz, effective_expires_at timestamptz, expired boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE a public.auditor_assignments%ROWTYPE;
BEGIN
  -- A live assignment = active or result_submitted (auditor keeps read access until PRTCAS confirms).
  SELECT * INTO a FROM public.auditor_assignments
    WHERE auditor_user_id = auth.uid() AND status IN ('active','result_submitted')
    ORDER BY assigned_at DESC NULLS LAST LIMIT 1;

  IF a.id IS NULL THEN
    -- No live assignment. If a finished one exists, make sure the tenant stamp is cleared (belt-and-braces
    -- termination) but keep the 'auditor' role as the account identity (routing + onboarding-trap safety).
    IF EXISTS (SELECT 1 FROM public.auditor_assignments WHERE auditor_user_id = auth.uid()) THEN
      UPDATE public.profiles SET tenant_id = NULL, updated_at = now()
        WHERE id = auth.uid() AND tenant_id IS NOT NULL;
      RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, NULL::timestamptz, true;
    END IF;
    RETURN;   -- never an auditor
  END IF;

  IF a.first_signed_in_at IS NULL THEN
    UPDATE public.auditor_assignments SET first_signed_in_at = now()
      WHERE id = a.id RETURNING public.auditor_assignments.first_signed_in_at INTO a.first_signed_in_at;
  END IF;

  -- Grant the tenant stamp + auditor role for the live audit.
  INSERT INTO public.profiles (id, tenant_id, created_at, updated_at)
  VALUES (auth.uid(), a.tenant_id, now(), now())
  ON CONFLICT (id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, updated_at = now();
  INSERT INTO public.user_roles (user_id, role) VALUES (auth.uid(), 'auditor')
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN QUERY SELECT a.id, a.first_signed_in_at, NULL::timestamptz, false;
END;
$function$;
