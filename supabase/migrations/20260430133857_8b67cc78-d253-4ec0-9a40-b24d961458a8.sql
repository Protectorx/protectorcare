-- =====================================================================
-- Family Portal — Childcare wiring
-- Adds guardian_id to family_portal_users, helper RPC, and a SECURITY
-- DEFINER function for guardian-scoped health-record self-edit.
-- Idempotent.
-- =====================================================================

-- 1. Link family_portal_users to a childcare guardian (mutually exclusive
--    with client_id). client_id was NOT NULL — relax it so a portal user
--    can be guardian-only.
ALTER TABLE public.family_portal_users
  ALTER COLUMN client_id DROP NOT NULL;

ALTER TABLE public.family_portal_users
  ADD COLUMN IF NOT EXISTS guardian_id uuid
  REFERENCES public.childcare_guardians(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_fpu_guardian
  ON public.family_portal_users(guardian_id)
  WHERE guardian_id IS NOT NULL;

-- Exactly one of client_id / guardian_id is set. Drop-and-recreate so the
-- migration is safe to re-run.
ALTER TABLE public.family_portal_users
  DROP CONSTRAINT IF EXISTS family_portal_users_subject_check;

ALTER TABLE public.family_portal_users
  ADD CONSTRAINT family_portal_users_subject_check
  CHECK ((client_id IS NULL) <> (guardian_id IS NULL));

-- 2. Token lookup helper. The token column on family_portal_users is
--    access_token; there is no token_expires_at on this schema, so we
--    simply require is_active = true.
CREATE OR REPLACE FUNCTION public.family_portal_user_from_token(_token text)
RETURNS TABLE (
  user_id    uuid,
  tenant_id  uuid,
  client_id  uuid,
  guardian_id uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT fpu.id, fpu.tenant_id, fpu.client_id, fpu.guardian_id
  FROM public.family_portal_users fpu
  WHERE fpu.access_token = _token
    AND fpu.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.family_portal_user_from_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.family_portal_user_from_token(text)
  TO anon, authenticated, service_role;

-- 3. SECURITY DEFINER write: guardian self-update of non-medical health
--    record fields. Whitelisted columns only. UPSERT-safe: if no health
--    record exists yet for the enrolment, one is created with the patch.
CREATE OR REPLACE FUNCTION public.family_portal_update_health_record(
  _token        text,
  _enrolment_id uuid,
  _patch        jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _user         record;
  _enrolment    record;
  _allowed_keys text[] := ARRAY[
    'emergency_contact_name',
    'emergency_contact_phone',
    'emergency_contact_relationship',
    'gp_name',
    'gp_phone',
    'medicare_number',
    'notes'
  ];
  _key            text;
  _set_clauses    text := '';
  _insert_cols    text := '';
  _insert_vals    text := '';
  _patched_fields text[] := ARRAY[]::text[];
  _has_record     boolean;
BEGIN
  -- Resolve the family portal user from the token.
  SELECT * INTO _user
  FROM public.family_portal_user_from_token(_token);

  IF _user IS NULL OR _user.guardian_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorised' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Verify the enrolment belongs to this guardian + tenant.
  SELECT * INTO _enrolment
  FROM public.childcare_enrolments
  WHERE id = _enrolment_id
    AND guardian_id = _user.guardian_id
    AND tenant_id   = _user.tenant_id
    AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Enrolment not found or not yours'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Whitelist patch keys.
  FOR _key IN SELECT jsonb_object_keys(_patch) LOOP
    IF NOT (_key = ANY(_allowed_keys)) THEN
      RAISE EXCEPTION 'Field % is not guardian-editable. Contact the centre to update medical or care details.', _key
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  -- Build dynamic SET / INSERT clauses for present, allowed keys.
  FOREACH _key IN ARRAY _allowed_keys LOOP
    IF _patch ? _key THEN
      _set_clauses := _set_clauses ||
        format('%I = %L, ', _key, _patch->>_key);
      _insert_cols := _insert_cols || format('%I, ', _key);
      _insert_vals := _insert_vals || format('%L, ', _patch->>_key);
      _patched_fields := array_append(_patched_fields, _key);
    END IF;
  END LOOP;

  IF _set_clauses = '' THEN
    RAISE EXCEPTION 'No editable fields provided'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Does a health record already exist for this enrolment?
  SELECT EXISTS (
    SELECT 1 FROM public.childcare_child_health_records
    WHERE enrolment_id = _enrolment_id
  ) INTO _has_record;

  IF _has_record THEN
    EXECUTE format(
      'UPDATE public.childcare_child_health_records
          SET %s updated_at = now(), updated_by = %L
        WHERE enrolment_id = %L',
      _set_clauses, _user.guardian_id, _enrolment_id
    );
  ELSE
    -- Create a fresh record with tenant + enrolment + patched fields.
    EXECUTE format(
      'INSERT INTO public.childcare_child_health_records
         (tenant_id, enrolment_id, %s updated_by)
       VALUES (%L, %L, %s %L)',
      _insert_cols,
      _user.tenant_id, _enrolment_id,
      _insert_vals,
      _user.guardian_id
    );
  END IF;

  -- Audit log. Map to this project's audit_logs columns:
  --   user_id     <- guardian id (no real auth.uid in the token flow)
  --   new_data    <- patched fields + source
  --   ip_address  <- not provided here (edge function logs read events
  --                  with IP separately)
  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, entity_type, entity_id, new_data
  ) VALUES (
    _user.tenant_id,
    _user.guardian_id,
    'guardian_health_record_update',
    'childcare_child_health_records',
    _enrolment_id,
    jsonb_build_object(
      'patched_fields', to_jsonb(_patched_fields),
      'source', 'family_portal'
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'enrolment_id', _enrolment_id,
    'patched_fields', to_jsonb(_patched_fields)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.family_portal_update_health_record(text, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.family_portal_update_health_record(text, uuid, jsonb)
  TO anon, authenticated, service_role;