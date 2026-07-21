-- Clients-PII cutover, phase B (the cutover): stop storing cleartext NDIS / Aged-Care numbers at rest.
-- Applied only after every reader was migrated to the phase-A seams (20260722030000) and claiming +
-- family-verify were verified. See docs/PII_CUTOVER_RUNBOOK.md.
--
--   * add a non-sensitive display shadow (`•••• 123`, last 3) so list/portal views need no decryption
--   * trigger now encrypts + masks + NULLs the plaintext on write (matches the bank-encryption pattern)
--   * backfill: mask existing rows, then NULL their plaintext
--   * rewrite the 4 functions that read the plaintext as a PRESENCE / MATCH / display source, so they
--     keep working against the encrypted column: compute_intake_completeness (activation gate),
--     migration_find_duplicate (import dedup), route_incident_to_regulator (regulatory routing),
--     ndis_provider_portal_data (provider portal — now emits the masked value, least-privilege).
--
-- The plaintext columns are NULLed, NOT dropped — reversible (audit_logs hold the encrypted blobs),
-- and no view/type/default referencing them breaks. Dropping the columns is a later, separate step.

-- ── Display shadow columns (masked last-3; safe at rest) ───────────────────────────────────────────
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS ndis_number_mask text;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS aged_care_number_mask text;

CREATE OR REPLACE FUNCTION public._pii_mask(_v text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN _v IS NULL OR btrim(_v) = '' THEN NULL
    WHEN length(regexp_replace(_v, '\s', '', 'g')) <= 3 THEN '••••'
    ELSE '•••• ' || right(regexp_replace(_v, '\s', '', 'g'), 3)
  END;
$$;

-- ── Trigger: encrypt + mask + NULL the plaintext on write ──────────────────────────────────────────
-- CRITICAL: only ACT on a new NON-NULL plaintext (encrypt + mask + null it). A NULL plaintext is a
-- no-op — otherwise the backfill below (which sets ndis_number = NULL after encrypting) is misread as
-- an intentional clear and the trigger wipes the ciphertext it just preserved. Mirrors
-- tg_encrypt_entity_bank. Genuine "clear the number" is a separate, explicit operation.
CREATE OR REPLACE FUNCTION public.tg_clients_encrypt_pii()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE k text;
BEGIN
  IF NEW.ndis_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.ndis_number IS DISTINCT FROM OLD.ndis_number)
  THEN
    k := public._pii_key();
    NEW.ndis_number_enc  := pgp_sym_encrypt(NEW.ndis_number, k);
    NEW.ndis_number_mask := public._pii_mask(NEW.ndis_number);
    NEW.ndis_number      := NULL;   -- no cleartext at rest
  END IF;

  IF NEW.aged_care_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.aged_care_number IS DISTINCT FROM OLD.aged_care_number)
  THEN
    IF k IS NULL THEN k := public._pii_key(); END IF;
    NEW.aged_care_number_enc  := pgp_sym_encrypt(NEW.aged_care_number, k);
    NEW.aged_care_number_mask := public._pii_mask(NEW.aged_care_number);
    NEW.aged_care_number      := NULL;
  END IF;

  RETURN NEW;
END;
$$;

-- ── Backfill: mask existing rows, then NULL their plaintext ────────────────────────────────────────
UPDATE public.clients SET
  ndis_number_enc  = COALESCE(ndis_number_enc, CASE WHEN ndis_number IS NOT NULL THEN pgp_sym_encrypt(ndis_number, public._pii_key()) END),
  ndis_number_mask = CASE
                       WHEN ndis_number IS NOT NULL THEN public._pii_mask(ndis_number)
                       WHEN ndis_number_enc IS NOT NULL THEN public._pii_mask(pgp_sym_decrypt(ndis_number_enc, public._pii_key()))
                     END,
  ndis_number = NULL
WHERE ndis_number IS NOT NULL OR ndis_number_enc IS NOT NULL;

