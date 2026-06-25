
-- 0. ENUM
ALTER TYPE invoice_status ADD VALUE IF NOT EXISTS 'hold';
ALTER TYPE invoice_status ADD VALUE IF NOT EXISTS 'approved';

-- 0b. SCHEMA: link client_notes to shifts and goals
ALTER TABLE public.client_notes
  ADD COLUMN IF NOT EXISTS shift_id uuid REFERENCES public.client_shifts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS related_goal_id uuid REFERENCES public.care_plan_goals(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_client_notes_shift ON public.client_notes (shift_id);

-- 1. SHIFT-PAY LOCK
ALTER TABLE public.client_shifts
  ADD COLUMN IF NOT EXISTS shift_pay_locked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS shift_pay_locked_at timestamptz;

CREATE OR REPLACE FUNCTION public.lock_shift_pay_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.shift_pay_locked = true THEN
    IF NEW.start_time IS DISTINCT FROM OLD.start_time
       OR NEW.end_time IS DISTINCT FROM OLD.end_time
       OR NEW.assigned_worker_id IS DISTINCT FROM OLD.assigned_worker_id
       OR NEW.client_id IS DISTINCT FROM OLD.client_id
       OR NEW.shift_pay_locked IS DISTINCT FROM OLD.shift_pay_locked THEN
      RAISE EXCEPTION 'SHIFT_PAY_LOCKED: Cannot modify pay-affecting fields on a locked shift (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.shift_pay_locked = true AND COALESCE(OLD.shift_pay_locked, false) = false THEN
    NEW.shift_pay_locked_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lock_shift_pay ON public.client_shifts;
CREATE TRIGGER trg_lock_shift_pay
  BEFORE UPDATE ON public.client_shifts
  FOR EACH ROW EXECUTE FUNCTION public.lock_shift_pay_trigger();

-- 2. NDIS UNIQUENESS
CREATE UNIQUE INDEX IF NOT EXISTS uniq_clients_tenant_ndis_active
  ON public.clients (tenant_id, ndis_number)
  WHERE ndis_number IS NOT NULL
    AND deleted_at IS NULL
    AND status IN ('draft', 'pending', 'active');

-- 3. BUDGET LEDGER → FUNDING BUCKET RECOMPUTE
CREATE OR REPLACE FUNCTION public.recompute_funding_bucket_balance()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _bucket_id uuid;
  _spent numeric := 0;
  _committed numeric := 0;
BEGIN
  _bucket_id := COALESCE(NEW.funding_bucket_id, OLD.funding_bucket_id);
  IF _bucket_id IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;

  SELECT COALESCE(SUM(amount), 0) INTO _spent
  FROM public.budget_ledger
  WHERE funding_bucket_id = _bucket_id AND entry_type = 'debit';

  SELECT COALESCE(SUM(amount), 0) INTO _committed
  FROM public.budget_ledger
  WHERE funding_bucket_id = _bucket_id AND entry_type = 'commit';

  UPDATE public.funding_buckets
  SET spent_amount = _spent,
      committed_amount = _committed,
      updated_at = now()
  WHERE id = _bucket_id;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_recompute_bucket_balance ON public.budget_ledger;
CREATE TRIGGER trg_recompute_bucket_balance
  AFTER INSERT OR UPDATE OR DELETE ON public.budget_ledger
  FOR EACH ROW EXECUTE FUNCTION public.recompute_funding_bucket_balance();

-- 4. compute_intake_completeness (uses clients.name, client_documents.status, client_consents.granted_at)
CREATE OR REPLACE FUNCTION public.compute_intake_completeness(_client_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _client record;
  _missing text[] := ARRAY[]::text[];
  _passed int := 0;
  _total int := 8;
  _has_contact boolean; _has_plan boolean; _has_goal boolean;
  _has_bucket boolean; _has_ledger boolean; _has_agreement boolean; _has_consent boolean;
  _duplicate_count int;
BEGIN
  SELECT * INTO _client FROM public.clients WHERE id = _client_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('score', 0, 'missing', ARRAY['client_not_found'], 'can_activate', false);
  END IF;

  -- 1. Identity
  IF _client.name IS NOT NULL AND length(trim(_client.name)) > 0
     AND _client.date_of_birth IS NOT NULL
     AND _client.ndis_number IS NOT NULL AND length(trim(_client.ndis_number)) > 0 THEN
    _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'identity_incomplete'); END IF;

  -- 2. No duplicate NDIS
  SELECT COUNT(*) INTO _duplicate_count FROM public.clients
  WHERE tenant_id = _client.tenant_id AND ndis_number = _client.ndis_number
    AND id != _client_id AND deleted_at IS NULL
    AND status IN ('draft', 'pending', 'active');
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

  -- 7. Service agreement signed (status='signed')
  SELECT EXISTS(SELECT 1 FROM public.client_documents
    WHERE client_id = _client_id
      AND document_type = 'service_agreement'
      AND status = 'signed') INTO _has_agreement;
  IF _has_agreement THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'service_agreement_not_signed'); END IF;

  -- 8. Active consent (granted, not revoked)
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
$$;

