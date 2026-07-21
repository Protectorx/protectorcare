-- Harden subcontractor bank details: encrypt the bank account number at rest (pgp_sym via the Vault
-- pii_encryption_key, reusing the clients-PII pattern) and — unlike clients, which retains plaintext —
-- NULL the plaintext so there's no cleartext account number at rest. Owner reads their own decrypted;
-- staff read via a gated, audit-logged RPC. BSB + account name stay plaintext (not sensitive PII).

ALTER TABLE public.business_entities ADD COLUMN IF NOT EXISTS bank_account_number_enc bytea;

-- Encrypt-on-write + wipe plaintext.
CREATE OR REPLACE FUNCTION public.tg_encrypt_entity_bank()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.bank_account_number IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.bank_account_number IS DISTINCT FROM OLD.bank_account_number AND NEW.bank_account_number IS NOT NULL)
  THEN
    NEW.bank_account_number_enc := pgp_sym_encrypt(NEW.bank_account_number, public._pii_key());
    NEW.bank_account_number := NULL;   -- no cleartext at rest
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_encrypt_entity_bank() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS encrypt_entity_bank ON public.business_entities;
CREATE TRIGGER encrypt_entity_bank BEFORE INSERT OR UPDATE ON public.business_entities
  FOR EACH ROW EXECUTE FUNCTION public.tg_encrypt_entity_bank();

-- Backfill any existing plaintext account numbers, then null them.
UPDATE public.business_entities
  SET bank_account_number_enc = pgp_sym_encrypt(bank_account_number, public._pii_key()), bank_account_number = NULL
  WHERE bank_account_number IS NOT NULL;

-- Staff decrypt (tenant-scoped, role-gated, audit-logged) — mirrors decrypt_client_pii.
CREATE OR REPLACE FUNCTION public.decrypt_entity_bank(_entity_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_caller_tenant uuid := public.get_user_tenant_id(auth.uid()); r record;
BEGIN
  IF NOT (public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role) OR public.has_role(v_uid,'manager'::app_role)) THEN
    RETURN NULL;
  END IF;
  SELECT tenant_id, bank_account_number_enc INTO r FROM public.business_entities WHERE id = _entity_id;
  IF NOT FOUND OR v_caller_tenant IS NULL OR r.tenant_id IS DISTINCT FROM v_caller_tenant THEN RETURN NULL; END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_caller_tenant, v_uid, 'entity_bank_decrypt', 'business_entities', jsonb_build_object('entity_id', _entity_id));
  RETURN CASE WHEN r.bank_account_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.bank_account_number_enc, public._pii_key()) END;
END; $$;
REVOKE ALL ON FUNCTION public.decrypt_entity_bank(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decrypt_entity_bank(uuid) TO authenticated;

-- Completeness gate: bank is present when the ENCRYPTED column is set (plaintext is now always null).
CREATE OR REPLACE FUNCTION public.recompute_entity_onboarding(_entity_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_type text; v_status text; v_docs_ok boolean; v_fields_ok boolean;
BEGIN
  SELECT entity_type, onboarding_status INTO v_type, v_status FROM public.business_entities WHERE id = _entity_id;
  IF v_type IS NULL THEN RETURN; END IF;
  IF v_status NOT IN ('invited','onboarding','submitted','changes_requested') THEN RETURN; END IF;
  SELECT NOT EXISTS (
    SELECT 1 FROM public.subcontractor_requirements r
    WHERE r.entity_type = v_type AND r.is_required
      AND NOT EXISTS (SELECT 1 FROM public.business_entity_documents d
        WHERE d.entity_id = _entity_id AND d.doc_type = r.doc_type
          AND (d.expires_at IS NULL OR d.expires_at >= current_date))
  ) INTO v_docs_ok;
  SELECT (legal_name IS NOT NULL AND abn IS NOT NULL AND registered_address IS NOT NULL AND contact_email IS NOT NULL
          AND bank_account_name IS NOT NULL AND bank_bsb IS NOT NULL AND bank_account_number_enc IS NOT NULL
          AND (entity_type <> 'provider' OR ndis_registration_id IS NOT NULL))
    INTO v_fields_ok FROM public.business_entities WHERE id = _entity_id;
  IF v_docs_ok AND v_fields_ok THEN
    UPDATE public.business_entities SET onboarding_status='submitted', submitted_at=COALESCE(submitted_at,now()), updated_at=now()
      WHERE id=_entity_id AND onboarding_status <> 'submitted';
  ELSE
    UPDATE public.business_entities SET onboarding_status='onboarding', submitted_at=NULL, updated_at=now()
      WHERE id=_entity_id AND onboarding_status='submitted';
  END IF;
END; $$;
REVOKE ALL ON FUNCTION public.recompute_entity_onboarding(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.recompute_entity_onboarding(uuid) TO authenticated;

-- Owner reads their OWN decrypted bank number in the onboarding form.
CREATE OR REPLACE FUNCTION public.get_my_onboarding(_entity_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_eid uuid; v_type text; v_result jsonb;
BEGIN
  SELECT m.entity_id INTO v_eid
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  WHERE m.user_id = auth.uid() AND m.active AND (_entity_id IS NULL OR m.entity_id = _entity_id)
  ORDER BY (b.onboarding_status NOT IN ('active','suspended','rejected')) DESC, b.created_at
  LIMIT 1;
  IF v_eid IS NULL THEN RETURN NULL; END IF;
  SELECT entity_type INTO v_type FROM public.business_entities WHERE id = v_eid;
  SELECT jsonb_build_object(
    'entity', (SELECT to_jsonb(e) FROM (
      SELECT id, entity_type, legal_name, trading_name, abn, contact_email, ndis_registration_id,
             registered_address, bank_account_name, bank_bsb,
             CASE WHEN bank_account_number_enc IS NOT NULL THEN pgp_sym_decrypt(bank_account_number_enc, public._pii_key()) ELSE NULL END AS bank_account_number,
             onboarding_status, submitted_at, review_notes
      FROM public.business_entities WHERE id = v_eid) e),
    'requirements', (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.sort_order), '[]'::jsonb) FROM (
      SELECT doc_type, label, is_required, has_expiry, sort_order
      FROM public.subcontractor_requirements WHERE entity_type = v_type) r),
    'documents', (SELECT COALESCE(jsonb_agg(to_jsonb(d)), '[]'::jsonb) FROM (
      SELECT id, doc_type, file_path, reference_no, issued_at, expires_at, status, notes, uploaded_at
      FROM public.business_entity_documents WHERE entity_id = v_eid) d)
  ) INTO v_result;
  RETURN v_result;
END; $$;
REVOKE ALL ON FUNCTION public.get_my_onboarding(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_my_onboarding(uuid) TO authenticated;
