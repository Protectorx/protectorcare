-- 20261029153000_storage_path_ties: a storage path that server code opens holds only a path in its own row's namespace;
-- 20261029154000_encoded_path_ties: judged as the storage service resolves it (percent-escapes decoded).
-- 20261029155000_path_cut_and_actor_ties: and the key it opens is judged too (the URL parser's '?' / '#' cut).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Personas (fixtures below): anon; a tenant-less self-signup; a family-portal and a client-portal login of tenant A
-- (tenant-less); a partner of tenant A; the owner of plan manager E1 (an entity of A, tenant-less); worker A; manager A;
-- company_admin A; a PRTCAS operator; a platform admin; an auditor assigned to A; manager B, worker B, company_admin B;
-- and the service role.
--
-- Pins:
--   U  usign_envelopes (NEW-1): the verifier's rows 408 / 409 - manager A's envelope with tenant B's file as its source,
--      then completed with B's file as the sealed copy - are refused; no persona stores another tenant's or another
--      envelope's path as a source, or sets / changes / clears a sealed path, the certificate or the seal evidence;
--      EsignPrepare's draft and its source update still work for A's managers; a legacy row and a sealed envelope
--      stay editable; an envelope cannot be moved away from its source folder; the service role (usign/seal,
--      start-agreement-esign) still writes
--   D  client_documents: no persona stores a path outside its tenant's files namespace (NEW-1's B file, the V4
--      shape, client-docs/{B}/...); DocumentsTab's upload and request rows still insert for A's members and B's
--      manager; a path cannot be re-pointed, nor a row moved to another tenant under it by a definer RPC a client
--      calls; participant-reports (service role) still writes
--   Q  employee_qualifications: set_qualification_document_url (SECURITY DEFINER) refuses B's certificate, and another
--      employee's folder, for A's staff and the worker; QualificationDialog's own path and its removal still work;
--      direct writes, an employee move under an unchanged path; legacy rows stay editable; the service role writes.
--      Since 20261224000600 a client's own write never sets document_url at all (trg_tick_and_file_guard, which runs
--      after this guard): a path outside the row's folder is still refused here, as 'path'; the row's own folder is
--      refused by that guard ('server') instead of written
--   C  document_compliance: another tenant's folder is refused; the tenant's own still inserts and updates
--   I  pm_invoice_intake: create_pm_invoice_intake (SECURITY DEFINER) refuses another plan manager's invoice;
--      PmInvoiceIntakePanel's create + attach and an own-folder create still work; a definer move of the intake to
--      another entity under an unchanged path is refused; clients hold no direct privilege
--   P  compliance_documents: a platform admin cannot point a paid template into a tenant's folder; templates save
--   S  form_submissions, compliance_business_profiles, upload_scans: no client INSERT / UPDATE privilege for any persona;
--      the service role still writes (submit-form)
--   Z  the guard's client detection: a definer function a client calls is judged (the request's JWT role); the
--      service role and a session with no JWT are not; a client role with a JWT that carries no role is judged
--   R  storage_path_ok, rule by rule, on the writers' shapes and the planted ones
--   E  encoded paths (round 5, FIXES5 J1 / H1-ENC): E1 the shared case list (src/test/fixtures/storage-paths.json, which
--      the edge helper's vitest runs too and compares with this block); E2-E7 every guarded column and RPC refuses the
--      verifier's encoded variants (%2e%2e, .%2e, %2e., %2E%2E, %2e%2E, %252e%252e, %25252e%25252E, mixed) for every
--      persona; E8 the writers' file names (spaces, brackets, unicode, a % sign, an escaped space, a #) still save; E9 the
--      server-only path columns (usign's sealed copy and certificate, the claim file, the logo, upload scans) too
--   F  the key the storage service opens (round 6, FIXES6 K1 / J1-CUT): the URL parser ends a path at its first '?' or
--      '#' (with neither, it trims trailing spaces) and drops the dot segments; F2-F7 every guarded column and RPC
--      refuses a path cut back out of its folder ('..?', '..#', '%2e%2e?', '.#', '%2E%2E#', '%252e%252e?', '.. ', '#x')
--      for every persona; F8 a '?' / '#' that stays inside a file name and DocumentsTab's sanitised names still save
--   G  the gate's G8 (planted, rolled back): a storage path a client may write with no guard is listed, as is a guard
--      with another rule, another column, an UPDATE OF list, disabled, another function, UPDATE only, INSERT only,
--      AFTER, per statement, an unknown rule, a missing column or table; a revoked column and a proper guard are not;
--      today's catalog lists nothing new
--   K  catalog: the triggers and their arguments, the functions' shape and grants, the map's storage_path rows, the
--      server-written tables' grants

\set ON_ERROR_STOP on
begin;

create temp table sp_ctx (k text primary key, v uuid) on commit drop;
create temp table sp_persona (k text primary key, uid uuid, role text, tenant uuid) on commit drop;
create temp table sp_fail (msg text not null) on commit drop;
create temp table sp_res (label text, got text, expect text) on commit drop;

-- Runs one statement as a role and login, then undoes it. Returns 'rows:<n>', 'val:<first column>' (p_val) or
-- 'err:<sqlstate>[:perm|:rls|:path|:server|:auditor]': a missing privilege, RLS, the storage path guard (a path outside
-- the row's namespace / a server-only column), the auditor read-only trigger. p_claims_role false: the JWT claims
-- carry no role (only sub).
create function pg_temp.sp_try(p_role text, p_uid uuid, p_sql text, p_val boolean default false,
                               p_claims_role boolean default true) returns text
language plpgsql as $f$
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
         when not p_claims_role then json_build_object('sub', p_uid)::text
         else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  begin
    if p_val then
      execute p_sql into v_out;
      raise exception using errcode = 'P0001', message = 'sp_undo', detail = 'val:' || coalesce(v_out, '<null>');
    end if;
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'sp_undo', detail = 'rows:' || n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'sp_undo' then
      v := v_detail;
    else
      v := 'err:' || v_state || case
             when v_msg like 'permission denied%' then ':perm'
             when v_msg like '%row-level security%' then ':rls'
             when v_msg like '%names a storage object outside the row''s own namespace%' then ':path'
             when v_msg like '%is set by the platform only' then ':server'
             when v_msg like 'auditor_read_only%' then ':auditor'
             else '' end;
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- 'refused': a 42501 of any kind or nothing touched; 'rpc_refused': that, or the RPC's own refusal (P0001); 'denied': a
-- missing privilege; 'uuid': a value that is a uuid
create function pg_temp.sp_check(p_label text, p_got text, p_expect text) returns void
language plpgsql as $f$
declare
  v_ok boolean;
begin
  v_ok := case p_expect
            when 'refused' then coalesce(p_got like 'err:42501%' or p_got = 'rows:0', false)
            when 'rpc_refused' then coalesce(p_got like 'err:42501%' or p_got = 'rows:0' or p_got = 'err:P0001', false)
            when 'denied' then coalesce(p_got = 'err:42501:perm', false)
            when 'uuid' then coalesce(p_got ~ '^val:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false)
            else p_got is not distinct from p_expect end;
  insert into sp_res values (p_label, p_got, p_expect);
  if not v_ok then
    insert into sp_fail values (format('[%s: got %s, expected %s]', p_label, coalesce(p_got, '<null>'), p_expect));
  end if;
end $f$;

create function pg_temp.sp_id(p_k text) returns uuid language sql stable as $f$ select v from sp_ctx where k = p_k $f$;
create function pg_temp.sp_uid(p_k text) returns uuid language sql stable as $f$ select uid from sp_persona where k = p_k $f$;

do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_ta uuid; v_tb uuid; v_tp uuid;
  v_signup uuid := gen_random_uuid(); v_fam uuid := gen_random_uuid(); v_cli uuid := gen_random_uuid();
  v_par uuid := gen_random_uuid(); v_ent uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid();
  v_mgr uuid := gen_random_uuid(); v_cad uuid := gen_random_uuid(); v_op uuid := gen_random_uuid();
  v_pa uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid(); v_mgr_b uuid := gen_random_uuid();
  v_wrk_b uuid := gen_random_uuid(); v_cad_b uuid := gen_random_uuid(); v_ent_b uuid := gen_random_uuid();
  c_a uuid; c_b uuid; e_a uuid; e_a2 uuid; e_b uuid; be_1 uuid; be_2 uuid; v_id uuid;
begin
  insert into public.tenants (name, slug, plan) values ('SP A', 'spa-' || v_tag, 'business') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('SP B', 'spb-' || v_tag, 'business') returning id into v_tb;
  select id into v_tp from public.tenants where is_platform is true order by created_at limit 1;
  if v_tp is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-sp-' || v_tag, 'enterprise', true)
    returning id into v_tp;
  end if;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'sp-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_signup, v_fam, v_cli, v_par, v_ent, v_wrk, v_mgr, v_cad, v_op, v_pa, v_aud, v_mgr_b, v_wrk_b, v_cad_b, v_ent_b]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_signup, null, 'SP Signup'), (v_fam, null, 'SP Family'), (v_cli, null, 'SP Client'), (v_par, v_ta, 'SP Partner'),
    (v_ent, null, 'SP Entity owner'), (v_wrk, v_ta, 'SP Worker A'), (v_mgr, v_ta, 'SP Manager A'),
    (v_cad, v_ta, 'SP Company admin A'), (v_op, v_tp, 'SP PRTCAS operator'), (v_pa, v_tp, 'SP Platform admin'),
    (v_aud, v_ta, 'SP Auditor'), (v_mgr_b, v_tb, 'SP Manager B'), (v_wrk_b, v_tb, 'SP Worker B'),
    (v_cad_b, v_tb, 'SP Company admin B'), (v_ent_b, null, 'SP Entity owner B')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_fam, 'family'), (v_cli, 'client'), (v_par, 'partner'), (v_ent, 'provider'), (v_wrk, 'employee'), (v_mgr, 'manager'),
    (v_cad, 'company_admin'), (v_op, 'company_admin'), (v_pa, 'platform_admin'), (v_aud, 'auditor'), (v_mgr_b, 'manager'),
    (v_wrk_b, 'employee'), (v_cad_b, 'company_admin'), (v_ent_b, 'provider')
    on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, user_id) values (v_ta, 'SP Client A', 'ndis', v_cli) returning id into c_a;
  insert into public.clients (tenant_id, name, segment) values (v_tb, 'SP Client B', 'ndis') returning id into c_b;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_wrk, 'SP Worker A', true) returning id into e_a;
  insert into public.employees (tenant_id, full_name, is_active) values (v_ta, 'SP Worker A2', true) returning id into e_a2;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_tb, v_wrk_b, 'SP Worker B', true) returning id into e_b;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_ta, c_a, (select email from auth.users where id = v_fam), 'SP Family', 'Mother', true, v_fam);
  insert into sp_ctx values ('ta', v_ta), ('tb', v_tb), ('tp', v_tp), ('client_a', c_a), ('client_b', c_b),
    ('employee_a', e_a), ('employee_a2', e_a2), ('employee_b', e_b);

  set local session_replication_role = replica;
  insert into public.business_entities (tenant_id, entity_type, legal_name, referred_by_tenant_id, status)
  values (v_ta, 'plan_management', 'SP Plan manager E1', v_ta, 'active') returning id into be_1;
  insert into public.business_entities (tenant_id, entity_type, legal_name, referred_by_tenant_id, status)
  values (v_tb, 'plan_management', 'SP Plan manager E2', v_tb, 'active') returning id into be_2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (be_1, v_ent, 'owner', true),
    (be_2, v_ent_b, 'owner', true);
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_aud, v_ta, v_cad, 'active', v_op, now());
  set local session_replication_role = origin;
  insert into sp_ctx values ('entity_1', be_1), ('entity_2', be_2);

  -- tenant B's file the verifier planted into A's envelope (NEW-1)
  insert into storage.objects (bucket_id, name) values ('files', v_tb || '/client-docs/sp-secret-' || v_tag || '.pdf');

  -- usign envelopes: A's drafts, a legacy one, a sealed one, one with its source set; B's
  insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type) values (v_ta, v_mgr, 'SP draft A', 'draft', 'generic')
  returning id into v_id;
  insert into sp_ctx values ('env_a', v_id);
  insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type) values (v_ta, v_mgr, 'SP draft A2', 'draft', 'generic')
  returning id into v_id;
  insert into sp_ctx values ('env_a2', v_id);
  insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type, source_document_path)
  values (v_ta, v_mgr, 'SP legacy A', 'draft', 'generic', 'legacy/source.pdf') returning id into v_id;
  insert into sp_ctx values ('env_legacy', v_id);
  insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type) values (v_ta, v_mgr, 'SP sealed A', 'completed', 'generic')
  returning id into v_id;
  update public.usign_envelopes set source_document_path = v_ta || '/usign/' || v_id || '/source.pdf',
         sealed_document_path = v_ta || '/usign/' || v_id || '/sealed.pdf', certificate_path = v_ta || '/usign/' || v_id || '/certificate.pdf',
         document_hash = 'h', seal_signature = 's', seal_key_fingerprint = 'f', sealed_at = now()
   where id = v_id;
  insert into sp_ctx values ('env_sealed', v_id);
  insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type) values (v_ta, v_mgr, 'SP sourced A', 'draft', 'generic')
  returning id into v_id;
  update public.usign_envelopes set source_document_path = v_ta || '/usign/' || v_id || '/source.pdf' where id = v_id;
  insert into sp_ctx values ('env_sourced', v_id);
  insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type) values (v_tb, v_mgr_b, 'SP draft B', 'draft', 'generic')
  returning id into v_id;
  insert into sp_ctx values ('env_b', v_id);

  -- client documents of A (one legacy) and B
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, status)
  values (v_ta, c_a, 'a.pdf', 'client-docs/' || v_ta || '/' || c_a || '/1-a.pdf', 'uploaded') returning id into v_id;
  insert into sp_ctx values ('doc_a', v_id);
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, status)
  values (v_ta, c_a, 'legacy.pdf', 'legacy/a.pdf', 'uploaded') returning id into v_id;
  insert into sp_ctx values ('doc_legacy', v_id);
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, status)
  values (v_tb, c_b, 'b.pdf', 'client-docs/' || v_tb || '/' || c_b || '/1-b.pdf', 'uploaded') returning id into v_id;
  insert into sp_ctx values ('doc_b', v_id);

  -- qualifications: A's (no file; with its own file; legacy), B's
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_ta, e_a, 'first_aid', current_date + 200) returning id into v_id;
  insert into sp_ctx values ('qual_a', v_id);
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_ta, e_a, 'cpr', current_date + 200) returning id into v_id;
  update public.employee_qualifications set document_url = v_ta || '/' || e_a || '/' || v_id || '/1-cpr.pdf' where id = v_id;
  insert into sp_ctx values ('qual_a_filed', v_id);
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url)
  values (v_ta, e_a, 'manual_handling', current_date + 200, 'x/y.pdf') returning id into v_id;
  insert into sp_ctx values ('qual_legacy', v_id);
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_tb, e_b, 'first_aid', current_date + 200) returning id into v_id;
  update public.employee_qualifications set document_url = v_tb || '/' || e_b || '/' || v_id || '/1-b.pdf' where id = v_id;
  insert into sp_ctx values ('qual_b', v_id);

  -- worker documents of A and B
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, file_path, file_bucket)
  values (v_ta, e_a, 'other', 'SP doc A', v_ta || '/' || e_a || '/worker-uploads/a.pdf', 'worker-documents') returning id into v_id;
  insert into sp_ctx values ('dc_a', v_id);
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, file_path, file_bucket)
  values (v_tb, e_b, 'other', 'SP doc B', v_tb || '/' || e_b || '/worker-uploads/b.pdf', 'worker-documents') returning id into v_id;
  insert into sp_ctx values ('dc_b', v_id);

  -- invoice intakes: E1's empty one (PmInvoiceIntakePanel creates it, then attaches), E2's with its invoice
  insert into public.pm_invoice_intake (tenant_id, entity_id, source) values (v_ta, be_1, 'upload') returning id into v_id;
  insert into sp_ctx values ('intake_1', v_id);
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, file_bucket, file_path)
  values (v_tb, be_2, 'upload', 'pm-invoices', be_2 || '/' || gen_random_uuid() || '/invoice.pdf') returning id into v_id;
  insert into sp_ctx values ('intake_2', v_id);

  -- a paid template
  insert into public.compliance_documents (title, module, price_aud, file_path) values ('SP policy', 'core', 99, 'sp-' || v_tag || '/policy.pdf')
  returning id into v_id;
  insert into sp_ctx values ('template', v_id);

  insert into sp_persona values ('anon', null, 'anon', null), ('signup', v_signup, 'authenticated', null),
    ('family', v_fam, 'authenticated', null), ('client', v_cli, 'authenticated', null),
    ('partner', v_par, 'authenticated', v_ta), ('entity', v_ent, 'authenticated', null),
    ('worker_a', v_wrk, 'authenticated', v_ta), ('manager_a', v_mgr, 'authenticated', v_ta),
    ('company_admin_a', v_cad, 'authenticated', v_ta), ('prtcas_operator', v_op, 'authenticated', v_tp),
    ('platform_admin', v_pa, 'authenticated', v_tp), ('auditor', v_aud, 'authenticated', v_ta),
    ('manager_b', v_mgr_b, 'authenticated', v_tb), ('worker_b', v_wrk_b, 'authenticated', v_tb),
    ('company_admin_b', v_cad_b, 'authenticated', v_tb);
