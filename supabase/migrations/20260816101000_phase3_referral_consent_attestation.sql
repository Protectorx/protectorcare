-- Phase 3 slice 2b — turn the referral consent tick into a record, WITHOUT overstating it.
--
-- The public referral form asks the referrer to tick:
--
--   "I confirm that I have obtained consent from the participant (or their guardian/nominee) to
--    share their information with Protector & Care for the purpose of this referral."
--
-- That tick was captured into form_submissions.payload and then dropped on the floor —
-- convert_submission_to_client copies name/email/phone/segment/status and nothing else. So the one
-- consent signal the intake actually collects never became a consent record.
--
-- BUT IT IS NOT THE PARTICIPANT'S CONSENT. It is a third party asserting that they obtained consent
-- somewhere we cannot see. Storing it as though the participant had consented directly would be the
-- more damaging bug: `compute_intake_completeness` accepts ANY un-revoked consent row, so a referrer's
-- tick would have satisfied the activation gate and let the participant be activated for service on
-- the strength of a box someone else clicked.
--
-- So: record it (it IS evidence, and losing it is worse), mark HOW it was obtained, and make the
-- activation gate refuse to count it.

alter table public.client_consents drop constraint if exists client_consents_source_ck;
alter table public.client_consents
  add constraint client_consents_source_ck
  check (source in ('portal','paper','verbal','imported','referral_attestation'));

comment on column public.client_consents.source is
  'How the consent was obtained. ''referral_attestation'' means a THIRD PARTY asserted they obtained '
  'it — evidence worth keeping, but not the participant''s own act, and it never satisfies the '
  'activation gate.';

-- ---------------------------------------------------------------------------
-- Conversion now preserves the attestation
-- ---------------------------------------------------------------------------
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
  v_consent text;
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

  INSERT INTO public.clients (tenant_id, name, email, phone, segment, status)
  VALUES (v_tenant, v_name,
          NULLIF(btrim(v_sub.payload->>'email'), ''),
          NULLIF(btrim(v_sub.payload->>'phone'), ''),
          v_segment, 'active')
  RETURNING id INTO v_client;

  -- The referrer's attestation, recorded as exactly what it is.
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
                               'referral_consent_attested', v_consent IN ('true','yes','on','1')));
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  RETURN v_client;
END;
$function$;

-- ---------------------------------------------------------------------------
-- The activation gate must not accept someone else's tick
-- ---------------------------------------------------------------------------
create or replace function public.has_participant_consent(_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (
    select 1 from public.client_consents
     where client_id = _client_id
       and granted_at is not null
       and revoked_at is null
       and (expires_at is null or expires_at > now())
       -- A third party's attestation is evidence, not the participant's own act.
       and coalesce(source, 'portal') <> 'referral_attestation'
  );
$$;

revoke all on function public.has_participant_consent(uuid) from public, anon;
grant execute on function public.has_participant_consent(uuid) to authenticated, service_role;

comment on function public.has_participant_consent(uuid) is
  'True only for consent the participant (or their nominee) gave directly. Excludes referral '
  'attestations, so a referrer ticking a box on a public form can never activate someone for service.';

-- ---------------------------------------------------------------------------
-- Wire it into the activation gate (only the consent check changes)
-- ---------------------------------------------------------------------------
create or replace function public.compute_intake_completeness(_client_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  _client record;
  _missing text[] := ARRAY[]::text[];
  _passed int := 0;
  _total int := 8;
  _has_contact boolean; _has_plan boolean; _has_goal boolean;
  _has_bucket boolean; _has_ledger boolean; _has_agreement boolean; _has_consent boolean;
  _duplicate_count int;
  _caller_tenant uuid;
  _k text;
BEGIN
  SELECT * INTO _client FROM public.clients WHERE id = _client_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('score', 0, 'missing', ARRAY['client_not_found'], 'can_activate', false);
  END IF;

  _caller_tenant := public.get_user_tenant_id(auth.uid());
  IF _caller_tenant IS NULL OR _caller_tenant <> _client.tenant_id THEN
    RETURN jsonb_build_object('score', 0, 'missing', ARRAY['access_denied'], 'can_activate', false);
  END IF;

  IF _client.name IS NOT NULL AND length(trim(_client.name)) > 0
     AND _client.date_of_birth IS NOT NULL
     AND _client.ndis_number_enc IS NOT NULL THEN
    _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'identity_incomplete'); END IF;

  IF _client.ndis_number_enc IS NULL THEN
    _duplicate_count := 0;
  ELSE
    _k := public._pii_key();
    SELECT COUNT(*) INTO _duplicate_count FROM public.clients c2
    WHERE c2.tenant_id = _client.tenant_id AND c2.id != _client_id AND c2.deleted_at IS NULL
      AND c2.status IN ('draft', 'pending', 'active')
      AND c2.ndis_number_enc IS NOT NULL
      AND pgp_sym_decrypt(c2.ndis_number_enc, _k) = pgp_sym_decrypt(_client.ndis_number_enc, _k);
  END IF;
  IF _duplicate_count = 0 THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'duplicate_ndis_number'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.client_contacts WHERE client_id = _client_id AND is_primary = true) INTO _has_contact;
  IF _has_contact THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'no_primary_contact'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.care_plans
    WHERE client_id = _client_id
      AND extraction_status IN ('extracted', 'confirmed')
      AND COALESCE(extraction_confidence, 0) >= 0.8) INTO _has_plan;
  IF _has_plan THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'care_plan_not_extracted_or_low_confidence'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.care_plan_goals g
    JOIN public.care_plans p ON p.id = g.care_plan_id
    WHERE p.client_id = _client_id) INTO _has_goal;
  IF _has_goal THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'no_care_plan_goal'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.funding_buckets fb
    WHERE fb.client_id = _client_id AND COALESCE(fb.allocated_amount, 0) > 0) INTO _has_bucket;
  SELECT EXISTS(SELECT 1 FROM public.budget_ledger bl
    WHERE bl.client_id = _client_id AND bl.entry_type = 'allocation') INTO _has_ledger;
  IF _has_bucket AND _has_ledger THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'budget_not_allocated'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.client_documents
    WHERE client_id = _client_id
      AND document_type = 'service_agreement'
      AND status = 'signed') INTO _has_agreement;
  IF _has_agreement THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'service_agreement_not_signed'); END IF;

  -- CHANGED: was "any un-revoked consent row", which a referrer's attestation satisfied. Activation
  -- now requires consent the participant or their nominee gave directly.
  _has_consent := public.has_participant_consent(_client_id);
  IF _has_consent THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'no_active_participant_consent'); END IF;

  RETURN jsonb_build_object(
    'score', round((_passed::numeric / _total) * 100),
    'passed', _passed, 'total', _total,
    'missing', _missing,
    'can_activate', _passed = _total
  );
END;
$function$;
