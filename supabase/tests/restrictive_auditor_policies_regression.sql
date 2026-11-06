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
--   R3  catalog gate: no PERMISSIVE write policy for a client role (public/anon/authenticated) in public has a
--       trivially broad expression (empty, true, NOT current_user_is_auditor(), auth.uid() IS NOT NULL,
--       auth.role() = ..., one of those ORed with anything, or anything else that does not tie the row to the
--       caller), except the documented family_verification_attempts public insert. Positive control: the gate
--       lists planted broad policies and leaves a tenant-scoped one alone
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
--       compliance_doc_entitlements) are all refused, except the public insert on family_verification_attempts
--       (everyone but the auditor). engagement_classifications is probed in every tenant: tenant A's own plan,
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

-- R3 gate: PERMISSIVE write policies for a client role whose expression does not tie the row to the caller.
-- An expression ties the row when, once the trivial atoms are removed, it still calls auth.uid()/auth.jwt(), a
-- public function that (directly or through another function) reads them, or reads another RLS table (whose
-- own policies then apply to the caller). A trivial atom ORed with anything is broad as well (the gate does not
-- parse the boolean structure, so it flags the OR wherever it sits). `false` denies and is not broad.
create function pg_temp.hf_broad_write_policies()
returns table(tablename text, policyname text, cmd text, kind text, expr text)
language sql stable as $f$
  with recursive idf(proname) as (
    select p.proname::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosrc ~* 'auth\.(uid|jwt)\(\)|request\.jwt'
    union
    select p.proname::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace, idf
     where n.nspname = 'public' and p.prosrc ~* ('\m' || idf.proname || '\s*\(')
  ),
  pol as (
    select p.tablename::text t, p.policyname::text pn, p.cmd::text c, x.kind,
           regexp_replace(x.e, '\s+', ' ', 'g') e
      from pg_policies p
      cross join lateral (values
        ('using', case when p.cmd in ('UPDATE', 'DELETE', 'ALL') then coalesce(p.qual, '') end),
        ('check', case when p.cmd = 'INSERT' then coalesce(p.with_check, '')
                       when p.cmd in ('UPDATE', 'ALL') then coalesce(p.with_check, p.qual, '') end)
      ) x(kind, e)
     where p.schemaname = 'public' and p.permissive = 'PERMISSIVE'
       and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
       and x.e is not null
       and p.roles && array['public', 'anon', 'authenticated']::name[]
  ),
  stripped as (
    select pol.*,
      regexp_replace(regexp_replace(regexp_replace(e,
        'NOT (public\.)?current_user_is_auditor\(\)', '', 'gi'),
        '(\( ?SELECT auth\.uid\(\) AS uid\)|auth\.uid\(\)) IS NOT NULL', '', 'gi'),
        'auth\.role\(\) = ''[a-z_]+''::text', '', 'gi') r
    from pol
  )
  select s.t, s.pn, s.c, s.kind, s.e
    from stripped s
   where s.e !~* '^\(?\s*false\s*\)?$'
     and (
       -- a trivial atom on either side of an OR (an atom starts the expression or follows "(" or "OR ", so
       -- "x IS NOT TRUE) OR" is not one)
       s.e ~* ('\mOR \(*(NOT (public\.)?current_user_is_auditor\(\)|true\M|auth\.uid\(\) IS NOT NULL|'
               || 'SELECT auth\.uid\(\) AS uid\) IS NOT NULL|auth\.role\(\) = ''[a-z_]+''::text)')
       or s.e ~* ('(^|\()(NOT (public\.)?current_user_is_auditor\(\)|true|auth\.uid\(\) IS NOT NULL|'
                  || 'SELECT auth\.uid\(\) AS uid\) IS NOT NULL|auth\.role\(\) = ''[a-z_]+''::text)\)* OR\M')
       -- or nothing left that ties the row to the caller
       or (s.r !~* 'auth\.(uid|jwt)\(\)'
           and not exists (select 1 from idf where s.r ~* ('\m' || idf.proname || '\s*\('))
           and not exists (
             select 1 from regexp_matches(s.r, '(?:FROM|JOIN)\s+(?:public\.)?([a-z_][a-z0-9_]*)', 'gi') m(x)
               join pg_class c on c.relname = m.x[1] and c.relnamespace = 'public'::regnamespace and c.relrowsecurity))
     )
   order by 1, 2, 4;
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
    fails := fails || coalesce('[fixture: no seeded regulator_rules row or ndis.plan_managed config] ', '[restrictive_auditor_policies_regression.sql:241 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[R1 %s.%s is not RESTRICTIVE %s to authenticated with NOT current_user_is_auditor()] ', r.t, r.pn, r.c), '[restrictive_auditor_policies_regression.sql:258 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R2 PERMISSIVE auditor-block policies: ' || v_txt || '] ', '[restrictive_auditor_policies_regression.sql:272 failure (message had a NULL part)]');
  end if;

  -- ---- R3: catalog gate for trivially broad PERMISSIVE write policies ----------------------------------------
  -- Allowed: family_verification_attempts' public insert, risk-accepted in docs/security/security-definer-triage.md
  -- (HIGH 4) and pinned by plan_entitlement_regression P6. Anything else needs a scoped predicate.
  select string_agg(g.tablename || '.' || g.policyname || ' ' || g.cmd || '/' || g.kind || ' ' || g.expr, '; ') into v_txt
    from pg_temp.hf_broad_write_policies() g
   where (g.tablename, g.policyname) not in
         (('family_verification_attempts', 'Public can insert verification attempts (rate-limited via trigg'));
  if v_txt is not null then
    fails := fails || coalesce('[R3 broad PERMISSIVE write policies: ' || v_txt || '] ', '[restrictive_auditor_policies_regression.sql:283 failure (message had a NULL part)]');
  end if;
  -- positive control
  create table public.hf_gate_probe (id int primary key, tenant_id uuid);
  alter table public.hf_gate_probe enable row level security;
  create policy hf_probe_uid on public.hf_gate_probe for update to authenticated using (auth.uid() is not null);
  create policy hf_probe_auditor on public.hf_gate_probe for delete to authenticated using (not public.current_user_is_auditor());
  create policy hf_probe_true on public.hf_gate_probe for insert to anon with check (true);
  create policy hf_probe_tenant on public.hf_gate_probe for all to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
  create policy hf_probe_service on public.hf_gate_probe for all to service_role using (true) with check (true);
  create policy hf_probe_or on public.hf_gate_probe for delete to authenticated
    using (tenant_id = public.get_user_tenant_id(auth.uid()) or not public.current_user_is_auditor());
  select string_agg(distinct g.policyname, ',' order by g.policyname) into v_txt
    from pg_temp.hf_broad_write_policies() g where g.tablename = 'hf_gate_probe';
  if v_txt is distinct from 'hf_probe_auditor,hf_probe_or,hf_probe_true,hf_probe_uid' then
    fails := fails || coalesce('[R3 positive control: the gate listed ' || coalesce(v_txt, 'nothing') || ' on the probe table] ', '[restrictive_auditor_policies_regression.sql:299 failure (message had a NULL part)]');
  end if;
  drop table public.hf_gate_probe;

  -- ---- R4: the CI helper flags PERMISSIVE auditor-block policies ---------------------------------------------
  create table public.hf_gate_probe2 (id int primary key);
  alter table public.hf_gate_probe2 enable row level security;
  perform public._attach_auditor_write_block();
  if not exists (select 1 from pg_trigger where tgrelid = 'public.hf_gate_probe2'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[R4 fixture: _attach_auditor_write_block() did not attach the trigger] ', '[restrictive_auditor_policies_regression.sql:308 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'hf_gate_probe2') then
    fails := fails || coalesce('[R4a a trigger-protected table with no policies was reported] ', '[restrictive_auditor_policies_regression.sql:311 failure (message had a NULL part)]');
  end if;
  create policy auditor_no_update on public.hf_gate_probe2 for update to authenticated using (not public.current_user_is_auditor());
  if not exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'hf_gate_probe2') then
    fails := fails || coalesce('[R4b a PERMISSIVE auditor_no_update was not reported (the trigger hid it)] ', '[restrictive_auditor_policies_regression.sql:315 failure (message had a NULL part)]');
  end if;
  drop policy auditor_no_update on public.hf_gate_probe2;
  create policy auditor_no_insert on public.hf_gate_probe2 as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.hf_gate_probe2 as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.hf_gate_probe2 as restrictive for delete to authenticated using (not public.current_user_is_auditor());
  if exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'hf_gate_probe2') then
    fails := fails || coalesce('[R4c the table was still reported with RESTRICTIVE policies] ', '[restrictive_auditor_policies_regression.sql:322 failure (message had a NULL part)]');
  end if;
  create policy hf_block_writes on public.hf_gate_probe2 for delete to authenticated using (not public.current_user_is_auditor());
  if not exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'hf_gate_probe2') then
    fails := fails || coalesce('[R4d a PERMISSIVE NOT current_user_is_auditor() policy under another name was not reported] ', '[restrictive_auditor_policies_regression.sql:326 failure (message had a NULL part)]');
  end if;
  drop table public.hf_gate_probe2;
  select string_agg(m.tablename, ', ' order by m.tablename) into v_txt
    from public._tables_missing_auditor_block() m
   where m.tablename <> all(array['audit_logs', 'audit_results', 'audit_section_reviews', 'auditor_assignments']);
  if v_txt is not null then
    fails := fails || coalesce('[R4e the helper reports ' || v_txt || '] ', '[restrictive_auditor_policies_regression.sql:333 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public._tables_missing_auditor_block()', 'execute')
     or has_function_privilege('anon', 'public._tables_missing_auditor_block()', 'execute') then
    fails := fails || coalesce('[R4f the helper is callable by a client role] ', '[restrictive_auditor_policies_regression.sql:337 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[R5 %s has client write policies: %s] ', r.t, v_txt), '[restrictive_auditor_policies_regression.sql:349 failure (message had a NULL part)]');
    end if;
    select string_agg(g.grantee || ':' || g.privilege_type, ', ' order by g.grantee, g.privilege_type) into v_txt
      from information_schema.role_table_grants g
     where g.table_schema = 'public' and g.table_name = r.t
       and g.grantee in ('PUBLIC', 'anon', 'authenticated') and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');
    if v_txt is not null then
      fails := fails || coalesce(format('[R5 %s grants client writes: %s] ', r.t, v_txt), '[restrictive_auditor_policies_regression.sql:356 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R5 read policies: ' || coalesce(v_txt, 'none') || '] ', '[restrictive_auditor_policies_regression.sql:367 failure (message had a NULL part)]');
  end if;

  -- ---- R6: persona matrix ------------------------------------------------------------------------------------
  v_uids := array[null, v_signup, v_fam, v_wrk, v_mgr, v_cad, v_aud, v_op];
  select count(*) into v_ec_a from public.engagement_classifications where tenant_id = v_ta;
  if v_ec_a is distinct from 2 then
    fails := fails || coalesce(format('[R6 fixture: tenant A has %s classifications, expected 2] ', v_ec_a), '[restrictive_auditor_policies_regression.sql:374 failure (message had a NULL part)]');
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
      v_expect := case
        -- kept: the documented public insert on family_verification_attempts (the auditor is still blocked)
        when r.tbl = 'family_verification_attempts' and r.op = 'insert_own' and v_p <> 'auditor' then 'rows:1'
        else 'refused' end;
      v_ok := case when v_expect = 'refused' then coalesce(v_got in ('err:42501', 'rows:0'), false)
                   else v_got is not distinct from v_expect end;
      if not v_ok then
        fails := fails || coalesce(format('[R6 %s %s %s: got %s, expected %s] ', v_p, r.tbl, r.op, v_got, v_expect), '[restrictive_auditor_policies_regression.sql:448 failure (message had a NULL part)]');
      end if;
    end loop;
  end loop;
  -- every probe was undone
  if v_digest is null or pg_temp.hf_digest() is distinct from v_digest then
    fails := fails || coalesce('[R6 a probe left a change behind] ', '[restrictive_auditor_policies_regression.sql:454 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R7a record_ai_field_review as manager A: ' || coalesce(j::text, 'null') || '] ', '[restrictive_auditor_policies_regression.sql:471 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R7b record_ai_field_review accepted a tenant-less login: ' || coalesce(v_txt, 'no error') || '] ', '[restrictive_auditor_policies_regression.sql:483 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R7c set_engagement_classification as manager A: ' || coalesce(v_txt, 'no row') || '] ', '[restrictive_auditor_policies_regression.sql:498 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R7d set_engagement_classification accepted a worker: ' || coalesce(v_txt, 'no error') || '] ', '[restrictive_auditor_policies_regression.sql:510 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R7d2 set_engagement_classification let manager A classify tenant B''s plan: ' || coalesce(v_txt, 'no error') || '] ', '[restrictive_auditor_policies_regression.sql:524 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R7c2 set_engagement_classification as the self-serve company_admin: ' || coalesce(v_txt, 'no row') || '] ', '[restrictive_auditor_policies_regression.sql:539 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R7e approving a plan recorded no classification: ' || coalesce(v_txt, j::text, 'null') || '] ', '[restrictive_auditor_policies_regression.sql:554 failure (message had a NULL part)]');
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
                                      v_n, v_txt, exists (select 1 from public.engagement_classifications where id = ec_a4)), '[restrictive_auditor_policies_regression.sql:569 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R7h a live plan saved by manager A was not classified: ' || coalesce(v_txt, 'no row') || '] ', '[restrictive_auditor_policies_regression.sql:591 failure (message had a NULL part)]');
  end if;

  -- The read paths: ec_tenant_read returns the caller's own tenant's rows and no other tenant's; screq_read
  -- returns the whole requirement list (SubcontractorReviewDialog).
  select count(*) into v_n from public.engagement_classifications where tenant_id = v_ta;
  v_got := pg_temp.hf_try('authenticated', v_mgr, format('select 1 from public.engagement_classifications where tenant_id = %L', v_ta));
  v_txt := pg_temp.hf_try('authenticated', v_mgr, format('select 1 from public.engagement_classifications where tenant_id <> %L', v_ta));
  if v_n = 0 or v_got is distinct from 'rows:' || v_n or v_txt is distinct from 'rows:0' then
    fails := fails || coalesce(format('[R7i manager A reads classifications: own %s of %s, other tenants %s] ', v_got, v_n, v_txt), '[restrictive_auditor_policies_regression.sql:600 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.subcontractor_requirements;
  for i in 1 .. array_length(v_personas, 1) loop
    continue when v_personas[i] not in ('company_admin_new', 'prtcas_operator', 'manager_a');
    v_got := pg_temp.hf_try('authenticated', v_uids[i], 'select 1 from public.subcontractor_requirements');
    if v_n = 0 or v_got is distinct from 'rows:' || v_n then
      fails := fails || coalesce(format('[R7i %s reads subcontractor_requirements: %s of %s] ', v_personas[i], v_got, v_n), '[restrictive_auditor_policies_regression.sql:607 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[R7g service role %s: got %s] ', r.what, v_got), '[restrictive_auditor_policies_regression.sql:645 failure (message had a NULL part)]');
    end if;
  end loop;

  if fails is distinct from '' then
    raise exception 'restrictive auditor policies regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'restrictive auditor policies regression: PASS (R1-R7)';
end $$;

rollback;