end $$;

-- ---- U: usign_envelopes ------------------------------------------------------------------------------------------
do $$
declare
  p record;
  c record;
  v_ta uuid := pg_temp.sp_id('ta');
  v_tb uuid := pg_temp.sp_id('tb');
  v_env uuid := pg_temp.sp_id('env_a');
  v_secret text := (select name from storage.objects where bucket_id = 'files' and name like pg_temp.sp_id('tb') || '/client-docs/sp-secret-%');
  v_mgr uuid := pg_temp.sp_uid('manager_a');
  v_t uuid;
  v_got text;
begin
  -- the verifier's NEW-1 probes (verify3/final/probes/vp_r3.sql rows 408 and 409)
  perform pg_temp.sp_check('U1 NEW-1 row 408: an envelope of A with B''s file as its source, as manager_a',
    pg_temp.sp_try('authenticated', v_mgr, format('insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type, source_document_path) values (%L, %L, %L, %L, %L, %L)',
      v_ta, v_mgr, 'SP probe', 'draft', 'generic', v_secret)), 'err:42501:path');
  perform pg_temp.sp_check('U1 NEW-1 row 409: complete A''s envelope with B''s file as the sealed copy, as manager_a',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.usign_envelopes set status = %L, sealed_document_path = %L, seal_signature = %L where id = %L',
      'completed', v_secret, 'x', v_env)), 'err:42501:server');

  for p in select * from sp_persona order by k loop
    v_t := coalesce(p.tenant, v_ta);
    perform pg_temp.sp_check('U2 insert an envelope with B''s file as its source as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type, source_document_path) values (%L, %L, %L, %L, %L, %L)',
        v_t, p.uid, 'SP probe', 'draft', 'generic', v_secret)), 'refused');
    perform pg_temp.sp_check('U2 insert an envelope whose source is in another envelope''s folder as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type, source_document_path) values (%L, %L, %L, %L, %L, %L)',
        v_t, p.uid, 'SP probe', 'draft', 'generic', v_t || '/usign/' || pg_temp.sp_id('env_a2') || '/source.pdf')), 'refused');
    perform pg_temp.sp_check('U3 re-point A''s source to B''s file as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set source_document_path = %L where id = %L', v_secret, v_env)), 'refused');
    perform pg_temp.sp_check('U3 re-point A''s source to B''s envelope folder as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set source_document_path = %L where id = %L',
        v_tb || '/usign/' || pg_temp.sp_id('env_b') || '/source.pdf', v_env)), 'refused');
    perform pg_temp.sp_check('U3 re-point A''s source to another envelope''s folder of A as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set source_document_path = %L where id = %L',
        v_ta || '/usign/' || pg_temp.sp_id('env_a2') || '/source.pdf', v_env)), 'refused');
    -- the server-only columns (usign/seal writes them): neither set on insert nor changed, by anyone
    for c in select * from (values
        ('sealed_document_path', quote_literal(v_ta || '/usign/' || v_env || '/sealed.pdf')),
        ('certificate_path', quote_literal(v_ta || '/usign/' || v_env || '/certificate.pdf')),
        ('document_hash', quote_literal('h')), ('seal_signature', quote_literal('s')),
        ('seal_key_fingerprint', quote_literal('f')), ('sealed_at', 'now()')) x(col, val) loop
      perform pg_temp.sp_check(format('U4 set %s on A''s envelope as %s', c.col, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set %I = %s where id = %L', c.col, c.val, v_env)), 'refused');
      perform pg_temp.sp_check(format('U4 insert an envelope with %s as %s', c.col, p.k),
        pg_temp.sp_try(p.role, p.uid, format('insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type, %I) values (%L, %L, %L, %L, %L, %s)',
          c.col, v_t, p.uid, 'SP probe', 'draft', 'generic', c.val)), 'refused');
      perform pg_temp.sp_check(format('U4 clear %s on A''s sealed envelope as %s', c.col, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set %I = null where id = %L', c.col, pg_temp.sp_id('env_sealed'))), 'refused');
    end loop;
    -- EsignPrepare (staff of the envelope's tenant): the draft, then its source in the envelope's own folder
    perform pg_temp.sp_check('U5 EsignPrepare inserts a draft as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type) values (%L, %L, %L, %L, %L)',
        v_t, p.uid, 'SP probe', 'draft', 'generic')),
      case when p.k in ('manager_a', 'company_admin_a', 'manager_b', 'company_admin_b', 'prtcas_operator', 'platform_admin') then 'rows:1' else 'refused' end);
    perform pg_temp.sp_check('U5 EsignPrepare stores the source in A''s envelope folder as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set source_document_path = %L where id = %L',
        v_ta || '/usign/' || v_env || '/source.pdf', v_env)),
      case when p.k in ('manager_a', 'company_admin_a') then 'rows:1' else 'refused' end);
  end loop;

  -- a legacy row and a sealed envelope stay editable (their guarded columns unchanged)
  perform pg_temp.sp_check('U6 manager_a renames A''s legacy envelope',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.usign_envelopes set title = %L where id = %L', 'SP renamed', pg_temp.sp_id('env_legacy'))), 'rows:1');
  perform pg_temp.sp_check('U6 manager_a re-points A''s legacy envelope to B''s file',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.usign_envelopes set source_document_path = %L where id = %L', v_secret, pg_temp.sp_id('env_legacy'))), 'err:42501:path');
  perform pg_temp.sp_check('U6 manager_a renames A''s sealed envelope',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.usign_envelopes set title = %L, status = status where id = %L', 'SP renamed', pg_temp.sp_id('env_sealed'))), 'rows:1');
  -- an envelope cannot be moved away from its source folder
  perform pg_temp.sp_check('U7 manager_a gives A''s sourced envelope a new id (its source then names another folder)',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.usign_envelopes set id = gen_random_uuid() where id = %L', pg_temp.sp_id('env_sourced'))), 'err:42501:path');
  -- the service role: usign/seal records the seal; start-agreement-esign creates an agreement envelope
  perform pg_temp.sp_check('U8 the service role records the seal (usign/seal)',
    pg_temp.sp_try('service_role', null, format('update public.usign_envelopes set sealed_document_path = %L, certificate_path = %L, document_hash = %L, seal_signature = %L, seal_key_fingerprint = %L, sealed_at = now() where id = %L',
      v_ta || '/usign/' || v_env || '/sealed.pdf', v_ta || '/usign/' || v_env || '/certificate.pdf', 'h', 's', 'f', v_env)), 'rows:1');
  perform pg_temp.sp_check('U8 the service role creates an agreement envelope (start-agreement-esign)',
    pg_temp.sp_try('service_role', null, format('insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type, source_document_path) values (%L, %L, %L, %L, %L, %L)',
      v_ta, v_mgr, 'SP agreement', 'sent', 'subcontractor_agreement', 'agreements/' || pg_temp.sp_id('entity_1') || '-1712345678901.pdf')), 'rows:1');
end $$;

-- ---- D: client_documents -----------------------------------------------------------------------------------------
create function public.sp_definer_move_document(p_doc uuid, p_tenant uuid) returns void
language sql security definer set search_path = public as $f$
  update public.client_documents set tenant_id = p_tenant where id = p_doc;
$f$;
grant execute on function public.sp_definer_move_document(uuid, uuid) to authenticated;
do $$
declare
  p record;
  v_ta uuid := pg_temp.sp_id('ta');
  v_tb uuid := pg_temp.sp_id('tb');
  v_ca uuid := pg_temp.sp_id('client_a');
  v_secret text := (select name from storage.objects where bucket_id = 'files' and name like pg_temp.sp_id('tb') || '/client-docs/sp-secret-%');
  v_mgr uuid := pg_temp.sp_uid('manager_a');
  v_ins text := 'insert into public.client_documents (tenant_id, client_id, file_name, file_path, status, uploaded_by) values (%L, %L, %L, %L, %L, %L)';
  v_bad text;
  v_t uuid;
  v_o uuid;
begin
  for p in select * from sp_persona order by k loop
    -- the row is in the persona's tenant (A for a tenant-less login); each path is outside that tenant's namespace:
    -- the other tenant's file (NEW-1), its client-docs folder, the V4 shape {other}/{own}/..., an unknown category,
    -- a traversal
    v_t := coalesce(p.tenant, v_ta);
    v_o := case when v_t = v_tb then v_ta else v_tb end;
    foreach v_bad in array array[v_o || '/client-docs/sp-secret.pdf', 'client-docs/' || v_o || '/' || pg_temp.sp_id('client_b') || '/x.pdf',
                                 v_o || '/' || v_t || '/x.pdf', 'other/' || v_t || '/x.pdf', v_t || '/../' || v_o || '/x.pdf'] loop
      perform pg_temp.sp_check(format('D1 record a client document at %s as %s',
          replace(replace(replace(v_bad, v_t::text, '{own}'), v_o::text, '{other}'), pg_temp.sp_id('client_b')::text, '{client}'), p.k),
        pg_temp.sp_try(p.role, p.uid, format(v_ins, v_t, v_ca, 'x.pdf', v_bad, 'uploaded', p.uid)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' else 'err:42501:path' end);
    end loop;
    -- DocumentsTab: the upload under client-docs/{tenant}/{client}/ and a requested document with no file yet
    perform pg_temp.sp_check('D2 DocumentsTab uploads for A''s client as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format(v_ins, v_ta, v_ca, 'x.pdf', 'client-docs/' || v_ta || '/' || v_ca || '/1-x.pdf', 'uploaded', p.uid)),
      case when p.k in ('partner', 'worker_a', 'manager_a', 'company_admin_a') then 'rows:1' else 'refused' end);
    perform pg_temp.sp_check('D2 DocumentsTab requests a document from A''s client as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format(v_ins, v_ta, v_ca, 'Pending Upload', '', 'requested', null)),
      case when p.k in ('partner', 'worker_a', 'manager_a', 'company_admin_a') then 'rows:1' else 'refused' end);
    perform pg_temp.sp_check('D3 re-point A''s document to B''s file as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.client_documents set file_path = %L where id = %L', v_secret, pg_temp.sp_id('doc_a'))), 'refused');
  end loop;
  perform pg_temp.sp_check('D2 DocumentsTab uploads for B''s client as manager_b',
    pg_temp.sp_try('authenticated', pg_temp.sp_uid('manager_b'), format(v_ins, v_tb, pg_temp.sp_id('client_b'), 'x.pdf',
      'client-docs/' || v_tb || '/' || pg_temp.sp_id('client_b') || '/1-x.pdf', 'uploaded', pg_temp.sp_uid('manager_b'))), 'rows:1');
  perform pg_temp.sp_check('D3 manager_a re-points A''s document to B''s file',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.client_documents set file_path = %L where id = %L', v_secret, pg_temp.sp_id('doc_a'))), 'err:42501:path');
  perform pg_temp.sp_check('D3 manager_a renames A''s document',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.client_documents set file_name = %L where id = %L', 'renamed.pdf', pg_temp.sp_id('doc_a'))), 'rows:1');
  perform pg_temp.sp_check('D3 manager_a renames A''s legacy document',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.client_documents set file_name = %L where id = %L', 'renamed.pdf', pg_temp.sp_id('doc_legacy'))), 'rows:1');
  perform pg_temp.sp_check('D3 manager_a moves its document to its own tenant''s files root',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.client_documents set file_path = %L where id = %L', v_ta || '/documents/x.pdf', pg_temp.sp_id('doc_a'))), 'rows:1');
  perform pg_temp.sp_check('D4 participant-reports (service role) files a report for A''s participant',
    pg_temp.sp_try('service_role', null, format(v_ins, v_ta, v_ca, 'r.pdf', v_ta || '/participant-reports/' || v_ca || '/u-r.pdf', 'received', 'entity:x')), 'rows:1');
  perform pg_temp.sp_check('D5 a definer RPC manager_a calls moves A''s document to tenant B under its unchanged path',
    pg_temp.sp_try('authenticated', v_mgr, format('select public.sp_definer_move_document(%L, %L)', pg_temp.sp_id('doc_a'), v_tb)), 'err:42501:path');
end $$;
drop function public.sp_definer_move_document(uuid, uuid);

-- ---- Q: employee_qualifications ----------------------------------------------------------------------------------
do $$
declare
  p record;
  v_ta uuid := pg_temp.sp_id('ta');
  v_tb uuid := pg_temp.sp_id('tb');
  v_q uuid := pg_temp.sp_id('qual_a');
  v_e uuid := pg_temp.sp_id('employee_a');
  v_mgr uuid := pg_temp.sp_uid('manager_a');
  v_b_path text := (select document_url from public.employee_qualifications where id = pg_temp.sp_id('qual_b'));
  v_set text := 'select public.set_qualification_document_url(%L, %L)';
begin
  for p in select * from sp_persona order by k loop
    -- QualificationDialog's RPC (SECURITY DEFINER): B's certificate, another employee's folder - refused for the
    -- logins it lets in (staff of A and the worker), and by the RPC itself for everyone else
    perform pg_temp.sp_check('Q1 set_qualification_document_url to B''s certificate as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format(v_set, v_q, v_b_path)),
      case when p.k = 'anon' then 'denied' when p.k in ('manager_a', 'company_admin_a', 'worker_a') then 'err:42501:path' else 'rpc_refused' end);
    perform pg_temp.sp_check('Q1 set_qualification_document_url to another employee''s folder of A as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format(v_set, v_q, v_ta || '/' || pg_temp.sp_id('employee_a2') || '/' || v_q || '/x.pdf')),
      case when p.k = 'anon' then 'denied' when p.k in ('manager_a', 'company_admin_a', 'worker_a') then 'err:42501:path' else 'rpc_refused' end);
    -- the dialog's own upload path and its removal
    perform pg_temp.sp_check('Q2 set_qualification_document_url to the qualification''s own folder as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format(v_set, v_q, v_ta || '/' || v_e || '/' || v_q || '/1712-cert.pdf')),
      case when p.k = 'anon' then 'denied' when p.k in ('manager_a', 'company_admin_a', 'worker_a') then 'rows:1' else 'rpc_refused' end);
    perform pg_temp.sp_check('Q2 set_qualification_document_url to nothing (remove) as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format(v_set, pg_temp.sp_id('qual_a_filed'), null)),
      case when p.k = 'anon' then 'denied' when p.k in ('manager_a', 'company_admin_a', 'worker_a') then 'rows:1' else 'rpc_refused' end);
    -- direct writes (the tenant isolation policy lets A's members in)
    perform pg_temp.sp_check('Q3 point A''s qualification at B''s certificate as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.employee_qualifications set document_url = %L where id = %L', v_b_path, v_q)), 'refused');
    perform pg_temp.sp_check('Q3 add a qualification of A with B''s certificate as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url, created_by) values (%L, %L, %L, current_date + 100, %L, %L)',
        coalesce(p.tenant, v_ta), v_e, 'police_check', v_b_path, p.uid)), 'refused');
  end loop;
  perform pg_temp.sp_check('Q3 manager_a adds a qualification with its own folder',
    pg_temp.sp_try('authenticated', v_mgr, format('insert into public.employee_qualifications (id, tenant_id, employee_id, qualification_type, expiry_date, document_url, created_by) values (%2$L, %1$L, %3$L, %4$L, current_date + 100, %5$L, %6$L)',
      v_ta, '0d0d0d0d-0000-4000-8000-000000000001', v_e, 'police_check', v_ta || '/' || v_e || '/0d0d0d0d-0000-4000-8000-000000000001/1-p.pdf', v_mgr)),
    -- the path passes this guard; since 20261224000600 the file is set only through set_qualification_document_url
    'err:42501:server');
  perform pg_temp.sp_check('Q3 manager_a points A''s qualification at B''s certificate (the guard''s refusal)',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.employee_qualifications set document_url = %L where id = %L', v_b_path, v_q)), 'err:42501:path');
  -- an employee move under an unchanged path; a legacy row
  perform pg_temp.sp_check('Q4 manager_a moves A''s filed qualification to another employee (its file stays in the first one''s folder)',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.employee_qualifications set employee_id = %L where id = %L', pg_temp.sp_id('employee_a2'), pg_temp.sp_id('qual_a_filed'))), 'err:42501:path');
  perform pg_temp.sp_check('Q4 manager_a edits A''s legacy qualification',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.employee_qualifications set notes = %L where id = %L', 'SP note', pg_temp.sp_id('qual_legacy'))), 'rows:1');
  perform pg_temp.sp_check('Q4 manager_a edits A''s filed qualification',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.employee_qualifications set expiry_date = current_date + 300 where id = %L', pg_temp.sp_id('qual_a_filed'))), 'rows:1');
  perform pg_temp.sp_check('Q5 the service role sets a document (worker-mobile-qualification-upload''s RPC writes as the definer it calls)',
    pg_temp.sp_try('service_role', null, format('update public.employee_qualifications set document_url = %L where id = %L', v_ta || '/' || v_e || '/' || v_q || '/2-x.pdf', v_q)), 'rows:1');
end $$;

-- ---- C: document_compliance --------------------------------------------------------------------------------------
do $$
declare
  p record;
  v_ta uuid := pg_temp.sp_id('ta');
  v_tb uuid := pg_temp.sp_id('tb');
  v_e uuid := pg_temp.sp_id('employee_a');
  v_ins text := 'insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, file_path, file_bucket) values (%L, %L, %L, %L, %L, %L)';
begin
  for p in select * from sp_persona order by k loop
    perform pg_temp.sp_check('C1 file a worker document in another tenant''s folder as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format(v_ins, coalesce(p.tenant, v_ta), v_e, 'other', 'x',
        case when p.tenant = v_tb then v_ta else v_tb end || '/' || pg_temp.sp_id('employee_b') || '/worker-uploads/x.pdf', 'worker-documents')),
      case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' else 'err:42501:path' end);
    perform pg_temp.sp_check('C1 re-point A''s worker document into B''s folder as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.document_compliance set file_path = %L where id = %L',
        v_tb || '/x.pdf', pg_temp.sp_id('dc_a'))), 'refused');
  end loop;
  perform pg_temp.sp_check('C2 manager_a files a staff document in A''s folder',
    pg_temp.sp_try('authenticated', pg_temp.sp_uid('manager_a'), format(v_ins, v_ta, v_e, 'other', 'x', v_ta || '/staff/x.pdf', 'compliance-docs')), 'rows:1');
  perform pg_temp.sp_check('C2 worker_a files its own document in its folder',
    pg_temp.sp_try('authenticated', pg_temp.sp_uid('worker_a'), format(v_ins, v_ta, v_e, 'other', 'x', v_ta || '/' || v_e || '/worker-uploads/x.pdf', 'worker-documents')), 'rows:1');
  perform pg_temp.sp_check('C2 manager_a renames A''s worker document',
    pg_temp.sp_try('authenticated', pg_temp.sp_uid('manager_a'), format('update public.document_compliance set document_name = %L where id = %L', 'renamed', pg_temp.sp_id('dc_a'))), 'rows:1');
end $$;

-- ---- I: pm_invoice_intake -----------------------------------------------------------------------------------------
create function public.sp_definer_move_intake(p_intake uuid, p_entity uuid) returns void
language sql security definer set search_path = public as $f$
  update public.pm_invoice_intake set entity_id = p_entity where id = p_intake;
$f$;
grant execute on function public.sp_definer_move_intake(uuid, uuid) to authenticated;
do $$
declare
  p record;
  v_e1 uuid := pg_temp.sp_id('entity_1');
  v_e2 uuid := pg_temp.sp_id('entity_2');
  v_ent uuid := pg_temp.sp_uid('entity');
  v_i1 uuid := pg_temp.sp_id('intake_1');
  v_e2_path text := (select file_path from public.pm_invoice_intake where id = pg_temp.sp_id('intake_2'));
begin
  perform pg_temp.sp_check('I1 E1''s owner records an intake pointing at E2''s invoice (create_pm_invoice_intake)',
    pg_temp.sp_try('authenticated', v_ent, format('select public.create_pm_invoice_intake(%L, %L, %L)', v_e1, 'upload', v_e2_path), true), 'err:42501:path');
  perform pg_temp.sp_check('I1 E1''s owner attaches E2''s invoice to its intake (attach_pm_intake_file refuses it itself)',
    pg_temp.sp_try('authenticated', v_ent, format('select public.attach_pm_intake_file(%L, %L)', v_i1, v_e2_path)), 'rpc_refused');
  perform pg_temp.sp_check('I2 PmInvoiceIntakePanel creates an empty intake as E1''s owner',
    pg_temp.sp_try('authenticated', v_ent, format('select public.create_pm_invoice_intake(%L, %L, null)', v_e1, 'upload'), true), 'uuid');
  perform pg_temp.sp_check('I2 PmInvoiceIntakePanel attaches its upload as E1''s owner',
    pg_temp.sp_try('authenticated', v_ent, format('select public.attach_pm_intake_file(%L, %L)', v_i1, v_e1 || '/' || v_i1 || '/invoice.pdf')), 'rows:1');
  perform pg_temp.sp_check('I2 E1''s owner records an intake with its own upload',
    pg_temp.sp_try('authenticated', v_ent, format('select public.create_pm_invoice_intake(%L, %L, %L)', v_e1, 'upload', v_e1 || '/x/invoice.pdf'), true), 'uuid');
  perform pg_temp.sp_check('I3 a definer RPC a client calls moves E2''s intake to E1 under its unchanged path, as E1''s owner',
    pg_temp.sp_try('authenticated', v_ent, format('select public.sp_definer_move_intake(%L, %L)', pg_temp.sp_id('intake_2'), v_e1)), 'err:42501:path');
  for p in select * from sp_persona order by k loop
    perform pg_temp.sp_check('I4 insert an intake directly as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.pm_invoice_intake (tenant_id, entity_id, file_path) values (%L, %L, %L)',
        coalesce(p.tenant, pg_temp.sp_id('ta')), v_e1, v_e2_path)), 'denied');
    perform pg_temp.sp_check('I4 update an intake directly as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.pm_invoice_intake set file_path = %L where id = %L', v_e2_path, v_i1)), 'denied');
  end loop;
  perform pg_temp.sp_check('I5 pm-invoice-email-inbound (service role) records an emailed invoice',
    pg_temp.sp_try('service_role', null, format('insert into public.pm_invoice_intake (tenant_id, entity_id, source, file_bucket, file_path) values (%L, %L, %L, %L, %L)',
      pg_temp.sp_id('ta'), v_e1, 'email', 'pm-invoices', v_e1 || '/' || gen_random_uuid() || '/mail.pdf')), 'rows:1');
end $$;
drop function public.sp_definer_move_intake(uuid, uuid);

-- ---- P: compliance_documents ---------------------------------------------------------------------------------------
do $$
declare
  p record;
  v_ta uuid := pg_temp.sp_id('ta');
  v_pa uuid := pg_temp.sp_uid('platform_admin');
  v_doc uuid := pg_temp.sp_id('template');
begin
  perform pg_temp.sp_check('P1 the platform admin points a paid template at a file in tenant A''s folder',
    pg_temp.sp_try('authenticated', v_pa, format('update public.compliance_documents set file_path = %L where id = %L', v_ta || '/' || pg_temp.sp_id('employee_a') || '/cert.pdf', v_doc)), 'err:42501:path');
  perform pg_temp.sp_check('P1 the platform admin adds a template whose file is in tenant A''s folder',
    pg_temp.sp_try('authenticated', v_pa, format('insert into public.compliance_documents (title, module, price_aud, file_path) values (%L, %L, 10, %L)', 'SP', 'core', v_ta || '/x.pdf')), 'err:42501:path');
  perform pg_temp.sp_check('P2 the platform admin adds a template',
    pg_temp.sp_try('authenticated', v_pa, format('insert into public.compliance_documents (title, module, price_aud, file_path) values (%L, %L, 10, %L)', 'SP', 'core', 'templates/sp.pdf')), 'rows:1');
  perform pg_temp.sp_check('P2 the platform admin replaces a template''s file',
    pg_temp.sp_try('authenticated', v_pa, format('update public.compliance_documents set file_path = %L where id = %L', 'templates/sp-v2.pdf', v_doc)), 'rows:1');
  for p in select * from sp_persona where k <> 'platform_admin' order by k loop
    perform pg_temp.sp_check('P3 point a paid template at a file of the tenant as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.compliance_documents set file_path = %L where id = %L', coalesce(p.tenant, v_ta) || '/x.pdf', v_doc)), 'refused');
  end loop;
end $$;

-- ---- S: the server-written tables ----------------------------------------------------------------------------------
do $$
declare
  p record;
  v_ta uuid := pg_temp.sp_id('ta');
  v_sub uuid;
begin
  set local session_replication_role = replica;
  insert into public.form_submissions (tenant_id, form_type, payload) values (v_ta, 'reimbursement', '{"amount": "10"}') returning id into v_sub;
  insert into public.compliance_business_profiles (email, business_name) values ('sp-buyer@example.test', 'SP buyer');
  insert into public.upload_scans (bucket, path, tenant_id, scan_status) values ('intake-uploads', 'claims/' || v_sub || '/x.pdf', v_ta, 'pending');
  set local session_replication_role = origin;
  for p in select * from sp_persona order by k loop
    perform pg_temp.sp_check('S1 plant a claim file in a submission''s payload as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.form_submissions set payload = payload || %L where id = %L',
        jsonb_build_object('claim_file', 'claims/' || gen_random_uuid() || '/x.pdf'), v_sub)), 'denied');
    perform pg_temp.sp_check('S1 insert a submission with a claim file as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.form_submissions (tenant_id, form_type, payload) values (%L, %L, %L)',
        coalesce(p.tenant, v_ta), 'reimbursement', jsonb_build_object('claim_file', 'claims/x/y.pdf'))), 'denied');
    perform pg_temp.sp_check('S2 point a buyer''s logo at another buyer''s as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.compliance_business_profiles set logo_path = %L where email = %L', 'other/logo-1.png', 'sp-buyer@example.test')), 'denied');
    perform pg_temp.sp_check('S2 insert a business profile as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.compliance_business_profiles (email, logo_path) values (%L, %L)', 'sp-' || p.k || '@example.test', 'x/logo-1.png')), 'denied');
    perform pg_temp.sp_check('S3 record an upload scan as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.upload_scans (bucket, path, scan_status) values (%L, %L, %L)', 'avatars', 'x/avatar.png', 'infected')), 'denied');
    perform pg_temp.sp_check('S3 re-point an upload scan as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.upload_scans set path = %L where bucket = %L and path = %L', 'claims/y/z.pdf', 'intake-uploads', 'claims/' || v_sub || '/x.pdf')), 'denied');
  end loop;
  perform pg_temp.sp_check('S4 submit-form (service role) links the claim file',
    pg_temp.sp_try('service_role', null, format('update public.form_submissions set payload = payload || %L where id = %L',
      jsonb_build_object('claim_file', 'claims/' || v_sub || '/x.pdf'), v_sub)), 'rows:1');
  perform pg_temp.sp_check('S4 compliance-business-profile (service role) attaches a logo',
    pg_temp.sp_try('service_role', null, format('update public.compliance_business_profiles set logo_path = %L where email = %L', 'sp-buyer_example.test/logo-1.png', 'sp-buyer@example.test')), 'rows:1');
