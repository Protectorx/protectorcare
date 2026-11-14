-- Business compliance documents: a member uploads, renews and replaces them; only staff verify (gap NEW-provider-43).
--
-- WHAT WAS WRONG. business_entity_documents has two permissive policies (20260721030000, unchanged in production):
--   bed_member_rw  FOR ALL - any ACTIVE member of the business (business_entity_members: owner, admin or a field
--                  worker), with no column restriction;
--   bed_staff_rw   FOR ALL - manager / company_admin / platform_admin of the document's tenant (the PRTCAS or umbrella
--                  tenant the business onboarded to).
-- No trigger looked at the verification columns, so any member could, through the API, mark their own business's
-- documents verified (status 'verified', verified_by, verified_at), insert a document already verified, or push the
-- expiry date of a verified document out while it stayed verified. PRTCAS's review dialog
-- (SubcontractorReviewDialog.tsx) then shows a green "verified" badge it never gave, next to the Approve button.
--
-- WHO SETS WHAT, after this migration:
--   * Staff of the document's tenant (bed_staff_rw's own test: is_tenant_staff and the row's tenant is theirs) - every
--     column, as before. This is how PRTCAS verifies today: SubcontractorReviewDialog updates status / verified_by /
--     verified_at directly.
--   * Server-side writers - SECURITY DEFINER functions and triggers (they run as their owner), the service role, cron -
--     every column, as before: tg_link_esigned_agreement files the e-signed agreement as verified when a usign
--     envelope completes; process_subcontractor_document_expiries writes the reminder columns.
--   * Anyone who is neither: RLS decides, as before - bed_member_rw and bed_staff_rw are the only permissive
--     policies, so it refuses them. The guard leaves them to it on purpose: a BEFORE trigger fires before RLS, and
--     refusing them here too would only replace RLS's (and the tenant ties') own refusal with this one.
--   * An active member of the row's business (old or new row) who is not staff of its tenant - every direct client
--     write bed_member_rw admits:
--       INSERT  status must be 'pending' (the default), verified_by and verified_at empty. OnboardingForm's DocRow
--               inserts exactly that shape.
--       UPDATE  verified_by and verified_at never change; status may change only to 'pending' (a resubmission);
--               and if the evidence changes - file_path, storage_bucket, reference_no, issued_at, expires_at,
--               doc_type - the row must end up 'pending', so a replaced or re-dated document goes back to PRTCAS.
--               DocRow's save (onboarding and the Upload renewal dialog) always writes status 'pending' with the new
--               file / dates, so it keeps working.
--       DELETE  unchanged (no screen deletes; a deleted required document only sends onboarding back a step).
--
-- HOW. A BEFORE INSERT OR UPDATE row trigger that refuses with 42501. It acts only when current_user is anon or
-- authenticated (a direct PostgREST write), the pattern of tg_person_refs_guard and the profile change-request guard;
-- inside a SECURITY DEFINER function current_user is the function's owner, so the definer writers above pass. The
-- function is SECURITY INVOKER on purpose (as a definer, current_user would always be its owner and nothing would be
-- guarded), with a pinned search_path. The trigger is named so it fires after bed_set_defaults (which fills tenant_id
-- and uploaded_by on insert) and before trg_person_refs_guard.
--
-- NOT CHANGED, reported: any active member - a field worker as much as an owner - can still upload, replace and delete
-- the business's documents (bed_member_rw does not look at business_entity_members.role, and /provider-portal/
-- compliance has no role gate), and update_my_onboarding lets any active member edit the business and bank details
-- while onboarding is open. Whether non-admin members should write these at all is an owner decision.

create or replace function public.tg_bed_verification_guard()
returns trigger
language plpgsql
security invoker
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
begin
  -- Server-side writers: SECURITY DEFINER code (runs as its owner), the service role, cron, migrations.
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  -- Staff of the document's tenant verify, reject and correct documents (bed_staff_rw's test). On UPDATE the row's
  -- tenant must be theirs before and after.
  -- (tenant_id is NOT NULL, so a caller with no tenant never matches; is_tenant_staff(NULL) is false.)
  v_tenant := public.get_user_tenant_id(v_uid);
  if public.is_tenant_staff(v_uid)
     and new.tenant_id = v_tenant
     and (tg_op = 'INSERT' or old.tenant_id = v_tenant) then
    return new;
  end if;

  -- Not a member of the row's business either: no permissive policy but bed_member_rw / bed_staff_rw admits them, so
  -- RLS refuses the write; leave it to RLS. The lookup runs as the caller, exactly as bed_member_rw's own subquery
  -- does (bem_read lets a login see its own membership rows).
  if not exists (select 1 from public.business_entity_members m
                  where m.user_id = v_uid and m.active
                    and (m.entity_id = new.entity_id or (tg_op = 'UPDATE' and m.entity_id = old.entity_id))) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status is distinct from 'pending' or new.verified_by is not null or new.verified_at is not null then
      raise exception 'business_entity_documents: a document is uploaded as pending; PRTCAS verifies it'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE by a member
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
  'business who is not staff of its tenant: insert only as pending and unverified; never change verified_by / '
  'verified_at; change status only to pending; a changed file, reference, issue or expiry date or type must leave '
  'the row pending. Staff of the tenant, SECURITY DEFINER writers (tg_link_esigned_agreement) and the service role '
  'pass; anyone else is left to RLS, which refuses them.';

drop trigger if exists bed_verification_guard on public.business_entity_documents;
create trigger bed_verification_guard
  before insert or update on public.business_entity_documents
  for each row execute function public.tg_bed_verification_guard();
