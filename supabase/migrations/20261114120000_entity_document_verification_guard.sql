-- Business compliance documents: a member uploads, renews and replaces them; only PRTCAS verifies (gap NEW-provider-43).
--
-- WHAT WAS WRONG. business_entity_documents has two permissive policies (20260721030000, unchanged in production,
-- read from pg_policies before this was written):
--   bed_member_rw  FOR ALL - any ACTIVE member of the business (business_entity_members: owner, admin or a field
--                  worker), with no column restriction;
--   bed_staff_rw   FOR ALL - manager / company_admin / platform_admin of the document's tenant (the PRTCAS or umbrella
--                  tenant the business onboarded to).
-- No trigger looked at the verification columns, so any member could, through the API, mark their own business's
-- documents verified (status 'verified', verified_by, verified_at), insert a document already verified, or push the
-- expiry date of a verified document out while it stayed verified. A member who is also company_admin of a tenant of
-- their own (any self-serve sign-up) could also file a document verified on a business of that tenant - bed_staff_rw
-- lets them - and then move it into the PRTCAS business, still verified. PRTCAS's review dialog
-- (SubcontractorReviewDialog.tsx) then shows a green "verified" badge it never gave, next to the Approve button.
--
-- WHO SETS WHAT, after this migration:
--   * Staff of the document's tenant (bed_staff_rw's own test: is_tenant_staff and the row's tenant is theirs, before
--     and after) - every column, as before. This is how PRTCAS verifies today: SubcontractorReviewDialog updates
--     status / verified_by / verified_at directly (no RPC, no edge function). A PRTCAS staff login that is also a member
--     of the business keeps this too: it already verifies every PRTCAS business's documents, so being a member gives
--     it nothing more (whether it should verify its own business's documents is a conflict-of-interest question for
--     the owner, not an access gap).
--   * Server-side writers - SECURITY DEFINER functions and triggers (they run as their owner), the service role,
--     cron - every column, as before: tg_link_esigned_agreement files the e-signed agreement as verified when a usign
--     envelope completes (usign_envelopes is writable by tenant staff only); process_subcontractor_document_expiries
--     writes the reminder columns.
--   * An active member of the document's business (old or new row) who is not staff of its tenant - an owner, admin
--     or field worker, or a member who is staff of some OTHER tenant - on every direct client write that reaches the
--     row:
--       FILE    on INSERT, and on an UPDATE that changes storage_bucket or file_path, the row names a file the member
--               cannot swap later: storage_bucket 'subcontractor-docs', and file_path either null (no file yet) or an object that
--               is already in that bucket, in the business's own folder ('<entity_id>/...'). Without this, a member could
--               point the row at a file in a bucket where they keep UPDATE / DELETE - their own avatars folder
--               ('Users can update/delete their own avatar'), or, for a login in the PRTCAS tenant, 'files'
--               (files_insert_own_tenant / files_delete_own_tenant) - let PRTCAS verify it (it can read both), then
--               replace the bytes with the row still 'verified'. Pinning the folder also stops a row naming another
--               business's file (a member of two businesses, or tenant staff who can read every business of their
--               tenant), and requiring the object to exist stops a row that pre-claims a path the member fills in only
--               after PRTCAS has verified it. The existence test runs as the caller (SECURITY INVOKER), so it also
--               needs the member to be able to read the file (subdocs_member_read). DocRow uploads first, then writes
--               the row; it now also sends storage_bucket 'subcontractor-docs' with a new file, so replacing the
--               e-signed agreement (filed in 'files' by tg_link_esigned_agreement) with an upload no longer leaves a
--               row that names the 'files' bucket and a subcontractor-docs path, which PRTCAS could not open. An edit
--               that keeps the bucket and path (saving the e-signed agreement row without a new file) is not checked.
--       INSERT  status must be 'pending' (the default), verified_by and verified_at empty. OnboardingForm's DocRow
--               inserts exactly that shape.
--       UPDATE  the document stays on its business and tenant (entity_id, tenant_id: no screen moves a document);
--               verified_by and verified_at never change; status may change only to 'pending' (a resubmission);
--               and if the evidence changes - file_path, storage_bucket, reference_no, issued_at, expires_at,
--               doc_type - the row must end up 'pending', so a replaced or re-dated document goes back to PRTCAS.
--               DocRow's save (onboarding and the Upload renewal dialog) always writes status 'pending' with the new
--               file / dates, so it keeps working.
--       DELETE  unchanged (no screen deletes; a deleted required document only sends onboarding back a step).
--   The guard sees the row, not the file's bytes. So that "replaced" always means "a new file_path", the files are made
--   immutable for members too - see THE FILES below - and FILE above keeps a member's row on files of that bucket.
--   * Anyone else (not a member, not staff of the row's tenant): RLS refuses them, as before - bed_member_rw and
--     bed_staff_rw are the only permissive policies. The guard leaves them to it on purpose: a BEFORE trigger fires
--     before RLS's WITH CHECK, and refusing them here too would only replace RLS's (and the tenant ties') own refusal
--     with this one.
--
-- HOW. A BEFORE INSERT OR UPDATE row trigger that refuses with 42501. It acts only when current_user is anon or
-- authenticated (a direct PostgREST write), the pattern of tg_person_refs_guard and the profile change-request guard;
-- inside a SECURITY DEFINER function current_user is the function's owner, so the definer writers above pass. The
-- function is SECURITY INVOKER on purpose (as a definer, current_user would always be its owner and nothing would be
-- guarded), with a pinned search_path. Its membership lookup runs as the caller, exactly as bed_member_rw's own
-- subquery does (bem_read lets a login see its own membership rows). The trigger is named so it fires after
-- bed_set_defaults (BEFORE triggers run in name order), which fills tenant_id on insert before the staff test reads it.
--
-- THE FILES (storage bucket subcontractor-docs). Before this migration subdocs_member_rw on storage.objects was FOR
-- ALL (production: the same, read from pg_policies), so any active member - a field worker as much as an owner - could
-- overwrite the object at the path a verified row names (upload with upsert, update(), or remove() then upload again at
-- the same path). No column of the row changes, the guard never fires, and SubcontractorReviewDialog's signed URL then
-- shows the new file under PRTCAS's green "verified" badge. (The upload scanner keys its result on bucket and path, so
-- an overwrite also kept the old file's scan result.) subdocs_member_rw is replaced by two narrower policies with the
-- same membership test:
--   subdocs_member_read    SELECT - a member reads its business's files (createSignedUrl, the Storage API's own reads);
--   subdocs_member_upload  INSERT - a member uploads a NEW object in its business's folder.
-- No client policy updates or deletes an object of this bucket any more (subdocs_staff_read was already read-only), so a
-- file is never replaced in place: an upload at a taken path fails (a duplicate without upsert; a row-level security
-- error with upsert), and update / move / remove change nothing. DocRow already writes every file to a new path
-- ('<entity>/<doc_type>-<timestamp>.<ext>') and points the row at it, which the guard sends back to pending; it now
-- uploads without upsert. A browser still running the older bundle (upsert: true) keeps working: an upsert to a free
-- path takes the INSERT branch and needs no UPDATE policy. Nothing in src/, supabase/functions or the database's own
-- functions updates or removes an object of this bucket as a client; a replaced file stays in the bucket, as it did
-- before (DocRow never removed it), and clearing such orphans is service-role work.
--
-- NOT CHANGED, reported: any active member - a field worker as much as an owner - can still upload new files and
-- create, replace (as pending) and delete the business's document rows (bed_member_rw and subdocs_member_upload do not
-- look at business_entity_members.role, and /provider-portal/compliance has no role gate), and update_my_onboarding
-- lets any active member edit the business and bank details while onboarding is open. Whether non-admin members should
-- write these at all is an owner decision. Also outside this migration: the e-signed agreement's file sits in the
-- 'files' bucket ('{tenant}/usign/...'), where files_insert_own_tenant / files_delete_own_tenant (files_write_allowed)
-- let any login whose profile is in that tenant delete it and upload another at the same path while the row stays
-- 'verified'.