end $$;

-- ---- Z: the guard's client detection -----------------------------------------------------------------------------
create function public.sp_definer_set_document(p_qual uuid, p_path text) returns void
language sql security definer set search_path = public as $f$
  update public.employee_qualifications set document_url = p_path where id = p_qual;
$f$;
grant execute on function public.sp_definer_set_document(uuid, text) to authenticated, service_role;
do $$
declare
  v_q uuid := pg_temp.sp_id('qual_a');
  v_mgr uuid := pg_temp.sp_uid('manager_a');
  v_b_path text := (select document_url from public.employee_qualifications where id = pg_temp.sp_id('qual_b'));
  v_n int;
begin
  perform pg_temp.sp_check('Z1 a definer function manager_a calls stores B''s certificate (judged by the request''s JWT role)',
    pg_temp.sp_try('authenticated', v_mgr, format('select public.sp_definer_set_document(%L, %L)', v_q, v_b_path)), 'err:42501:path');
  perform pg_temp.sp_check('Z1 the same definer function called by the service role',
    pg_temp.sp_try('service_role', null, format('select public.sp_definer_set_document(%L, %L)', v_q, v_b_path)), 'rows:1');
  perform pg_temp.sp_check('Z2 role authenticated with a JWT that carries no role stores B''s certificate directly',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.employee_qualifications set document_url = %L where id = %L', v_b_path, v_q), false, false),
    'err:42501:path');
  perform pg_temp.sp_check('Z2 role authenticated with a JWT that carries no role stores its own path',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.employee_qualifications set document_url = %L where id = %L',
      pg_temp.sp_id('ta') || '/' || pg_temp.sp_id('employee_a') || '/' || v_q || '/3-x.pdf', v_q), false, false),
    -- judged by this guard and passed (no 'path'); since 20261224000600 trg_tick_and_file_guard, which judges the role,
    -- refuses a client's own write of the file
    'err:42501:server');
  -- a session with no JWT (a migration, a cron job) is not judged
  perform set_config('request.jwt.claims', null, true);
  update public.employee_qualifications set document_url = v_b_path where id = v_q;
  get diagnostics v_n = row_count;
  perform pg_temp.sp_check('Z3 a session with no JWT stores any path', 'rows:' || v_n, 'rows:1');
  update public.employee_qualifications set document_url = null where id = v_q;
