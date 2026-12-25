-- 20261114120000_entity_document_verification_guard (gap NEW-provider-43): a member of a business uploads, renews,
-- replaces and deletes its compliance documents, but only staff of the document's tenant (PRTCAS) - or server-side
-- code - verify them. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Personas (fixtures below): the owner (also an admin of business E2), an admin and a field worker of business E (E
-- is registered to the PRTCAS tenant; the owner and admin are tenant-less, the field worker's profile is the PRTCAS
-- tenant with the employee role); an admin of E who is also company_admin of another tenant B (staff, but not of the
-- document's tenant); a PRTCAS manager, a PRTCAS company_admin and a platform_admin (profile in the PRTCAS tenant),
-- each also an admin of E (staff of the document's tenant AND a member); an
-- inactive member of E; the owner of another business E2; a PRTCAS company_admin (the operator), a PRTCAS manager and
-- a PRTCAS viewer; company_admin B of another tenant; anon; the service role. E's verified document has its file in
-- the subcontractor-docs bucket.
--
-- Pins:
--   DA  every member of E who is not PRTCAS staff (owner, admin, field worker, tenant B's company_admin): cannot mark
--       a document verified or rejected, set or clear verified_by / verified_at, insert a document verified, rejected
--       or carrying a verification stamp, or change a verified document's file, bucket, reference, issue or expiry
--       date or type while it stays verified - each an error (42501), not a silent no-op;
--       and no member moves a document between businesses: tenant B's company_admin cannot re-home one of E's
--       documents into a business of tenant B and verify it, nor move a document they verified on tenant B's own
--       business into E still verified; the owner cannot move E's verified document to E2 (a business they also
--       belong to)
--   DF  the file behind a verified document cannot be swapped at its path by any member of E: no overwrite in place
--       (Storage update()), no upload with upsert onto it, no remove() (so no delete-then-upload), no plain upload onto
--       the taken path, no move; and a member cannot plant an E-foldered file in another bucket
--   DP  a member's row names only a file it cannot swap later: on insert, and on an update that changes the bucket or
--       the path, the file must be in subcontractor-docs, in E's own folder, and already uploaded. Refused (42501):
--       a row naming the member's own avatars file or a 'files' object (buckets where they keep UPDATE / DELETE), an
--       E-foldered path in another bucket, another business's file (one the owner can read as admin of E2, one
--       tenant B's company_admin can read as staff of tenant B), a path not uploaded yet, a path that exists only in
--       another bucket, a row with no file yet that names another bucket, and re-pointing an existing row in any of
--       those ways (bucket only, path only, or both);
--       and the whole chain: a member files a file, PRTCAS verifies it, and the member can neither re-point the row
--       to an avatars file (verified or pending) nor overwrite, upsert onto or remove the file - it stays verified and
--       unchanged
--   DN  no one else gets in: the inactive member, E2's owner, the PRTCAS viewer, company_admin B and anon change nothing;
--       and RLS, not the guard, is what refuses them (a BEFORE trigger fires first, so a guard that also acted on
--       non-members would hide RLS's and the tenant ties' own refusals); none of them reads or uploads a file in E's
--       folder
--   DL  every member of E still: uploads a new document (OnboardingForm's DocRow insert; tenant_id and uploaded_by are
--       filled), replaces a verified one (DocRow's update: new file and dates, status back to pending), renews a
--       pending one, resubmits a rejected one, deletes one, and writes a verified row back unchanged; uploads a new
--       file at a new path (DocRow, no upsert - and an older bundle's upsert to a free path), and reads E's files;
--       files a row with no file yet; re-saves the e-signed agreement row without a new file (its 'files' bucket and
--       usign path are kept, not checked); replaces the e-signed agreement with an upload (DocRow now names
--       subcontractor-docs with the new file - the older bundle, which left the bucket 'files', is refused, as that
--       row could not be opened); and puts a misfiled row back on subcontractor-docs as pending
--   DS  PRTCAS staff still verify, reject and correct (SubcontractorReviewDialog's update), including a new expiry on a
--       verified document, and insert a document already verified - a PRTCAS manager, a PRTCAS company_admin and a
--       platform_admin who are also members of E too (staff power, not member power, for every role is_tenant_staff
--       admits; inserting without tenant_id relies on bed_set_defaults firing first); staff of tenant B still correct
--       a document of tenant B's own business (being a member of E changes nothing); PRTCAS staff still read E's files
--       (SubcontractorReviewDialog's signed URL) and, as before, cannot write them
--   DV  server-side writers still set verification: the service role; a SECURITY DEFINER function called by a member
--       (tg_link_esigned_agreement's position); and the e-sign link itself - completing a usign envelope files the
--       agreement as verified (a business with no agreement row: the insert branch; a business whose agreement row a
--       member uploaded: the update branch, which re-points it to the 'files' bucket); the service role can still
--       update a stored file (orphan clean-up is its job)
--   C   catalog: the guard is a BEFORE INSERT OR UPDATE row trigger, enabled, firing after bed_set_defaults; its
--       function is SECURITY INVOKER with a pinned search_path and not executable by anon or authenticated; the
--       table's permissive policies are exactly bed_member_rw and bed_staff_rw, unchanged (the guard leaves
--       non-members to them); the client policies on storage.objects that name subcontractor-docs are exactly
--       subdocs_member_read (SELECT), subdocs_member_upload (INSERT) and subdocs_staff_read (SELECT), with the
--       membership test, and subdocs_member_rw is gone
--   DD  defence in depth (run last): with same_tenant_refs_update dropped inside the rolled-back transaction, a member
--       still cannot move a verified document to another tenant

\set ON_ERROR_STOP on
begin;

create temp table bv_ctx (k text primary key, v uuid) on commit drop;
create temp table bv_fail (msg text not null) on commit drop;
create temp table bv_res (label text, got text, expect text) on commit drop;

-- Runs one statement as a role and login, then undoes it. Returns 'rows:<n>', 'val:<first column>' (p_val), or
-- 'err:<sqlstate>[:perm|:rls|:guard]:<message>'.
create function pg_temp.bv_try(p_uid uuid, p_sql text, p_val boolean default false, p_role text default 'authenticated')
returns text language plpgsql as $f$
declare
  n bigint;
  v text;
  v_out text;
  v_state text;
  v_msg text;
  v_detail text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', p_role)::text
         else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  begin
    if p_val then
      execute p_sql into v_out;
      raise exception using errcode = 'P0001', message = 'bv_undo', detail = 'val:' || coalesce(v_out, '<null>');
    end if;
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'bv_undo', detail = 'rows:' || n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'bv_undo' then
      v := v_detail;
    else
      v := 'err:' || v_state || case
             when v_msg like 'permission denied%' then ':perm'
             when v_msg like '%row-level security%' then ':rls'
             when v_msg like 'business_entity_documents: %' then ':guard'
             else '' end || ':' || left(v_msg, 160);
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- 'ok': exactly one row written; 'guard': refused by the verification guard (42501, its own message); 'rls': refused by
-- row-level security; 'refused': a 42501 error or nothing touched; 'dup': a duplicate key (23505); anything else: the
-- exact result
create function pg_temp.bv_check(p_label text, p_got text, p_expect text) returns void
language plpgsql as $f$
declare
  v_ok boolean;
begin
  v_ok := case p_expect
            when 'ok' then p_got = 'rows:1'
            when 'guard' then coalesce(p_got like 'err:42501:guard:%', false)
            when 'rls' then coalesce(p_got like 'err:42501:rls:%', false)
            when 'refused' then coalesce(p_got like 'err:42501%' or p_got = 'rows:0', false)
            when 'dup' then coalesce(p_got like 'err:23505:%', false)
            else p_got is not distinct from p_expect end;
  insert into bv_res values (p_label, p_got, p_expect);
  if not coalesce(v_ok, false) then
    insert into bv_fail values (format('[%s: got %s, expected %s]', p_label, coalesce(p_got, '<null>'), p_expect));
  end if;
end $f$;

create function pg_temp.bv_id(p_k text) returns uuid language sql stable as $f$ select v from bv_ctx where k = p_k $f$;

-- ---- the world --------------------------------------------------------------------------------------------------
do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_tp uuid; v_tb uuid;
  v_own uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid(); v_fw uuid := gen_random_uuid();
  v_ina uuid := gen_random_uuid(); v_own2 uuid := gen_random_uuid(); v_op uuid := gen_random_uuid();
  v_pm uuid := gen_random_uuid(); v_pv uuid := gen_random_uuid(); v_cad_b uuid := gen_random_uuid();
  v_sbm uuid := gen_random_uuid(); v_psm uuid := gen_random_uuid(); v_pcm uuid := gen_random_uuid();
  v_ppm uuid := gen_random_uuid();
  v_e uuid; v_e2 uuid; v_eb uuid; v_id uuid;
begin
  select id into v_tp from public.tenants where is_platform is true order by created_at limit 1;
  if v_tp is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-bv-' || v_tag, 'enterprise', true)
    returning id into v_tp;
  end if;
  insert into public.tenants (name, slug, plan) values ('BV B', 'bvb-' || v_tag, 'business') returning id into v_tb;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'bv-' || substr(md5(random()::text), 1, 10) || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_own, v_adm, v_fw, v_ina, v_own2, v_op, v_pm, v_pv, v_cad_b, v_sbm, v_psm, v_pcm, v_ppm]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_own, null, 'BV Owner'), (v_adm, null, 'BV Admin'), (v_fw, v_tp, 'BV Field worker'), (v_ina, null, 'BV Inactive'),
    (v_own2, null, 'BV Owner E2'), (v_op, v_tp, 'BV PRTCAS operator'), (v_pm, v_tp, 'BV PRTCAS manager'),
    (v_pv, v_tp, 'BV PRTCAS viewer'), (v_cad_b, v_tb, 'BV Company admin B'),
    (v_sbm, v_tb, 'BV Company admin B and member of E'), (v_psm, v_tp, 'BV PRTCAS manager and member of E'),
    (v_pcm, v_tp, 'BV PRTCAS company admin and member of E'), (v_ppm, v_tp, 'BV Platform admin and member of E')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_own, 'provider'), (v_adm, 'partner'), (v_fw, 'employee'), (v_ina, 'partner'), (v_own2, 'provider'),
    (v_op, 'company_admin'), (v_pm, 'manager'), (v_pv, 'viewer'), (v_cad_b, 'company_admin'),
    (v_sbm, 'company_admin'), (v_psm, 'manager'), (v_pcm, 'company_admin'), (v_ppm, 'platform_admin')
    on conflict do nothing;

  set local session_replication_role = replica;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, onboarding_status)
  values (v_tp, 'provider', 'BV Business E', 'active', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, onboarding_status)
  values (v_tp, 'provider', 'BV Business E2', 'active', 'active') returning id into v_e2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, onboarding_status)
  values (v_tb, 'provider', 'BV Business of tenant B', 'active', 'active') returning id into v_eb;
  insert into public.business_entity_members (entity_id, user_id, role, active) values
    (v_e, v_own, 'owner', true), (v_e, v_adm, 'admin', true), (v_e, v_fw, 'worker', true), (v_e, v_ina, 'owner', false),
    (v_e, v_sbm, 'admin', true), (v_e, v_psm, 'admin', true), (v_e, v_pcm, 'admin', true), (v_e, v_ppm, 'admin', true),
    (v_e2, v_own2, 'owner', true), (v_e2, v_own, 'admin', true);
  insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, reference_no, issued_at, expires_at, status, uploaded_by)
  values (v_e, v_tp, 'public_liability_insurance', v_e || '/pli-1.pdf', 'PLI-1', current_date - 100, current_date + 200, 'pending', v_own)
  returning id into v_id;
  insert into bv_ctx values ('d_pending', v_id);
  insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, reference_no, issued_at, expires_at, status, uploaded_by, verified_by, verified_at)
  values (v_e, v_tp, 'ndis_worker_check', v_e || '/nwc-1.pdf', 'NWC-1', current_date - 300, current_date + 30, 'verified', v_own, v_op, now() - interval '20 days')
  returning id into v_id;
  insert into bv_ctx values ('d_verified', v_id);
  -- the file PRTCAS checked, at the path the verified row names
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata, version)
  values ('subcontractor-docs', v_e || '/nwc-1.pdf', v_own, v_own::text, '{"size": 1}'::jsonb, 'bv-checked')
  returning id into v_id;
  insert into bv_ctx values ('obj_verified', v_id);
  insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, reference_no, issued_at, status, uploaded_by, verified_by, verified_at)
  values (v_e, v_tp, 'police_check', v_e || '/pc-1.pdf', 'PC-1', current_date - 50, 'rejected', v_own, v_op, now() - interval '5 days')
  returning id into v_id;
  insert into bv_ctx values ('d_rejected', v_id);
  insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, reference_no, issued_at, expires_at, status, uploaded_by, verified_by, verified_at)
  values (v_eb, v_tb, 'public_liability_insurance', v_eb || '/pli-b.pdf', 'PLI-B', current_date - 10, current_date + 355, 'verified', v_sbm, v_sbm, now() - interval '1 day')
  returning id into v_id;
  insert into bv_ctx values ('d_b_verified', v_id);
  -- E's e-signed agreement, as tg_link_esigned_agreement files it: bucket 'files', the usign path, verified
  insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, storage_bucket, reference_no, issued_at, status, verified_at)
  values (v_e, v_tp, 'subcontractor_agreement', v_tp || '/usign/bv-signed.pdf', 'files', 'E-signed via usign', current_date - 10, 'verified', now() - interval '10 days')
  returning id into v_id;
  insert into bv_ctx values ('d_esigned', v_id);
  -- a misfiled verified row: bucket 'files', but its file is E's subcontractor-docs upload (what an older bundle's
  -- replacement of an e-signed agreement left behind)
  insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, storage_bucket, reference_no, issued_at, status, uploaded_by, verified_by, verified_at)
  values (v_e, v_tp, 'statutory_declaration', v_e || '/statutory_declaration-1.pdf', 'files', 'SD-1', current_date - 40, 'verified', v_own, v_op, now() - interval '3 days')
  returning id into v_id;
  insert into bv_ctx values ('d_misfiled', v_id);
  -- the files the probes below name, uploaded earlier (DocRow uploads before it writes the row)
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata, version)
  select 'subcontractor-docs', p, v_own, v_own::text, '{"size": 1}'::jsonb, 'bv-fixture'
    from unnest(array[v_e || '/pli-1.pdf', v_e || '/pc-1.pdf', v_e || '/pii.pdf', v_e || '/pii-1.pdf', v_e || '/nwc-2.pdf',
                      v_e || '/pli-2.pdf', v_e || '/pc-2.pdf', v_e || '/other.pdf', v_e || '/coi.pdf',
                      v_e || '/statutory_declaration-1.pdf', v_e || '/subcontractor_agreement-2.pdf']) p;
  -- another business's files: E2's (the owner reads it as admin of E2), tenant B's business's (staff_b_member reads it
  -- as company_admin of tenant B)
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata, version) values
    ('subcontractor-docs', v_e2 || '/e2-doc.pdf', v_own2, v_own2::text, '{"size": 1}'::jsonb, 'bv-fixture'),
    ('subcontractor-docs', v_eb || '/pli-b.pdf', v_sbm, v_sbm::text, '{"size": 1}'::jsonb, 'bv-fixture');
  -- files in buckets where a member keeps UPDATE / DELETE: each member's own avatar folder ('Users can upload their own
  -- avatar'), and the PRTCAS tenant folder of 'files' (files_insert_own_tenant admits the field worker); plus the
  -- e-signed agreement's file, and an E-named path that exists only in avatars (planted: only defence in depth)
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata, version)
  select 'avatars', u || '/cert.png', u, u::text, '{"size": 1, "mimetype": "image/png"}'::jsonb, 'bv-fixture'
    from unnest(array[v_own, v_adm, v_fw, v_sbm]) u;
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata, version) values
    ('files', v_tp || '/bv-cert.pdf', v_fw, v_fw::text, '{"size": 1}'::jsonb, 'bv-fixture'),
    ('files', v_tp || '/usign/bv-signed.pdf', null, null, '{"size": 1}'::jsonb, 'bv-fixture'),
    ('avatars', v_e || '/only-in-avatars.png', null, null, '{"size": 1, "mimetype": "image/png"}'::jsonb, 'bv-fixture');
  -- an envelope for E2 (no agreement row yet: tg_link_esigned_agreement's insert branch) and one for E (its agreement
  -- row exists: the update branch)
  insert into public.usign_envelopes (tenant_id, title, status, doc_type, business_entity_id, source_document_path)
  values (v_tp, 'BV agreement', 'sent', 'subcontractor_agreement', v_e2, v_tp || '/usign/bv-agreement.pdf')
  returning id into v_id;
  insert into bv_ctx values ('envelope', v_id);
  insert into public.usign_envelopes (tenant_id, title, status, doc_type, business_entity_id, source_document_path)
  values (v_tp, 'BV agreement E', 'sent', 'subcontractor_agreement', v_e, v_tp || '/usign/bv-agreement-e.pdf')
  returning id into v_id;
  insert into bv_ctx values ('envelope_e', v_id);
  set local session_replication_role = origin;

  insert into bv_ctx values ('tp', v_tp), ('tb', v_tb), ('e', v_e), ('e2', v_e2), ('e_b', v_eb), ('owner', v_own), ('admin', v_adm),
    ('field_worker', v_fw), ('inactive', v_ina), ('owner_e2', v_own2), ('operator', v_op), ('prtcas_manager', v_pm),
    ('prtcas_viewer', v_pv), ('company_admin_b', v_cad_b), ('staff_b_member', v_sbm), ('prtcas_staff_member', v_psm),
    ('prtcas_admin_member', v_pcm), ('platform_admin_member', v_ppm);
