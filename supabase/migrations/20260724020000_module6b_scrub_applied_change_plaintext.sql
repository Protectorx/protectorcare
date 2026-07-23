-- Module 6 Part B hardening — the worker-typed plaintext bank/super numbers were persisting in
-- profile_change_requests.requested_changes forever, even after the change applied (a readable copy
-- at rest, inconsistent with the encrypt-at-rest posture on employees). Once a change is applied the
-- real value lives encrypted on employees, so scrub the sensitive identifiers from the request row,
-- leaving a short masked tail for audit reference. Non-sensitive fields (BSB, account name, fund name)
-- stay readable.

CREATE OR REPLACE FUNCTION public._pcr_mask_tail(_v text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN _v IS NULL OR length(_v) = 0 THEN _v
              WHEN length(_v) <= 3 THEN '•••'
              ELSE '••• ' || right(_v, 3) END;
$$;
REVOKE ALL ON FUNCTION public._pcr_mask_tail(text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public._pcr_apply(r public.profile_change_requests)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE c jsonb := r.requested_changes; sensitive text[] := ARRAY['bank_account_number','super_member_number','super_usi']; k text; scrub jsonb := '{}'::jsonb;
BEGIN
  IF r.field_section = 'bank' THEN
    UPDATE public.employees SET
      bank_bsb            = COALESCE(c->>'bank_bsb', bank_bsb),
      bank_account_number = COALESCE(c->>'bank_account_number', bank_account_number),
      bank_account_name   = COALESCE(c->>'bank_account_name', bank_account_name),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSIF r.field_section = 'super' THEN
    UPDATE public.employees SET
      super_fund_name     = COALESCE(c->>'super_fund_name', super_fund_name),
      super_member_number = COALESCE(c->>'super_member_number', super_member_number),
      super_usi           = COALESCE(c->>'super_usi', super_usi),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSIF r.field_section = 'emergency_contact' THEN
    UPDATE public.employees SET
      emergency_contact_name         = COALESCE(c->>'emergency_contact_name', emergency_contact_name),
      emergency_contact_phone        = COALESCE(c->>'emergency_contact_phone', emergency_contact_phone),
      emergency_contact_relationship = COALESCE(c->>'emergency_contact_relationship', emergency_contact_relationship),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSE
    RAISE EXCEPTION 'unsupported change section: %', r.field_section;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, auth.uid(), 'profile_change_applied', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section));

  -- Scrub sensitive plaintext now that the real value is encrypted on employees.
  FOREACH k IN ARRAY sensitive LOOP
    IF c ? k THEN scrub := scrub || jsonb_build_object(k, public._pcr_mask_tail(c->>k)); END IF;
  END LOOP;
  IF scrub <> '{}'::jsonb THEN
    UPDATE public.profile_change_requests SET requested_changes = requested_changes || scrub WHERE id = r.id;
  END IF;
END; $$;
REVOKE ALL ON FUNCTION public._pcr_apply(public.profile_change_requests) FROM public, anon, authenticated;