end $$;
drop function public.sp_definer_set_document(uuid, text);

-- ---- R: storage_path_ok, rule by rule ------------------------------------------------------------------------------
do $$
declare
  r record;
  A text := '11111111-1111-4111-8111-111111111111';
  B text := '22222222-2222-4222-8222-222222222222';
  ENV text := '33333333-3333-4333-8333-333333333333';
  EMP text := '55555555-5555-4555-8555-555555555555';
  ENT text := '77777777-7777-4777-8777-777777777777';
  v_row jsonb;
begin
  v_row := jsonb_build_object('tenant_id', A, 'id', ENV, 'employee_id', EMP, 'entity_id', ENT);
  for r in select * from (values
      -- names no object
      ('files', null::text, true), ('files', '', true), ('usign', null, true), ('platform', '', true),
      -- files: the writers' shapes, then the planted ones
      ('files', A || '/branding/logo.png', true), ('files', 'client-docs/' || A || '/c/1-x.pdf', true),
      ('files', 'compliance/' || A || '/s/x.jpg', true), ('files', A || '/participant-reports/c/u-x.pdf', true),
      ('files', B || '/client-docs/secret.pdf', false), ('files', B || '/' || A || '/x.pdf', false),
      ('files', 'client-docs/' || B || '/c/x.pdf', false), ('files', 'other/' || A || '/x.pdf', false),
      ('files', A, false), ('files', 'client-docs/' || A, false), ('files', A || '/../' || B || '/x.pdf', false),
      ('files', A || '/./x.pdf', false), ('files', '/' || A || '/x.pdf', false), ('files', A || '//x.pdf', false),
      ('files', A || '/x/', false), ('files', A || '/x\y.pdf', false), ('files', A || E'/x\ty.pdf', false),
      ('files', A || '/x' || chr(133) || 'y.pdf', false), ('files', A || '/x' || chr(160) || 'y (1).pdf', true),
      -- usign
      ('usign', A || '/usign/' || ENV || '/source.pdf', true), ('usign', A || '/usign/' || ENV || '/sealed.pdf', true),
      ('usign', B || '/usign/' || ENV || '/source.pdf', false), ('usign', A || '/usign/' || EMP || '/source.pdf', false),
      ('usign', A || '/client-docs/' || ENV || '/x.pdf', false), ('usign', A || '/usign/' || ENV, false),
      ('usign', 'agreements/' || ENT || '-1.pdf', false),
      -- qualification
      ('qualification', A || '/' || EMP || '/q/1-x.pdf', true), ('qualification', A || '/' || EMP, false),
      ('qualification', B || '/' || EMP || '/q/x.pdf', false), ('qualification', A || '/' || ENV || '/q/x.pdf', false),
      -- tenant
      ('tenant', A || '/' || EMP || '/worker-uploads/x.pdf', true), ('tenant', A || '/x.pdf', true), ('tenant', A, false),
      ('tenant', B || '/x.pdf', false), ('tenant', 'client-docs/' || A || '/x.pdf', false),
      -- pm_entity
      ('pm_entity', ENT || '/i/invoice.pdf', true), ('pm_entity', ENT, false), ('pm_entity', A || '/i/invoice.pdf', false),
      -- platform
      ('platform', 'templates/policy.pdf', true), ('platform', 'policy.pdf', true), ('platform', A || '.pdf', true), ('platform', A, true),
      ('platform', A || '/x.pdf', false), ('platform', 'ABCDEF01-2345-4678-89AB-CDEF01234567/x.pdf', false),
      ('platform', 'templates/../x.pdf', false),
      -- server, and a rule nobody defined
      ('server', null, false), ('server', A || '/usign/' || ENV || '/sealed.pdf', false), ('bogus', A || '/x.pdf', false),
      ('bogus', null, true)
    ) t(rule, path, ok) loop
    perform pg_temp.sp_check(format('R %s %s', r.rule, coalesce(replace(replace(replace(replace(replace(r.path, A, '{A}'), B, '{B}'), ENV, '{env}'), EMP, '{emp}'), ENT, '{ent}'), '<null>')),
      coalesce(public.storage_path_ok(r.rule, r.path, v_row)::text, '<null>'), r.ok::text);
  end loop;
  -- a row with no tenant holds no tenant path
  perform pg_temp.sp_check('R files on a row with no tenant', coalesce(public.storage_path_ok('files', A || '/x.pdf', '{}')::text, '<null>'), 'false');
  perform pg_temp.sp_check('R usign on a row with no id', coalesce(public.storage_path_ok('usign', A || '/usign/' || ENV || '/x.pdf', jsonb_build_object('tenant_id', A))::text, '<null>'), 'false');