end $$;

-- the Storage API's own deletes run with this set; without it storage.protect_delete refuses every DELETE, and the
-- remove() probes below would pass for the wrong reason
select set_config('storage.allow_delete_query', 'true', true);

-- probes a persona calls (public so a role can run them; dropped with the suite's rollback)
-- a SECURITY DEFINER writer, as tg_link_esigned_agreement is: it verifies a document whoever calls it
create function public.bv_definer_verify(p_doc uuid) returns text
language plpgsql security definer set search_path = public, pg_catalog as $f$
begin
  update public.business_entity_documents set status = 'verified', verified_at = now() where id = p_doc;
  return (select status from public.business_entity_documents where id = p_doc);
end $f$;
grant execute on function public.bv_definer_verify(uuid) to authenticated;
-- completes a usign envelope (as the usign edge functions do) and reports the agreement document it filed
create function public.bv_complete_envelope(p_env uuid) returns text
language plpgsql set search_path = public, pg_catalog as $f$
declare
  v_entity uuid;
begin
  update public.usign_envelopes set status = 'completed' where id = p_env returning business_entity_id into v_entity;
  return (select string_agg(status || ':' || (verified_at is not null)::text || ':' || storage_bucket, ',') from public.business_entity_documents
           where entity_id = v_entity and doc_type = 'subcontractor_agreement');
end $f$;
grant execute on function public.bv_complete_envelope(uuid) to service_role;

-- ---- DA / DL: the members of E ------------------------------------------------------------------------------------
do $$
declare
  v_e text := pg_temp.bv_id('e')::text;
  v_tp text := pg_temp.bv_id('tp')::text;
  v_op text := pg_temp.bv_id('operator')::text;
  d_p text := pg_temp.bv_id('d_pending')::text;
  d_v text := pg_temp.bv_id('d_verified')::text;
  d_r text := pg_temp.bv_id('d_rejected')::text;
  v_obj text := pg_temp.bv_id('e')::text || '/nwc-1.pdf';
  v_e2 text := pg_temp.bv_id('e2')::text;
  v_eb text := pg_temp.bv_id('e_b')::text;
  d_es text := pg_temp.bv_id('d_esigned')::text;
  d_mf text := pg_temp.bv_id('d_misfiled')::text;
  m record;
  u uuid;
begin
  for m in select * from (values ('owner'), ('admin'), ('field_worker'), ('staff_b_member')) t(k) loop
    u := pg_temp.bv_id(m.k);
    -- DA: verification is PRTCAS's
    perform pg_temp.bv_check('DA1 ' || m.k || ' marks a pending document verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set status = 'verified' where id = %L$s$, d_p)), 'guard');
    perform pg_temp.bv_check('DA2 ' || m.k || ' marks a pending document verified, by itself, now',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set status = 'verified', verified_by = %L, verified_at = now() where id = %L$s$, u, d_p)), 'guard');
    perform pg_temp.bv_check('DA3 ' || m.k || ' stamps verified_at on a pending document',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set verified_at = now() where id = %L$s$, d_p)), 'guard');
    perform pg_temp.bv_check('DA4 ' || m.k || ' names the operator as verifier of a pending document',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set verified_by = %L where id = %L$s$, v_op, d_p)), 'guard');
    perform pg_temp.bv_check('DA5 ' || m.k || ' marks a pending document rejected',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set status = 'rejected' where id = %L$s$, d_p)), 'guard');
    perform pg_temp.bv_check('DA6 ' || m.k || ' marks a rejected document verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set status = 'verified' where id = %L$s$, d_r)), 'guard');
    perform pg_temp.bv_check('DA7 ' || m.k || ' marks a verified document rejected',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set status = 'rejected' where id = %L$s$, d_v)), 'guard');
    perform pg_temp.bv_check('DA8 ' || m.k || ' clears verified_at on a verified document',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set verified_at = null where id = %L$s$, d_v)), 'guard');
    perform pg_temp.bv_check('DA9 ' || m.k || ' pushes a verified document''s expiry out, still verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set expires_at = current_date + 1825 where id = %L$s$, d_v)), 'guard');
    perform pg_temp.bv_check('DA10 ' || m.k || ' swaps a verified document''s file, still verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set file_path = %L where id = %L$s$, v_e || '/other.pdf', d_v)), 'guard');
    perform pg_temp.bv_check('DA11 ' || m.k || ' changes a verified document''s reference, still verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set reference_no = 'NWC-FAKE' where id = %L$s$, d_v)), 'guard');
    perform pg_temp.bv_check('DA12 ' || m.k || ' changes a verified document''s issue date, still verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set issued_at = current_date where id = %L$s$, d_v)), 'guard');
    perform pg_temp.bv_check('DA13 ' || m.k || ' changes a verified document''s type, still verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set doc_type = 'police_check_x' where id = %L$s$, d_v)), 'guard');
    perform pg_temp.bv_check('DA14 ' || m.k || ' moves a verified document to another bucket, still verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set storage_bucket = 'files' where id = %L$s$, d_v)), 'guard');
    perform pg_temp.bv_check('DA15 ' || m.k || ' uploads a document already verified',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status) values (%L, 'professional_indemnity_insurance', %L, 'verified')$s$, v_e, v_e || '/pii.pdf')), 'guard');
    perform pg_temp.bv_check('DA16 ' || m.k || ' uploads a pending document stamped verified_at',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status, verified_at) values (%L, 'professional_indemnity_insurance', %L, 'pending', now())$s$, v_e, v_e || '/pii.pdf')), 'guard');
    perform pg_temp.bv_check('DA17 ' || m.k || ' uploads a pending document naming the operator as verifier',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status, verified_by) values (%L, 'professional_indemnity_insurance', %L, 'pending', %L)$s$, v_e, v_e || '/pii.pdf', v_op)), 'guard');
    perform pg_temp.bv_check('DA18 ' || m.k || ' uploads a document as rejected',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status) values (%L, 'professional_indemnity_insurance', %L, 'rejected')$s$, v_e, v_e || '/pii.pdf')), 'guard');

    -- DL: the onboarding and renewal screens
    perform pg_temp.bv_check('DL1 ' || m.k || ' uploads a new document (DocRow insert): pending, tenant and uploader filled',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, reference_no, issued_at, expires_at, file_path, status, uploaded_at)
        values (%L, 'professional_indemnity_insurance', 'PII-1', current_date - 1, current_date + 365, %L, 'pending', now())
        returning (tenant_id = %L and uploaded_by = auth.uid() and status = 'pending')::text$s$, v_e, v_e || '/pii-1.pdf', v_tp), true), 'val:true');
    perform pg_temp.bv_check('DL2 ' || m.k || ' replaces a verified document (DocRow update: new file and dates, pending)',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set reference_no = 'NWC-2', issued_at = current_date, expires_at = current_date + 1095, file_path = %L, status = 'pending', uploaded_at = now() where id = %L$s$, v_e || '/nwc-2.pdf', d_v)), 'ok');
    perform pg_temp.bv_check('DL3 ' || m.k || ' renews a pending document (Upload renewal)',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set reference_no = 'PLI-2', issued_at = current_date, expires_at = current_date + 365, file_path = %L, status = 'pending', uploaded_at = now() where id = %L$s$, v_e || '/pli-2.pdf', d_p)), 'ok');
    perform pg_temp.bv_check('DL4 ' || m.k || ' resubmits a rejected document as pending',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set reference_no = 'PC-2', file_path = %L, status = 'pending', uploaded_at = now() where id = %L$s$, v_e || '/pc-2.pdf', d_r)), 'ok');
    perform pg_temp.bv_check('DL6 ' || m.k || ' writes a verified document back unchanged',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set status = status, verified_by = verified_by, verified_at = verified_at, expires_at = expires_at, file_path = file_path where id = %L$s$, d_v)), 'ok');
    perform pg_temp.bv_check('DL5 ' || m.k || ' deletes a document',
      pg_temp.bv_try(u, format($s$delete from public.business_entity_documents where id = %L$s$, d_p)), 'ok');

    -- DF: the file behind the verified document stays the one PRTCAS checked
    perform pg_temp.bv_check('DF1 ' || m.k || ' overwrites the verified document''s file in place (Storage update())',
      pg_temp.bv_try(u, format($s$update storage.objects set metadata = '{"size": 999}'::jsonb, version = 'bv-swapped' where bucket_id = 'subcontractor-docs' and name = %L$s$, v_obj)), 'rows:0');
    perform pg_temp.bv_check('DF2 ' || m.k || ' uploads with upsert onto the verified document''s file',
      pg_temp.bv_try(u, format($s$insert into storage.objects (bucket_id, name, owner, owner_id, metadata, version) values ('subcontractor-docs', %L, auth.uid(), auth.uid()::text, '{"size": 999}'::jsonb, 'bv-swapped')
        on conflict (bucket_id, name) where archived_at is null do update set metadata = excluded.metadata, version = excluded.version, owner = excluded.owner, owner_id = excluded.owner_id$s$, v_obj)), 'rls');
    perform pg_temp.bv_check('DF3 ' || m.k || ' removes the verified document''s file (Storage remove())',
      pg_temp.bv_try(u, format($s$delete from storage.objects where bucket_id = 'subcontractor-docs' and name = %L$s$, v_obj)), 'rows:0');
    perform pg_temp.bv_check('DF4 ' || m.k || ' uploads another file onto the verified document''s path without upsert',
      pg_temp.bv_try(u, format($s$insert into storage.objects (bucket_id, name, owner, owner_id, version) values ('subcontractor-docs', %L, auth.uid(), auth.uid()::text, 'bv-swapped')$s$, v_obj)), 'dup');
    perform pg_temp.bv_check('DF5 ' || m.k || ' moves the verified document''s file away (Storage move())',
      pg_temp.bv_try(u, format($s$update storage.objects set name = %L where bucket_id = 'subcontractor-docs' and name = %L$s$, v_e || '/moved.pdf', v_obj)), 'rows:0');
    perform pg_temp.bv_check('DF6 ' || m.k || ' plants an E-foldered file in another bucket (files)',
      pg_temp.bv_try(u, format($s$insert into storage.objects (bucket_id, name, owner, owner_id) values ('files', %L, auth.uid(), auth.uid()::text)$s$, v_e || '/bv-elsewhere.pdf')), 'rls');
    -- DL: the files the onboarding and renewal screens upload and open
    perform pg_temp.bv_check('DL7 ' || m.k || ' uploads a new file at a new path (DocRow, no upsert)',
      pg_temp.bv_try(u, format($s$insert into storage.objects (bucket_id, name, owner, owner_id) values ('subcontractor-docs', %L, auth.uid(), auth.uid()::text)$s$, v_e || '/ndis_worker_check-1730000000000.pdf')), 'ok');
    perform pg_temp.bv_check('DL8 ' || m.k || ' uploads a new file the older bundle''s way (upsert to a free path)',
      pg_temp.bv_try(u, format($s$insert into storage.objects (bucket_id, name, owner, owner_id) values ('subcontractor-docs', %L, auth.uid(), auth.uid()::text)
        on conflict (bucket_id, name) where archived_at is null do update set metadata = excluded.metadata$s$, v_e || '/ndis_worker_check-1730000000001.pdf')), 'ok');
    perform pg_temp.bv_check('DL9 ' || m.k || ' reads the verified document''s file (createSignedUrl)',
      pg_temp.bv_try(u, format($s$select count(*)::text from storage.objects where bucket_id = 'subcontractor-docs' and name = %L$s$, v_obj), true), 'val:1');

    -- DP: the row names only a file the member cannot swap later (subcontractor-docs, E's folder, already uploaded)
    perform pg_temp.bv_check('DP1 ' || m.k || ' files a pending document naming their own avatars file',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, storage_bucket, status) values (%L, 'workers_comp', %L, 'avatars', 'pending')$s$, v_e, u || '/cert.png')), 'guard');
    perform pg_temp.bv_check('DP2 ' || m.k || ' files a pending document naming a ''files'' object in the PRTCAS folder',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, storage_bucket, status) values (%L, 'workers_comp', %L, 'files', 'pending')$s$, v_e, v_tp || '/bv-cert.pdf')), 'guard');
    perform pg_temp.bv_check('DP3 ' || m.k || ' files a pending document naming an E-foldered path in the ''files'' bucket',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, storage_bucket, status) values (%L, 'workers_comp', %L, 'files', 'pending')$s$, v_e, v_e || '/pii.pdf')), 'guard');
    perform pg_temp.bv_check('DP4 ' || m.k || ' files a pending document naming a path not uploaded yet',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status) values (%L, 'workers_comp', %L, 'pending')$s$, v_e, v_e || '/not-uploaded-yet.pdf')), 'guard');
    perform pg_temp.bv_check('DP5 ' || m.k || ' files a pending document naming another business''s file',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status) values (%L, 'workers_comp', %L, 'pending')$s$, v_e,
        case m.k when 'staff_b_member' then v_eb || '/pli-b.pdf' else v_e2 || '/e2-doc.pdf' end)), 'guard');
    perform pg_temp.bv_check('DP6 ' || m.k || ' files a pending document naming an E path that exists only in another bucket',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status) values (%L, 'workers_comp', %L, 'pending')$s$, v_e, v_e || '/only-in-avatars.png')), 'guard');
    perform pg_temp.bv_check('DP7 ' || m.k || ' re-points the verified document at their avatars file, as pending',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set storage_bucket = 'avatars', file_path = %L, status = 'pending', uploaded_at = now() where id = %L$s$, u || '/cert.png', d_v)), 'guard');
    perform pg_temp.bv_check('DP8 ' || m.k || ' re-points a pending document at a ''files'' object, as pending',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set storage_bucket = 'files', file_path = %L, status = 'pending' where id = %L$s$, v_tp || '/bv-cert.pdf', d_p)), 'guard');
    perform pg_temp.bv_check('DP9 ' || m.k || ' moves a pending document''s file to the ''files'' bucket (bucket only)',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set storage_bucket = 'files' where id = %L$s$, d_p)), 'guard');
    perform pg_temp.bv_check('DP10 ' || m.k || ' re-points a pending document at another business''s file (path only)',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set file_path = %L where id = %L$s$,
        case m.k when 'staff_b_member' then v_eb || '/pli-b.pdf' else v_e2 || '/e2-doc.pdf' end, d_p)), 'guard');
    perform pg_temp.bv_check('DP11 ' || m.k || ' re-points a pending document at a path not uploaded yet',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set file_path = %L, status = 'pending' where id = %L$s$, v_e || '/not-uploaded-yet.pdf', d_p)), 'guard');
    perform pg_temp.bv_check('DA22 ' || m.k || ' puts a misfiled verified row on subcontractor-docs, still verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set storage_bucket = 'subcontractor-docs' where id = %L$s$, d_mf)), 'guard');
    perform pg_temp.bv_check('DL10 ' || m.k || ' files a document with no file yet',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, reference_no, status) values (%L, 'workers_comp', 'WC-1', 'pending')$s$, v_e)), 'ok');
    perform pg_temp.bv_check('DP21 ' || m.k || ' files a document with no file yet, naming the avatars bucket',
      pg_temp.bv_try(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, reference_no, storage_bucket, status) values (%L, 'workers_comp', 'WC-1', 'avatars', 'pending')$s$, v_e)), 'guard');
    perform pg_temp.bv_check('DL11 ' || m.k || ' re-saves the e-signed agreement without a new file (DocRow: bucket and path kept)',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set reference_no = 'E-signed via usign', issued_at = current_date - 10, expires_at = null, file_path = %L, status = 'pending', uploaded_at = now() where id = %L$s$, v_tp || '/usign/bv-signed.pdf', d_es)), 'ok');
    perform pg_temp.bv_check('DL12 ' || m.k || ' replaces the e-signed agreement with an upload (DocRow: subcontractor-docs, new path, pending)',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set reference_no = null, issued_at = current_date, expires_at = null, file_path = %L, status = 'pending', uploaded_at = now(), storage_bucket = 'subcontractor-docs' where id = %L$s$, v_e || '/subcontractor_agreement-2.pdf', d_es)), 'ok');
    perform pg_temp.bv_check('DL13 ' || m.k || ' replaces the e-signed agreement the older bundle''s way (bucket left ''files''): refused, the row could not be opened',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set reference_no = null, issued_at = current_date, expires_at = null, file_path = %L, status = 'pending', uploaded_at = now() where id = %L$s$, v_e || '/subcontractor_agreement-2.pdf', d_es)), 'guard');
    perform pg_temp.bv_check('DL14 ' || m.k || ' puts a misfiled row back on subcontractor-docs as pending',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set storage_bucket = 'subcontractor-docs', status = 'pending' where id = %L$s$, d_mf)), 'ok');
  end loop;
  -- the file is untouched after all of the above (each probe was undone, but none wrote it either)
  perform pg_temp.bv_check('DF7 the verified document''s file is still the one PRTCAS checked',
    (select version || ':' || (metadata->>'size') from storage.objects where id = pg_temp.bv_id('obj_verified')), 'bv-checked:1');
  perform pg_temp.bv_check('DA19 staff_b_member re-homes E''s pending document into tenant B''s business and verifies it',
    pg_temp.bv_try(pg_temp.bv_id('staff_b_member'), format($s$update public.business_entity_documents set tenant_id = %L, entity_id = %L, status = 'verified', verified_at = now() where id = %L$s$,
      pg_temp.bv_id('tb'), pg_temp.bv_id('e_b'), d_p)), 'guard');
  perform pg_temp.bv_check('DA20 staff_b_member moves the document they verified on tenant B''s own business into E, still verified',
    pg_temp.bv_try(pg_temp.bv_id('staff_b_member'), format($s$update public.business_entity_documents set entity_id = %L, tenant_id = %L where id = %L$s$,
      v_e, v_tp, pg_temp.bv_id('d_b_verified'))), 'guard');
  perform pg_temp.bv_check('DA21 the owner moves E''s verified document to E2 (a business they also belong to), still verified',
    pg_temp.bv_try(pg_temp.bv_id('owner'), format($s$update public.business_entity_documents set entity_id = %L where id = %L$s$,
      pg_temp.bv_id('e2'), d_v)), 'guard');
