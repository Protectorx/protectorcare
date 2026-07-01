-- family_portal_update_health_record resolved the caller ONLY from the legacy
-- _token. Logged-in (JWT) family members pass a null token, so it raised
-- 'Unauthorised' and health-record editing was broken for the primary flow.
-- Resolve guardian_id + tenant_id from the token first, then fall back to the
-- authenticated user (auth.uid()) via family_portal_users.user_id.

create or replace function public.family_portal_update_health_record(_token text, _enrolment_id uuid, _patch jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
DECLARE
  _guardian_id  uuid;
  _tenant_id    uuid;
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
  -- Resolve the family portal user: legacy token first, else the logged-in
  -- family member's JWT (auth.uid()).
  SELECT u.guardian_id, u.tenant_id INTO _guardian_id, _tenant_id
  FROM public.family_portal_user_from_token(_token) u;

  IF _guardian_id IS NULL AND auth.uid() IS NOT NULL THEN
    SELECT fpu.guardian_id, fpu.tenant_id INTO _guardian_id, _tenant_id
    FROM public.family_portal_users fpu
    WHERE fpu.user_id = auth.uid()
      AND fpu.is_active = true
    ORDER BY fpu.created_at DESC
    LIMIT 1;
  END IF;

  IF _guardian_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorised' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Verify the enrolment belongs to this guardian + tenant.
  SELECT * INTO _enrolment
  FROM public.childcare_enrolments
  WHERE id = _enrolment_id
    AND guardian_id = _guardian_id
    AND tenant_id   = _tenant_id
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
      _set_clauses, _guardian_id, _enrolment_id
    );
  ELSE
    EXECUTE format(
      'INSERT INTO public.childcare_child_health_records
         (tenant_id, enrolment_id, %s updated_by)
       VALUES (%L, %L, %s %L)',
      _insert_cols,
      _tenant_id, _enrolment_id,
      _insert_vals,
      _guardian_id
    );
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, entity_type, entity_id, new_data
  ) VALUES (
    _tenant_id,
    _guardian_id,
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
$function$;