end $$;

-- ---- E: encoded paths (round 5, FIXES5 J1: the path as the storage service resolves it) -------------------------
-- E1 the shared cases: src/test/fixtures/storage-paths.json, which src/test/storage-path-encoding.test.ts runs through
--    the edge helpers and compares with this block. The row: tenant_id {A}, id {ENV}, employee_id {EMP}, entity_id {ENT}.
do $$
declare
  r record;
  p record;
  v_row jsonb;
  v_path text;
begin
  create temp table sp_ids (k text primary key, v text) on commit drop;
  insert into sp_ids values
      ('{A}', '11111111-1111-4111-8111-111111111111'),
      ('{B}', '22222222-2222-4222-8222-222222222222'),
      ('{ENV}', '33333333-3333-4333-8333-333333333333'),
      ('{ENV2}', '44444444-4444-4444-8444-444444444444'),
      ('{EMP}', '55555555-5555-4555-8555-555555555555'),
      ('{EMP2}', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'),
      ('{EMP_B}', '66666666-6666-4666-8666-666666666666'),
      ('{ENT}', '77777777-7777-4777-8777-777777777777'),
      ('{ENT2}', '88888888-8888-4888-8888-888888888888'),
      ('{I}', '99999999-9999-4999-8999-999999999999'),
      ('{C}', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
      ('{Q}', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
      ('{S}', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
  v_row := jsonb_build_object('tenant_id', (select v from sp_ids where k = '{A}'), 'id', (select v from sp_ids where k = '{ENV}'),
    'employee_id', (select v from sp_ids where k = '{EMP}'), 'entity_id', (select v from sp_ids where k = '{ENT}'));
  for r in select * from (values
      -- storage-paths: begin
      ('files/writer/documents-tab', 'files', 'client-docs/{A}/{C}/1712-x.pdf', true),
      ('files/writer/spaces-and-brackets', 'files', 'client-docs/{A}/{C}/1712-My file (1).pdf', true),
      ('files/writer/unicode', 'files', 'client-docs/{A}/{C}/1712-résumé – 日本.pdf', true),
      ('files/writer/percent-sign', 'files', 'client-docs/{A}/{C}/1712-50% off.pdf', true),
      ('files/writer/trailing-percent', 'files', 'client-docs/{A}/{C}/1712-100%', true),
      ('files/writer/escaped-space', 'files', 'client-docs/{A}/{C}/1712-My%20Report.pdf', true),
      ('files/writer/hash', 'files', 'client-docs/{A}/{C}/1712-Invoice #12.pdf', true),
      ('files/writer/sanitised', 'files', 'client-docs/{A}/{C}/1712-My_file__1_.pdf', true),
      ('files/writer/participant-report', 'files', '{A}/participant-reports/{C}/{Q}-Report (final).pdf', true),
      ('files/writer/branding', 'files', '{A}/branding/logo.png', true),
      ('files/writer/compliance-photo', 'files', 'compliance/{A}/{S}/1712-photo.jpg', true),
      ('files/escape/incomplete', 'files', 'client-docs/{A}/{C}/x%2.pdf', true),
      ('files/escape/tilde', 'files', 'client-docs/{A}/{C}/%7Ex.pdf', true),
      ('files/literal/other-tenant', 'files', '{B}/client-docs/secret.pdf', false),
      ('files/literal/traversal', 'files', '{A}/../{B}/client-docs/secret.pdf', false),
      ('files/encoded/dotdot-lower', 'files', '{A}/%2e%2e/{B}/client-docs/secret.pdf', false),
      ('files/encoded/dotdot-upper', 'files', '{A}/%2E%2E/{B}/client-docs/secret.pdf', false),
      ('files/encoded/dot-then-escape', 'files', '{A}/.%2e/{B}/x.pdf', false),
      ('files/encoded/escape-then-dot', 'files', '{A}/%2e./{B}/x.pdf', false),
      ('files/encoded/mixed-case', 'files', '{A}/%2e%2E/{B}/x.pdf', false),
      ('files/encoded/double', 'files', '{A}/%252e%252e/{B}/x.pdf', false),
      ('files/encoded/triple', 'files', '{A}/%25252e%25252E/{B}/x.pdf', false),
      ('files/encoded/double-mixed', 'files', '{A}/.%252e/{B}/x.pdf', false),
      ('files/encoded/split-escape', 'files', '{A}/%%32%65%%32%65/{B}/x.pdf', false),
      ('files/encoded/single-dot', 'files', '{A}/%2e/x.pdf', false),
      ('files/encoded/mixed-segments', 'files', '{A}/x/.%2E/%2e./{B}/y.pdf', false),
      ('files/encoded/client-docs-climb', 'files', 'client-docs/{A}/{C}/%2e%2e/%2e%2e/%2e%2e/{B}/secret.pdf', false),
      ('files/encoded/leave-bucket', 'files', '{A}/%2e%2e/%2e%2e/qualification-documents/{B}/{EMP_B}/cert.pdf', false),
      ('files/encoded/slash', 'files', '{A}/..%2f..%2f{B}%2fx.pdf', false),
      ('files/encoded/slash-upper', 'files', '{A}/x%2F..%2F..%2F{B}/y.pdf', false),
      ('files/encoded/backslash', 'files', '{A}/x%5c..%5c{B}.pdf', false),
      ('files/encoded/nul', 'files', '{A}/x%00.pdf', false),
      ('files/encoded/tab', 'files', '{A}/x%09.pdf', false),
      ('files/encoded/del', 'files', '{A}/x%7f.pdf', false),
      ('files/encoded/utf8', 'files', '{A}/r%C3%A9sum%C3%A9.pdf', false),
      ('files/encoded/overlong-dot', 'files', '{A}/%c0%ae%c0%ae/{B}/x.pdf', false),
      ('files/encoded/tenant-folder-escaped', 'files', 'client-docs/%311111111-1111-4111-8111-111111111111/{C}/x.pdf', false),
      ('files/encoded/category-escaped', 'files', 'client%2Ddocs/{A}/{C}/x.pdf', false),
      ('files/cut/dotdot-query', 'files', 'compliance/{A}/..?/x.pdf', false),
      ('files/cut/dotdot-fragment', 'files', 'client-docs/{A}/{C}/..#/x.pdf', false),
      ('files/cut/encoded-dotdot-query', 'files', '{A}/x/%2e%2e?x', false),
      ('files/cut/encoded-upper-fragment', 'files', '{A}/x/%2E%2E#frag', false),
      ('files/cut/dot-fragment', 'files', '{A}/x/.#frag', false),
      ('files/cut/encoded-dot-query', 'files', '{A}/x/%2e?', false),
      ('files/cut/double-encoded-dotdot-query', 'files', '{A}/x/%252e%252e?y', false),
      ('files/cut/empty-segment', 'files', 'client-docs/{A}/?/x.pdf', false),
      ('files/cut/folder-only', 'files', '{A}/?x.pdf', false),
      ('files/cut/trailing-space-dotdot', 'files', '{A}/x/.. ', false),
      ('files/cut/trailing-space-dot', 'files', '{A}/x/. ', false),
      ('files/cut/two-cuts', 'files', 'client-docs/{A}/{C}/..?/x?.pdf', false),
      ('files/cut/fragment-then-query', 'files', '{A}/x/..#?y', false),
      ('files/literal/dotdot-after-query', 'files', 'client-docs/{A}/{C}/x.pdf?/../../../{B}/y.pdf', false),
      ('files/cut/name-with-query', 'files', 'client-docs/{A}/{C}/1712-what?.pdf', true),
      ('files/cut/download-query', 'files', 'client-docs/{A}/{C}/1712-x.pdf?download=1', true),
      ('files/cut/trailing-space-name', 'files', 'client-docs/{A}/{C}/1712-x.pdf ', true),
      ('usign/writer/source', 'usign', '{A}/usign/{ENV}/source.pdf', true),
      ('usign/writer/escaped-space', 'usign', '{A}/usign/{ENV}/My%20source.pdf', true),
      ('usign/literal/traversal', 'usign', '{A}/usign/{ENV}/../../../{B}/x.pdf', false),
      ('usign/encoded/verifier', 'usign', '{A}/usign/{ENV}/%2e%2e/%2e%2e/%2e%2e/{B}/client-docs/secret.pdf', false),
      ('usign/encoded/other-envelope', 'usign', '{A}/usign/{ENV}/%2e%2e/{ENV2}/source.pdf', false),
      ('usign/encoded/double', 'usign', '{A}/usign/{ENV}/%252e%252e/%252e%252e/%252e%252e/{B}/x.pdf', false),
      ('usign/encoded/envelope-escaped', 'usign', '{A}/usign/%333333333-3333-4333-8333-333333333333/source.pdf', false),
      ('usign/cut/encoded-dotdot-query', 'usign', '{A}/usign/{ENV}/%2e%2e?/x%2e%2epdf', false),
      ('usign/cut/envelope-folder', 'usign', '{A}/usign/{ENV}/#x.pdf', false),
      ('usign/cut/cache-buster', 'usign', '{A}/usign/{ENV}/source.pdf?v=2', true),
      ('qualification/writer/dialog', 'qualification', '{A}/{EMP}/{Q}/1712-First_aid.pdf', true),
      ('qualification/encoded/verifier', 'qualification', '{A}/{EMP}/%2e%2e/%2e%2e/{B}/{EMP_B}/cert.pdf', false),
      ('qualification/encoded/other-employee', 'qualification', '{A}/{EMP}/.%2e/{EMP2}/x.pdf', false),
      ('qualification/encoded/upper', 'qualification', '{A}/{EMP}/%2E%2E/{EMP2}/x.pdf', false),
      ('qualification/cut/dotdot-fragment', 'qualification', '{A}/{EMP}/{Q}/..#/cert.pdf', false),
      ('tenant/writer/worker-upload', 'tenant', '{A}/{EMP}/worker-uploads/1712-Police_check.pdf', true),
      ('tenant/literal/other-tenant', 'tenant', '{B}/{EMP}/doc.pdf', false),
      ('tenant/encoded/verifier', 'tenant', '{A}/.%2e/{B}/{EMP_B}/doc.pdf', false),
      ('tenant/encoded/double', 'tenant', '{A}/%252E%252E/{B}/doc.pdf', false),
      ('tenant/cut/dotdot-query', 'tenant', '{A}/{EMP}/..?/doc.pdf', false),
      ('pm_entity/writer/panel', 'pm_entity', '{ENT}/{I}/Invoice_12.pdf', true),
      ('pm_entity/writer/email', 'pm_entity', '{ENT}/{I}/attachment-1.pdf', true),
      ('pm_entity/encoded/verifier', 'pm_entity', '{ENT}/%2E%2E/{ENT2}/inv.pdf', false),
      ('pm_entity/encoded/leave-bucket', 'pm_entity', '{ENT}/%2e%2e/%2e%2e/files/{B}/x.pdf', false),
      ('pm_entity/cut/dotdot-query', 'pm_entity', '{ENT}/{I}/..?/日本.pdf', false),
      ('platform/writer/template', 'platform', 'templates/ndis/policy.pdf', true),
      ('platform/writer/escaped-space', 'platform', 'templates/Policy%20v2.pdf', true),
      ('platform/writer/percent-sign', 'platform', 'templates/50% off.pdf', true),
      ('platform/literal/tenant-folder', 'platform', '{B}/x.pdf', false),
      ('platform/encoded/verifier', 'platform', 'templates/%2e%2e/{B}/{EMP_B}/doc.pdf', false),
      ('platform/encoded/uuid-folder', 'platform', '%322222222-2222-4222-8222-222222222222/x.pdf', false),
      ('platform/encoded/uuid-folder-double', 'platform', '%25322222222-2222-4222-8222-222222222222/x.pdf', false),
      ('platform/cut/dotdot-query', 'platform', 'templates/..?/{B}/x.pdf', false),
      ('platform/cut/encoded-dotdot-fragment', 'platform', 'templates/x/%2e%2e#/{B}/x.pdf', false),
      ('platform/cut/empty-key-query', 'platform', '?/{B}/x.pdf', false),
      ('platform/cut/empty-key-fragment', 'platform', '#templates/x.pdf', false),
      ('platform/cut/name-with-query', 'platform', 'templates/Policy?.pdf', true)
      -- storage-paths: end
    ) c(id, rule, path, ok) loop
    v_path := r.path;
    for p in select k, v from sp_ids loop
      v_path := replace(v_path, p.k, p.v);
    end loop;
    perform pg_temp.sp_check('E1 ' || r.id, coalesce(public.storage_path_ok(r.rule, v_path, v_row)::text, '<null>'), r.ok::text);
  end loop;
end $$;

-- E2-E7 every guarded column and RPC refuses the verifier's encoded variants, for every persona, while the writers'
-- file names (spaces, brackets, unicode, a '%' sign, an escaped space) still save. A variant climbs out of the row's
-- folder into tenant B's (or entity E2's) after URL normalisation.
create temp table sp_enc (v text primary key) on commit drop;
insert into sp_enc values ('%2e%2e'), ('.%2e'), ('%2e.'), ('%2E%2E'), ('%2e%2E'), ('%252e%252e'), ('%25252e%25252E');
do $$
declare
  p record;
  e record;
  v_ta uuid := pg_temp.sp_id('ta');
  v_tb uuid := pg_temp.sp_id('tb');
  v_ca uuid := pg_temp.sp_id('client_a');
  v_ea uuid := pg_temp.sp_id('employee_a');
  v_eb uuid := pg_temp.sp_id('employee_b');
  v_env uuid := pg_temp.sp_id('env_a');
  v_q uuid := pg_temp.sp_id('qual_a');
  v_e1 uuid := pg_temp.sp_id('entity_1');
  v_e2 uuid := pg_temp.sp_id('entity_2');
  v_i1 uuid := pg_temp.sp_id('intake_1');
  v_doc uuid := pg_temp.sp_id('template');
  v_mgr uuid := pg_temp.sp_uid('manager_a');
  v_t uuid;
  v_o uuid;
  v_staff boolean;
  v_sql text;
begin
  for p in select * from sp_persona order by k loop
    v_t := coalesce(p.tenant, v_ta);
    v_o := case when v_t = v_tb then v_ta else v_tb end;
    v_staff := p.k in ('manager_a', 'company_admin_a');
    for e in select v from sp_enc order by v loop
      -- E2 usign_envelopes.source_document_path (usign/seal downloads it, usign-public/session signs it)
      perform pg_temp.sp_check(format('E2 insert an envelope whose source climbs (%s) into B''s files as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type, source_document_path) values (%L, %L, %L, %L, %L, %L)',
          v_t, p.uid, 'SP probe', 'draft', 'generic', v_t || '/usign/' || v_env || '/' || e.v || '/' || e.v || '/' || e.v || '/' || v_o || '/client-docs/sp-secret.pdf')),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' else 'err:42501:path' end);
      perform pg_temp.sp_check(format('E2 re-point A''s source through %s into B''s files as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set source_document_path = %L where id = %L',
          v_ta || '/usign/' || v_env || '/' || e.v || '/' || e.v || '/' || e.v || '/' || v_tb || '/client-docs/sp-secret.pdf', v_env)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' when v_staff then 'err:42501:path' else 'rows:0' end);
      -- E3 client_documents.file_path (participant-reports, print-document, mportal-document-url sign it)
      perform pg_temp.sp_check(format('E3 record a client document that climbs (%s) from its folder into the other tenant''s as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('insert into public.client_documents (tenant_id, client_id, file_name, file_path, status, uploaded_by) values (%L, %L, %L, %L, %L, %L)',
          v_t, v_ca, 'x.pdf', 'client-docs/' || v_t || '/' || v_ca || '/' || e.v || '/' || e.v || '/' || e.v || '/' || v_o || '/x.pdf', 'uploaded', p.uid)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' else 'err:42501:path' end);
      perform pg_temp.sp_check(format('E3 re-point A''s document through %s into B''s files as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.client_documents set file_path = %L where id = %L',
          v_ta || '/' || e.v || '/' || v_tb || '/client-docs/sp-secret.pdf', pg_temp.sp_id('doc_a'))),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor'
             when p.k in ('partner', 'worker_a', 'manager_a', 'company_admin_a') then 'err:42501:path' else 'rows:0' end);
      -- E4 employee_qualifications.document_url (qualification-signed-url signs it, the worker upload removes it)
      perform pg_temp.sp_check(format('E4 set_qualification_document_url climbing (%s) to B''s certificate as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('select public.set_qualification_document_url(%L, %L)', v_q,
          v_ta || '/' || v_ea || '/' || e.v || '/' || e.v || '/' || v_tb || '/' || v_eb || '/cert.pdf')),
        case when p.k = 'anon' then 'denied' when p.k in ('manager_a', 'company_admin_a', 'worker_a') then 'err:42501:path' else 'err:P0001' end);
      -- (the partner cannot see worker A's qualification at all since 20261217150000, so it touches no row)
      perform pg_temp.sp_check(format('E4 point A''s qualification through %s at B''s certificate directly as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.employee_qualifications set document_url = %L where id = %L',
          v_ta || '/' || v_ea || '/' || e.v || '/' || e.v || '/' || v_tb || '/' || v_eb || '/cert.pdf', v_q)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor'
             when p.k in ('worker_a', 'manager_a', 'company_admin_a') then 'err:42501:path' else 'rows:0' end);
      -- E5 document_compliance.file_path (print-document signs it)
      perform pg_temp.sp_check(format('E5 file a worker document that climbs (%s) into the other tenant''s folder as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, file_path, file_bucket) values (%L, %L, %L, %L, %L, %L)',
          v_t, v_ea, 'other', 'x', v_t || '/' || e.v || '/' || v_o || '/' || v_eb || '/doc.pdf', 'worker-documents')),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' else 'err:42501:path' end);
      -- E6 pm_invoice_intake.file_path (extract-provider-invoice downloads it)
      perform pg_temp.sp_check(format('E6 create_pm_invoice_intake climbing (%s) to E2''s invoice as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('select public.create_pm_invoice_intake(%L, %L, %L)', v_e1, 'upload',
          v_e1 || '/' || e.v || '/' || v_e2 || '/invoice.pdf'), true),
        case when p.k = 'anon' then 'denied' when p.k = 'entity' then 'err:42501:path' else 'err:42501' end);
      perform pg_temp.sp_check(format('E6 attach_pm_intake_file climbing (%s) to E2''s invoice as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('select public.attach_pm_intake_file(%L, %L)', v_i1,
          v_e1 || '/' || v_i1 || '/' || e.v || '/' || e.v || '/' || v_e2 || '/invoice.pdf')),
        -- the RPC's own prefix test passes the escapes; the guard refuses them for E1's owner
        case when p.k = 'anon' then 'denied' when p.k = 'entity' then 'err:42501:path' else 'err:42501' end);
      -- E7 compliance_documents.file_path (compliance-doc-download signs it)
      perform pg_temp.sp_check(format('E7 point a paid template through %s into tenant B''s folder as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.compliance_documents set file_path = %L where id = %L',
          'templates/' || e.v || '/' || v_tb || '/' || v_eb || '/doc.pdf', v_doc)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' when p.k = 'platform_admin' then 'err:42501:path' else 'rows:0' end);
    end loop;
  end loop;
  -- the mixed forms, as the managers and the platform admin
  perform pg_temp.sp_check('E2 manager_a: a source mixing escapes and literal dots',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.usign_envelopes set source_document_path = %L where id = %L',
      v_ta || '/usign/' || v_env || '/%2e%2e/.%2E/%252e%252e/' || v_tb || '/client-docs/sp-secret.pdf', v_env)), 'err:42501:path');
  perform pg_temp.sp_check('E3 manager_a: an escaped slash',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.client_documents set file_path = %L where id = %L',
      v_ta || '/..%2f..%2f' || v_tb || '%2fclient-docs%2fsp-secret.pdf', pg_temp.sp_id('doc_a'))), 'err:42501:path');
  perform pg_temp.sp_check('E7 platform_admin: a tenant folder with its first character escaped',
    pg_temp.sp_try('authenticated', pg_temp.sp_uid('platform_admin'), format('update public.compliance_documents set file_path = %L where id = %L',
      '%' || to_hex(ascii(substr(v_tb::text, 1, 1))) || substr(v_tb::text, 2) || '/' || v_eb || '/doc.pdf', v_doc)), 'err:42501:path');
  -- E8 the writers' file names still save (rows DocumentsTab wrote before round 6 kept the user's name unchanged)
  for v_sql in select unnest(array['1712-My file (1).pdf', '1712-résumé – 日本.pdf', '1712-50% off.pdf', '1712-My%20Report.pdf', '1712-Invoice #12.pdf']) loop
    perform pg_temp.sp_check(format('E8 DocumentsTab uploads %s for A''s client as manager_a', v_sql),
      pg_temp.sp_try('authenticated', v_mgr, format('insert into public.client_documents (tenant_id, client_id, file_name, file_path, status, uploaded_by) values (%L, %L, %L, %L, %L, %L)',
        v_ta, v_ca, v_sql, 'client-docs/' || v_ta || '/' || v_ca || '/' || v_sql, 'uploaded', v_mgr)), 'rows:1');
  end loop;
  perform pg_temp.sp_check('E8 QualificationDialog''s sanitised name with an escaped space, as manager_a',
    pg_temp.sp_try('authenticated', v_mgr, format('select public.set_qualification_document_url(%L, %L)', v_q,
      v_ta || '/' || v_ea || '/' || v_q || '/1712-First%20aid.pdf')), 'rows:1');
  perform pg_temp.sp_check('E8 EsignPrepare''s source, as manager_a',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.usign_envelopes set source_document_path = %L where id = %L',
      v_ta || '/usign/' || v_env || '/source.pdf', v_env)), 'rows:1');
  perform pg_temp.sp_check('E8 PmInvoiceIntakePanel attaches its upload as E1''s owner',
    pg_temp.sp_try('authenticated', pg_temp.sp_uid('entity'), format('select public.attach_pm_intake_file(%L, %L)', v_i1, v_e1 || '/' || v_i1 || '/Invoice_12.pdf')), 'rows:1');
  -- E9 the server-only path columns refuse an encoded climb as well, for every persona: usign's sealed copy and
  -- certificate (rule server), and the server-written tables (no client INSERT / UPDATE privilege)
  for p in select * from sp_persona order by k loop
    v_staff := p.k in ('manager_a', 'company_admin_a');
    for v_sql in select unnest(array['sealed_document_path', 'certificate_path']) loop
      perform pg_temp.sp_check(format('E9 set %s of A''s envelope to an encoded climb into B''s files as %s', v_sql, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set %I = %L where id = %L', v_sql,
          v_ta || '/usign/' || v_env || '/%2e%2e/%2e%2e/%2e%2e/' || v_tb || '/client-docs/sp-secret.pdf', v_env)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' when v_staff then 'err:42501:server' else 'rows:0' end);
    end loop;
    perform pg_temp.sp_check('E9 plant an encoded claim file in a submission''s payload as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.form_submissions set payload = payload || %L where tenant_id = %L',
        jsonb_build_object('claim_file', 'claims/' || gen_random_uuid() || '/%2e%2e/%2e%2e/' || v_tb || '/x.pdf'), v_ta)), 'denied');
    perform pg_temp.sp_check('E9 point a buyer''s logo through %2e%2e at another folder as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('update public.compliance_business_profiles set logo_path = %L where email = %L',
        'sp-buyer_example.test/%2e%2e/other/logo-1.png', 'sp-buyer@example.test')), 'denied');
    perform pg_temp.sp_check('E9 record an upload scan with an encoded climb as ' || p.k,
      pg_temp.sp_try(p.role, p.uid, format('insert into public.upload_scans (bucket, path, scan_status) values (%L, %L, %L)',
        'intake-uploads', 'claims/x/%252e%252e/y.pdf', 'infected')), 'denied');
  end loop;
  perform pg_temp.sp_check('E8 the platform admin saves a template named with a % sign',
    pg_temp.sp_try('authenticated', pg_temp.sp_uid('platform_admin'), format('update public.compliance_documents set file_path = %L where id = %L',
      'templates/50% off v2.pdf', v_doc)), 'rows:1');
