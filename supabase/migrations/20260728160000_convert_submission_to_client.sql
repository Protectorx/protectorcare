-- Convert a public NDIS intake / participant-referral form_submission into a clients row in the
-- reviewing staff's tenant. Previously the inbox only changed submission status — a referral never
-- became a participant. Does NOT set ndis_number (encrypted at rest; added via the proper client UI).
CREATE OR REPLACE FUNCTION public.convert_submission_to_client(_submission_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(v_uid);
  v_sub    public.form_submissions;
  v_name   text;
  v_client uuid;
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL OR NOT public.is_tenant_staff(v_uid) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  SELECT * INTO v_sub FROM public.form_submissions WHERE id = _submission_id;
  IF v_sub.id IS NULL THEN RAISE EXCEPTION 'submission not found'; END IF;
  IF v_sub.form_type NOT IN ('ndis_intake','participant_referral') THEN
    RAISE EXCEPTION 'not a participant intake';
  END IF;

  v_name := COALESCE(
    NULLIF(btrim(v_sub.payload->>'name'), ''),
    NULLIF(btrim(concat_ws(' ', v_sub.payload->>'first_name', v_sub.payload->>'last_name')), ''),
    NULLIF(btrim(v_sub.payload->>'participant_name'), ''),
    'Unnamed participant'
  );

  INSERT INTO public.clients (tenant_id, name, email, phone, segment, status)
  VALUES (v_tenant, v_name,
          NULLIF(btrim(v_sub.payload->>'email'), ''),
          NULLIF(btrim(v_sub.payload->>'phone'), ''),
          'ndis', 'active')
  RETURNING id INTO v_client;

  UPDATE public.form_submissions SET status = 'approved', updated_at = now() WHERE id = _submission_id;

  BEGIN
    INSERT INTO public.submission_events (tenant_id, submission_id, event_type, actor, detail)
    VALUES (v_sub.tenant_id, _submission_id, 'converted_to_client', COALESCE(v_uid::text, 'staff'),
            jsonb_build_object('client_id', v_client));
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  RETURN v_client;
END;
$function$;

REVOKE ALL ON FUNCTION public.convert_submission_to_client(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.convert_submission_to_client(uuid) TO authenticated;