-- 5. validate_shift_completion (uses check_in/check_out)
CREATE OR REPLACE FUNCTION public.validate_shift_completion(_shift_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _shift record;
  _missing text[] := ARRAY[]::text[];
  _step_count int;
  _note_ok boolean; _emar_pending int; _open_incidents int;
  _has_check_in boolean; _has_check_out boolean; _signatures_ok boolean;
BEGIN
  SELECT * INTO _shift FROM public.client_shifts WHERE id = _shift_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('valid', false, 'missing', ARRAY['shift_not_found']); END IF;

  SELECT COUNT(*) INTO _step_count FROM public.shift_completion_steps
  WHERE shift_id = _shift_id AND completed = true;
  IF _step_count < 7 THEN _missing := array_append(_missing, format('only_%s_of_7_steps_complete', _step_count)); END IF;

  SELECT EXISTS(SELECT 1 FROM public.client_notes
    WHERE shift_id = _shift_id
      AND length(coalesce(content, '')) >= 50
      AND related_goal_id IS NOT NULL) INTO _note_ok;
  IF NOT _note_ok THEN _missing := array_append(_missing, 'progress_note_missing_or_too_short_or_unlinked'); END IF;

  SELECT COUNT(*) INTO _emar_pending FROM public.emar_records
  WHERE shift_id = _shift_id AND administered_at IS NULL;
  IF _emar_pending > 0 THEN _missing := array_append(_missing, format('%s_emar_records_pending', _emar_pending)); END IF;

  SELECT COUNT(*) INTO _open_incidents FROM public.incidents
  WHERE shift_id = _shift_id AND status = 'open';
  IF _open_incidents > 0 THEN _missing := array_append(_missing, format('%s_open_incidents', _open_incidents)); END IF;

  SELECT bool_or(check_in IS NOT NULL), bool_or(check_out IS NOT NULL)
  INTO _has_check_in, _has_check_out
  FROM public.client_attendance WHERE shift_id = _shift_id;

  IF NOT COALESCE(_has_check_in, false) THEN _missing := array_append(_missing, 'no_check_in'); END IF;
  IF NOT COALESCE(_has_check_out, false) THEN _missing := array_append(_missing, 'no_check_out'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.shift_completion_steps
    WHERE shift_id = _shift_id AND step_number = 7 AND completed = true
      AND data ? 'worker_signature' AND data ? 'client_signature') INTO _signatures_ok;
  IF NOT _signatures_ok THEN _missing := array_append(_missing, 'signatures_missing'); END IF;

  RETURN jsonb_build_object(
    'valid', array_length(_missing, 1) IS NULL,
    'missing', _missing,
    'shift_id', _shift_id
  );
END;
$$;

-- 6. INDEXES
CREATE INDEX IF NOT EXISTS idx_client_contacts_client_primary
  ON public.client_contacts (client_id) WHERE is_primary = true;
CREATE INDEX IF NOT EXISTS idx_care_plans_client_extraction
  ON public.care_plans (client_id, extraction_status, extraction_confidence);
CREATE INDEX IF NOT EXISTS idx_funding_buckets_client_alloc
  ON public.funding_buckets (client_id) WHERE allocated_amount > 0;
CREATE INDEX IF NOT EXISTS idx_budget_ledger_client_type
  ON public.budget_ledger (client_id, entry_type);
CREATE INDEX IF NOT EXISTS idx_client_documents_client_type_status
  ON public.client_documents (client_id, document_type, status);
CREATE INDEX IF NOT EXISTS idx_client_consents_client_active
  ON public.client_consents (client_id) WHERE granted_at IS NOT NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_shift_completion_steps_shift
  ON public.shift_completion_steps (shift_id, completed);
CREATE INDEX IF NOT EXISTS idx_client_notes_shift_goal
  ON public.client_notes (shift_id) WHERE related_goal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_emar_records_shift_pending
  ON public.emar_records (shift_id) WHERE administered_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_incidents_shift_open
  ON public.incidents (shift_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_client_attendance_shift
  ON public.client_attendance (shift_id);