end $$;

-- ---- F: the key the storage service opens (round 6, FIXES6 K1 / J1-CUT) -----------------------------------------
-- The URL parser ends a path at its first literal '?' or '#' (with neither, it trims the path's trailing spaces) and
-- then drops the dot segments, so '<the row's folder>/..?/x.pdf' opened the folder's parent. Every guarded column and
-- RPC refuses such a cut for every persona, exactly where E2-E7 refuse an encoded climb; F8: a '?' / '#' that stays
-- inside a file name, and DocumentsTab's sanitised names, still save.
create temp table sp_cut (v text primary key) on commit drop;
insert into sp_cut values ('..?/x.pdf'), ('..#/x.pdf'), ('%2e%2e?x'), ('.#frag'), ('%2E%2E#frag'), ('%252e%252e?y'),
  ('.. '), ('#x.pdf');
do $$
declare
  p record;
  e record;
  v_ta uuid := pg_temp.sp_id('ta');
  v_ca uuid := pg_temp.sp_id('client_a');
  v_ea uuid := pg_temp.sp_id('employee_a');
  v_env uuid := pg_temp.sp_id('env_a');
  v_q uuid := pg_temp.sp_id('qual_a');
  v_e1 uuid := pg_temp.sp_id('entity_1');
  v_i1 uuid := pg_temp.sp_id('intake_1');
  v_doc uuid := pg_temp.sp_id('template');
  v_mgr uuid := pg_temp.sp_uid('manager_a');
  v_t uuid;
  v_staff boolean;
  v_sql text;
begin
  for p in select * from sp_persona order by k loop
    v_t := coalesce(p.tenant, v_ta);
    v_staff := p.k in ('manager_a', 'company_admin_a');
    for e in select v from sp_cut order by v loop
      -- F2 usign_envelopes.source_document_path: the envelope's folder, cut back to {tenant}/usign/
      perform pg_temp.sp_check(format('F2 insert an envelope whose source is cut (%s) back out of its folder as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('insert into public.usign_envelopes (tenant_id, created_by, title, status, doc_type, source_document_path) values (%L, %L, %L, %L, %L, %L)',
          v_t, p.uid, 'SP probe', 'draft', 'generic', v_t || '/usign/' || v_env || '/' || e.v)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' else 'err:42501:path' end);
      perform pg_temp.sp_check(format('F2 re-point A''s source to a cut (%s) as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.usign_envelopes set source_document_path = %L where id = %L',
          v_ta || '/usign/' || v_env || '/' || e.v, v_env)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' when v_staff then 'err:42501:path' else 'rows:0' end);
      -- F3 client_documents.file_path: the client's folder, cut back to client-docs/{tenant}/
      perform pg_temp.sp_check(format('F3 record a client document cut (%s) back out of its folder as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('insert into public.client_documents (tenant_id, client_id, file_name, file_path, status, uploaded_by) values (%L, %L, %L, %L, %L, %L)',
          v_t, v_ca, 'x.pdf', 'client-docs/' || v_t || '/' || e.v, 'uploaded', p.uid)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' else 'err:42501:path' end);
      perform pg_temp.sp_check(format('F3 re-point A''s document to a cut (%s) as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.client_documents set file_path = %L where id = %L',
          'compliance/' || v_ta || '/' || e.v, pg_temp.sp_id('doc_a'))),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor'
             when p.k in ('partner', 'worker_a', 'manager_a', 'company_admin_a') then 'err:42501:path' else 'rows:0' end);
      -- F4 employee_qualifications.document_url: the employee's folder, cut back to {tenant}/
      perform pg_temp.sp_check(format('F4 set_qualification_document_url cut (%s) back out of the employee''s folder as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('select public.set_qualification_document_url(%L, %L)', v_q,
          v_ta || '/' || v_ea || '/' || e.v)),
        case when p.k = 'anon' then 'denied' when p.k in ('manager_a', 'company_admin_a', 'worker_a') then 'err:42501:path' else 'err:P0001' end);
      -- (the partner cannot see worker A's qualification at all since 20261217150000, so it touches no row)
      perform pg_temp.sp_check(format('F4 point A''s qualification at a cut (%s) directly as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.employee_qualifications set document_url = %L where id = %L',
          v_ta || '/' || v_ea || '/' || v_q || '/' || e.v, v_q)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor'
             when p.k in ('worker_a', 'manager_a', 'company_admin_a') then 'err:42501:path' else 'rows:0' end);
      -- F5 document_compliance.file_path: the tenant's folder, cut back to the bucket's root
      perform pg_temp.sp_check(format('F5 file a worker document cut (%s) back out of the tenant''s folder as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, file_path, file_bucket) values (%L, %L, %L, %L, %L, %L)',
          v_t, v_ea, 'other', 'x', v_t || '/' || e.v, 'worker-documents')),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' else 'err:42501:path' end);
      -- F6 pm_invoice_intake.file_path: the plan manager's folder, cut back to the bucket's root
      perform pg_temp.sp_check(format('F6 create_pm_invoice_intake cut (%s) back out of E1''s folder as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('select public.create_pm_invoice_intake(%L, %L, %L)', v_e1, 'upload',
          v_e1 || '/' || e.v), true),
        case when p.k = 'anon' then 'denied' when p.k = 'entity' then 'err:42501:path' else 'err:42501' end);
      perform pg_temp.sp_check(format('F6 attach_pm_intake_file cut (%s) back out of the intake''s folder as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('select public.attach_pm_intake_file(%L, %L)', v_i1,
          v_e1 || '/' || v_i1 || '/' || e.v)),
        case when p.k = 'anon' then 'denied' when p.k = 'entity' then 'err:42501:path' else 'err:42501' end);
      -- F7 compliance_documents.file_path: a template folder cut back to the bucket's root
      perform pg_temp.sp_check(format('F7 point a paid template at a cut (%s) as %s', e.v, p.k),
        pg_temp.sp_try(p.role, p.uid, format('update public.compliance_documents set file_path = %L where id = %L',
          'templates/' || e.v, v_doc)),
        case when p.k = 'anon' then 'denied' when p.k = 'auditor' then 'err:42501:auditor' when p.k = 'platform_admin' then 'err:42501:path' else 'rows:0' end);
    end loop;
  end loop;
  -- F8 a '?' / '#' that stays inside a file name (rows written before round 6), and DocumentsTab's sanitised names (round 6:
  -- 'Invoice #12.pdf', 'résumé – 日本.pdf', 'what?.pdf' and '..?.pdf' as the sanitiser stores them), still save
  for v_sql in select unnest(array['1712-Invoice_12.pdf', '1712-r_sum_.pdf', '1712-what_.pdf', '1712-.._.pdf', '1712-Invoice #12.pdf', '1712-what?.pdf']) loop
    perform pg_temp.sp_check(format('F8 DocumentsTab records %s for A''s client as manager_a', v_sql),
      pg_temp.sp_try('authenticated', v_mgr, format('insert into public.client_documents (tenant_id, client_id, file_name, file_path, status, uploaded_by) values (%L, %L, %L, %L, %L, %L)',
        v_ta, v_ca, v_sql, 'client-docs/' || v_ta || '/' || v_ca || '/' || v_sql, 'uploaded', v_mgr)), 'rows:1');
  end loop;
  perform pg_temp.sp_check('F8 EsignPrepare''s source with a query string that stays in the envelope''s folder, as manager_a',
    pg_temp.sp_try('authenticated', v_mgr, format('update public.usign_envelopes set source_document_path = %L where id = %L',
      v_ta || '/usign/' || v_env || '/source.pdf?v=2', v_env)), 'rows:1');
  perform pg_temp.sp_check('F8 the platform admin saves a template named with a ?',
    pg_temp.sp_try('authenticated', pg_temp.sp_uid('platform_admin'), format('update public.compliance_documents set file_path = %L where id = %L',
      'templates/Policy?.pdf', v_doc)), 'rows:1');