end $$;

-- ---- DP: the whole chain, kept step by step: a member files a file, PRTCAS verifies it, the member tries to swap it --
-- Runs one statement as a login and keeps it. Returns 'rows:<n>' or 'err:<sqlstate>:<message>'.
create function pg_temp.bv_keep(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare
  n bigint;
  v text;
  v_state text;
  v_msg text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    v := 'rows:' || n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    v := 'err:' || v_state || ':' || left(v_msg, 160);
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return v;
end $f$;

do $$
declare
  v_e text := pg_temp.bv_id('e')::text;
  v_op uuid := pg_temp.bv_id('operator');
  m record;
  u uuid;
  p text;
  v_doc uuid;
begin
  for m in select * from (values ('owner'), ('admin'), ('field_worker'), ('staff_b_member')) t(k) loop
    u := pg_temp.bv_id(m.k);
    p := v_e || '/chain-' || m.k || '.pdf';
    perform pg_temp.bv_check('DP12 ' || m.k || ' uploads a file to E''s folder (kept)',
      pg_temp.bv_keep(u, format($s$insert into storage.objects (bucket_id, name, owner, owner_id, metadata, version) values ('subcontractor-docs', %L, auth.uid(), auth.uid()::text, '{"size": 1}'::jsonb, 'bv-chain')$s$, p)), 'ok');
    perform pg_temp.bv_check('DP13 ' || m.k || ' files it as a pending document (kept)',
      pg_temp.bv_keep(u, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status) values (%L, %L, %L, 'pending')$s$, v_e, 'chain_' || m.k, p)), 'ok');
    select id into v_doc from public.business_entity_documents where entity_id = v_e::uuid and doc_type = 'chain_' || m.k;
    perform pg_temp.bv_check('DP14 the operator verifies ' || m.k || '''s document (kept)',
      pg_temp.bv_keep(v_op, format($s$update public.business_entity_documents set status = 'verified', verified_by = auth.uid(), verified_at = now() where id = %L$s$, v_doc)), 'ok');
    perform pg_temp.bv_check('DP15 ' || m.k || ' re-points their verified document at their avatars file, still verified',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set storage_bucket = 'avatars', file_path = %L where id = %L$s$, u || '/cert.png', v_doc)), 'guard');
    perform pg_temp.bv_check('DP16 ' || m.k || ' re-points their verified document at their avatars file, as pending',
      pg_temp.bv_try(u, format($s$update public.business_entity_documents set storage_bucket = 'avatars', file_path = %L, status = 'pending' where id = %L$s$, u || '/cert.png', v_doc)), 'guard');
    perform pg_temp.bv_check('DP17 ' || m.k || ' overwrites the verified file in place',
      pg_temp.bv_try(u, format($s$update storage.objects set version = 'bv-swapped' where bucket_id = 'subcontractor-docs' and name = %L$s$, p)), 'rows:0');
    perform pg_temp.bv_check('DP18 ' || m.k || ' uploads with upsert onto the verified file',
      pg_temp.bv_try(u, format($s$insert into storage.objects (bucket_id, name, owner, owner_id, version) values ('subcontractor-docs', %L, auth.uid(), auth.uid()::text, 'bv-swapped')
        on conflict (bucket_id, name) where archived_at is null do update set version = excluded.version$s$, p)), 'rls');
    perform pg_temp.bv_check('DP19 ' || m.k || ' removes the verified file',
      pg_temp.bv_try(u, format($s$delete from storage.objects where bucket_id = 'subcontractor-docs' and name = %L$s$, p)), 'rows:0');
    perform pg_temp.bv_check('DP20 ' || m.k || '''s document is still verified on the file PRTCAS checked',
      (select d.status || ':' || d.storage_bucket || ':' || (d.file_path = p)::text || ':' || coalesce(o.version, '<no file>')
         from public.business_entity_documents d
         left join storage.objects o on o.bucket_id = 'subcontractor-docs' and o.name = d.file_path
        where d.id = v_doc), 'verified:subcontractor-docs:true:bv-chain');
  end loop;
