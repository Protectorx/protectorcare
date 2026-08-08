-- Audit #12: make segment DELIBERATE on every path a client is born.
--
-- clients.segment is NOT NULL DEFAULT 'ndis', so any creation path that omits it silently files
-- the client as NDIS — and that segment then drives claiming (NDIS- vs SAH- invoice prefix, whether
-- an NDIA/PRODA claim is drafted, which price guide/budget applies). The other birth paths are fine
-- (ClientsTab now passes the operator's programme; GuidedOnboardingWizard sets it from planType;
-- ensure_mirror_client inherits the source participant's segment; CarePlanUpload AI-detects it), but
-- convert_submission_to_client HARDCODED 'ndis' regardless of the intake's programme.
--
-- Resolve it deliberately: an explicit payload.segment wins if present and valid; an 'ndis_intake'
-- form is NDIS by definition; a generic 'participant_referral' is scanned for aged-care markers
-- (HCP / Home Care Package / Support at Home / My Aged Care / CHSP); otherwise default to NDIS.
-- Current NDIS intakes are unaffected; a future aged-care referral is no longer mislabelled.

create or replace function public.convert_submission_to_client(_submission_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  v_uid     uuid := auth.uid();
  v_tenant  uuid := public.get_user_tenant_id(v_uid);
  v_sub     public.form_submissions;
  v_name    text;
  v_segment text;
  v_client  uuid;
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

  -- Deliberate segment resolution (see header).
  v_segment := lower(btrim(coalesce(v_sub.payload->>'segment', '')));
  IF v_segment NOT IN ('ndis', 'aged_care') THEN
    IF v_sub.form_type = 'ndis_intake' THEN
      v_segment := 'ndis';
    ELSIF lower(concat_ws(' ',
            v_sub.payload->>'plan_type', v_sub.payload->>'primary_service',
            v_sub.payload->>'support_needs', v_sub.payload->>'description', v_sub.payload->>'note'))
          ~ '(aged care|home care package|\mhcp\M|support at home|my aged care|\mchsp\M)' THEN
      v_segment := 'aged_care';
    ELSE
      v_segment := 'ndis';
    END IF;
  END IF;

  INSERT INTO public.clients (tenant_id, name, email, phone, segment, status)
  VALUES (v_tenant, v_name,
          NULLIF(btrim(v_sub.payload->>'email'), ''),
          NULLIF(btrim(v_sub.payload->>'phone'), ''),
          v_segment, 'active')
  RETURNING id INTO v_client;

  UPDATE public.form_submissions SET status = 'approved', updated_at = now() WHERE id = _submission_id;

  -- Append-only trace (defensive: never let an event-type constraint fail the conversion).
  BEGIN
    INSERT INTO public.submission_events (tenant_id, submission_id, event_type, actor, detail)
    VALUES (v_sub.tenant_id, _submission_id, 'converted_to_client', COALESCE(v_uid::text, 'staff'),
            jsonb_build_object('client_id', v_client, 'segment', v_segment));
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  RETURN v_client;
END;
$function$;