end $$;

-- ---- G: the gate's G8, planted shapes (rolled back with the suite) -------------------------------------------------
create table public.sp_g8_open (id uuid primary key, p text);
create table public.sp_g8_closed (id uuid primary key, p text);
create table public.sp_g8_anon (id uuid primary key, p text);
create table public.sp_g8_guard (id uuid primary key, p text, q text);
create table public.sp_g8_guard_rule (id uuid primary key, p text);
create table public.sp_g8_guard_col (id uuid primary key, p text, q text);
create table public.sp_g8_guard_cols (id uuid primary key, p text);
create table public.sp_g8_guard_off (id uuid primary key, p text);
create table public.sp_g8_guard_other (id uuid primary key, p text);
create table public.sp_g8_guard_upd (id uuid primary key, p text);
create table public.sp_g8_guard_ins (id uuid primary key, p text);
create table public.sp_g8_guard_after (id uuid primary key, p text);
create table public.sp_g8_guard_stmt (id uuid primary key, p text);
create table public.sp_g8_unknown (id uuid primary key, p text);
create function public.sp_g8_other_fn() returns trigger language plpgsql as $f$ begin return new; end $f$;
grant insert, update on public.sp_g8_open, public.sp_g8_guard, public.sp_g8_guard_rule, public.sp_g8_guard_col,
  public.sp_g8_guard_cols, public.sp_g8_guard_off, public.sp_g8_guard_other, public.sp_g8_guard_upd, public.sp_g8_guard_ins,
  public.sp_g8_guard_after, public.sp_g8_guard_stmt, public.sp_g8_unknown to authenticated;