create or replace function public.tg_bed_verification_guard()
returns trigger
language plpgsql
security invoker
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid;
begin
  -- Server-side writers: SECURITY DEFINER code (runs as its owner), the service role, cron, migrations.
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  -- Staff of the document's tenant verify, reject and correct documents (bed_staff_rw's test). On UPDATE the row's
  -- tenant must be theirs before and after, so staff of another tenant cannot carry a document they verified there
  -- into a business of this one. (tenant_id is NOT NULL, so a caller with no tenant never matches.)
  v_tenant := public.get_user_tenant_id(auth.uid());
  if public.is_tenant_staff(auth.uid())
     and new.tenant_id = v_tenant
     and (tg_op = 'INSERT' or old.tenant_id = v_tenant) then
    return new;
  end if;

  -- Not an active member of the row's business (before or after) either: no permissive policy but bed_member_rw /
  -- bed_staff_rw admits them, so RLS refuses the write; leave it to RLS.
  if not exists (select 1 from public.business_entity_members m
                  where m.user_id = auth.uid() and m.active
                    and (m.entity_id = new.entity_id or (tg_op = 'UPDATE' and m.entity_id = old.entity_id))) then
    return new;
  end if;

  -- The file the row names (on insert, or when the bucket or path changes): one the member cannot swap afterwards - in
  -- subcontractor-docs (no client UPDATE or DELETE there), in this business's folder, and already uploaded. The
  -- existence test runs as the caller, so the member must also be able to read it (subdocs_member_read).
  if tg_op = 'INSERT'
     or (new.storage_bucket, new.file_path) is distinct from (old.storage_bucket, old.file_path) then
    if new.storage_bucket is distinct from 'subcontractor-docs' then
      raise exception 'business_entity_documents: a document''s file is uploaded to the subcontractor-docs bucket'
        using errcode = '42501';
    end if;
    if new.file_path is not null then
      if (storage.foldername(new.file_path))[1] is distinct from new.entity_id::text then
        raise exception 'business_entity_documents: a document''s file is in its own business''s folder'
          using errcode = '42501';
      end if;
      if not exists (select 1 from storage.objects o
                      where o.bucket_id = 'subcontractor-docs' and o.name = new.file_path) then
        raise exception 'business_entity_documents: upload the file before filing the document'
          using errcode = '42501';
      end if;
    end if;
  end if;

  if tg_op = 'INSERT' then
    if new.status is distinct from 'pending' or new.verified_by is not null or new.verified_at is not null then
      raise exception 'business_entity_documents: a document is uploaded as pending; PRTCAS verifies it'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE by a member
  if new.entity_id is distinct from old.entity_id or new.tenant_id is distinct from old.tenant_id then
    raise exception 'business_entity_documents: a document stays with the business it was uploaded for'
      using errcode = '42501';
  end if;
  if new.verified_by is distinct from old.verified_by or new.verified_at is distinct from old.verified_at then
    raise exception 'business_entity_documents: only PRTCAS records who verified a document and when'
      using errcode = '42501';
  end if;
  if new.status is distinct from old.status and new.status is distinct from 'pending' then
    raise exception 'business_entity_documents: only PRTCAS verifies or rejects a document; resubmit it as pending'
      using errcode = '42501';
  end if;
  if new.status is distinct from 'pending'
     and (new.file_path, new.storage_bucket, new.reference_no, new.issued_at, new.expires_at, new.doc_type)
         is distinct from (old.file_path, old.storage_bucket, old.reference_no, old.issued_at, old.expires_at, old.doc_type) then
    raise exception 'business_entity_documents: a changed document goes back to PRTCAS as pending'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.tg_bed_verification_guard() from public, anon, authenticated;

