-- Subcontractor onboarding — PHASE A (schema). Spec: docs/subcontractor-onboarding-spec.md.
-- Decisions locked 2026-07-21: Option A (business_entities is the unified registry: provider |
-- plan_management | support_coordination); PRTCAS approves the business once after a doc pack; expiry
-- auto-suspend with a 3mo/1mo/1wk/1day reminder ladder; agreement e-signed, stat-dec witnessed upload.
-- Additive only — no existing flow changes yet (form/inbox/worker-mgmt are Phases B–D).

-- ── 1. business_entities: unified registry + onboarding lifecycle ──────────────────────────────────
ALTER TABLE public.business_entities
  ADD COLUMN IF NOT EXISTS onboarding_status   text NOT NULL DEFAULT 'invited',  -- invited|onboarding|submitted|active|changes_requested|rejected|suspended
  ADD COLUMN IF NOT EXISTS provider_id         uuid,
  ADD COLUMN IF NOT EXISTS registered_address  text,
  ADD COLUMN IF NOT EXISTS bank_account_name   text,
  ADD COLUMN IF NOT EXISTS bank_bsb            text,
  ADD COLUMN IF NOT EXISTS bank_account_number text,
  ADD COLUMN IF NOT EXISTS password_set_at     timestamptz,
  ADD COLUMN IF NOT EXISTS submitted_at        timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by         uuid,
  ADD COLUMN IF NOT EXISTS reviewed_at         timestamptz,
  ADD COLUMN IF NOT EXISTS review_notes        text;
COMMENT ON COLUMN public.business_entities.bank_account_number IS 'PII — plaintext matches existing employees pattern; encrypt in a hardening pass.';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='business_entities_provider_id_fkey') THEN
    ALTER TABLE public.business_entities ADD CONSTRAINT business_entities_provider_id_fkey
      FOREIGN KEY (provider_id) REFERENCES ndis.providers(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Seed onboarding_status from the existing coarse status for any current rows.
UPDATE public.business_entities SET onboarding_status =
  CASE status WHEN 'active' THEN 'active' WHEN 'suspended' THEN 'suspended' WHEN 'pending' THEN 'submitted' ELSE 'invited' END
WHERE onboarding_status = 'invited';

-- ── 2. subcontractor_requirements (config: which docs are required per type) ───────────────────────
CREATE TABLE IF NOT EXISTS public.subcontractor_requirements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL,
  doc_type    text NOT NULL,
  label       text NOT NULL,
  is_required boolean NOT NULL DEFAULT true,
  has_expiry  boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  UNIQUE (entity_type, doc_type)
);
ALTER TABLE public.subcontractor_requirements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS screq_read ON public.subcontractor_requirements;
CREATE POLICY screq_read ON public.subcontractor_requirements FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS screq_admin ON public.subcontractor_requirements;
CREATE POLICY screq_admin ON public.subcontractor_requirements FOR ALL TO authenticated
  USING (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role));

INSERT INTO public.subcontractor_requirements (entity_type, doc_type, label, is_required, has_expiry, sort_order) VALUES
  ('provider','public_liability_insurance','Public liability insurance',true,true,10),
  ('provider','professional_indemnity_insurance','Professional indemnity insurance',false,true,20),
  ('provider','police_check','Police check',true,false,30),
  ('provider','ndis_worker_check','NDIS Worker Screening Check',true,true,40),
  ('provider','statutory_declaration','Statutory declaration (witnessed)',true,false,50),
  ('provider','subcontractor_agreement','Subcontractor agreement',true,false,60),
  ('provider','conflict_of_interest','Conflict-of-interest declaration',false,false,70),
  ('plan_management','public_liability_insurance','Public liability insurance',true,true,10),
  ('plan_management','professional_indemnity_insurance','Professional indemnity insurance',true,true,20),
  ('plan_management','police_check','Police check',true,false,30),
  ('plan_management','ndis_worker_check','NDIS Worker Screening Check',true,true,40),
  ('plan_management','statutory_declaration','Statutory declaration (witnessed)',true,false,50),
  ('plan_management','subcontractor_agreement','Subcontractor agreement',true,false,60),
  ('plan_management','conflict_of_interest','Conflict-of-interest declaration',true,false,70),
  ('support_coordination','public_liability_insurance','Public liability insurance',true,true,10),
  ('support_coordination','professional_indemnity_insurance','Professional indemnity insurance',true,true,20),
  ('support_coordination','police_check','Police check',true,false,30),
  ('support_coordination','ndis_worker_check','NDIS Worker Screening Check',true,true,40),
  ('support_coordination','statutory_declaration','Statutory declaration (witnessed)',true,false,50),
  ('support_coordination','subcontractor_agreement','Subcontractor agreement',true,false,60),
  ('support_coordination','conflict_of_interest','Conflict-of-interest declaration',true,false,70)
ON CONFLICT (entity_type, doc_type) DO NOTHING;

