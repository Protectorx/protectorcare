-- Wire usign e-sign for the subcontractor agreement. A subcontractor e-signs the agreement via the
-- existing usign flow; on completion the sealed PDF is auto-filed into their compliance pack as the
-- 'subcontractor_agreement' document (status verified), satisfying the completeness gate.

ALTER TABLE public.usign_envelopes ADD COLUMN IF NOT EXISTS business_entity_id uuid;
-- Documents may live in different buckets: uploads in 'subcontractor-docs', e-sealed agreements in
-- 'files' (the usign source/seal bucket). The bucket is stored so the view path resolves correctly.
ALTER TABLE public.business_entity_documents ADD COLUMN IF NOT EXISTS storage_bucket text NOT NULL DEFAULT 'subcontractor-docs';

CREATE OR REPLACE FUNCTION public.tg_link_esigned_agreement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_path text; v_doc uuid;
BEGIN
  IF NEW.doc_type <> 'subcontractor_agreement' OR NEW.business_entity_id IS NULL THEN RETURN NEW; END IF;
  -- Fire once the envelope is completed (and refresh once the sealed copy exists).
  IF NEW.status <> 'completed' THEN RETURN NEW; END IF;
  IF OLD.status = 'completed' AND OLD.sealed_document_path IS NOT DISTINCT FROM NEW.sealed_document_path THEN RETURN NEW; END IF;

  v_path := COALESCE(NEW.sealed_document_path, NEW.source_document_path);
  SELECT id INTO v_doc FROM public.business_entity_documents
    WHERE entity_id = NEW.business_entity_id AND doc_type = 'subcontractor_agreement' LIMIT 1;
  IF v_doc IS NULL THEN
    INSERT INTO public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, storage_bucket, reference_no, issued_at, status, verified_at)
    VALUES (NEW.business_entity_id, NEW.tenant_id, 'subcontractor_agreement', v_path, 'files', 'E-signed via usign', current_date, 'verified', now());
  ELSE
    UPDATE public.business_entity_documents
      SET file_path = v_path, storage_bucket = 'files', reference_no = 'E-signed via usign', status = 'verified', verified_at = now(), uploaded_at = now()
      WHERE id = v_doc;
  END IF;
  PERFORM public.recompute_entity_onboarding(NEW.business_entity_id);
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_link_esigned_agreement() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS link_esigned_agreement ON public.usign_envelopes;
CREATE TRIGGER link_esigned_agreement AFTER UPDATE ON public.usign_envelopes
  FOR EACH ROW EXECUTE FUNCTION public.tg_link_esigned_agreement();
