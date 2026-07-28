-- Upload quarantine gate (ISO A.8.7 / A.8.26 — treat every upload as hostile until scanned).
-- Adds a scan-tracking record per stored object. Files are served to staff/AI ONLY when
-- scan_status='clean'. Reuses the existing public.attachment_scan_status enum
-- ('pending','clean','infected','error') from 20260718190000.
--
-- STAGED — apply together with deploying the scan-upload/submit-form/check-claim functions, and
-- set an AV provider (AV_PROVIDER + creds). Until a provider returns 'clean', uploads stay
-- quarantined by design; platform_admin can manually release (release_quarantined_upload) as a
-- documented compensating control.

-- ── upload_scans: one row per stored object, keyed by (bucket, path) ──────────
CREATE TABLE IF NOT EXISTS public.upload_scans (
  bucket        text NOT NULL,
  path          text NOT NULL,
  tenant_id     uuid NOT NULL,
  submission_id uuid,
  sha256        text,
  declared_type text,   -- from the client extension / forced content-type
  detected_type text,   -- from server-side magic-byte sniff
  size_bytes    bigint,
  scan_status   public.attachment_scan_status NOT NULL DEFAULT 'pending',
  scan_engine   text,   -- e.g. 'clamav', 'cloudmersive', 'manual_release:<uid>'
  scan_detail   text,   -- signature name / error reason
  scanned_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bucket, path)
);

CREATE INDEX IF NOT EXISTS upload_scans_status_idx ON public.upload_scans (scan_status);
CREATE INDEX IF NOT EXISTS upload_scans_submission_idx ON public.upload_scans (submission_id);

ALTER TABLE public.upload_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.upload_scans FORCE ROW LEVEL SECURITY;

-- Staff read their own tenant's scan records (to see quarantine state in the inbox). All writes go
-- through the service role (submit-form / scan-upload) or the release RPC — no anon, no client write.
DROP POLICY IF EXISTS upload_scans_staff_read ON public.upload_scans;
CREATE POLICY upload_scans_staff_read ON public.upload_scans
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
         OR public.has_role(auth.uid(),'platform_admin'::app_role));

REVOKE INSERT, UPDATE, DELETE ON public.upload_scans FROM anon, authenticated;

-- ── manual release: documented compensating control when AV is not yet wired ──
-- platform_admin (or a company_admin acting in the file's own tenant) may release a quarantined
-- object after a manual review. Every release is audit-logged. This is the ONLY caller-facing way
-- a non-'clean' object becomes servable.
CREATE OR REPLACE FUNCTION public.release_quarantined_upload(_bucket text, _path text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.upload_scans;
BEGIN
  SELECT * INTO v_row FROM public.upload_scans WHERE bucket = _bucket AND path = _path;
  IF v_row.path IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF NOT (public.has_role(v_uid,'platform_admin'::app_role)
          OR (v_row.tenant_id = public.get_user_tenant_id(v_uid)
              AND public.has_role(v_uid,'company_admin'::app_role))) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF v_row.scan_status = 'infected' THEN
    RAISE EXCEPTION 'cannot release an infected file';
  END IF;
  UPDATE public.upload_scans
     SET scan_status = 'clean',
         scan_engine = 'manual_release:' || COALESCE(v_uid::text,'unknown'),
         scan_detail = 'released after manual review',
         scanned_at  = now()
   WHERE bucket = _bucket AND path = _path;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_row.tenant_id, v_uid, 'upload_quarantine_manual_release', 'upload_scans', v_row.submission_id,
          jsonb_build_object('bucket', _bucket, 'path', _path, 'prev_status', v_row.scan_status));
END;
$function$;

REVOKE ALL ON FUNCTION public.release_quarantined_upload(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_quarantined_upload(text, text) TO authenticated;

-- ── enable image receipts on intake-uploads (phone photos are the common claim case) ──
-- Previously PDF/DOC/DOCX-only, so image claim uploads were silently dropped by storage. They now
-- pass magic-byte validation + the AV scan + forced-download, so accepting them is safe.
UPDATE storage.buckets
   SET allowed_mime_types = ARRAY[
     'application/pdf',
     'application/msword',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'image/jpeg','image/png','image/webp'
   ]
 WHERE id = 'intake-uploads';