-- ── 3. business_entity_documents (the uploaded compliance pack) ────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.business_entity_documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id           uuid NOT NULL REFERENCES public.business_entities(id) ON DELETE CASCADE,
  tenant_id           uuid NOT NULL,
  doc_type            text NOT NULL,
  file_path           text,
  reference_no        text,
  issued_at           date,
  expires_at          date,
  status              text NOT NULL DEFAULT 'pending',  -- pending|verified|rejected
  notes               text,
  last_reminder_window text,
  last_reminder_at    timestamptz,
  uploaded_by         uuid,
  uploaded_at         timestamptz NOT NULL DEFAULT now(),
  verified_by         uuid,
  verified_at         timestamptz
);
CREATE INDEX IF NOT EXISTS bed_entity_idx ON public.business_entity_documents (entity_id);
CREATE INDEX IF NOT EXISTS bed_expiry_idx ON public.business_entity_documents (expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS bed_tenant_status_idx ON public.business_entity_documents (tenant_id, status);

-- tenant_id + uploaded_by auto-filled from context (members are tenant-less; don't make them supply it)
CREATE OR REPLACE FUNCTION public.tg_bed_set_defaults()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.tenant_id IS NULL THEN SELECT tenant_id INTO NEW.tenant_id FROM public.business_entities WHERE id = NEW.entity_id; END IF;
  IF NEW.uploaded_by IS NULL THEN NEW.uploaded_by := auth.uid(); END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_bed_set_defaults() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS bed_set_defaults ON public.business_entity_documents;
CREATE TRIGGER bed_set_defaults BEFORE INSERT ON public.business_entity_documents
  FOR EACH ROW EXECUTE FUNCTION public.tg_bed_set_defaults();

ALTER TABLE public.business_entity_documents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bed_member_rw ON public.business_entity_documents;
CREATE POLICY bed_member_rw ON public.business_entity_documents FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = business_entity_documents.entity_id AND m.user_id = auth.uid() AND m.active))
  WITH CHECK (EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = business_entity_documents.entity_id AND m.user_id = auth.uid() AND m.active));
DROP POLICY IF EXISTS bed_staff_rw ON public.business_entity_documents;
CREATE POLICY bed_staff_rw ON public.business_entity_documents FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));

-- ── 4. completeness gate ──────────────────────────────────────────────────────────────────────────
-- Flips onboarding_status invited/onboarding → submitted once every required doc is present & unexpired
-- AND the core business/bank fields are filled. Reverts submitted → onboarding if something lapses.
-- Never touches active/rejected/suspended. Callable (after field edits) + auto-fired on doc changes.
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
          AND bank_account_name IS NOT NULL AND bank_bsb IS NOT NULL AND bank_account_number IS NOT NULL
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

CREATE OR REPLACE FUNCTION public.tg_recompute_entity_onboarding()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.recompute_entity_onboarding(COALESCE(NEW.entity_id, OLD.entity_id));
  RETURN COALESCE(NEW, OLD);
END; $$;
REVOKE ALL ON FUNCTION public.tg_recompute_entity_onboarding() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS recompute_onboarding ON public.business_entity_documents;
CREATE TRIGGER recompute_onboarding AFTER INSERT OR UPDATE OR DELETE ON public.business_entity_documents
  FOR EACH ROW EXECUTE FUNCTION public.tg_recompute_entity_onboarding();

-- ── 5. expiry reminders + auto-suspend (cron-driven) ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.process_subcontractor_document_expiries()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_window text; v_days int;
BEGIN
  -- Reminder ladder: 3 months / 1 month / 1 week / 1 day before expiry, once per window.
  FOR r IN
    SELECT d.id, d.entity_id, d.doc_type, d.expires_at, d.last_reminder_window, be.tenant_id, be.legal_name,
           (d.expires_at - current_date) AS days_left
    FROM public.business_entity_documents d
    JOIN public.business_entities be ON be.id = d.entity_id
    JOIN public.subcontractor_requirements rq ON rq.entity_type = be.entity_type AND rq.doc_type = d.doc_type AND rq.has_expiry
    WHERE be.onboarding_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at >= current_date
  LOOP
    v_days := r.days_left;
    v_window := CASE WHEN v_days <= 1 THEN '1d' WHEN v_days <= 7 THEN '1w' WHEN v_days <= 30 THEN '1m' WHEN v_days <= 90 THEN '3m' ELSE NULL END;
    IF v_window IS NOT NULL AND r.last_reminder_window IS DISTINCT FROM v_window THEN
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
      SELECT r.tenant_id, m.user_id, 'Compliance document expiring',
        r.legal_name || ': ' || r.doc_type || ' expires in ' || v_days || ' day(s). Renew it to avoid suspension.',
        'compliance_expiry', '/entity'
      FROM public.business_entity_members m WHERE m.entity_id = r.entity_id AND m.active;
      UPDATE public.business_entity_documents SET last_reminder_window = v_window, last_reminder_at = now() WHERE id = r.id;
    END IF;
  END LOOP;

  -- Auto-suspend any active entity with a required, expiring doc now past expiry.
  UPDATE public.business_entities be SET onboarding_status='suspended', status='suspended', updated_at=now()
  WHERE be.onboarding_status = 'active'
    AND EXISTS (SELECT 1 FROM public.subcontractor_requirements rq
      JOIN public.business_entity_documents d ON d.entity_id = be.id AND d.doc_type = rq.doc_type
      WHERE rq.entity_type = be.entity_type AND rq.is_required AND rq.has_expiry
        AND d.expires_at IS NOT NULL AND d.expires_at < current_date);
END; $$;
REVOKE ALL ON FUNCTION public.process_subcontractor_document_expiries() FROM public, anon, authenticated;

DO $$ BEGIN PERFORM cron.unschedule('subcontractor-doc-expiries'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
SELECT cron.schedule('subcontractor-doc-expiries', '0 2 * * *', $cron$ SELECT public.process_subcontractor_document_expiries(); $cron$);