UPDATE public.clients SET
  aged_care_number_enc  = COALESCE(aged_care_number_enc, CASE WHEN aged_care_number IS NOT NULL THEN pgp_sym_encrypt(aged_care_number, public._pii_key()) END),
  aged_care_number_mask = CASE
                            WHEN aged_care_number IS NOT NULL THEN public._pii_mask(aged_care_number)
                            WHEN aged_care_number_enc IS NOT NULL THEN public._pii_mask(pgp_sym_decrypt(aged_care_number_enc, public._pii_key()))
                          END,
  aged_care_number = NULL
WHERE aged_care_number IS NOT NULL OR aged_care_number_enc IS NOT NULL;

-- ── Rewrite readers that used the plaintext as PRESENCE / MATCH / display ──────────────────────────

-- Activation gate: identity presence via the encrypted column; duplicate detection via decrypt-compare.
CREATE OR REPLACE FUNCTION public.compute_intake_completeness(_client_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $function$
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

  -- 1. Identity (NDIS number now lives encrypted at rest — presence via _enc)
  IF _client.name IS NOT NULL AND length(trim(_client.name)) > 0
     AND _client.date_of_birth IS NOT NULL
     AND _client.ndis_number_enc IS NOT NULL THEN
    _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'identity_incomplete'); END IF;

  -- 2. No duplicate NDIS (ciphertext is non-deterministic — compare decrypted values within the tenant)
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

  -- 3. Primary contact
  SELECT EXISTS(SELECT 1 FROM public.client_contacts WHERE client_id = _client_id AND is_primary = true) INTO _has_contact;
  IF _has_contact THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'no_primary_contact'); END IF;

  -- 4. Care plan extracted
  SELECT EXISTS(SELECT 1 FROM public.care_plans
    WHERE client_id = _client_id
      AND extraction_status IN ('extracted', 'confirmed')
      AND COALESCE(extraction_confidence, 0) >= 0.8) INTO _has_plan;
  IF _has_plan THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'care_plan_not_extracted_or_low_confidence'); END IF;

  -- 5. At least 1 goal
  SELECT EXISTS(SELECT 1 FROM public.care_plan_goals g
    JOIN public.care_plans p ON p.id = g.care_plan_id
    WHERE p.client_id = _client_id) INTO _has_goal;
  IF _has_goal THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'no_care_plan_goal'); END IF;

  -- 6. Budget allocated + ledger entry
  SELECT EXISTS(SELECT 1 FROM public.funding_buckets fb
    WHERE fb.client_id = _client_id AND COALESCE(fb.allocated_amount, 0) > 0) INTO _has_bucket;
  SELECT EXISTS(SELECT 1 FROM public.budget_ledger bl
    WHERE bl.client_id = _client_id AND bl.entry_type = 'allocation') INTO _has_ledger;
  IF _has_bucket AND _has_ledger THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'budget_not_allocated'); END IF;

  -- 7. Service agreement signed
  SELECT EXISTS(SELECT 1 FROM public.client_documents
    WHERE client_id = _client_id
      AND document_type = 'service_agreement'
      AND status = 'signed') INTO _has_agreement;
  IF _has_agreement THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'service_agreement_not_signed'); END IF;

  -- 8. Active consent
  SELECT EXISTS(SELECT 1 FROM public.client_consents
    WHERE client_id = _client_id
      AND granted_at IS NOT NULL
      AND revoked_at IS NULL) INTO _has_consent;
  IF _has_consent THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'no_active_consent'); END IF;

  RETURN jsonb_build_object(
    'score', round((_passed::numeric / _total) * 100),
    'passed', _passed, 'total', _total,
    'missing', _missing,
    'can_activate', _passed = _total
  );
END;
$function$;

