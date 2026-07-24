-- Public referral + NDIS intake flow (parity with the live prtcas.com.au marketing site):
--   /referrals          → professional "refer a participant" form  → form_type 'participant_referral'
--   /referrals/intakes  → full NDIS intake form (+ NDIS plan file) → form_type 'ndis_intake'
-- Both land in form_submissions via the public submit-form edge fn (honeypot + rate limit + service
-- role writes) and surface in the staff Submissions Inbox (/admin/submissions).
--
-- Also: schedules the previously-unwired qualification-expiry-reminders function (safe no-op per
-- tenant until expiry_reminders_enabled is turned on — it only writes audit rows today).

-- ── 1) New public form types ───────────────────────────────────────────────────────────
ALTER TYPE public.form_type ADD VALUE IF NOT EXISTS 'participant_referral';
ALTER TYPE public.form_type ADD VALUE IF NOT EXISTS 'ndis_intake';

-- ── 2) Private bucket for intake attachments (NDIS plan upload) ────────────────────────
-- Written ONLY by the submit-form edge fn (service role); no anon/public access.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'intake-uploads', 'intake-uploads', false, 10485760,
  ARRAY['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']
)
ON CONFLICT (id) DO NOTHING;

-- Staff (platform-tenant managers+) may read intake attachments (signed URLs from the inbox).
DROP POLICY IF EXISTS intake_uploads_staff_read ON storage.objects;
CREATE POLICY intake_uploads_staff_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'intake-uploads'
    AND public.get_user_tenant_id(auth.uid()) = (SELECT id FROM public.tenants WHERE is_platform LIMIT 1)
    AND (public.has_role(auth.uid(),'manager'::app_role)
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role))
  );

-- ── 3) Schedule qualification-expiry-reminders (deployed since Bundle D, never wired) ──
SELECT cron.schedule(
  'qualification-expiry-reminders',
  '30 20 * * *',
  $cron$
    SELECT net.http_post(
      url := COALESCE(
        (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
        'https://vdvjthiuabourrnhmgjr.supabase.co'
      ) || '/functions/v1/qualification-expiry-reminders',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
          ''
        )
      ),
      body := jsonb_build_object('time', now(), 'source', 'cron'),
      timeout_milliseconds := 60000
    );
  $cron$
);