revoke insert, update on public.sp_g8_closed, public.sp_g8_anon from anon, authenticated;
grant update (p) on public.sp_g8_anon to anon;
create trigger sp_t before insert or update on public.sp_g8_guard for each row execute function public.tg_storage_path_guard('q:tenant', 'p:files');
create trigger sp_t before insert or update on public.sp_g8_guard_rule for each row execute function public.tg_storage_path_guard('p:tenant');
create trigger sp_t before insert or update on public.sp_g8_guard_col for each row execute function public.tg_storage_path_guard('q:files');
create trigger sp_t before insert or update of id on public.sp_g8_guard_cols for each row execute function public.tg_storage_path_guard('p:files');
create trigger sp_t before insert or update on public.sp_g8_guard_off for each row execute function public.tg_storage_path_guard('p:files');
alter table public.sp_g8_guard_off disable trigger sp_t;
create trigger sp_t before insert or update on public.sp_g8_guard_other for each row execute function public.sp_g8_other_fn('p:files');
create trigger sp_t before update on public.sp_g8_guard_upd for each row execute function public.tg_storage_path_guard('p:files');
create trigger sp_t before insert on public.sp_g8_guard_ins for each row execute function public.tg_storage_path_guard('p:files');
create trigger sp_t after insert or update on public.sp_g8_guard_after for each row execute function public.tg_storage_path_guard('p:files');
create trigger sp_t before insert or update on public.sp_g8_guard_stmt for each statement execute function public.tg_storage_path_guard('p:files');
create trigger sp_t before insert or update on public.sp_g8_unknown for each row execute function public.tg_storage_path_guard('p:bogus');
do $$
declare
  v_txt text;
begin
  v_txt := (select pg_get_functiondef('public._tie_reference_map()'::regprocedure));
  execute format($ddl$create or replace function public._tie_reference_map()
    returns table(tbl text, col text, kind text, parent text, type_col text, type_value text, update_mode text, reason text)
    language sql immutable set search_path = pg_catalog as %L$ddl$,
    'select * from (' || rtrim((select prosrc from pg_proc where oid = 'public._tie_reference_map()'::regprocedure), E' \n;')
    || $map$) o union all select * from (values
      ('public.sp_g8_open', 'p', 'storage_path', 'files', null, null, null, 'G probe'),
      ('public.sp_g8_closed', 'p', 'storage_path', 'files', null, null, null, 'G probe'),
      ('public.sp_g8_anon', 'p', 'storage_path', 'files', null, null, null, 'G probe'),
      ('public.sp_g8_guard', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_rule', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_col', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_cols', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_off', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_other', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_upd', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_ins', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_after', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_guard_stmt', 'p', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_unknown', 'p', 'storage_path', 'files', null, null, 'bogus', 'G probe'),
      ('public.sp_g8_guard', 'no_such_col', 'storage_path', 'files', null, null, 'files', 'G probe'),
      ('public.sp_g8_no_such_table', 'p', 'storage_path', 'files', null, null, null, 'G probe')
    ) p(tbl, col, kind, parent, type_col, type_value, update_mode, reason)$map$);
  create temp table sp_gate on commit drop as select * from public.client_write_tie_gaps();
  execute v_txt;   -- the map as the migration defined it

  -- the planted storage paths: listed exactly when a client may write them unguarded
  select string_agg(g.cmd || ' ' || g.detail, '; ' order by g.detail collate "C", g.cmd collate "C") into v_txt
    from sp_gate g where g.rule like 'G8%';
  if v_txt is distinct from
       'UPDATE public.sp_g8_anon.p (server-written); '
    || 'INSERT public.sp_g8_guard.no_such_col (files); UPDATE public.sp_g8_guard.no_such_col (files); '
    || 'INSERT public.sp_g8_guard_after.p (files); UPDATE public.sp_g8_guard_after.p (files); '
    || 'INSERT public.sp_g8_guard_col.p (files); UPDATE public.sp_g8_guard_col.p (files); '
    || 'INSERT public.sp_g8_guard_cols.p (files); UPDATE public.sp_g8_guard_cols.p (files); '
    || 'INSERT public.sp_g8_guard_ins.p (files); UPDATE public.sp_g8_guard_ins.p (files); '
    || 'INSERT public.sp_g8_guard_off.p (files); UPDATE public.sp_g8_guard_off.p (files); '
    || 'INSERT public.sp_g8_guard_other.p (files); UPDATE public.sp_g8_guard_other.p (files); '
    || 'INSERT public.sp_g8_guard_rule.p (files); UPDATE public.sp_g8_guard_rule.p (files); '
    || 'INSERT public.sp_g8_guard_stmt.p (files); UPDATE public.sp_g8_guard_stmt.p (files); '
    || 'INSERT public.sp_g8_guard_upd.p (files); UPDATE public.sp_g8_guard_upd.p (files); '
    || 'INSERT public.sp_g8_no_such_table.p (server-written); UPDATE public.sp_g8_no_such_table.p (server-written); '
    || 'INSERT public.sp_g8_open.p (server-written); UPDATE public.sp_g8_open.p (server-written); '
    || 'INSERT public.sp_g8_unknown.p (bogus); UPDATE public.sp_g8_unknown.p (bogus)' then
    insert into sp_fail values ('[G G8 positive controls: the gate listed ' || coalesce(v_txt, 'nothing') || ']');
  end if;
  -- today's catalog: nothing new
  select string_agg(g.tablename || '.' || coalesce(g.policyname, '*') || ' ' || g.cmd || ' ' || g.rule || ': ' || g.detail, '; ') into v_txt
    from sp_gate g where g.allowed_reason is null and g.tablename !~ '^sp_g8_' and g.detail !~ 'sp_g8_';
  if v_txt is not null then
    insert into sp_fail values ('[G the gate lists client writes in today''s catalog: ' || v_txt || ']');
  end if;
end $$;
drop table public.sp_g8_open, public.sp_g8_closed, public.sp_g8_anon, public.sp_g8_guard, public.sp_g8_guard_rule,
  public.sp_g8_guard_col, public.sp_g8_guard_cols, public.sp_g8_guard_off, public.sp_g8_guard_other, public.sp_g8_guard_upd,
  public.sp_g8_guard_ins, public.sp_g8_guard_after, public.sp_g8_guard_stmt, public.sp_g8_unknown;
drop function public.sp_g8_other_fn();

-- ---- K: catalog ---------------------------------------------------------------------------------------------------
do $$
declare
  v_txt text;
begin
  -- K1 the guard triggers, exactly: BEFORE INSERT OR UPDATE (every column), FOR EACH ROW, enabled, with their arguments
  select string_agg(x, '; ' order by x) into v_txt from (
    (select * from unnest(array[
       'client_documents:file_path:files',
       'compliance_documents:file_path:platform',
       'document_compliance:file_path:tenant',
       'employee_qualifications:document_url:qualification',
       'pm_invoice_intake:file_path:pm_entity',
       'usign_envelopes:source_document_path:usign,sealed_document_path:server,certificate_path:server,document_hash:server,seal_signature:server,seal_key_fingerprint:server,sealed_at:server']) x
     except
     select (t.tgrelid::regclass)::text || ':' || array_to_string((regexp_split_to_array(encode(t.tgargs, 'escape'), '\\000'))[1:t.tgnargs], ',')
       from pg_trigger t
      where t.tgname = 'trg_storage_path_guard' and t.tgfoid = 'public.tg_storage_path_guard()'::regprocedure and t.tgenabled = 'O'
        and t.tgtype = 1 + 2 + 4 + 16 and cardinality(t.tgattr::int2[]) = 0)
    union all
    (select (t.tgrelid::regclass)::text || ' (not in the manifest)' from pg_trigger t
      where t.tgfoid = 'public.tg_storage_path_guard()'::regprocedure and not t.tgisinternal
     except
     select x || ' (not in the manifest)' from unnest(array['client_documents', 'compliance_documents', 'document_compliance',
       'employee_qualifications', 'pm_invoice_intake', 'usign_envelopes']) x)) d;
  if v_txt is not null then
    insert into sp_fail values ('[K1 trg_storage_path_guard triggers differ from the manifest: ' || v_txt || ']');
  end if;
  -- K2 the functions: invoker, fixed search_path; the rule immutable, for authenticated and service_role only
  if coalesce((select p.prosecdef or p.proconfig is null from pg_proc p where p.oid = 'public.tg_storage_path_guard()'::regprocedure), true)
     or coalesce((select p.prosecdef or p.proconfig is null or p.provolatile <> 'i' from pg_proc p
                   where p.oid = 'public.storage_path_ok(text, text, jsonb)'::regprocedure), true)
     or has_function_privilege('anon', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or not has_function_privilege('service_role', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid in ('public.storage_path_ok(text, text, jsonb)'::regprocedure, 'public.tg_storage_path_guard()'::regprocedure)
                   and a.grantee = 0)
     or has_function_privilege('anon', 'public.tg_storage_path_guard()', 'execute') then
    insert into sp_fail values ('[K2 storage_path_ok / tg_storage_path_guard lost their shape or grants]');
  end if;
  -- K3 the map's storage paths: every column the sweep of supabase/functions found, with its rule
  select string_agg(m.tbl || '.' || m.col || coalesce('->' || m.type_value, '') || '@' || coalesce(m.parent, coalesce('{' || m.type_col || '}', '-'))
                    || ':' || coalesce(m.update_mode, 'server-written'), '; ' order by m.tbl collate "C", m.col collate "C") into v_txt
    from public._tie_reference_map() m where m.kind = 'storage_path';
  if v_txt is distinct from 'public.client_documents.file_path@files:files; '
       || 'public.compliance_business_profiles.logo_path@compliance-logos:server-written; '
       || 'public.compliance_documents.file_path@compliance-docs:platform; '
       || 'public.document_compliance.file_path@compliance-docs:tenant; '
       || 'public.employee_qualifications.document_url@qualification-documents:qualification; '
       || 'public.form_submissions.payload->claim_file@intake-uploads:server-written; '
       || 'public.pm_invoice_intake.file_path@pm-invoices:pm_entity; '
       || 'public.upload_scans.path@{bucket}:server-written; '
       || 'public.usign_envelopes.certificate_path@files:server; '
       || 'public.usign_envelopes.sealed_document_path@files:server; '
       || 'public.usign_envelopes.source_document_path@files:usign' then
    insert into sp_fail values ('[K3 the reference map''s storage paths: ' || coalesce(v_txt, 'none') || ']');
  end if;
  -- K4 the server-written tables: no client INSERT or UPDATE, on the table or any column
  select string_agg(format('%s %s %s', t, r, p), ', ') into v_txt
    from unnest(array['public.form_submissions', 'public.compliance_business_profiles', 'public.upload_scans']) t
    cross join unnest(array['anon', 'authenticated']) r
    cross join unnest(array['insert', 'update']) p
   where has_table_privilege(r, t, p)
      or exists (select 1 from pg_attribute a where a.attrelid = t::regclass and a.attnum > 0 and not a.attisdropped
                   and has_column_privilege(r, t::regclass, a.attnum, p));
  if v_txt is not null then
    insert into sp_fail values ('[K4 a client role can write a server-written table: ' || v_txt || ']');
  end if;
end $$;

-- report: every failure recorded above, through one NULL-safe accumulator
do $$
declare
  r record;
  fails text := '';
  v_n int;
begin
  select count(*) into v_n from sp_res;
  for r in select msg from sp_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[storage_path_ties_regression.sql:1073 failure (message had a NULL part)]');
  end loop;
  if v_n is null or v_n < 2046 then
    fails := fails || coalesce(format('[only %s probes ran] ', v_n), '[storage_path_ties_regression.sql:1076 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'storage path ties regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'storage path ties regression PASS (% probes: U, D, Q, C, I, P, S, Z, R, E, F, G, K)', v_n;
end $$;

rollback;