-- Import dedup: match clients on the decrypted NDIS number.
CREATE OR REPLACE FUNCTION public.migration_find_duplicate(_tenant_id uuid, _entity text, _candidate jsonb)
RETURNS TABLE(match_id uuid, match_type text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $function$
DECLARE
  _natural_match uuid;
  _external_match uuid;
BEGIN
  IF _entity NOT IN ('clients', 'employees', 'invoices') THEN
    RAISE EXCEPTION 'Unsupported entity for migration: %', _entity;
  END IF;

  IF _entity = 'clients' AND _candidate->>'ndis_number' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.clients
     WHERE tenant_id = _tenant_id
       AND ndis_number_enc IS NOT NULL
       AND pgp_sym_decrypt(ndis_number_enc, public._pii_key()) = _candidate->>'ndis_number'
     LIMIT 1;
  ELSIF _entity = 'employees' AND _candidate->>'email' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.employees
     WHERE tenant_id = _tenant_id AND lower(email) = lower(_candidate->>'email')
     LIMIT 1;
  ELSIF _entity = 'invoices' AND _candidate->>'invoice_number' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.invoices
     WHERE tenant_id = _tenant_id AND invoice_number = _candidate->>'invoice_number'
     LIMIT 1;
  END IF;

  IF _natural_match IS NOT NULL THEN
    RETURN QUERY SELECT _natural_match, 'natural'::text;
    RETURN;
  END IF;

  IF _candidate->>'external_id' IS NOT NULL THEN
    EXECUTE format(
      'SELECT id FROM public.%I WHERE tenant_id = $1 AND external_id = $2 LIMIT 1',
      _entity
    ) INTO _external_match
    USING _tenant_id, _candidate->>'external_id';
  END IF;

  IF _external_match IS NOT NULL THEN
    RETURN QUERY SELECT _external_match, 'external'::text;
  END IF;
END;
$function$;

-- Regulatory routing: infer program from the encrypted-column presence.
CREATE OR REPLACE FUNCTION public.route_incident_to_regulator()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_program text;
  v_regulator text;
  v_priority smallint;
  v_due timestamptz;
  v_has_childcare boolean;
  v_has_ndis boolean;
  v_has_aged boolean;
  v_notif_id uuid;
BEGIN
  IF NOT public.is_reportable_incident(NEW.incident_type, NEW.severity) THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM public.regulatory_notifications WHERE incident_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  v_program := NEW.program;

  IF v_program IS NULL AND NEW.client_id IS NOT NULL THEN
    SELECT (ndis_number_enc IS NOT NULL), (aged_care_number_enc IS NOT NULL)
      INTO v_has_ndis, v_has_aged
      FROM public.clients WHERE id = NEW.client_id;
    IF v_has_ndis THEN v_program := 'ndis';
    ELSIF v_has_aged THEN v_program := 'aged_care';
    END IF;
  END IF;

  IF v_program IS NULL THEN
    SELECT
      bool_or(capability = 'care.childcare' AND enabled),
      bool_or(capability = 'care.ndis' AND enabled),
      bool_or(capability = 'care.aged_care' AND enabled)
    INTO v_has_childcare, v_has_ndis, v_has_aged
    FROM public.tenant_capabilities WHERE tenant_id = NEW.tenant_id;

    IF v_has_childcare AND NOT v_has_ndis AND NOT v_has_aged THEN v_program := 'childcare';
    ELSIF v_has_ndis AND NOT v_has_childcare AND NOT v_has_aged THEN v_program := 'ndis';
    ELSIF v_has_aged AND NOT v_has_childcare AND NOT v_has_ndis THEN v_program := 'aged_care';
    END IF;
  END IF;

  IF v_program IS NULL THEN
    INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
    SELECT NEW.tenant_id, ur.user_id,
           'Reportable incident needs program classification',
           'Incident is reportable but program (childcare/NDIS/aged care) could not be inferred. Please classify manually.',
           'warning', '/incidents/' || NEW.id
    FROM public.user_roles ur
    WHERE ur.role IN ('platform_admin','company_admin','manager')
      AND EXISTS (SELECT 1 FROM public.profiles p
                   WHERE p.user_id = ur.user_id AND p.tenant_id = NEW.tenant_id);
    RETURN NEW;
  END IF;

  v_regulator := CASE v_program
    WHEN 'childcare' THEN 'acecqa'
    WHEN 'ndis' THEN 'ndis_commission'
    WHEN 'aged_care' THEN 'sirs'
  END;

  IF NEW.severity IN ('critical','serious')
     OR NEW.incident_type IN ('death','serious_injury','abuse','assault','missing_child','missing_person','sexual_misconduct')
  THEN
    v_priority := 1;
    v_due := COALESCE(NEW.reported_at, now()) + interval '24 hours';
  ELSE
    v_priority := 2;
    v_due := COALESCE(NEW.reported_at, now()) +
      CASE v_program WHEN 'aged_care' THEN interval '30 days' ELSE interval '7 days' END;
  END IF;

  INSERT INTO public.regulatory_notifications (
    tenant_id, incident_id, client_id, regulator, program, priority, due_at, payload
  ) VALUES (
    NEW.tenant_id, NEW.id, NEW.client_id, v_regulator, v_program, v_priority, v_due,
    jsonb_build_object(
      'incident_type', NEW.incident_type,
      'severity', NEW.severity,
      'description', NEW.description,
      'reported_at', NEW.reported_at,
      'immediate_action_taken', NEW.immediate_action_taken
    )
  ) RETURNING id INTO v_notif_id;

  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
  SELECT NEW.tenant_id, ur.user_id,
    'Regulatory notification required: ' || upper(v_regulator),
    'Priority ' || v_priority || ' incident must be reported to ' ||
      CASE v_regulator
        WHEN 'acecqa' THEN 'ACECQA'
        WHEN 'ndis_commission' THEN 'the NDIS Commission'
        WHEN 'sirs' THEN 'SIRS (Aged Care)'
      END ||
      ' by ' || to_char(v_due, 'DD/MM/YYYY HH24:MI'),
    CASE WHEN v_priority = 1 THEN 'error' ELSE 'warning' END,
    '/regulatory-notifications/' || v_notif_id
  FROM public.user_roles ur
  WHERE ur.role IN ('platform_admin','company_admin','manager')
    AND EXISTS (SELECT 1 FROM public.profiles p
                 WHERE p.user_id = ur.user_id AND p.tenant_id = NEW.tenant_id);

  BEGIN
    INSERT INTO public.system_events (tenant_id, event_type, payload)
    VALUES (NEW.tenant_id, 'regulatory.notification.created',
      jsonb_build_object(
        'notification_id', v_notif_id, 'incident_id', NEW.id,
        'regulator', v_regulator, 'program', v_program,
        'priority', v_priority, 'due_at', v_due
      ));
  EXCEPTION WHEN undefined_table OR undefined_column THEN NULL;
  END;

  RETURN NEW;
END;
$function$;

-- Provider portal: external subcontractors see only the MASKED participant NDIS number (least-privilege).
CREATE OR REPLACE FUNCTION public.ndis_provider_portal_data(_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'ndis', 'pg_catalog' AS $function$
DECLARE
  _pid uuid;
  _provider jsonb;
  _participants jsonb;
BEGIN
  IF _user_id IS NULL THEN RETURN NULL; END IF;

  SELECT pu.provider_id INTO _pid
  FROM ndis.provider_users pu
  WHERE pu.user_id = _user_id
  LIMIT 1;

  IF _pid IS NULL THEN RETURN NULL; END IF;

  SELECT jsonb_build_object(
    'id', p.id, 'entity_name', p.entity_name, 'abn', p.abn,
    'supplier_type', p.supplier_type, 'status', p.status)
  INTO _provider
  FROM ndis.providers p
  WHERE p.id = _pid;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'allocation_id', a.id,
      'participant_id', c.id,
      'name', c.name,
      'ndis_number', c.ndis_number_mask,
      'plan_management_type', c.plan_management_type,
      'status', c.status,
      'suburb', c.city,
      'state', c.state,
      'allocated_at', a.allocated_at
    ) ORDER BY c.name), '[]'::jsonb)
  INTO _participants
  FROM ndis.provider_allocations a
  JOIN public.clients c ON c.id = a.participant_id
  WHERE a.provider_id = _pid AND a.status = 'active';

  RETURN jsonb_build_object('provider', _provider, 'participants', _participants);
END;
$function$;
