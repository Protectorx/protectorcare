-- Phase 3 slice 3b — stop the intake conversion throwing away what the participant told us.
--
-- The public intake asks for date of birth, gender, country of birth, interpreter need, cultural
-- considerations, ATSI status and relevant conditions. Every one of those landed in
-- form_submissions.payload and was then discarded, because convert_submission_to_client copied five
-- fields and nine of the rest had no column to go to. Slice 3 added the columns; this fills them.
--
-- MAPPING MATTERS HERE. The form stores display labels — "Prefer not to say", "Yes", "Torres Strait
-- Islander" — not the constrained values the columns now accept. Copying the raw label straight
-- across would violate clients_atsi_status_ck and make conversion fail outright, turning a
-- data-preservation fix into an outage on the intake path. Each value is mapped, and anything
-- unrecognised is left NULL rather than guessed.
--
-- "Prefer not to say" maps to 'not_stated', NOT to 'neither'. A person declining to answer is not the
-- same as a person answering no, and flattening the two would corrupt the reporting this field exists
-- to feed.

create or replace function public.map_atsi_status(_raw text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case lower(btrim(coalesce(_raw, '')))
    when 'aboriginal'                then 'aboriginal'
    when 'torres strait islander'    then 'torres_strait_islander'
    when 'both'                      then 'both'
    when 'no'                        then 'neither'
    when 'neither'                   then 'neither'
    when 'prefer not to say'         then 'not_stated'
    -- Already-canonical values pass through, so a portal form can send either shape.
    when 'torres_strait_islander'    then 'torres_strait_islander'
    when 'not_stated'                then 'not_stated'
    else null
  end;
$$;

comment on function public.map_atsi_status(text) is
  'Maps intake display labels to the canonical ATSI values. "Prefer not to say" becomes '
  '''not_stated'', never ''neither'' — declining to answer is a different fact from answering no.';

create or replace function public.convert_submission_to_client(_submission_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.get_user_tenant_id(v_uid);
  v_sub      public.form_submissions;
  v_name     text;
  v_segment  text;
  v_client   uuid;
  v_consent  text;
  v_dob      date;
  v_cond     text;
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

  -- A malformed date must not fail the whole conversion; the operator can correct it afterwards.
  BEGIN
    v_dob := NULLIF(btrim(v_sub.payload->>'date_of_birth'), '')::date;
  EXCEPTION WHEN OTHERS THEN v_dob := NULL;
  END;

  INSERT INTO public.clients (
    tenant_id, name, email, phone, segment, status,
    date_of_birth, gender, country_of_birth, cultural_considerations,
    atsi_status, requires_interpreter, preferred_name
  )
  VALUES (
    v_tenant, v_name,
    NULLIF(btrim(v_sub.payload->>'email'), ''),
    NULLIF(btrim(v_sub.payload->>'phone'), ''),
    v_segment, 'active',
    v_dob,
    NULLIF(btrim(v_sub.payload->>'gender'), ''),
    NULLIF(btrim(v_sub.payload->>'country_of_birth'), ''),
    NULLIF(btrim(v_sub.payload->>'cultural_considerations'), ''),
    public.map_atsi_status(v_sub.payload->>'atsi_status'),
    lower(btrim(coalesce(v_sub.payload->>'requires_interpreter',''))) IN ('yes','true','on','1'),
    NULLIF(btrim(v_sub.payload->>'preferred_name'), '')
  )
  RETURNING id INTO v_client;

  -- Conditions arrive as one free-text answer. Recorded as a single self-reported condition rather
  -- than split on punctuation — guessing where one condition ends and the next begins would invent
  -- clinical facts. It ranks lowest, so a medical summary or a clinician later supersedes it.
  v_cond := NULLIF(btrim(coalesce(v_sub.payload->>'conditions', '')), '');
  IF v_cond IS NOT NULL THEN
    INSERT INTO public.client_conditions (
      tenant_id, client_id, condition, status, source, source_document_id, recorded_by)
    VALUES (v_tenant, v_client, left(v_cond, 500), 'suspected', 'intake', _submission_id, v_uid)
    ON CONFLICT DO NOTHING;
  END IF;

  v_consent := lower(btrim(coalesce(v_sub.payload->>'consent', '')));
  IF v_consent IN ('true','yes','on','1') THEN
    INSERT INTO public.client_consents (
      tenant_id, client_id, consent_type, scope, share_with_kind, share_with_name,
      purpose, granted_by, granted_at, source, evidence_ref
    ) VALUES (
      v_tenant, v_client, 'share_information',
      ARRAY['personal_details','health_information'],
      'provider', NULLIF(btrim(v_sub.payload->>'referrer_organisation'), ''),
      'Referral intake. The REFERRER attested that they obtained the participant''s consent — this '
      || 'is not consent recorded directly with the participant, and does not satisfy the activation gate.',
      v_uid, coalesce(v_sub.created_at, now()), 'referral_attestation', _submission_id::text
    );
  END IF;

  UPDATE public.form_submissions SET status = 'approved', updated_at = now() WHERE id = _submission_id;

  BEGIN
    INSERT INTO public.submission_events (tenant_id, submission_id, event_type, actor, detail)
    VALUES (v_sub.tenant_id, _submission_id, 'converted_to_client', COALESCE(v_uid::text, 'staff'),
            jsonb_build_object('client_id', v_client, 'segment', v_segment,
                               'referral_consent_attested', v_consent IN ('true','yes','on','1'),
                               'dob_captured', v_dob IS NOT NULL,
                               'condition_captured', v_cond IS NOT NULL));
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  RETURN v_client;
END;
$function$;

do $$
begin
  if public.map_atsi_status('Prefer not to say') <> 'not_stated' then
    raise exception 'declining to answer must map to not_stated, not neither';
  end if;
  if public.map_atsi_status('No') <> 'neither' then
    raise exception 'a "No" answer must map to neither';
  end if;
  if public.map_atsi_status('something unexpected') is not null then
    raise exception 'an unrecognised ATSI value must be NULL, never guessed';
  end if;
end $$;