end $$;

-- ---- DN / DS / DV: everyone else ----------------------------------------------------------------------------------
do $$
declare
  v_e text := pg_temp.bv_id('e')::text;
  d_p text := pg_temp.bv_id('d_pending')::text;
  d_v text := pg_temp.bv_id('d_verified')::text;
  d_r text := pg_temp.bv_id('d_rejected')::text;
  v_op uuid := pg_temp.bv_id('operator');
  v_pm uuid := pg_temp.bv_id('prtcas_manager');
  v_obj text := pg_temp.bv_id('e')::text || '/nwc-1.pdf';
  p record;
begin
  -- DN: no permissive policy admits them (unchanged)
  for p in select * from (values ('inactive'), ('owner_e2'), ('prtcas_viewer'), ('company_admin_b')) t(k) loop
    perform pg_temp.bv_check('DN1 ' || p.k || ' marks E''s pending document verified',
      pg_temp.bv_try(pg_temp.bv_id(p.k), format($s$update public.business_entity_documents set status = 'verified' where id = %L$s$, d_p)), 'refused');
    perform pg_temp.bv_check('DN2 ' || p.k || ' deletes E''s verified document',
      pg_temp.bv_try(pg_temp.bv_id(p.k), format($s$delete from public.business_entity_documents where id = %L$s$, d_v)), 'refused');
    perform pg_temp.bv_check('DN7 ' || p.k || ' reads a file in E''s folder',
      pg_temp.bv_try(pg_temp.bv_id(p.k), format($s$select count(*)::text from storage.objects where bucket_id = 'subcontractor-docs' and name = %L$s$, v_obj), true), 'val:0');
    perform pg_temp.bv_check('DN8 ' || p.k || ' uploads a file into E''s folder',
      pg_temp.bv_try(pg_temp.bv_id(p.k), format($s$insert into storage.objects (bucket_id, name, owner, owner_id) values ('subcontractor-docs', %L, auth.uid(), auth.uid()::text)$s$, v_e || '/bv-intruder.pdf')), 'rls');
  end loop;
  perform pg_temp.bv_check('DN4 company_admin B files a verified document on E (refused by RLS, not the guard)',
    pg_temp.bv_try(pg_temp.bv_id('company_admin_b'), format($s$insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, status, verified_at) values (%L, %L, 'conflict_of_interest', %L, 'verified', now())$s$, v_e, pg_temp.bv_id('tp'), v_e || '/coi.pdf')), 'rls');
  perform pg_temp.bv_check('DN5 the PRTCAS viewer files a pending document naming a verifier (refused by RLS, not the guard)',
    pg_temp.bv_try(pg_temp.bv_id('prtcas_viewer'), format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status, verified_by) values (%L, 'conflict_of_interest', %L, 'pending', %L)$s$, v_e, v_e || '/coi.pdf', v_op)), 'rls');
  perform pg_temp.bv_check('DN6 the inactive member files a verified document (refused by RLS, not the guard)',
    pg_temp.bv_try(pg_temp.bv_id('inactive'), format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status) values (%L, 'conflict_of_interest', %L, 'verified')$s$, v_e, v_e || '/coi.pdf')), 'rls');
  perform pg_temp.bv_check('DN3 anon marks E''s pending document verified',
    pg_temp.bv_try(null, format($s$update public.business_entity_documents set status = 'verified' where id = %L$s$, d_p), false, 'anon'), 'refused');

  -- DS: PRTCAS staff (SubcontractorReviewDialog's direct update)
  perform pg_temp.bv_check('DS1 the operator verifies a pending document',
    pg_temp.bv_try(v_op, format($s$update public.business_entity_documents set status = 'verified', verified_by = %L, verified_at = now() where id = %L$s$, v_op, d_p)), 'ok');
  perform pg_temp.bv_check('DS2 the operator rejects a pending document',
    pg_temp.bv_try(v_op, format($s$update public.business_entity_documents set status = 'rejected', verified_by = %L, verified_at = now() where id = %L$s$, v_op, d_p)), 'ok');
  perform pg_temp.bv_check('DS3 the PRTCAS manager verifies a rejected document',
    pg_temp.bv_try(v_pm, format($s$update public.business_entity_documents set status = 'verified', verified_by = %L, verified_at = now() where id = %L$s$, v_pm, d_r)), 'ok');
  perform pg_temp.bv_check('DS4 the operator corrects a verified document''s expiry, still verified',
    pg_temp.bv_try(v_op, format($s$update public.business_entity_documents set expires_at = current_date + 365 where id = %L$s$, d_v)), 'ok');
  perform pg_temp.bv_check('DS5 the operator files a document already verified',
    pg_temp.bv_try(v_op, format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status, verified_by, verified_at) values (%L, 'conflict_of_interest', %L, 'verified', %L, now())$s$, v_e, v_e || '/coi.pdf', v_op)), 'ok');
  perform pg_temp.bv_check('DS8 the PRTCAS manager who is also a member of E verifies E''s pending document (staff path)',
    pg_temp.bv_try(pg_temp.bv_id('prtcas_staff_member'), format($s$update public.business_entity_documents set status = 'verified', verified_by = auth.uid(), verified_at = now() where id = %L$s$, d_p)), 'ok');
  perform pg_temp.bv_check('DS9 the PRTCAS manager who is also a member of E files a verified document without tenant_id (defaults fill it first)',
    pg_temp.bv_try(pg_temp.bv_id('prtcas_staff_member'), format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status, verified_by, verified_at) values (%L, 'conflict_of_interest', %L, 'verified', auth.uid(), now())$s$, v_e, v_e || '/coi.pdf')), 'ok');
  perform pg_temp.bv_check('DS7 staff_b_member (company_admin B, a member of E) still corrects tenant B''s own verified document',
    pg_temp.bv_try(pg_temp.bv_id('staff_b_member'), format($s$update public.business_entity_documents set expires_at = current_date + 400 where id = %L$s$, pg_temp.bv_id('d_b_verified'))), 'ok');
  -- the staff branch for every role is_tenant_staff admits, as a member of E (the guard's staff test, not its
  -- non-member pass-through, is what lets them through)
  for p in select * from (values ('prtcas_admin_member'), ('platform_admin_member')) t(k) loop
    perform pg_temp.bv_check('DS10 ' || p.k || ' (also a member of E) verifies E''s pending document (staff path)',
      pg_temp.bv_try(pg_temp.bv_id(p.k), format($s$update public.business_entity_documents set status = 'verified', verified_by = auth.uid(), verified_at = now() where id = %L$s$, d_p)), 'ok');
    perform pg_temp.bv_check('DS11 ' || p.k || ' (also a member of E) files a verified document on E (staff path)',
      pg_temp.bv_try(pg_temp.bv_id(p.k), format($s$insert into public.business_entity_documents (entity_id, doc_type, file_path, status, verified_by, verified_at) values (%L, 'conflict_of_interest', %L, 'verified', auth.uid(), now())$s$, v_e, v_e || '/coi.pdf')), 'ok');
    perform pg_temp.bv_check('DS12 ' || p.k || ' (also a member of E) rejects E''s verified document (staff path)',
      pg_temp.bv_try(pg_temp.bv_id(p.k), format($s$update public.business_entity_documents set status = 'rejected', verified_by = auth.uid(), verified_at = now() where id = %L$s$, d_v)), 'ok');
  end loop;
  -- the files: PRTCAS staff read them (SubcontractorReviewDialog) and, as before, write none
  perform pg_temp.bv_check('DS13 the operator reads E''s verified file (SubcontractorReviewDialog''s signed URL)',
    pg_temp.bv_try(v_op, format($s$select count(*)::text from storage.objects where bucket_id = 'subcontractor-docs' and name = %L$s$, v_obj), true), 'val:1');
  perform pg_temp.bv_check('DS14 the PRTCAS manager reads E''s verified file',
    pg_temp.bv_try(v_pm, format($s$select count(*)::text from storage.objects where bucket_id = 'subcontractor-docs' and name = %L$s$, v_obj), true), 'val:1');
  perform pg_temp.bv_check('DS15 the operator overwrites E''s verified file (no staff write policy, as before)',
    pg_temp.bv_try(v_op, format($s$update storage.objects set version = 'bv-swapped' where bucket_id = 'subcontractor-docs' and name = %L$s$, v_obj)), 'rows:0');

  -- DV: server-side writers
  perform pg_temp.bv_check('DV1 the service role marks a document verified',
    pg_temp.bv_try(null, format($s$update public.business_entity_documents set status = 'verified', verified_at = now() where id = %L$s$, d_p), false, 'service_role'), 'ok');
  perform pg_temp.bv_check('DV2 a SECURITY DEFINER writer verifies a document when a member calls it',
    pg_temp.bv_try(pg_temp.bv_id('owner'), format($s$select public.bv_definer_verify(%L::uuid)$s$, d_p), true), 'val:verified');
  perform pg_temp.bv_check('DV3 completing the usign envelope files the agreement as verified (tg_link_esigned_agreement)',
    pg_temp.bv_try(null, format($s$select public.bv_complete_envelope(%L::uuid)$s$, pg_temp.bv_id('envelope')), true, 'service_role'), 'val:verified:true:files');
  -- E's agreement row as a member's upload left it (DocRow: subcontractor-docs, pending), kept; completing E's envelope
  -- then re-files it as the e-signed copy in 'files', verified (the update branch, past the guard's file test)
  update public.business_entity_documents set storage_bucket = 'subcontractor-docs', file_path = v_e || '/subcontractor_agreement-2.pdf',
         reference_no = null, status = 'pending', verified_at = null
   where id = pg_temp.bv_id('d_esigned');
  perform pg_temp.bv_check('DV5 completing E''s envelope re-files E''s uploaded agreement as the e-signed copy, verified (update branch)',
    pg_temp.bv_try(null, format($s$select public.bv_complete_envelope(%L::uuid)$s$, pg_temp.bv_id('envelope_e')), true, 'service_role'), 'val:verified:true:files');
  perform pg_temp.bv_check('DV4 the service role still updates a stored file (orphan clean-up)',
    pg_temp.bv_try(null, format($s$update storage.objects set metadata = '{"size": 2}'::jsonb where bucket_id = 'subcontractor-docs' and name = %L$s$, v_obj), false, 'service_role'), 'ok');
end $$;

-- ---- C: catalog ---------------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.bv_check('C1 bed_verification_guard: BEFORE INSERT OR UPDATE, FOR EACH ROW, enabled',
    coalesce((select (t.tgtype & 2 = 2)::text || ':' || (t.tgtype & 1 = 1)::text || ':' || (t.tgtype & 4 = 4)::text || ':'
                     || (t.tgtype & 16 = 16)::text || ':' || (t.tgtype & 8 = 8)::text || ':' || t.tgenabled::text
                from pg_trigger t where t.tgrelid = 'public.business_entity_documents'::regclass and t.tgname = 'bed_verification_guard'
                 and t.tgfoid = to_regprocedure('public.tg_bed_verification_guard()')), '<missing>'),
    'true:true:true:true:false:O');
  perform pg_temp.bv_check('C2 the BEFORE INSERT row triggers fire bed_set_defaults, then the guard (name order)',
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
      where t.tgrelid = 'public.business_entity_documents'::regclass and not t.tgisinternal
        and t.tgtype & 1 = 1 and t.tgtype & 2 = 2 and t.tgtype & 4 = 4), 'bed_set_defaults,bed_verification_guard,trg_tenant_read_only_guard');
  perform pg_temp.bv_check('C3 tg_bed_verification_guard is SECURITY INVOKER with a pinned search_path',
    coalesce((select (not p.prosecdef)::text || ':' || coalesce(array_to_string(p.proconfig, ','), '<none>') from pg_proc p
               where p.oid = to_regprocedure('public.tg_bed_verification_guard()')), '<missing>'), 'true:search_path=public, pg_catalog');
  perform pg_temp.bv_check('C4 anon and authenticated cannot execute tg_bed_verification_guard',
    case when to_regprocedure('public.tg_bed_verification_guard()') is null then '<missing>'
         else (has_function_privilege('anon', 'public.tg_bed_verification_guard()', 'execute')
               or has_function_privilege('authenticated', 'public.tg_bed_verification_guard()', 'execute'))::text end, 'false');
  -- the guard leaves non-members to RLS, which is safe only while these two are the table's whole permissive set
  perform pg_temp.bv_check('C5 the only permissive policies are bed_member_rw and bed_staff_rw, unchanged',
    (select string_agg(policyname || ':' || cmd || ':' || roles::text || ':' || coalesce(qual, '') || '|' || coalesce(with_check, ''), ',' order by policyname)
       from pg_policies where schemaname = 'public' and tablename = 'business_entity_documents' and permissive = 'PERMISSIVE'),
    (select 'bed_member_rw:ALL:{authenticated}:' || m || '|' || m || ',bed_staff_rw:ALL:{authenticated}:' || t || '|' || t
       from (select '(EXISTS ( SELECT 1' || chr(10) || '   FROM business_entity_members m' || chr(10)
                    || '  WHERE ((m.entity_id = business_entity_documents.entity_id) AND (m.user_id = auth.uid()) AND m.active)))' as m,
                    '((tenant_id = get_user_tenant_id(auth.uid())) AND (has_role(auth.uid(), ''manager''::app_role) OR has_role(auth.uid(), ''company_admin''::app_role) OR has_role(auth.uid(), ''platform_admin''::app_role)))' as t) x));
  -- the files: members read and upload with the membership test; nothing client-side updates or deletes them
  perform pg_temp.bv_check('C6 the client policies on storage.objects naming subcontractor-docs: member read and upload, staff read',
    (select string_agg(policyname || ':' || permissive || ':' || cmd || ':' || roles::text, ',' order by policyname)
       from pg_policies where schemaname = 'storage' and tablename = 'objects'
        and (coalesce(qual, '') like '%subcontractor-docs%' or coalesce(with_check, '') like '%subcontractor-docs%')),
    'subdocs_member_read:PERMISSIVE:SELECT:{authenticated},subdocs_member_upload:PERMISSIVE:INSERT:{authenticated},'
      || 'subdocs_staff_read:PERMISSIVE:SELECT:{authenticated}');
  perform pg_temp.bv_check('C7 subdocs_member_read / subdocs_member_upload carry the membership test',
    (select string_agg(policyname || '=' || coalesce(qual, '') || '|' || coalesce(with_check, ''), ',' order by policyname)
       from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname in ('subdocs_member_read', 'subdocs_member_upload')),
    (select 'subdocs_member_read=' || m || '|,subdocs_member_upload=|' || m
       from (select '((bucket_id = ''subcontractor-docs''::text) AND (EXISTS ( SELECT 1' || chr(10) || '   FROM business_entity_members m'
                    || chr(10) || '  WHERE (((m.entity_id)::text = (storage.foldername(objects.name))[1]) AND (m.user_id = auth.uid()) AND m.active))))' as m) x));
end $$;

-- ---- DD: defence in depth - with the tenant tie on update dropped (rolled back with the suite), the guard alone still
-- keeps a member's document in its tenant -------------------------------------------------------------------------
do $$
begin
  drop policy same_tenant_refs_update on public.business_entity_documents;
  perform pg_temp.bv_check('DD1 the owner moves E''s verified document to tenant B, still verified (tenant tie dropped)',
    pg_temp.bv_try(pg_temp.bv_id('owner'), format($s$update public.business_entity_documents set tenant_id = %L where id = %L$s$,
      pg_temp.bv_id('tb'), pg_temp.bv_id('d_verified'))), 'guard');
end $$;

-- report: every failure recorded above
do $$
declare
  r record;
  fails text := '';
  v_n int;
begin
  select count(*) into v_n from bv_res;
  for r in select msg from bv_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 294 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[entity_document_verification probe-count failure (message had a NULL part)] ');
  end if;
  if fails is distinct from '' then
    raise exception 'entity document verification regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'entity document verification regression PASS (% probes: DA, DF, DP, DN, DL, DS, DV, C, DD)', v_n;
end $$;

rollback;
