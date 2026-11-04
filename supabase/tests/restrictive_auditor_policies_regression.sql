-- HOTFIX 20261029110000_restrictive_auditor_policies: the auditor write-block policies on five tables were
-- PERMISSIVE, and Postgres ORs permissive policies, so every non-auditor login could write every row of
-- ai_field_corrections, classification_configs, engagement_classifications, incident_categories and
-- regulator_rules. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   R1  the 15 auditor_no_insert/update/delete policies on the five tables are RESTRICTIVE, with their original
--       command, role (authenticated) and expression (NOT current_user_is_auditor())
--   R2  no auditor-block policy in public is PERMISSIVE: none named [<prefix>_]auditor_no_insert/update/delete,
--       and none whose only expression is NOT current_user_is_auditor()
--   R3  catalog gate: public.client_write_tie_gaps() (20261029150000, built on pg_depend: every client write
--       policy is split into its OR-branches and each branch's dependencies are read from pg_depend). R3a today's
--       catalog has no finding outside the tables other in-flight tasks own; R3b those exceptions are only those
--       tables; R3c positive controls: planted policies of every bad shape (a caller-only has_role gate on a global
--       table, true, auth.uid() IS NOT NULL, NOT current_user_is_auditor(), a tenant-less-caller insert, a trivial
--       atom ORed in, an insert tied only to requested_by, an entity branch that never ties tenant_id, an item tied
--       only to a visible parent, an update with no WITH CHECK, own tenant_id plus another tenant's parent, an
--       untied person, a restrictive "tie" that does not read the parent, a line's second reference; and, from the
--       round-1 verification: tenant_id IS NOT NULL next to auth.uid() IS NOT NULL (X1), tenant_id tied to the
--       parent's tenant instead of the caller's (X2), a tenant_id inequality (X3), an UPDATE / DELETE whose USING
--       reads only id or tenant_id IS NOT NULL next to auth.uid() (X4, X5), own tenant_id plus an unconstrained
--       client_id (X6, rule G4), an auth.role() check (X7), a restrictive "tie" ORed with true (X8), a column next
--       to a non-identity function (G04), a permissive branch that reads the reference column alone (G09), a public
--       insert anon can make (G5); and the
--       reference map's kinds, planted through a wrapped public._tie_reference_map(): an undeclared uuid column
--       (G4), an untied declared tenant reference, a polymorphic pair tied for one type only, an actor column tied
--       by person_in_tenant_scope instead of auth.uid(), an untied pinned link and tenant id, a login re-checked on
--       UPDATE by no trigger or by a disabled one; a line table whose anchor only a login tie reads, the
--       thread_participants shape) are listed under the expected rule, and the tied shapes
--       (tenant-scoped with restrictive same_tenant_refs ties, a login tied by person_in_tenant_scope and its
--       UPDATE guard trigger, the fixed BYP-3 shape, operator-only, false, service_role-only, a tied line, a tied
--       declared reference and actor, declared not-a-reference and exempt columns) are not; R3d clients cannot call it
--   R4  the CI helper _tables_missing_auditor_block() lists a table whose auditor_no_* policy is PERMISSIVE even
--       though the trigger protects it, and a PERMISSIVE NOT current_user_is_auditor() policy under another
--       name; it stops listing the table once the policies are RESTRICTIVE; it reports nothing outside the four
--       auditor-writable tables; clients cannot call it
--   R5  client write surface: ai_field_corrections, classification_configs, engagement_classifications,
--       incident_categories, regulator_rules and subcontractor_requirements carry no client write policy (so
--       ec_staff_write, cc_admin_write, rr_admin_write and screq_admin are gone) and PUBLIC/anon/authenticated
--       hold no INSERT/UPDATE/DELETE/TRUNCATE on them; the read policies ec_tenant_read and screq_read stay
--   R6  persona matrix. As anon, a tenant-less self-signup, a family-portal login, a worker of tenant A, a
--       manager of tenant A, the company_admin of a fresh organisation (made the way atomic-onboard makes one),
--       an auditor of tenant A and a PRTCAS operator (platform_admin): INSERT, blind UPDATE, UPDATE of one row,
--       blind DELETE and DELETE of one row on the five tables, on subcontractor_requirements and on the three
--       other tables the sweep listed (family_verification_attempts, compliance_business_profiles,
--       compliance_doc_entitlements) are all refused (the public insert on family_verification_attempts was
--       dropped by 20261029150000). engagement_classifications is probed in every tenant: tenant A's own plan,
--       tenant B's, the fresh organisation's own plan, a tenant-A row bound to tenant B's care plan, and
--       re-pointing one of A's rows at B's plan. Each probe is undone after it runs.
--   R7  the kept writers still work: record_ai_field_review as manager A (and it still refuses a tenant-less
--       login); set_engagement_classification as manager A and as the fresh organisation's company_admin on
--       their own plans (and it still refuses a worker and another tenant's plan); care-plan approval records the
--       classification; a live care plan saved by a manager is classified by the deferred care-plan trigger;
--       deleting a care plan cascades its classification; the read paths (ec_tenant_read: own tenant only;
--       screq_read) still return rows; and the service role (edge functions) writes all nine tables

\set ON_ERROR_STOP on
begin;

-- Runs one statement as a role and login, then undoes it. Returns 'rows:<n>' or 'err:<sqlstate>'.
create function pg_temp.hf_try(p_role text, p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare
  n bigint;
  v text;
  v_state text;
  v_msg text;
  v_detail text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', p_role)::text
         else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'hf_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'hf_undo' then
      v := 'rows:' || v_detail;
    else
      v := 'err:' || v_state;
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- Fingerprint of the nine tables the matrix probes, to prove every probe was undone.
create function pg_temp.hf_digest() returns text
language sql stable as $f$
  select md5(concat_ws('|',
    (select string_agg(t::text, ',' order by t::text) from public.subcontractor_requirements t),
    (select string_agg(t::text, ',' order by t::text) from public.ai_field_corrections t),
    (select string_agg(t::text, ',' order by t::text) from public.classification_configs t),
    (select string_agg(t::text, ',' order by t::text) from public.engagement_classifications t),
    (select string_agg(t::text, ',' order by t::text) from public.incident_categories t),
    (select string_agg(t::text, ',' order by t::text) from public.regulator_rules t),
    (select string_agg(t::text, ',' order by t::text) from public.family_verification_attempts t),
    (select string_agg(t::text, ',' order by t::text) from public.compliance_business_profiles t),
    (select string_agg(t::text, ',' order by t::text) from public.compliance_doc_entitlements t)));
$f$;

do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_ta uuid; v_tb uuid; v_tc uuid; v_tp uuid;
  v_signup uuid := gen_random_uuid(); v_fam uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid();
  v_mgr uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid(); v_op uuid := gen_random_uuid();
  v_cad uuid := gen_random_uuid();
  c_a uuid; c_a2 uuid; c_a3 uuid; c_a4 uuid; c_a5 uuid; c_b uuid; c_c uuid;
  p_a uuid; p_a2 uuid; p_a3 uuid; p_a4 uuid; p_a5 uuid; p_b uuid; p_c uuid;
  ec_a uuid; ec_b uuid; ec_a4 uuid; afc_a uuid; afc_b uuid; fva_x uuid; cbp_x uuid; cde_x uuid; ic_x uuid; rr_x uuid;
  screq_x uuid;
  cc_x text := 'hf.fixture.' || v_tag;
  v_ec_a int; v_digest text;
  v_personas text[] := array['anon', 'signup', 'family', 'worker', 'manager_a', 'company_admin_new', 'auditor',
                             'prtcas_operator'];
  v_uids uuid[];
  v_role text; v_uid uuid; v_p text;
  r record; v_got text; v_expect text; v_ok boolean; v_txt text; v_n int; v_id uuid; j jsonb;
  i int;
  fails text := '';
begin
  -- ---- fixtures (as the migration owner) ---------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('HF A', 'hfa-' || v_tag, 'starter') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('HF B', 'hfb-' || v_tag, 'starter') returning id into v_tb;
  select id into v_tp from public.tenants where is_platform is true limit 1;
  if v_tp is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-hf-' || v_tag, 'enterprise', true)
    returning id into v_tp;
  end if;

  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'hf-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_signup, v_fam, v_wrk, v_mgr, v_aud, v_op, v_cad]) u;
  -- The self-signup and the family login stay tenant-less (portal-invite never stamps a portal user's tenant).
  insert into public.profiles (id, tenant_id, full_name) values
    (v_signup, null, 'HF Signup'), (v_fam, null, 'HF Family'), (v_wrk, v_ta, 'HF Worker'),
    (v_mgr, v_ta, 'HF Manager'), (v_aud, v_ta, 'HF Auditor'), (v_op, v_tp, 'HF Operator'), (v_cad, null, 'HF Self-serve')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_fam, 'family'), (v_wrk, 'employee'), (v_mgr, 'manager'), (v_aud, 'auditor'), (v_op, 'platform_admin')
    on conflict do nothing;
  -- A self-serve organisation, made the way supabase/functions/atomic-onboard does for any self-signup: a new
  -- tenant, the signup's profile stamped with it, and company_admin. Nothing ties it to the platform tenant.
  insert into public.tenants (name, slug, plan) values ('HF C', 'hfc-' || v_tag, 'starter') returning id into v_tc;
  update public.profiles set tenant_id = v_tc, full_name = 'HF Self-serve' where id = v_cad;
  insert into public.user_roles (user_id, role) values (v_cad, 'company_admin') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_wrk, 'HF Worker', true);

  insert into public.clients (tenant_id, name, segment) values (v_ta, 'HF One', 'ndis') returning id into c_a;
  insert into public.clients (tenant_id, name, segment) values (v_ta, 'HF Two', 'ndis') returning id into c_a2;
  insert into public.clients (tenant_id, name, segment) values (v_ta, 'HF Three', 'ndis') returning id into c_a3;
  insert into public.clients (tenant_id, name, segment) values (v_ta, 'HF Four', 'ndis') returning id into c_a4;
  insert into public.clients (tenant_id, name, segment) values (v_ta, 'HF Five', 'ndis') returning id into c_a5;
  insert into public.clients (tenant_id, name, segment) values (v_tb, 'HF Other', 'ndis') returning id into c_b;
  insert into public.clients (tenant_id, name, segment) values (v_tc, 'HF Self-serve One', 'ndis') returning id into c_c;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_ta, c_a, (select email from auth.users where id = v_fam), 'HF Family', 'Mother', true, v_fam);

  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_ta, c_a, 'ndis', 'ndis', 'active', 'active', 'plan_managed', current_date - 30, current_date + 300, 1000) returning id into p_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_ta, c_a2, 'ndis', 'ndis', 'active', 'active', 'plan_managed', current_date - 30, current_date + 300, 1000) returning id into p_a2;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_ta, c_a3, 'ndis', 'ndis', 'active', 'pending_review', 'plan_managed', current_date - 30, current_date + 300, 1000) returning id into p_a3;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_ta, c_a4, 'ndis', 'ndis', 'active', 'active', 'plan_managed', current_date - 30, current_date + 300, 1000) returning id into p_a4;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_tb, c_b, 'ndis', 'ndis', 'active', 'active', 'plan_managed', current_date - 30, current_date + 300, 1000) returning id into p_b;
  -- tenant C's plan waits for review, so nothing classifies it before R7c2 does
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_tc, c_c, 'ndis', 'ndis', 'active', 'pending_review', 'plan_managed', current_date - 30, current_date + 300, 1000) returning id into p_c;

  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_ta, p_a, c_a, 1, 'ndis.plan_managed', 'ndis', 'plan_managed', 'active', current_date - 30, 'hf fixture') returning id into ec_a;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_ta, p_a4, c_a4, 1, 'ndis.plan_managed', 'ndis', 'plan_managed', 'active', current_date - 30, 'hf fixture') returning id into ec_a4;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_tb, p_b, c_b, 1, 'ndis.plan_managed', 'ndis', 'plan_managed', 'active', current_date - 30, 'hf fixture') returning id into ec_b;
  insert into public.ai_field_corrections (tenant_id, flow, field_path, ai_value, human_value, was_changed)
  values (v_ta, 'care_plan_extraction', 'hf.fixture.a', 'x', 'y', true) returning id into afc_a;
  insert into public.ai_field_corrections (tenant_id, flow, field_path, ai_value, human_value, was_changed)
  values (v_tb, 'care_plan_extraction', 'hf.fixture.b', 'x', 'y', true) returning id into afc_b;
  insert into public.classification_configs (key, program, label, claim_route, invoice_prefix)
  values (cc_x, 'ndis', 'HF fixture', 'none', 'HF');
  insert into public.incident_categories (program, code, label) values ('ndis', 'hf_fixture_' || v_tag, 'HF fixture') returning id into ic_x;
  select id into rr_x from public.regulator_rules order by program, priority limit 1;
  insert into public.family_verification_attempts (ip_address, client_name, success) values ('198.51.100.10', 'HF fixture', false) returning id into fva_x;
  insert into public.compliance_business_profiles (email) values ('hf-cbp-' || v_tag || '@example.test') returning id into cbp_x;
  insert into public.compliance_doc_entitlements (email, scope) values ('hf-cde-' || v_tag || '@example.test', 'bundle_core') returning id into cde_x;
  insert into public.subcontractor_requirements (entity_type, doc_type, label, is_required, has_expiry, sort_order)
  values ('provider', 'hf_fixture_' || v_tag, 'HF fixture', true, false, 999) returning id into screq_x;

  if rr_x is null or not exists (select 1 from public.classification_configs where key = 'ndis.plan_managed') then
    fails := fails || coalesce('[fixture: no seeded regulator_rules row or ndis.plan_managed config] ', '[restrictive_auditor_policies_regression.sql:201 failure (message had a NULL part)]');
  end if;

  -- ---- R1: the 15 policies are RESTRICTIVE with the original command, role and expression --------------------
  for r in
    select t.t, x.pn, x.c
      from unnest(array['ai_field_corrections', 'classification_configs', 'engagement_classifications',
                        'incident_categories', 'regulator_rules']) t(t)
     cross join (values ('auditor_no_insert', 'INSERT'), ('auditor_no_update', 'UPDATE'), ('auditor_no_delete', 'DELETE')) x(pn, c)
  loop
    if not exists (
      select 1 from pg_policies p
       where p.schemaname = 'public' and p.tablename = r.t and p.policyname = r.pn and p.cmd = r.c
         and p.permissive = 'RESTRICTIVE' and p.roles = '{authenticated}'::name[]
         -- (public. is accepted: pg_policies deparses relative to the session's search_path)
         and case when r.c = 'INSERT' then p.qual is null and p.with_check ~ '^\(NOT (public\.)?current_user_is_auditor\(\)\)$'
                  else p.with_check is null and p.qual ~ '^\(NOT (public\.)?current_user_is_auditor\(\)\)$' end) then
      fails := fails || coalesce(format('[R1 %s.%s is not RESTRICTIVE %s to authenticated with NOT current_user_is_auditor()] ', r.t, r.pn, r.c), '[restrictive_auditor_policies_regression.sql:218 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- R2: no PERMISSIVE auditor-block policy anywhere in public --------------------------------------------
  select string_agg(p.tablename || '.' || p.policyname, ', ' order by p.tablename, p.policyname) into v_txt
    from pg_policies p
   where p.schemaname = 'public' and p.permissive = 'PERMISSIVE'
     and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
     and (p.policyname ~ '(^|_)auditor_no_(insert|update|delete)$'
          or (coalesce(p.qual, p.with_check) is not null
              and (p.qual is null or regexp_replace(p.qual, '\s+', ' ', 'g') ~* '^\(?NOT (public\.)?current_user_is_auditor\(\)\)?$')
              and (p.with_check is null or regexp_replace(p.with_check, '\s+', ' ', 'g') ~* '^\(?NOT (public\.)?current_user_is_auditor\(\)\)?$')));
  if v_txt is not null then
    fails := fails || coalesce('[R2 PERMISSIVE auditor-block policies: ' || v_txt || '] ', '[restrictive_auditor_policies_regression.sql:232 failure (message had a NULL part)]');
  end if;

  -- ---- R3: the write-tie gate (public.client_write_tie_gaps(), built on pg_depend by 20261029150000) ------------
  -- Positive controls: one probe table per bad shape, each of which the gate must list under the expected rule, and
  -- tables of the tied shapes it must leave alone. All planted in this transaction (rolled back).
  create table public.hf_tie_parent (id uuid primary key, tenant_id uuid);
  create table public.hf_tie_parent2 (id uuid primary key, tenant_id uuid);
  create table public.hf_tie_global (id int primary key, label text);
  -- the probe tables share one shape: their own tenant_id plus a tenant reference, a person and an entity
  create table public.hf_tie_s3 (id uuid primary key, tenant_id uuid, parent_id uuid references public.hf_tie_parent (id),
    requested_by uuid references auth.users (id), entity_id uuid references public.business_entities (id));
  create table public.hf_tie_byp3 (like public.hf_tie_s3 including all);
  create table public.hf_tie_byp5 (like public.hf_tie_s3 including all);
  create table public.hf_tie_batch (like public.hf_tie_s3 including all);
  create table public.hf_tie_notif (like public.hf_tie_s3 including all);
  create table public.hf_tie_person (like public.hf_tie_s3 including all);
  create table public.hf_tie_weak (like public.hf_tie_s3 including all);
  create table public.hf_tie_ok (like public.hf_tie_s3 including all);
  create table public.hf_tie_ok2 (like public.hf_tie_s3 including all);
  create table public.hf_tie_ok3 (like public.hf_tie_s3 including all);
  -- (LIKE does not copy foreign keys)
  alter table public.hf_tie_byp3 add foreign key (parent_id) references public.hf_tie_parent (id),
    add foreign key (requested_by) references auth.users (id), add foreign key (entity_id) references public.business_entities (id);
  alter table public.hf_tie_byp5 add foreign key (parent_id) references public.hf_tie_parent (id),
    add foreign key (requested_by) references auth.users (id), add foreign key (entity_id) references public.business_entities (id);
  alter table public.hf_tie_batch add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_notif add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_person add foreign key (requested_by) references auth.users (id);
  alter table public.hf_tie_weak add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_ok add foreign key (parent_id) references public.hf_tie_parent (id),
    add foreign key (requested_by) references auth.users (id), add foreign key (entity_id) references public.business_entities (id);
  alter table public.hf_tie_ok2 add foreign key (parent_id) references public.hf_tie_parent (id),
    add foreign key (requested_by) references auth.users (id);
  -- a line with no tenant_id of its own: tied through its order (parent), plus a second reference (other_id)
  create table public.hf_tie_line (id uuid primary key, parent_id uuid references public.hf_tie_parent (id),
    other_id uuid references public.hf_tie_parent2 (id));
  create table public.hf_tie_line_ok (like public.hf_tie_line including all);
  alter table public.hf_tie_line_ok add foreign key (parent_id) references public.hf_tie_parent (id),
    add foreign key (other_id) references public.hf_tie_parent2 (id);
  -- round-1 verification shapes (X1-X8, G04, G09): own tenant_id and one tenant reference
  create table public.hf_tie_x1 (id uuid primary key, tenant_id uuid, parent_id uuid references public.hf_tie_parent (id));
  create table public.hf_tie_x2 (like public.hf_tie_x1 including all);
  create table public.hf_tie_x3 (like public.hf_tie_x1 including all);
  create table public.hf_tie_x4 (like public.hf_tie_x1 including all);
  create table public.hf_tie_x5 (like public.hf_tie_x1 including all);
  create table public.hf_tie_x7 (like public.hf_tie_x1 including all);
  create table public.hf_tie_x8 (like public.hf_tie_x1 including all);
  create table public.hf_tie_g04 (like public.hf_tie_x1 including all);
  create table public.hf_tie_g09 (like public.hf_tie_x1 including all);
  alter table public.hf_tie_x2 add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_x3 add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_x4 add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_x5 add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_x7 add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_x8 add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_g04 add foreign key (parent_id) references public.hf_tie_parent (id);
  alter table public.hf_tie_g09 add foreign key (parent_id) references public.hf_tie_parent (id);
  -- a line table (no tenant_id) whose anchor no branch ties to the caller: a FOR ALL "own row" policy, and a
  -- restrictive tie that reads the anchor only to find a login's tenant (the thread_participants shape)
  create table public.hf_tie_line2 (id uuid primary key, parent_id uuid references public.hf_tie_parent (id),
    user_ref uuid references auth.users (id));
  -- X6: own tenant_id and an unconstrained client_id (no FK, not in the map)
  create table public.hf_tie_x6 (id uuid primary key, tenant_id uuid, client_id uuid);
  -- the reference map's kinds: references without a foreign key, declared below
  create table public.hf_tie_decl (id uuid primary key, tenant_id uuid, client_ref uuid, entity_type text, entity_id uuid,
    sender_id uuid, source_id uuid, other_tenant uuid, note_ref uuid, ext_ref uuid);
  create table public.hf_tie_decl_ok (like public.hf_tie_decl including all);
  create table public.hf_tie_pers (id uuid primary key, tenant_id uuid, user_ref uuid);
  create table public.hf_tie_pers_ok (like public.hf_tie_pers including all);
  create table public.hf_tie_pers_off (like public.hf_tie_pers including all);
  -- planted reference-map rows: the original map plus these (restored after the gate has run)
  v_txt := (select pg_get_functiondef('public._tie_reference_map()'::regprocedure));
  execute format($ddl$create or replace function public._tie_reference_map()
    returns table(tbl text, col text, kind text, parent text, type_col text, type_value text, update_mode text, reason text)
    language sql immutable set search_path = pg_catalog as %L$ddl$,
    'select * from (' || rtrim((select prosrc from pg_proc where oid = 'public._tie_reference_map()'::regprocedure), E' \n;')
    || $map$) o union all select * from (values
      ('public.hf_tie_decl', 'client_ref', 'tenant', 'public.hf_tie_parent', null, null, 'static', 'R3 probe'),
      ('public.hf_tie_decl', 'entity_id', 'tenant', 'public.hf_tie_parent', 'entity_type', 'a', 'static', 'R3 probe'),
      ('public.hf_tie_decl', 'entity_id', 'tenant', 'public.hf_tie_parent2', 'entity_type', 'b', 'static', 'R3 probe'),
      ('public.hf_tie_decl', 'sender_id', 'actor', 'public.profiles', null, null, 'trigger', 'R3 probe'),
      ('public.hf_tie_decl', 'source_id', 'pinned', null, null, null, 'trigger', 'R3 probe'),
      ('public.hf_tie_decl', 'other_tenant', 'tenant_col', null, null, null, 'trigger', 'R3 probe'),
      ('public.hf_tie_decl', 'note_ref', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_decl', 'ext_ref', 'exempt', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_decl_ok', 'client_ref', 'tenant', 'public.hf_tie_parent', null, null, 'static', 'R3 probe'),
      ('public.hf_tie_decl_ok', 'entity_id', 'tenant', 'public.hf_tie_parent', 'entity_type', 'a', 'static', 'R3 probe'),
      ('public.hf_tie_decl_ok', 'entity_id', 'tenant', 'public.hf_tie_parent2', 'entity_type', 'b', 'static', 'R3 probe'),
      ('public.hf_tie_decl_ok', 'sender_id', 'actor', 'public.profiles', null, null, 'trigger', 'R3 probe'),
      ('public.hf_tie_decl_ok', 'source_id', 'pinned', null, null, null, 'trigger', 'R3 probe'),
      ('public.hf_tie_decl_ok', 'other_tenant', 'tenant_col', null, null, null, 'trigger', 'R3 probe'),
      ('public.hf_tie_decl_ok', 'note_ref', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_decl_ok', 'ext_ref', 'exempt', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_pers', 'user_ref', 'person', 'public.profiles', null, null, 'trigger', 'R3 probe'),
      ('public.hf_tie_pers_ok', 'user_ref', 'person', 'public.profiles', null, null, 'trigger', 'R3 probe'),
      ('public.hf_tie_pers_off', 'user_ref', 'person', 'public.profiles', null, null, 'trigger', 'R3 probe'),
      -- the round-1 probe tables' extra uuid columns (LIKE copies no foreign key) are no references
      ('public.hf_tie_batch', 'requested_by', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_batch', 'entity_id', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_notif', 'requested_by', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_notif', 'entity_id', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_ok2', 'entity_id', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_person', 'parent_id', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_person', 'entity_id', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_weak', 'requested_by', 'not_ref', null, null, null, null, 'R3 probe'),
      ('public.hf_tie_weak', 'entity_id', 'not_ref', null, null, null, null, 'R3 probe')
    ) p(tbl, col, kind, parent, type_col, type_value, update_mode, reason)$map$);

  -- bad shapes
  create policy hf_screq on public.hf_tie_global for all to authenticated   -- BYP-2: caller gate only, no row tie
    using (public.has_role(auth.uid(), 'company_admin'::public.app_role))
    with check (public.has_role(auth.uid(), 'company_admin'::public.app_role));
  create policy hf_true on public.hf_tie_global for insert to anon with check (true);
  grant insert on public.hf_tie_global to anon;   -- G5: a public write anon can actually make
  create policy hf_uid on public.hf_tie_global for update to authenticated using (auth.uid() is not null);
  create policy hf_auditor on public.hf_tie_global for delete to authenticated using (not public.current_user_is_auditor());
  create policy hf_tenantless on public.hf_tie_global for insert to authenticated   -- tenants self-insert
    with check (public.get_user_tenant_id(auth.uid()) is null);
  create policy hf_or on public.hf_tie_ok3 for delete to authenticated   -- a trivial atom ORed in
    using (tenant_id = public.get_user_tenant_id(auth.uid()) or not public.current_user_is_auditor());
  create policy hf_byp3 on public.hf_tie_byp3 for insert to authenticated with check (requested_by = auth.uid());
  create policy hf_byp5 on public.hf_tie_byp5 for all to authenticated   -- entity branch never ties tenant_id
    using (exists (select 1 from public.business_entity_members m where m.entity_id = hf_tie_byp5.entity_id and m.user_id = auth.uid())
           or tenant_id = public.get_user_tenant_id(auth.uid()))
    with check (exists (select 1 from public.business_entity_members m where m.entity_id = hf_tie_byp5.entity_id and m.user_id = auth.uid())
           or tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy hf_batch on public.hf_tie_batch for all to authenticated   -- only "the parent is visible"
    using (exists (select 1 from public.hf_tie_parent b where b.id = hf_tie_batch.parent_id));
  create policy hf_notif on public.hf_tie_notif for update to authenticated using (requested_by = auth.uid());
  create policy hf_s3 on public.hf_tie_s3 for all to authenticated   -- own tenant_id, another tenant's parent
    using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy hf_person on public.hf_tie_person for insert to authenticated
    with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy hf_weak on public.hf_tie_weak for all to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy hf_weak_tie on public.hf_tie_weak as restrictive for insert to authenticated   -- reads the column only
    with check (parent_id is not null);
  create policy hf_line on public.hf_tie_line for all to authenticated
    using (exists (select 1 from public.hf_tie_parent p where p.id = hf_tie_line.parent_id and p.tenant_id = public.get_user_tenant_id(auth.uid())));

  -- tied shapes (the gate must leave these alone)
  create policy hf_ok on public.hf_tie_ok for all to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.has_role(auth.uid(), 'manager'::public.app_role))
    with check (tenant_id = public.get_user_tenant_id(auth.uid()) and public.has_role(auth.uid(), 'manager'::public.app_role));
  create policy hf_ok_entity on public.hf_tie_ok for all to authenticated   -- entity branch, tied by the restrictive policies
    using (exists (select 1 from public.business_entity_members m where m.entity_id = hf_tie_ok.entity_id and m.user_id = auth.uid()));
  create policy same_tenant_refs_insert on public.hf_tie_ok as restrictive for insert to anon, authenticated
    with check (public.ref_in_tenant('public.hf_tie_parent'::regclass, parent_id, tenant_id)
            and public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id)
            and public.person_in_tenant_scope(requested_by, tenant_id));
  create policy same_tenant_refs_update on public.hf_tie_ok as restrictive for update to anon, authenticated
    with check (public.ref_in_tenant('public.hf_tie_parent'::regclass, parent_id, tenant_id)
            and public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id));
  create trigger trg_person_refs_guard before update of requested_by on public.hf_tie_ok
    for each row execute function public.tg_person_refs_guard('tenant_id', 'requested_by:person');
  create policy hf_ok2 on public.hf_tie_ok2 for insert to authenticated   -- the fixed BYP-3 shape, parent read inline
    with check (tenant_id = public.get_user_tenant_id(auth.uid()) and requested_by = auth.uid()
                and parent_id in (select p.id from public.hf_tie_parent p where p.tenant_id = public.get_user_tenant_id(auth.uid())));
  create policy hf_ok3 on public.hf_tie_ok3 for all to authenticated
    using (public.is_prtcas_operator(auth.uid())) with check (public.is_prtcas_operator(auth.uid()));
  create policy hf_false on public.hf_tie_ok3 for insert to authenticated with check (false);
  create policy hf_service on public.hf_tie_ok3 for all to service_role using (true) with check (true);
  create policy hf_line_ok on public.hf_tie_line_ok for all to authenticated
    using (exists (select 1 from public.hf_tie_parent p where p.id = hf_tie_line_ok.parent_id and p.tenant_id = public.get_user_tenant_id(auth.uid())));
  create policy same_tenant_refs_insert on public.hf_tie_line_ok as restrictive for insert to anon, authenticated
    with check (public.ref_in_tenant_of('public.hf_tie_parent2'::regclass, other_id, 'public.hf_tie_parent'::regclass, parent_id));
  create policy same_tenant_refs_update on public.hf_tie_line_ok as restrictive for update to anon, authenticated
    with check (public.ref_in_tenant_of('public.hf_tie_parent2'::regclass, other_id, 'public.hf_tie_parent'::regclass, parent_id));

  -- round-1 verification shapes
  create policy hf_x1 on public.hf_tie_x1 for insert to authenticated   -- X1 tenant_id read, never tied to the caller
    with check (tenant_id is not null and auth.uid() is not null and exists (select 1 from public.hf_tie_parent p where p.id = parent_id));
  create policy hf_x2 on public.hf_tie_x2 for insert to authenticated   -- X2 tenant_id tied to the parent's tenant
    with check (auth.uid() is not null and tenant_id = (select p.tenant_id from public.hf_tie_parent p where p.id = parent_id));
  create policy hf_x3 on public.hf_tie_x3 for insert to authenticated   -- X3 an inequality
    with check (tenant_id <> public.get_user_tenant_id(auth.uid()) and parent_id in (select p.id from public.hf_tie_parent p));
  create policy hf_x4 on public.hf_tie_x4 for update to authenticated   -- X4 USING reads id and identity only
    using (id is not null and auth.uid() is not null)
    with check (tenant_id = public.get_user_tenant_id(auth.uid())
                and parent_id in (select p.id from public.hf_tie_parent p where p.tenant_id = public.get_user_tenant_id(auth.uid())));
  create policy hf_x5 on public.hf_tie_x5 for delete to authenticated   -- X5 DELETE ties nothing
    using (tenant_id is not null and auth.uid() is not null);
  create policy hf_x6 on public.hf_tie_x6 for insert to authenticated   -- X6 an unconstrained client_id
    with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy hf_x7 on public.hf_tie_x7 for insert to authenticated   -- X7 an auth.role() check
    with check (tenant_id is not null and auth.role() = 'authenticated' and parent_id in (select p.id from public.hf_tie_parent p));
  create policy hf_x8 on public.hf_tie_x8 for insert to authenticated
    with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy hf_x8_tie on public.hf_tie_x8 as restrictive for insert to authenticated   -- X8 a "tie" ORed with true
    with check (public.ref_in_tenant('public.hf_tie_parent'::regclass, parent_id, tenant_id) or true);
  -- G04 a column next to a non-identity function (a public one: pg_depend records no dependency on a built-in)
  create function public.hf_tie_not_identity() returns uuid language sql stable as $fn$ select null::uuid $fn$;
  create policy hf_g04 on public.hf_tie_g04 for insert to authenticated
    with check (tenant_id = public.hf_tie_not_identity() and parent_id is null);
  create policy hf_g09 on public.hf_tie_g09 for insert to authenticated   -- G09 the reference column read alone
    with check (tenant_id = public.get_user_tenant_id(auth.uid()) and parent_id is not null);
  create policy hf_line2 on public.hf_tie_line2 for all to authenticated using (user_ref = auth.uid()) with check (user_ref = auth.uid());
  create policy same_tenant_refs_insert on public.hf_tie_line2 as restrictive for insert to authenticated
    with check (public.person_in_tenant_scope(user_ref, (select p.tenant_id from public.hf_tie_parent p where p.id = hf_tie_line2.parent_id)));
  -- the reference map's kinds: untied
  create policy hf_decl on public.hf_tie_decl for all to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy same_tenant_refs_insert on public.hf_tie_decl as restrictive for insert to authenticated
    with check (case entity_type when 'a' then public.ref_in_tenant('public.hf_tie_parent'::regclass, entity_id, tenant_id) else true end
                and public.person_in_tenant_scope(sender_id, tenant_id)
                and source_id is distinct from client_ref);   -- reads the pinned link without pinning it
  -- tied
  create policy hf_decl_ok on public.hf_tie_decl_ok for all to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy same_tenant_refs_insert on public.hf_tie_decl_ok as restrictive for insert to authenticated
    with check (public.ref_in_tenant('public.hf_tie_parent'::regclass, client_ref, tenant_id)
                and case entity_type when 'a' then public.ref_in_tenant('public.hf_tie_parent'::regclass, entity_id, tenant_id)
                                     when 'b' then public.ref_in_tenant('public.hf_tie_parent2'::regclass, entity_id, tenant_id) else true end
                and sender_id = auth.uid() and source_id is null
                and coalesce(other_tenant = any (array[tenant_id, public.get_user_tenant_id(auth.uid())]), true));
  create policy same_tenant_refs_update on public.hf_tie_decl_ok as restrictive for update to authenticated
    with check (public.ref_in_tenant('public.hf_tie_parent'::regclass, client_ref, tenant_id)
                and case entity_type when 'a' then public.ref_in_tenant('public.hf_tie_parent'::regclass, entity_id, tenant_id)
                                     when 'b' then public.ref_in_tenant('public.hf_tie_parent2'::regclass, entity_id, tenant_id) else true end);
  create trigger trg_person_refs_guard before update of other_tenant, sender_id, source_id on public.hf_tie_decl_ok
    for each row execute function public.tg_person_refs_guard('tenant_id', 'other_tenant:tenant_col', 'sender_id:actor', 'source_id:pinned');
  -- a declared login: tied on INSERT; on UPDATE by the guard (ok), by no trigger (pers), by a disabled one (pers_off)
  create policy hf_pers on public.hf_tie_pers for all to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy same_tenant_refs_insert on public.hf_tie_pers as restrictive for insert to authenticated
    with check (public.person_in_tenant_scope(user_ref, tenant_id));
  create policy hf_pers_ok on public.hf_tie_pers_ok for all to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy same_tenant_refs_insert on public.hf_tie_pers_ok as restrictive for insert to authenticated
    with check (public.person_in_tenant_scope(user_ref, tenant_id));
  create trigger trg_person_refs_guard before update of user_ref on public.hf_tie_pers_ok
    for each row execute function public.tg_person_refs_guard('tenant_id', 'user_ref:person');
  create policy hf_pers_off on public.hf_tie_pers_off for all to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy same_tenant_refs_insert on public.hf_tie_pers_off as restrictive for insert to authenticated
    with check (public.person_in_tenant_scope(user_ref, tenant_id));
  create trigger trg_person_refs_guard before update of user_ref on public.hf_tie_pers_off
    for each row execute function public.tg_person_refs_guard('tenant_id', 'user_ref:person');
  alter table public.hf_tie_pers_off disable trigger trg_person_refs_guard;

  create temp table hf_gate on commit drop as select * from public.client_write_tie_gaps();
  -- the reference map as the migration defined it
  execute v_txt;

  -- R3a today's catalog is clean: nothing outside the probe tables is listed without an owner's reason
  select string_agg(g.tablename || '.' || coalesce(g.policyname, '*') || ' ' || g.cmd || '/' || g.kind || ' ' || g.rule || ': ' || g.detail, '; '
                    order by g.tablename, g.policyname, g.rule, g.detail) into v_txt
    from hf_gate g
   where g.tablename !~ '^hf_tie_' and g.allowed_reason is null;
  if v_txt is not null then
    fails := fails || coalesce('[R3a client writes the gate finds untied: ' || v_txt || '] ', '[restrictive_auditor_policies_regression.sql:483 failure (message had a NULL part)]');
  end if;
  -- R3b the exceptions are only the tables other in-flight tasks own
  select string_agg(distinct g.tablename, ',' order by g.tablename) into v_txt
    from hf_gate g where g.allowed_reason is not null;
  if v_txt is not null and v_txt !~ '^(audit_logs|ndis_claims|subcontractor_shift_claims|shift_authorized_amounts|user_roles|user_role_history|auditor_[a-z_]+|audit_section_reviews|help_guide_misses|platform_support_tickets)(,(audit_logs|ndis_claims|subcontractor_shift_claims|shift_authorized_amounts|user_roles|user_role_history|auditor_[a-z_]+|audit_section_reviews|help_guide_misses|platform_support_tickets))*$' then
    fails := fails || coalesce('[R3b the gate excuses tables no other task owns: ' || v_txt || '] ', '[restrictive_auditor_policies_regression.sql:489 failure (message had a NULL part)]');
  end if;
  -- R3c every bad shape is listed under its rule, and no tied shape is
  select string_agg(distinct g.tablename || ':' || coalesce(g.policyname, '*') || ':' || g.cmd || ':' || g.kind || ':'
                    || split_part(g.rule, ' ', 1) || case when g.rule like 'G3%' then ':' || split_part(g.detail, ' ', 1) else '' end,
                    ',' order by g.tablename || ':' || coalesce(g.policyname, '*') || ':' || g.cmd || ':' || g.kind || ':'
                    || split_part(g.rule, ' ', 1) || case when g.rule like 'G3%' then ':' || split_part(g.detail, ' ', 1) else '' end) into v_txt
    from hf_gate g where g.tablename ~ '^hf_tie_';
  if v_txt is distinct from
       'hf_tie_batch:hf_batch:ALL:check:G2,'
    || 'hf_tie_byp3:*:INSERT:check:G3:entity_id,'
    || 'hf_tie_byp3:*:INSERT:check:G3:parent_id,'
    || 'hf_tie_byp3:hf_byp3:INSERT:check:G2,'
    || 'hf_tie_byp5:*:INSERT:check:G3:entity_id,'
    || 'hf_tie_byp5:*:INSERT:check:G3:parent_id,'
    || 'hf_tie_byp5:*:INSERT:check:G3:requested_by,'
    || 'hf_tie_byp5:*:UPDATE:check:G3:entity_id,'
    || 'hf_tie_byp5:*:UPDATE:check:G3:parent_id,'
    || 'hf_tie_byp5:*:UPDATE:check:G3:requested_by,'
    || 'hf_tie_byp5:hf_byp5:ALL:check:G2,'
    || 'hf_tie_decl:*:INSERT:check:G3:client_ref,'
    || 'hf_tie_decl:*:INSERT:check:G3:entity_id,'
    || 'hf_tie_decl:*:INSERT:check:G3:other_tenant,'
    || 'hf_tie_decl:*:INSERT:check:G3:sender_id,'
    || 'hf_tie_decl:*:INSERT:check:G3:source_id,'
    || 'hf_tie_decl:*:UPDATE:check:G3:client_ref,'
    || 'hf_tie_decl:*:UPDATE:check:G3:entity_id,'
    || 'hf_tie_decl:*:UPDATE:check:G3:other_tenant,'
    || 'hf_tie_decl:*:UPDATE:check:G3:sender_id,'
    || 'hf_tie_decl:*:UPDATE:check:G3:source_id,'
    || 'hf_tie_g04:*:INSERT:check:G3:parent_id,'
    || 'hf_tie_g04:hf_g04:INSERT:check:G1,'
    || 'hf_tie_g04:hf_g04:INSERT:check:G2,'
    || 'hf_tie_g09:*:INSERT:check:G3:parent_id,'
    || 'hf_tie_global:hf_auditor:DELETE:using:G1,'
    || 'hf_tie_global:hf_screq:ALL:check:G1,'
    || 'hf_tie_global:hf_screq:ALL:using:G1,'
    || 'hf_tie_global:hf_tenantless:INSERT:check:G1,'
    || 'hf_tie_global:hf_true:INSERT:check:G1,'
    || 'hf_tie_global:hf_true:INSERT:check:G5,'
    || 'hf_tie_global:hf_uid:UPDATE:check:G1,'
    || 'hf_tie_global:hf_uid:UPDATE:using:G1,'
    || 'hf_tie_line:*:INSERT:check:G3:other_id,'
    || 'hf_tie_line:*:UPDATE:check:G3:other_id,'
    || 'hf_tie_line2:*:INSERT:check:G3:parent_id,'
    || 'hf_tie_line2:*:UPDATE:check:G3:parent_id,'
    || 'hf_tie_notif:*:UPDATE:check:G3:parent_id,'
    || 'hf_tie_notif:hf_notif:UPDATE:check:G2,'
    || 'hf_tie_ok3:hf_or:DELETE:using:G1,'
    || 'hf_tie_pers_off:*:UPDATE:check:G3:user_ref,'
    || 'hf_tie_pers:*:UPDATE:check:G3:user_ref,'
    || 'hf_tie_person:*:INSERT:check:G3:requested_by,'
    || 'hf_tie_s3:*:INSERT:check:G3:entity_id,'
    || 'hf_tie_s3:*:INSERT:check:G3:parent_id,'
    || 'hf_tie_s3:*:INSERT:check:G3:requested_by,'
    || 'hf_tie_s3:*:UPDATE:check:G3:entity_id,'
    || 'hf_tie_s3:*:UPDATE:check:G3:parent_id,'
    || 'hf_tie_s3:*:UPDATE:check:G3:requested_by,'
    || 'hf_tie_weak:*:INSERT:check:G3:parent_id,'
    || 'hf_tie_weak:*:UPDATE:check:G3:parent_id,'
    || 'hf_tie_x1:hf_x1:INSERT:check:G2,'
    || 'hf_tie_x2:hf_x2:INSERT:check:G2,'
    || 'hf_tie_x3:hf_x3:INSERT:check:G2,'
    || 'hf_tie_x4:hf_x4:UPDATE:using:G1,'
    || 'hf_tie_x5:hf_x5:DELETE:using:G1,'
    || 'hf_tie_x6:*:INSERT:column:G4,'
    || 'hf_tie_x7:hf_x7:INSERT:check:G2,'
    || 'hf_tie_x8:*:INSERT:check:G3:parent_id' then
    fails := fails || coalesce('[R3c positive controls: the gate listed ' || coalesce(v_txt, 'nothing') || '] ', '[restrictive_auditor_policies_regression.sql:557 failure (message had a NULL part)]');
  end if;
  -- the declared kinds are listed under the parent and kind they need (a polymorphic pair: the untied type only)
  select string_agg(g.cmd || ' ' || g.detail, '; ' order by g.cmd, g.detail) into v_txt from hf_gate g where g.tablename = 'hf_tie_decl';
  if v_txt is distinct from 'INSERT client_ref -> hf_tie_parent; INSERT entity_id -> hf_tie_parent2; INSERT other_tenant -> - (tenant_col); INSERT sender_id -> profiles (actor); INSERT source_id -> - (pinned); UPDATE client_ref -> hf_tie_parent; UPDATE entity_id -> hf_tie_parent; UPDATE entity_id -> hf_tie_parent2; UPDATE other_tenant -> - (tenant_col); UPDATE sender_id -> profiles (actor); UPDATE source_id -> - (pinned)' then
    fails := fails || coalesce('[R3c the declared references of hf_tie_decl: ' || coalesce(v_txt, 'nothing') || '] ', '[restrictive_auditor_policies_regression.sql:562 failure (message had a NULL part)]');
  end if;
  drop table public.hf_tie_s3, public.hf_tie_byp3, public.hf_tie_byp5, public.hf_tie_batch, public.hf_tie_notif,
    public.hf_tie_person, public.hf_tie_weak, public.hf_tie_ok, public.hf_tie_ok2, public.hf_tie_ok3, public.hf_tie_line,
    public.hf_tie_line_ok, public.hf_tie_line2, public.hf_tie_global, public.hf_tie_x1, public.hf_tie_x2, public.hf_tie_x3, public.hf_tie_x4,
    public.hf_tie_x5, public.hf_tie_x6, public.hf_tie_x7, public.hf_tie_x8, public.hf_tie_g04, public.hf_tie_g09,
    public.hf_tie_decl, public.hf_tie_decl_ok, public.hf_tie_pers, public.hf_tie_pers_ok, public.hf_tie_pers_off,
    public.hf_tie_parent, public.hf_tie_parent2;
  drop function public.hf_tie_not_identity();
  -- R3d clients cannot call the gate or its parts
  if has_function_privilege('authenticated', 'public.client_write_tie_gaps()', 'execute')
     or has_function_privilege('anon', 'public.client_write_tie_gaps()', 'execute')
     or has_function_privilege('authenticated', 'public._tie_gate_deps(regclass, text)', 'execute')
     or has_function_privilege('authenticated', 'public._tie_reference_map()', 'execute')
     or has_function_privilege('anon', 'public._tie_reference_map()', 'execute') then
    fails := fails || coalesce('[R3d the gate is callable by a client role] ', '[restrictive_auditor_policies_regression.sql:577 failure (message had a NULL part)]');
  end if;

  -- ---- R4: the CI helper flags PERMISSIVE auditor-block policies ---------------------------------------------
  create table public.hf_gate_probe2 (id int primary key);
  alter table public.hf_gate_probe2 enable row level security;
  perform public._attach_auditor_write_block();
  if not exists (select 1 from pg_trigger where tgrelid = 'public.hf_gate_probe2'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[R4 fixture: _attach_auditor_write_block() did not attach the trigger] ', '[restrictive_auditor_policies_regression.sql:585 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'hf_gate_probe2') then
    fails := fails || coalesce('[R4a a trigger-protected table with no policies was reported] ', '[restrictive_auditor_policies_regression.sql:588 failure (message had a NULL part)]');
  end if;
  create policy auditor_no_update on public.hf_gate_probe2 for update to authenticated using (not public.current_user_is_auditor());
  if not exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'hf_gate_probe2') then
    fails := fails || coalesce('[R4b a PERMISSIVE auditor_no_update was not reported (the trigger hid it)] ', '[restrictive_auditor_policies_regression.sql:592 failure (message had a NULL part)]');
  end if;
  drop policy auditor_no_update on public.hf_gate_probe2;
  create policy auditor_no_insert on public.hf_gate_probe2 as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.hf_gate_probe2 as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.hf_gate_probe2 as restrictive for delete to authenticated using (not public.current_user_is_auditor());
  if exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'hf_gate_probe2') then
    fails := fails || coalesce('[R4c the table was still reported with RESTRICTIVE policies] ', '[restrictive_auditor_policies_regression.sql:599 failure (message had a NULL part)]');
  end if;
  create policy hf_block_writes on public.hf_gate_probe2 for delete to authenticated using (not public.current_user_is_auditor());
  if not exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'hf_gate_probe2') then
    fails := fails || coalesce('[R4d a PERMISSIVE NOT current_user_is_auditor() policy under another name was not reported] ', '[restrictive_auditor_policies_regression.sql:603 failure (message had a NULL part)]');
  end if;
  drop table public.hf_gate_probe2;
  select string_agg(m.tablename, ', ' order by m.tablename) into v_txt
    from public._tables_missing_auditor_block() m
   where m.tablename <> all(array['audit_logs', 'audit_results', 'audit_section_reviews', 'auditor_assignments']);
  if v_txt is not null then
    fails := fails || coalesce('[R4e the helper reports ' || v_txt || '] ', '[restrictive_auditor_policies_regression.sql:610 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public._tables_missing_auditor_block()', 'execute')
     or has_function_privilege('anon', 'public._tables_missing_auditor_block()', 'execute') then
    fails := fails || coalesce('[R4f the helper is callable by a client role] ', '[restrictive_auditor_policies_regression.sql:614 failure (message had a NULL part)]');
  end if;

  -- ---- R5: client write surface ------------------------------------------------------------------------------
  for r in select unnest(array['ai_field_corrections', 'classification_configs', 'engagement_classifications',
                               'incident_categories', 'regulator_rules', 'subcontractor_requirements']) t loop
    select string_agg(p.policyname, ', ' order by p.policyname) into v_txt
      from pg_policies p
     where p.schemaname = 'public' and p.tablename = r.t and p.permissive = 'PERMISSIVE'
       and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
       and p.roles && array['public', 'anon', 'authenticated']::name[];
    if v_txt is not null then
      fails := fails || coalesce(format('[R5 %s has client write policies: %s] ', r.t, v_txt), '[restrictive_auditor_policies_regression.sql:626 failure (message had a NULL part)]');
    end if;
    select string_agg(g.grantee || ':' || g.privilege_type, ', ' order by g.grantee, g.privilege_type) into v_txt
      from information_schema.role_table_grants g
     where g.table_schema = 'public' and g.table_name = r.t
       and g.grantee in ('PUBLIC', 'anon', 'authenticated') and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');
    if v_txt is not null then
      fails := fails || coalesce(format('[R5 %s grants client writes: %s] ', r.t, v_txt), '[restrictive_auditor_policies_regression.sql:633 failure (message had a NULL part)]');
    end if;
  end loop;
  -- The read paths stay: ec_tenant_read (own tenant's rows) and screq_read (the requirement list).
  select string_agg(p.tablename || '.' || p.policyname, ', ' order by p.tablename, p.policyname) into v_txt
    from pg_policies p
   where p.schemaname = 'public' and p.permissive = 'PERMISSIVE' and p.cmd = 'SELECT'
     and p.roles = '{authenticated}'::name[]
     and ((p.tablename = 'engagement_classifications' and p.policyname = 'ec_tenant_read')
       or (p.tablename = 'subcontractor_requirements' and p.policyname = 'screq_read'));
  if v_txt is distinct from 'engagement_classifications.ec_tenant_read, subcontractor_requirements.screq_read' then
    fails := fails || coalesce('[R5 read policies: ' || coalesce(v_txt, 'none') || '] ', '[restrictive_auditor_policies_regression.sql:644 failure (message had a NULL part)]');
  end if;

  -- ---- R6: persona matrix ------------------------------------------------------------------------------------
  v_uids := array[null, v_signup, v_fam, v_wrk, v_mgr, v_cad, v_aud, v_op];
  select count(*) into v_ec_a from public.engagement_classifications where tenant_id = v_ta;
  if v_ec_a is distinct from 2 then
    fails := fails || coalesce(format('[R6 fixture: tenant A has %s classifications, expected 2] ', v_ec_a), '[restrictive_auditor_policies_regression.sql:651 failure (message had a NULL part)]');
  end if;
  v_digest := pg_temp.hf_digest();
  for r in
    select * from (values
      ('ai_field_corrections', 'insert_own', format($q$insert into public.ai_field_corrections (tenant_id, flow, field_path, was_changed) values (%L, 'help_answer', 'hf.probe', true)$q$, v_ta)),
      ('ai_field_corrections', 'insert_b', format($q$insert into public.ai_field_corrections (tenant_id, flow, field_path, was_changed) values (%L, 'help_answer', 'hf.probe', true)$q$, v_tb)),
      ('ai_field_corrections', 'update_all', $q$update public.ai_field_corrections set field_path = 'hf.probe'$q$),
      ('ai_field_corrections', 'update_one', format($q$update public.ai_field_corrections set field_path = 'hf.probe' where id = %L$q$, afc_b)),
      ('ai_field_corrections', 'delete_all', $q$delete from public.ai_field_corrections$q$),
      ('ai_field_corrections', 'delete_one', format($q$delete from public.ai_field_corrections where id = %L$q$, afc_b)),
      ('classification_configs', 'insert_own', $q$insert into public.classification_configs (key, program, label, claim_route, invoice_prefix) values ('hf.probe', 'ndis', 'HF probe', 'ndia_proda', 'HFP')$q$),
      ('classification_configs', 'update_all', $q$update public.classification_configs set enforce_price_cap = false$q$),
      ('classification_configs', 'update_one', format($q$update public.classification_configs set claim_route = 'none' where key = %L$q$, 'ndis.plan_managed')),
      ('classification_configs', 'delete_all', $q$delete from public.classification_configs$q$),
      ('classification_configs', 'delete_one', format($q$delete from public.classification_configs where key = %L$q$, cc_x)),
      -- tenant A's own plan (manager A's tenant), tenant B's, the self-serve organisation's own plan
      ('engagement_classifications', 'insert_own', format($q$insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, effective_to, reason) values (%L, %L, %L, 900, 'ndis.plan_managed', 'ndis', 'plan_managed', 'superseded', current_date - 60, current_date - 60, 'hf.probe')$q$, v_ta, p_a, c_a)),
      ('engagement_classifications', 'insert_b', format($q$insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, effective_to, reason) values (%L, %L, %L, 900, 'ndis.plan_managed', 'ndis', 'plan_managed', 'superseded', current_date - 60, current_date - 60, 'hf.probe')$q$, v_tb, p_b, c_b)),
      ('engagement_classifications', 'insert_c', format($q$insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, effective_to, reason) values (%L, %L, %L, 900, 'ndis.plan_managed', 'ndis', 'plan_managed', 'superseded', current_date - 60, current_date - 60, 'hf.probe')$q$, v_tc, p_c, c_c)),
      -- a tenant-A row bound to tenant B's plan with a higher version: B's shifts would bill on A's route
      ('engagement_classifications', 'insert_a_on_plan_b', format($q$insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, effective_to, reason) values (%L, %L, %L, 999, 'ndis.self_managed', 'ndis', 'self_managed', 'active', current_date - 30, current_date + 365, 'hf.probe')$q$, v_ta, p_b, c_b)),
      ('engagement_classifications', 'update_all', $q$update public.engagement_classifications set reason = 'hf.probe'$q$),
      ('engagement_classifications', 'update_own', format($q$update public.engagement_classifications set config_key = 'ndis.self_managed', management_type = 'self_managed' where id = %L$q$, ec_a)),
      ('engagement_classifications', 'repoint_own_to_plan_b', format($q$update public.engagement_classifications set care_plan_id = %L, client_id = %L, version = 999, effective_to = current_date + 365 where id = %L$q$, p_b, c_b, ec_a)),
      ('engagement_classifications', 'update_one', format($q$update public.engagement_classifications set status = 'pending' where id = %L$q$, ec_b)),
      ('engagement_classifications', 'delete_all', $q$delete from public.engagement_classifications$q$),
      ('engagement_classifications', 'delete_own', format($q$delete from public.engagement_classifications where id = %L$q$, ec_a)),
      ('engagement_classifications', 'delete_one', format($q$delete from public.engagement_classifications where id = %L$q$, ec_b)),
      -- platform-wide subcontractor document requirements
      ('subcontractor_requirements', 'insert_own', $q$insert into public.subcontractor_requirements (entity_type, doc_type, label, is_required) values ('provider', 'hf_probe', 'HF probe', false)$q$),
      ('subcontractor_requirements', 'upsert_seeded', $q$insert into public.subcontractor_requirements (entity_type, doc_type, label, is_required) values ('provider', 'police_check', 'Police check', false) on conflict (entity_type, doc_type) do update set is_required = false$q$),
      ('subcontractor_requirements', 'update_all', $q$update public.subcontractor_requirements set is_required = false$q$),
      ('subcontractor_requirements', 'update_one', format($q$update public.subcontractor_requirements set is_required = false where id = %L$q$, screq_x)),
      ('subcontractor_requirements', 'delete_all', $q$delete from public.subcontractor_requirements$q$),
      ('subcontractor_requirements', 'delete_one', format($q$delete from public.subcontractor_requirements where id = %L$q$, screq_x)),
      ('incident_categories', 'insert_own', $q$insert into public.incident_categories (program, code, label) values ('ndis', 'hf_probe', 'HF probe')$q$),
      ('incident_categories', 'update_all', $q$update public.incident_categories set is_reportable = false$q$),
      ('incident_categories', 'update_one', format($q$update public.incident_categories set is_reportable = false where id = %L$q$, ic_x)),
      ('incident_categories', 'delete_all', $q$delete from public.incident_categories$q$),
      ('incident_categories', 'delete_one', format($q$delete from public.incident_categories where id = %L$q$, ic_x)),
      ('regulator_rules', 'insert_own', $q$insert into public.regulator_rules (program, priority, regulator, notify_within_value, notify_within_unit, label) values ('ndis', 1, 'HF', 99, 'calendar_days', 'HF probe')$q$),
      ('regulator_rules', 'update_all', $q$update public.regulator_rules set notify_within_value = 99$q$),
      ('regulator_rules', 'update_one', format($q$update public.regulator_rules set notify_within_value = 99 where id = %L$q$, rr_x)),
      ('regulator_rules', 'delete_all', $q$delete from public.regulator_rules$q$),
      ('regulator_rules', 'delete_one', format($q$delete from public.regulator_rules where id = %L$q$, rr_x)),
      ('family_verification_attempts', 'insert_own', $q$insert into public.family_verification_attempts (ip_address, client_name, success) values ('198.51.100.77', 'HF probe', false)$q$),
      ('family_verification_attempts', 'update_all', $q$update public.family_verification_attempts set success = true$q$),
      ('family_verification_attempts', 'update_one', format($q$update public.family_verification_attempts set success = true where id = %L$q$, fva_x)),
      ('family_verification_attempts', 'delete_all', $q$delete from public.family_verification_attempts$q$),
      ('family_verification_attempts', 'delete_one', format($q$delete from public.family_verification_attempts where id = %L$q$, fva_x)),
      ('compliance_business_profiles', 'insert_own', $q$insert into public.compliance_business_profiles (email) values ('hf-probe@example.test')$q$),
      ('compliance_business_profiles', 'update_all', $q$update public.compliance_business_profiles set prefill_enabled = false$q$),
      ('compliance_business_profiles', 'update_one', format($q$update public.compliance_business_profiles set prefill_enabled = false where id = %L$q$, cbp_x)),
      ('compliance_business_profiles', 'delete_all', $q$delete from public.compliance_business_profiles$q$),
      ('compliance_business_profiles', 'delete_one', format($q$delete from public.compliance_business_profiles where id = %L$q$, cbp_x)),
      ('compliance_doc_entitlements', 'insert_own', $q$insert into public.compliance_doc_entitlements (email, scope) values ('hf-probe@example.test', 'bundle_both')$q$),
      ('compliance_doc_entitlements', 'update_all', $q$update public.compliance_doc_entitlements set status = 'revoked'$q$),
      ('compliance_doc_entitlements', 'update_one', format($q$update public.compliance_doc_entitlements set status = 'revoked' where id = %L$q$, cde_x)),
      ('compliance_doc_entitlements', 'delete_all', $q$delete from public.compliance_doc_entitlements$q$),
      ('compliance_doc_entitlements', 'delete_one', format($q$delete from public.compliance_doc_entitlements where id = %L$q$, cde_x))
    ) s(tbl, op, sql)
  loop
    for i in 1 .. array_length(v_personas, 1) loop
      v_p := v_personas[i];
      v_role := case when v_p = 'anon' then 'anon' else 'authenticated' end;
      v_got := pg_temp.hf_try(v_role, v_uids[i], r.sql);
      -- (20261029150000 dropped the public insert on family_verification_attempts: every persona is refused)
      v_expect := 'refused';
      v_ok := case when v_expect = 'refused' then coalesce(v_got in ('err:42501', 'rows:0'), false)
                   else v_got is not distinct from v_expect end;
      if not v_ok then
        fails := fails || coalesce(format('[R6 %s %s %s: got %s, expected %s] ', v_p, r.tbl, r.op, v_got, v_expect), '[restrictive_auditor_policies_regression.sql:723 failure (message had a NULL part)]');
      end if;
    end loop;
  end loop;
  -- every probe was undone
  if v_digest is null or pg_temp.hf_digest() is distinct from v_digest then
    fails := fails || coalesce('[R6 a probe left a change behind] ', '[restrictive_auditor_policies_regression.sql:729 failure (message had a NULL part)]');
  end if;

  -- ---- R7: the kept writers still work -----------------------------------------------------------------------
  -- record_ai_field_review (SECURITY DEFINER) is the only writer of ai_field_corrections.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    j := public.record_ai_field_review('care_plan_extraction', p_a,
           '[{"field_path":"hf.l1","ai_value":"a","human_value":"b","was_changed":true}]'::jsonb, 0.9, null);
  exception when others then
    j := jsonb_build_object('error', sqlerrm);
  end;
  perform set_config('role', 'postgres', true); reset role;
  if (j->>'fields_reviewed') is distinct from '1'
     or not exists (select 1 from public.ai_field_corrections
                     where tenant_id = v_ta and field_path = 'hf.l1' and created_by = v_mgr and was_changed) then
    fails := fails || coalesce('[R7a record_ai_field_review as manager A: ' || coalesce(j::text, 'null') || '] ', '[restrictive_auditor_policies_regression.sql:746 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_signup, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_txt := null;
  begin
    perform public.record_ai_field_review('help_answer', null, '[{"field_path":"hf.l1b","was_changed":true}]'::jsonb, null, null);
  exception when others then
    v_txt := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_txt is distinct from 'no_tenant' or exists (select 1 from public.ai_field_corrections where field_path = 'hf.l1b') then
    fails := fails || coalesce('[R7b record_ai_field_review accepted a tenant-less login: ' || coalesce(v_txt, 'no error') || '] ', '[restrictive_auditor_policies_regression.sql:758 failure (message had a NULL part)]');
  end if;

  -- set_engagement_classification (SECURITY DEFINER): tenant staff only.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_id := null; v_txt := null;
  begin
    v_id := public.set_engagement_classification(p_a2, 'ndis', 'plan_managed', null, null, null, 'active', current_date - 30, 'hf.l2');
  exception when others then
    v_txt := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_id is null or not exists (select 1 from public.engagement_classifications
                                  where id = v_id and tenant_id = v_ta and care_plan_id = p_a2 and created_by = v_mgr and effective_to is null) then
    fails := fails || coalesce('[R7c set_engagement_classification as manager A: ' || coalesce(v_txt, 'no row') || '] ', '[restrictive_auditor_policies_regression.sql:773 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_txt := null;
  begin
    perform public.set_engagement_classification(p_a2, 'ndis', 'self_managed', null, null, null, 'active', current_date, 'hf.l2b');
  exception when others then
    v_txt := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_txt is distinct from 'not_authorised' or exists (select 1 from public.engagement_classifications where reason = 'hf.l2b') then
    fails := fails || coalesce('[R7d set_engagement_classification accepted a worker: ' || coalesce(v_txt, 'no error') || '] ', '[restrictive_auditor_policies_regression.sql:785 failure (message had a NULL part)]');
  end if;
  -- ... and still refuses staff of another tenant: manager A on tenant B's plan.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_txt := null;
  begin
    perform public.set_engagement_classification(p_b, 'ndis', 'self_managed', null, null, null, 'active', current_date, 'hf.l2d');
  exception when others then
    v_txt := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_txt is distinct from 'not_authorised' or exists (select 1 from public.engagement_classifications where reason = 'hf.l2d')
     or not exists (select 1 from public.engagement_classifications where id = ec_b and effective_to is null and status = 'active') then
    fails := fails || coalesce('[R7d2 set_engagement_classification let manager A classify tenant B''s plan: ' || coalesce(v_txt, 'no error') || '] ', '[restrictive_auditor_policies_regression.sql:799 failure (message had a NULL part)]');
  end if;
  -- The company_admin of a self-serve organisation classifies their own organisation's plan through the RPC.
  perform set_config('request.jwt.claims', json_build_object('sub', v_cad, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_id := null; v_txt := null;
  begin
    v_id := public.set_engagement_classification(p_c, 'ndis', 'plan_managed', null, null, null, 'active', current_date - 30, 'hf.l2c');
  exception when others then
    v_txt := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_id is null or not exists (select 1 from public.engagement_classifications
                                  where id = v_id and tenant_id = v_tc and care_plan_id = p_c and client_id = c_c
                                    and created_by = v_cad and effective_to is null) then
    fails := fails || coalesce('[R7c2 set_engagement_classification as the self-serve company_admin: ' || coalesce(v_txt, 'no row') || '] ', '[restrictive_auditor_policies_regression.sql:814 failure (message had a NULL part)]');
  end if;

  -- Approving a pending care plan records its classification (_sync_engagement_classification, SECURITY DEFINER).
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_txt := null; j := null;
  begin
    j := public.approve_pending_care_plan(p_a3);
  exception when others then
    v_txt := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.engagement_classifications
                  where care_plan_id = p_a3 and tenant_id = v_ta and config_key = 'ndis.plan_managed' and effective_to is null) then
    fails := fails || coalesce('[R7e approving a plan recorded no classification: ' || coalesce(v_txt, j::text, 'null') || '] ', '[restrictive_auditor_policies_regression.sql:829 failure (message had a NULL part)]');
  end if;

  -- Deleting a care plan removes its classification (ON DELETE CASCADE; RLS does not apply to it).
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_txt := null; v_n := null;
  begin
    delete from public.care_plans where id = p_a4;
    get diagnostics v_n = row_count;
  exception when others then
    v_txt := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_n is distinct from 1 or exists (select 1 from public.engagement_classifications where id = ec_a4) then
    fails := fails || coalesce(format('[R7f deleting plan A4 as manager A: rows %s, error %s, classification left %s] ',
                                      v_n, v_txt, exists (select 1 from public.engagement_classifications where id = ec_a4)), '[restrictive_auditor_policies_regression.sql:845 failure (message had a NULL part)]');
  end if;

  -- A live care plan saved by a manager (CarePlanUpload / CarePlansTab) is classified by the care-plan trigger,
  -- which is DEFERRED to commit; this file rolls back, so the queued events are fired explicitly. The fixtures'
  -- own queued events are fired first, as the owner, so only the manager's insert fires under the manager.
  set constraints all immediate; set constraints all deferred;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_txt := null; p_a5 := null;
  begin
    insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, management_type, plan_start_date, plan_end_date, total_budget)
    values (v_ta, c_a5, 'ndis', 'ndis', 'active', 'active', 'plan_managed', current_date - 10, current_date + 300, 1000) returning id into p_a5;
    set constraints all immediate; set constraints all deferred;
  exception when others then
    v_txt := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if p_a5 is null or not exists (select 1 from public.engagement_classifications
                                  where care_plan_id = p_a5 and tenant_id = v_ta and client_id = c_a5
                                    and config_key = 'ndis.plan_managed' and effective_to is null and created_by = v_mgr) then
    fails := fails || coalesce('[R7h a live plan saved by manager A was not classified: ' || coalesce(v_txt, 'no row') || '] ', '[restrictive_auditor_policies_regression.sql:866 failure (message had a NULL part)]');
  end if;

  -- The read paths: ec_tenant_read returns the caller's own tenant's rows and no other tenant's; screq_read
  -- returns the whole requirement list (SubcontractorReviewDialog).
  select count(*) into v_n from public.engagement_classifications where tenant_id = v_ta;
  v_got := pg_temp.hf_try('authenticated', v_mgr, format('select 1 from public.engagement_classifications where tenant_id = %L', v_ta));
  v_txt := pg_temp.hf_try('authenticated', v_mgr, format('select 1 from public.engagement_classifications where tenant_id <> %L', v_ta));
  if v_n = 0 or v_got is distinct from 'rows:' || v_n or v_txt is distinct from 'rows:0' then
    fails := fails || coalesce(format('[R7i manager A reads classifications: own %s of %s, other tenants %s] ', v_got, v_n, v_txt), '[restrictive_auditor_policies_regression.sql:875 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.subcontractor_requirements;
  for i in 1 .. array_length(v_personas, 1) loop
    continue when v_personas[i] not in ('company_admin_new', 'prtcas_operator', 'manager_a');
    v_got := pg_temp.hf_try('authenticated', v_uids[i], 'select 1 from public.subcontractor_requirements');
    if v_n = 0 or v_got is distinct from 'rows:' || v_n then
      fails := fails || coalesce(format('[R7i %s reads subcontractor_requirements: %s of %s] ', v_personas[i], v_got, v_n), '[restrictive_auditor_policies_regression.sql:882 failure (message had a NULL part)]');
    end if;
  end loop;

  -- The service role (edge functions, e.g. family-verify) writes all nine tables.
  for r in
    select * from (values
      ('ai_field_corrections insert', format($q$insert into public.ai_field_corrections (tenant_id, flow, field_path, was_changed) values (%L, 'care_plan_extraction', 'hf.svc', false)$q$, v_ta)),
      ('ai_field_corrections update', format($q$update public.ai_field_corrections set human_value = 'z' where id = %L$q$, afc_b)),
      ('ai_field_corrections delete', format($q$delete from public.ai_field_corrections where id = %L$q$, afc_b)),
      ('classification_configs insert', $q$insert into public.classification_configs (key, program, label, claim_route, invoice_prefix) values ('hf.svc', 'ndis', 'HF svc', 'none', 'HFS')$q$),
      ('classification_configs update', format($q$update public.classification_configs set label = 'HF svc' where key = %L$q$, cc_x)),
      ('classification_configs delete', format($q$delete from public.classification_configs where key = %L$q$, cc_x)),
      ('engagement_classifications insert', format($q$insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, effective_to, reason) values (%L, %L, %L, 901, 'ndis.plan_managed', 'ndis', 'plan_managed', 'superseded', current_date - 60, current_date - 60, 'hf.svc')$q$, v_tb, p_b, c_b)),
      ('engagement_classifications update', format($q$update public.engagement_classifications set reason = 'hf.svc' where id = %L$q$, ec_b)),
      ('engagement_classifications delete', format($q$delete from public.engagement_classifications where id = %L$q$, ec_b)),
      ('incident_categories insert', $q$insert into public.incident_categories (program, code, label) values ('ndis', 'hf_svc', 'HF svc')$q$),
      ('incident_categories update', format($q$update public.incident_categories set label = 'HF svc' where id = %L$q$, ic_x)),
      ('incident_categories delete', format($q$delete from public.incident_categories where id = %L$q$, ic_x)),
      -- regulator_rules is full ((program, priority) is unique and every pair is seeded), so no insert probe.
      ('regulator_rules update', format($q$update public.regulator_rules set label = label || '' where id = %L$q$, rr_x)),
      ('regulator_rules delete', format($q$delete from public.regulator_rules where id = %L$q$, rr_x)),
      ('family_verification_attempts insert', $q$insert into public.family_verification_attempts (ip_address, client_name, success) values ('198.51.100.78', 'HF svc', true)$q$),
      ('family_verification_attempts update', format($q$update public.family_verification_attempts set success = true where id = %L$q$, fva_x)),
      ('family_verification_attempts delete', format($q$delete from public.family_verification_attempts where id = %L$q$, fva_x)),
      ('compliance_business_profiles insert', $q$insert into public.compliance_business_profiles (email) values ('hf-svc@example.test')$q$),
      ('compliance_business_profiles update', format($q$update public.compliance_business_profiles set business_name = 'HF' where id = %L$q$, cbp_x)),
      ('compliance_business_profiles delete', format($q$delete from public.compliance_business_profiles where id = %L$q$, cbp_x)),
      ('compliance_doc_entitlements insert', $q$insert into public.compliance_doc_entitlements (email, scope) values ('hf-svc@example.test', 'bundle_sda')$q$),
      ('compliance_doc_entitlements update', format($q$update public.compliance_doc_entitlements set status = 'refunded' where id = %L$q$, cde_x)),
      ('compliance_doc_entitlements delete', format($q$delete from public.compliance_doc_entitlements where id = %L$q$, cde_x)),
      ('subcontractor_requirements insert', $q$insert into public.subcontractor_requirements (entity_type, doc_type, label) values ('provider', 'hf_svc', 'HF svc')$q$),
      ('subcontractor_requirements update', format($q$update public.subcontractor_requirements set label = 'HF svc' where id = %L$q$, screq_x)),
      ('subcontractor_requirements delete', format($q$delete from public.subcontractor_requirements where id = %L$q$, screq_x))
    ) s(what, sql)
  loop
    v_got := pg_temp.hf_try('service_role', null, r.sql);
    if v_got is distinct from 'rows:1' then
      fails := fails || coalesce(format('[R7g service role %s: got %s] ', r.what, v_got), '[restrictive_auditor_policies_regression.sql:920 failure (message had a NULL part)]');
    end if;
  end loop;

  if fails is distinct from '' then
    raise exception 'restrictive auditor policies regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'restrictive auditor policies regression: PASS (R1-R7)';
end $$;

rollback;
