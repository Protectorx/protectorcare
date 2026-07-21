-- Subcontractor onboarding — PHASE B (entity-side form seams). Private doc storage + scoped read/write
-- RPCs so a tenant-less entity member can fill their own onboarding without touching the table
-- directly. Document metadata rows are inserted via the bed_member_rw RLS policy (Phase A); the file
-- bytes go to the private 'subcontractor-docs' bucket, foldered by entity_id.

-- ── Private storage bucket ────────────────────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public) VALUES ('subcontractor-docs','subcontractor-docs', false)
ON CONFLICT (id) DO NOTHING;

-- Files live at "<entity_id>/<doc_type>-<ts>.<ext>". A member reads/writes only their own entity's
-- folder; tenant staff (verifiers) read any folder in their tenant. Signed-URL access only (private).
DROP POLICY IF EXISTS "subdocs_member_rw" ON storage.objects;
CREATE POLICY "subdocs_member_rw" ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'subcontractor-docs' AND EXISTS (
    SELECT 1 FROM public.business_entity_members m
    WHERE m.entity_id::text = (storage.foldername(name))[1] AND m.user_id = auth.uid() AND m.active))
  WITH CHECK (bucket_id = 'subcontractor-docs' AND EXISTS (
    SELECT 1 FROM public.business_entity_members m
    WHERE m.entity_id::text = (storage.foldername(name))[1] AND m.user_id = auth.uid() AND m.active));
DROP POLICY IF EXISTS "subdocs_staff_read" ON storage.objects;
CREATE POLICY "subdocs_staff_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'subcontractor-docs' AND EXISTS (
    SELECT 1 FROM public.business_entities b
    WHERE b.id::text = (storage.foldername(name))[1] AND b.tenant_id = public.get_user_tenant_id(auth.uid())
      AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role))));

-- ── Read: one call returns the whole onboarding state for the caller's entity ──────────────────────
CREATE OR REPLACE FUNCTION public.get_my_onboarding(_entity_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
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
             registered_address, bank_account_name, bank_bsb, bank_account_number,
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

-- ── Write: update the business/bank fields of the caller's entity (pre-approval only) ──────────────
CREATE OR REPLACE FUNCTION public.update_my_onboarding(_entity_id uuid, _fields jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_status text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = _entity_id AND m.user_id = auth.uid() AND m.active) THEN
    RAISE EXCEPTION 'not a member of this entity';
  END IF;
  SELECT onboarding_status INTO v_status FROM public.business_entities WHERE id = _entity_id;
  IF v_status IN ('active','suspended','rejected') THEN RAISE EXCEPTION 'onboarding is closed for this entity'; END IF;

  UPDATE public.business_entities SET
    legal_name           = COALESCE(NULLIF(_fields->>'legal_name',''),           legal_name),
    trading_name         = COALESCE(_fields->>'trading_name',                     trading_name),
    abn                  = COALESCE(NULLIF(_fields->>'abn',''),                   abn),
    contact_email        = COALESCE(NULLIF(_fields->>'contact_email',''),         contact_email),
    ndis_registration_id = COALESCE(_fields->>'ndis_registration_id',             ndis_registration_id),
    registered_address   = COALESCE(NULLIF(_fields->>'registered_address',''),    registered_address),
    bank_account_name    = COALESCE(NULLIF(_fields->>'bank_account_name',''),     bank_account_name),
    bank_bsb             = COALESCE(NULLIF(_fields->>'bank_bsb',''),              bank_bsb),
    bank_account_number  = COALESCE(NULLIF(_fields->>'bank_account_number',''),   bank_account_number),
    onboarding_status    = CASE WHEN onboarding_status = 'invited' THEN 'onboarding' ELSE onboarding_status END,
    updated_at = now()
  WHERE id = _entity_id;

  PERFORM public.recompute_entity_onboarding(_entity_id);
END; $$;
REVOKE ALL ON FUNCTION public.update_my_onboarding(uuid, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.update_my_onboarding(uuid, jsonb) TO authenticated;