comment on function public.tg_bed_verification_guard() is
  'Guards business_entity_documents verification. A direct client write by an active member of the document''s '
  'business who is not staff of its tenant: a new or changed file must be an object already uploaded to '
  'subcontractor-docs in the business''s own folder (or no file); insert only as pending and unverified; never move the document to another '
  'business or tenant; never change verified_by / verified_at; change status only to pending; a changed file, '
  'bucket, reference, issue or expiry date or type must leave the row pending. Staff of the tenant, SECURITY DEFINER '
  'writers (tg_link_esigned_agreement) and the service role pass; anyone else is left to RLS, which refuses them.';

drop trigger if exists bed_verification_guard on public.business_entity_documents;
create trigger bed_verification_guard
  before insert or update on public.business_entity_documents
  for each row execute function public.tg_bed_verification_guard();

-- ---- the files: members read and upload, nobody replaces ----------------------------------------------------------
drop policy if exists subdocs_member_rw on storage.objects;

drop policy if exists subdocs_member_read on storage.objects;
create policy subdocs_member_read on storage.objects for select to authenticated
  using (bucket_id = 'subcontractor-docs' and exists (
    select 1 from public.business_entity_members m
     where m.entity_id::text = (storage.foldername(objects.name))[1] and m.user_id = auth.uid() and m.active));

drop policy if exists subdocs_member_upload on storage.objects;
create policy subdocs_member_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'subcontractor-docs' and exists (
    select 1 from public.business_entity_members m
     where m.entity_id::text = (storage.foldername(objects.name))[1] and m.user_id = auth.uid() and m.active));

comment on policy subdocs_member_read on storage.objects is
  'subcontractor-docs: an active member of the business named by the first folder reads its files.';
comment on policy subdocs_member_upload on storage.objects is
  'subcontractor-docs: an active member of the business named by the first folder uploads a new file. There is no '
  'client UPDATE or DELETE policy on this bucket, so the file behind a verified document cannot be swapped at its path; '
  'a replacement is a new path, which sends the document back to PRTCAS as pending (bed_verification_guard).';
