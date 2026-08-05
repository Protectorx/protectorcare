-- Enforce the upload quarantine in the DATABASE, not just the UI.
--
-- Participant uploads (NDIS plans, receipts, reassessment documents) land in the private
-- `intake-uploads` bucket and are scanned asynchronously; `upload_scans.scan_status` is the verdict.
-- Every gate on that verdict was in TypeScript:
--   check-claim/index.ts        — refuses to download unless 'clean'
--   SubmissionsInbox.tsx        — blocks createSignedUrl unless 'clean'
--   ParticipantSubmissionsPanel — disables the button unless 'clean'
--
-- The storage policy itself checked only bucket + platform tenant + staff role. So any authenticated
-- manager could bypass all three by calling storage.createSignedUrl() directly with the public anon
-- key — the quarantine was a UI convention, and an unscanned or infected file was one console
-- command away. With AV_PROVIDER unset every file sits at 'error', so this is not hypothetical.
--
-- The read now requires a matching 'clean' row in upload_scans. Notes on the shape:
--   * Objects with NO upload_scans row are DENIED. Fail closed: an unrecorded object is an
--     unscanned object. (Nothing else writes to this bucket — submit-form always inserts the row.)
--   * Manual release still works: release_quarantined_upload sets scan_status = 'clean', so a
--     staff-reviewed file becomes readable through the same gate.
--   * service_role bypasses RLS, so the scanner and check-claim's server-side download are
--     unaffected — they must be able to read a file precisely in order to scan it.
drop policy if exists intake_uploads_staff_read on storage.objects;

create policy intake_uploads_staff_read
on storage.objects
for select
to authenticated
using (
  bucket_id = 'intake-uploads'
  and get_user_tenant_id(auth.uid()) = (select tenants.id from tenants where tenants.is_platform limit 1)
  and (
    has_role(auth.uid(), 'manager'::app_role)
    or has_role(auth.uid(), 'company_admin'::app_role)
    or has_role(auth.uid(), 'platform_admin'::app_role)
  )
  and exists (
    select 1 from public.upload_scans us
    where us.bucket = 'intake-uploads'
      and us.path = storage.objects.name
      and us.scan_status = 'clean'
  )
);

comment on policy intake_uploads_staff_read on storage.objects is
  'Platform-tenant staff may read an intake upload ONLY once upload_scans says clean. Fail-closed: an object with no scan row is denied. Manual review still works because release_quarantined_upload sets clean. service_role bypasses RLS so the scanner can read to scan.';
