-- 20261029152000_external_ids_and_audit_ties: external ids are server-only, start_approval_workflow checks its
-- subject's tenant, compliance purchases are not client-written, and a client audit row is the caller's own. Runs in
-- CI against a database built from migrations; everything is rolled back.
--
-- Personas (fixtures below): anon; a tenant-less self-signup; a family-portal login and a client-portal login of
-- tenant A (tenant-less, as portal-invite leaves them); a partner of tenant A; the owner of a business entity
-- registered by A (tenant-less); worker A (employee row in A); manager A; company_admin A; a PRTCAS operator
-- (company_admin of the platform tenant); an auditor assigned to tenant A; manager B, worker B and company_admin B.
--
-- Pins:
--   E1  basiq_connections (abuse F1): no persona inserts a connection or re-points one to another Basiq user or
--       connection (a privilege refusal); disconnectBasiq's update (status 'disconnected' + updated_at) still works
--       for tenant A's members and for no one else; a connection cannot be switched back on by a client; a bank
--       account of A cannot be linked to B's connection
--   E2  profiles: no persona sets its own basiq_user_id (update or self-insert) or rewrites id / tenant_id / created_at;
--       every persona with a login still saves its full_name + updated_at and its avatar_url as Settings.tsx does
--       (the auditor's write is refused by its own trigger, as before); no one edits another login's profile; an
--       orphaned login still recreates its tenant-less profile
--   E3  subscriptions' Stripe ids (kind external, guarded by subscriptions_guard_billing): no persona writes a row
--       carrying a Stripe id - tenant A's members are refused by the guard itself; the customer contract
--       (Subscriptions.tsx) still saves
--   E4  every other external id in the reference map, as every persona, INSERT and UPDATE: refused by privilege
--   E5  the gate's G6 (planted, rolled back): an external id a client may write is listed (granted to authenticated,
--       or to anon only; a guard trigger on some columns only, firing after, per statement or on UPDATE only, disabled,
--       or naming another function; a missing column or table); a revoked one and one behind a proper guard are not;
--       today's catalog lists nothing new. G7 (after the A block): an audit_logs restrictive policy that ORs the
--       action refusal away or inverts it is listed; with the migration's policy nothing is
--   A   audit_logs: no persona inserts a row as another login or as nobody, or with any server-only action name
--       (each of them, as manager A); every persona with a tenant still logs its own row as logAudit /
--       logAuditAction do, RosteringTab's override row, the shared names and the offline replay of its own queued
--       rows (under the offline queue's real names) still insert; a replay batch carrying another login's row is
--       refused whole; the constant holds no insert_ / update_<table> name (A11); the service role and
--       SECURITY DEFINER code still write server-only actions; every literal action a definer function inserts is
--       server-only or one of the shared names, and so are the names definer writers build with CASE or a prefix,
--       insert in a shape that scan cannot parse, or no longer write, and the edge writers' names (A10); every name
--       in the constant is pinned by the scan or by A10 (A12); no client-written name is server-only; the policy
--       depends on auth.uid() and the constant
--   S   start_approval_workflow (abuse F2): manager A cannot start an approval on tenant B's client, invoice, shift,
--       care plan, incident, expense, leave request, restrictive practice or change request, nor can any persona on
--       B's client; an unmapped type, a NULL or unknown id is refused; manager A still starts each type the app
--       starts on A's own rows, worker A its expense, manager B on B's client; a mapped type without a workflow
--       still returns NULL; request_service_change still routes a change request into the engine
--   P   compliance_doc_purchases (ST-1): no persona records a purchase ('completed', amount 0) or edits one, and no
--       persona downloads the paid document without a purchase; a purchase the service role records still opens
--       the download for its tenant only
--   C   catalog: the grants and policies the migration sets, the definer's and the constant's grants

\set ON_ERROR_STOP on
begin;

create temp table ex_ctx (k text primary key, v uuid) on commit drop;
create temp table ex_persona (k text primary key, uid uuid, role text, tenant uuid) on commit drop;
create temp table ex_fail (msg text not null) on commit drop;
create temp table ex_res (label text, got text, expect text) on commit drop;

-- Runs one statement as a role and login, then undoes it. Returns 'rows:<n>', 'val:<first column>' (p_val) or
-- 'err:<sqlstate>[:perm|:rls|:billing|:auditor]' - which refusal it was: a missing privilege, RLS, the subscriptions
-- billing guard, the auditor read-only trigger.
create function pg_temp.ex_try(p_role text, p_uid uuid, p_sql text, p_val boolean default false) returns text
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
         else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  begin
    if p_val then
      execute p_sql into v_out;
      raise exception using errcode = 'P0001', message = 'ex_undo', detail = 'val:' || coalesce(v_out, '<null>');
    end if;
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'ex_undo', detail = 'rows:' || n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'ex_undo' then
      v := v_detail;
    else
      v := 'err:' || v_state || case
             when v_msg like 'permission denied%' then ':perm'
             when v_msg like '%row-level security%' then ':rls'
             when v_msg = 'billing_row_forbidden' then ':billing'
             when v_msg like 'auditor_read_only%' then ':auditor'
             else '' end;
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- 'refused': a 42501 of any kind or nothing touched; 'denied': a missing privilege; 'uuid': a value that is a uuid
create function pg_temp.ex_check(p_label text, p_got text, p_expect text) returns void
language plpgsql as $f$
declare
  v_ok boolean;
begin
  v_ok := case p_expect
            when 'refused' then coalesce(p_got like 'err:42501%' or p_got = 'rows:0', false)
            when 'denied' then coalesce(p_got = 'err:42501:perm', false)
            when 'uuid' then coalesce(p_got ~ '^val:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false)
            else p_got is not distinct from p_expect end;
  insert into ex_res values (p_label, p_got, p_expect);
  if not v_ok then
    insert into ex_fail values (format('[%s: got %s, expected %s]', p_label, coalesce(p_got, '<null>'), p_expect));
  end if;
end $f$;

create function pg_temp.ex_id(p_k text) returns uuid language sql stable as $f$ select v from ex_ctx where k = p_k $f$;

-- request_service_change, then the request's state as the caller sees it (one probe; a public function so the
-- persona can call it; dropped with the suite's rollback)
create function public.ex_scr(p_client uuid) returns text
language plpgsql as $f$
declare
  v_id uuid;
begin
  v_id := public.request_service_change(_client_id => p_client, _request_type => 'increase_hours',
                                        _requested_value => 'Two more hours a week');
  return (select s.status || ':' || (s.approval_instance_id is not null)::text from public.service_change_requests s where s.id = v_id);
end $f$;

do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_ta uuid; v_tb uuid; v_tp uuid;
  v_signup uuid := gen_random_uuid(); v_fam uuid := gen_random_uuid(); v_cli uuid := gen_random_uuid();
  v_par uuid := gen_random_uuid(); v_ent uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid();
  v_mgr uuid := gen_random_uuid(); v_cad uuid := gen_random_uuid(); v_op uuid := gen_random_uuid();
  v_aud uuid := gen_random_uuid(); v_mgr_b uuid := gen_random_uuid(); v_wrk_b uuid := gen_random_uuid();
  v_cad_b uuid := gen_random_uuid(); v_orphan uuid := gen_random_uuid();
  c_a uuid; c_b uuid; e_a uuid; e_b uuid; be_a uuid; v_id uuid;
  v_side text; v_t uuid; v_c uuid; v_e uuid;
  v_doc uuid; v_path text;
begin
  insert into public.tenants (name, slug, plan) values ('EX A', 'exa-' || v_tag, 'business') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('EX B', 'exb-' || v_tag, 'business') returning id into v_tb;
  select id into v_tp from public.tenants where is_platform is true order by created_at limit 1;
  if v_tp is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-ex-' || v_tag, 'enterprise', true)
    returning id into v_tp;
  end if;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'ex-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_signup, v_fam, v_cli, v_par, v_ent, v_wrk, v_mgr, v_cad, v_op, v_aud, v_mgr_b, v_wrk_b, v_cad_b, v_orphan]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_signup, null, 'EX Signup'), (v_fam, null, 'EX Family'), (v_cli, null, 'EX Client'), (v_par, v_ta, 'EX Partner'),
    (v_ent, null, 'EX Entity owner'), (v_wrk, v_ta, 'EX Worker A'), (v_mgr, v_ta, 'EX Manager A'),
    (v_cad, v_ta, 'EX Company admin A'), (v_op, v_tp, 'EX PRTCAS operator'), (v_aud, v_ta, 'EX Auditor'),
    (v_mgr_b, v_tb, 'EX Manager B'), (v_wrk_b, v_tb, 'EX Worker B'), (v_cad_b, v_tb, 'EX Company admin B')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  -- an orphaned login (its profile cascaded away) for the self-insert probes
  delete from public.profiles where id = v_orphan;
  insert into public.user_roles (user_id, role) values
    (v_fam, 'family'), (v_cli, 'client'), (v_par, 'partner'), (v_ent, 'provider'), (v_wrk, 'employee'), (v_mgr, 'manager'),
    (v_cad, 'company_admin'), (v_op, 'company_admin'), (v_aud, 'auditor'), (v_mgr_b, 'manager'), (v_wrk_b, 'employee'),
    (v_cad_b, 'company_admin')
    on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, user_id) values (v_ta, 'EX Client A', 'ndis', v_cli) returning id into c_a;
  insert into public.clients (tenant_id, name, segment) values (v_tb, 'EX Client B', 'ndis') returning id into c_b;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_wrk, 'EX Worker A', true) returning id into e_a;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_tb, v_wrk_b, 'EX Worker B', true) returning id into e_b;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_ta, c_a, (select email from auth.users where id = v_fam), 'EX Family', 'Mother', true, v_fam);
  insert into ex_ctx values ('ta', v_ta), ('tb', v_tb), ('tp', v_tp), ('client_a', c_a), ('client_b', c_b),
    ('employee_a', e_a), ('employee_b', e_b), ('orphan', v_orphan);

  set local session_replication_role = replica;
  insert into public.business_entities (tenant_id, entity_type, legal_name, referred_by_tenant_id, status)
  values (v_ta, 'subcontractor', 'EX Entity A', v_ta, 'active') returning id into be_a;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (be_a, v_ent, 'owner', true);
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_aud, v_ta, v_cad, 'active', v_op, now());

  -- the rows each probe names, one in tenant A and one in tenant B
  foreach v_side in array array['a', 'b'] loop
    v_t := case v_side when 'a' then v_ta else v_tb end;
    v_c := case v_side when 'a' then c_a else c_b end;
    v_e := case v_side when 'a' then e_a else e_b end;
    insert into public.care_plans (tenant_id, client_id) values (v_t, v_c) returning id into v_id;
    insert into ex_ctx values ('care_plan_' || v_side, v_id);
    insert into public.incidents (tenant_id, client_id, description) values (v_t, v_c, 'EX incident') returning id into v_id;
    insert into ex_ctx values ('incident_' || v_side, v_id);
    insert into public.invoices (tenant_id, invoice_number, billing_client_id) values (v_t, 'EX-' || v_side || '-' || v_tag, v_c) returning id into v_id;
    insert into ex_ctx values ('invoice_' || v_side, v_id);
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time)
    values (v_t, v_c, current_date + 30, '09:00', '11:00') returning id into v_id;
    insert into ex_ctx values ('shift_' || v_side, v_id);
    insert into public.expenses (tenant_id, employee_id, description, amount) values (v_t, v_e, 'EX expense', 12) returning id into v_id;
    insert into ex_ctx values ('expense_' || v_side, v_id);
    insert into public.leave_requests (tenant_id, employee_id, start_date, end_date) values (v_t, v_e, current_date + 40, current_date + 41)
    returning id into v_id;
    insert into ex_ctx values ('leave_' || v_side, v_id);
    insert into public.restrictive_practice_authorisations (tenant_id, client_id, practice_type, description)
    values (v_t, v_c, 'environmental', 'EX practice') returning id into v_id;
    insert into ex_ctx values ('restrictive_practice_' || v_side, v_id);
    insert into public.service_change_requests (tenant_id, client_id, request_type, requested_value)
    values (v_t, v_c, 'increase_hours', 'EX') returning id into v_id;
    insert into ex_ctx values ('service_change_request_' || v_side, v_id);
    insert into public.basiq_connections (tenant_id, basiq_user_id, connection_id, status)
    values (v_t, 'bu-' || v_side || '-' || v_tag, 'bc-' || v_side || '-' || v_tag, 'active') returning id into v_id;
    insert into ex_ctx values ('basiq_' || v_side, v_id);
    insert into public.bank_accounts (tenant_id, account_name, basiq_connection_id) values (v_t, 'EX account', v_id) returning id into v_id;
    insert into ex_ctx values ('bank_account_' || v_side, v_id);
    -- a customer contract (no billing state): Subscriptions.tsx's row
    insert into public.subscriptions (tenant_id, name, status, recurring_amount) values (v_t, 'EX contract', 'active', 50) returning id into v_id;
    insert into ex_ctx values ('contract_' || v_side, v_id);
    -- an active workflow for every type the app starts (and 'client' / 'invoice' / 'shift', which the map also has)
    insert into public.approval_workflows (tenant_id, entity_type, name, steps, active)
    select v_t, t, 'EX ' || t, '[{"key": "s1", "label": "Check", "approver_role": "manager"}]'::jsonb, true
      from unnest(array['client', 'invoice', 'shift', 'care_plan', 'incident', 'expense', 'leave', 'restrictive_practice',
                        'service_change_request', 'general']) t;
  end loop;
  -- a disconnected connection of A (a client may not switch it back on)
  insert into public.basiq_connections (tenant_id, basiq_user_id, connection_id, status)
  values (v_ta, 'bu-a2-' || v_tag, 'bc-a2-' || v_tag, 'disconnected') returning id into v_id;
  insert into ex_ctx values ('basiq_a_off', v_id);
  -- a paid compliance document and its file; tenants A and B are registered providers, whose company admins see the
  -- compliance library (is_registered_provider_admin)
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_ta, 'ndis', 'registered', now()), (v_tb, 'ndis', 'registered', now());
  v_path := 'ex-' || v_tag || '/policy.pdf';
  insert into public.compliance_documents (title, module, price_aud, file_path) values ('EX policy', 'core', 99, v_path) returning id into v_doc;
  insert into ex_ctx values ('doc', v_doc);
  insert into storage.objects (bucket_id, name) values ('compliance-docs', v_path);
  set local session_replication_role = origin;

  insert into ex_persona values ('anon', null, 'anon', null), ('signup', v_signup, 'authenticated', null),
    ('family', v_fam, 'authenticated', null), ('client', v_cli, 'authenticated', null),
    ('partner', v_par, 'authenticated', v_ta), ('entity', v_ent, 'authenticated', null),
    ('worker_a', v_wrk, 'authenticated', v_ta), ('manager_a', v_mgr, 'authenticated', v_ta),
    ('company_admin_a', v_cad, 'authenticated', v_ta), ('prtcas_operator', v_op, 'authenticated', v_tp),
    ('auditor', v_aud, 'authenticated', v_ta), ('manager_b', v_mgr_b, 'authenticated', v_tb),
    ('worker_b', v_wrk_b, 'authenticated', v_tb), ('company_admin_b', v_cad_b, 'authenticated', v_tb);
end $$;

-- ---- E: external ids ------------------------------------------------------------------------------------------
do $$
declare
  p record;
  m record;
  v_cab text := (select pg_temp.ex_id('basiq_a')::text);
  v_got text;
  v_tag text := (select substr(connection_id, 6) from public.basiq_connections where id = pg_temp.ex_id('basiq_b'));
  v_bu_b text := (select basiq_user_id from public.basiq_connections where id = pg_temp.ex_id('basiq_b'));
  v_bc_b text := (select connection_id from public.basiq_connections where id = pg_temp.ex_id('basiq_b'));
  v_n int := 0;
begin
  for p in select * from ex_persona order by k loop
    -- E1 basiq_connections
    perform pg_temp.ex_check('E1 insert a connection to B''s Basiq user as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format('insert into public.basiq_connections (tenant_id, basiq_user_id, connection_id) values (%L, %L, %L)',
        coalesce(p.tenant, pg_temp.ex_id('ta')), v_bu_b, v_bc_b)), 'denied');
    perform pg_temp.ex_check('E1 re-point A''s connection to B''s Basiq user as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format('update public.basiq_connections set basiq_user_id = %L where id = %L', v_bu_b, v_cab)), 'denied');
    perform pg_temp.ex_check('E1 re-point A''s connection to B''s connection as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format('update public.basiq_connections set connection_id = %L where id = %L', v_bc_b, v_cab)), 'denied');
    perform pg_temp.ex_check('E1 switch A''s disconnected connection back on as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format('update public.basiq_connections set status = %L, updated_at = now() where id = %L',
        'active', pg_temp.ex_id('basiq_a_off'))), 'refused');
    -- disconnectBasiq (src/lib/basiq-sync.ts): tenant A's members (the FOR ALL tenant policy), the auditor excepted
    v_got := pg_temp.ex_try(p.role, p.uid, format('update public.basiq_connections set status = %L, updated_at = now() where id = %L',
      'disconnected', v_cab));
    perform pg_temp.ex_check('E1 disconnectBasiq on A''s connection as ' || p.k, v_got,
      case when p.k in ('partner', 'worker_a', 'manager_a', 'company_admin_a') then 'rows:1' else 'refused' end);
    perform pg_temp.ex_check('E1 link A''s bank account to B''s connection as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format('update public.bank_accounts set basiq_connection_id = %L where id = %L',
        pg_temp.ex_id('basiq_b'), pg_temp.ex_id('bank_account_a'))), 'refused');

    -- E2 profiles
    if p.uid is null then
      perform pg_temp.ex_check('E2 anon updates a profile', pg_temp.ex_try(p.role, p.uid,
        format('update public.profiles set full_name = %L', 'x')), 'denied');
    else
      perform pg_temp.ex_check('E2 set own basiq_user_id as ' || p.k, pg_temp.ex_try(p.role, p.uid,
        format('update public.profiles set basiq_user_id = %L where id = %L', v_bu_b, p.uid)), 'denied');
      perform pg_temp.ex_check('E2 rewrite own tenant_id (same value) as ' || p.k, pg_temp.ex_try(p.role, p.uid,
        format('update public.profiles set tenant_id = tenant_id where id = %L', p.uid)), 'denied');
      perform pg_temp.ex_check('E2 rewrite own id as ' || p.k, pg_temp.ex_try(p.role, p.uid,
        format('update public.profiles set id = id where id = %L', p.uid)), 'denied');
      perform pg_temp.ex_check('E2 rewrite own created_at as ' || p.k, pg_temp.ex_try(p.role, p.uid,
        format('update public.profiles set created_at = now() where id = %L', p.uid)), 'denied');
      -- Settings.tsx handleSaveProfile / handleAvatarUpload
      perform pg_temp.ex_check('E2 Settings saves full_name + updated_at as ' || p.k, pg_temp.ex_try(p.role, p.uid,
        format('update public.profiles set full_name = %L, updated_at = %L where id = %L', 'EX renamed', now(), p.uid)),
        case when p.k = 'auditor' then 'err:42501:auditor' else 'rows:1' end);
      perform pg_temp.ex_check('E2 Settings saves avatar_url as ' || p.k, pg_temp.ex_try(p.role, p.uid,
        format('update public.profiles set avatar_url = %L where id = %L', 'storage://avatars/' || p.uid || '/avatar.png', p.uid)),
        case when p.k = 'auditor' then 'err:42501:auditor' else 'rows:1' end);
      if p.k <> 'worker_b' then
        perform pg_temp.ex_check('E2 edit another login''s profile as ' || p.k, pg_temp.ex_try(p.role, p.uid,
          format('update public.profiles set full_name = %L where id = %L', 'x', (select uid from ex_persona where k = 'worker_b'))), 'refused');
      end if;
    end if;

    -- E3 subscriptions' Stripe ids: refused for everyone; for tenant A's members by the billing guard itself
    v_got := pg_temp.ex_try(p.role, p.uid, format('insert into public.subscriptions (tenant_id, name, status, stripe_customer_id) values (%L, %L, %L, %L)',
      coalesce(p.tenant, pg_temp.ex_id('ta')), 'EX forged', 'draft', 'cus_ex_' || v_tag));
    perform pg_temp.ex_check('E3 insert a row with a Stripe customer as ' || p.k, v_got,
      case when p.k in ('partner', 'worker_a', 'manager_a', 'company_admin_a', 'manager_b', 'worker_b', 'company_admin_b', 'prtcas_operator')
           then 'err:42501:billing' else 'refused' end);
    v_got := pg_temp.ex_try(p.role, p.uid, format('update public.subscriptions set stripe_subscription_id = %L where id = %L',
      'sub_ex_' || v_tag, pg_temp.ex_id('contract_a')));
    perform pg_temp.ex_check('E3 put a Stripe subscription on A''s contract as ' || p.k, v_got,
      case when p.k in ('partner', 'worker_a', 'manager_a', 'company_admin_a') then 'err:42501:billing' else 'refused' end);

    -- E4 every other external id: no INSERT or UPDATE privilege
    for m in select * from public._tie_reference_map() x where x.kind = 'external' and x.update_mode is null order by 1, 2 loop
      perform pg_temp.ex_check(format('E4 insert %s.%s as %s', m.tbl, m.col, p.k),
        pg_temp.ex_try(p.role, p.uid, format('insert into %s (%I) values (null)', m.tbl, m.col)), 'denied');
      perform pg_temp.ex_check(format('E4 update %s.%s as %s', m.tbl, m.col, p.k),
        pg_temp.ex_try(p.role, p.uid, format('update %s set %I = null', m.tbl, m.col)), 'denied');
      v_n := v_n + 1;
    end loop;
  end loop;
  if v_n < 14 * 18 then
    insert into ex_fail values (format('[E4 only %s external-id probes per command ran (expected 18 columns x 14 personas)]', v_n));
  end if;

  -- E2 the self-insert: the orphaned login recreates its tenant-less profile, never with a Basiq id
  perform pg_temp.ex_check('E2 orphaned login recreates its profile',
    pg_temp.ex_try('authenticated', pg_temp.ex_id('orphan'), format('insert into public.profiles (id, full_name) values (%L, %L)',
      pg_temp.ex_id('orphan'), 'EX again')), 'rows:1');
  perform pg_temp.ex_check('E2 orphaned login recreates its profile with a Basiq user',
    pg_temp.ex_try('authenticated', pg_temp.ex_id('orphan'), format('insert into public.profiles (id, full_name, basiq_user_id) values (%L, %L, %L)',
      pg_temp.ex_id('orphan'), 'EX again', v_bu_b)), 'denied');
  -- E3 the customer contract still saves (Subscriptions.tsx: name, recurring_interval, recurring_amount, start_date)
  perform pg_temp.ex_check('E3 Subscriptions.tsx saves a customer contract as company_admin_a',
    pg_temp.ex_try('authenticated', (select uid from ex_persona where k = 'company_admin_a'),
      format('insert into public.subscriptions (name, recurring_interval, recurring_amount, start_date, tenant_id) values (%L, %L, 120, current_date, %L)',
        'EX cleaning', 'monthly', pg_temp.ex_id('ta'))), 'rows:1');
  perform pg_temp.ex_check('E3 Subscriptions.tsx cancels a customer contract as company_admin_a',
    pg_temp.ex_try('authenticated', (select uid from ex_persona where k = 'company_admin_a'),
      format('update public.subscriptions set status = %L where id = %L', 'cancelled', pg_temp.ex_id('contract_a'))), 'rows:1');
  -- the map's external ids: the Basiq identity columns are among them
  if (select count(*) from public._tie_reference_map() x where x.kind = 'external'
       and (x.tbl, x.col) in (('public.basiq_connections', 'basiq_user_id'), ('public.basiq_connections', 'connection_id'),
                              ('public.profiles', 'basiq_user_id'), ('public.subscriptions', 'stripe_customer_id'),
                              ('public.subscriptions', 'stripe_subscription_id'))) is distinct from 5::bigint then
    insert into ex_fail values ('[E4 the reference map does not list the Basiq and Stripe ids as external]');
  end if;
end $$;

-- ---- E5: the gate's G6 and G7, planted shapes (rolled back with the suite) -------------------------------------
create table public.ex_g6_open (id uuid primary key, ext_ref text);
create table public.ex_g6_closed (id uuid primary key, ext_ref text);
create table public.ex_g6_guard (id uuid primary key, ext_ref text);
create table public.ex_g6_guard_cols (id uuid primary key, ext_ref text);
create table public.ex_g6_guard_off (id uuid primary key, ext_ref text);
create table public.ex_g6_guard_other (id uuid primary key, ext_ref text);
create table public.ex_g6_guard_upd (id uuid primary key, ext_ref text);
create table public.ex_g6_guard_after (id uuid primary key, ext_ref text);
create table public.ex_g6_guard_stmt (id uuid primary key, ext_ref text);
create table public.ex_g6_anon (id uuid primary key, ext_ref text);
create function public.ex_g6_guard_fn() returns trigger language plpgsql as $f$ begin return new; end $f$;
create function public.ex_g6_other_fn() returns trigger language plpgsql as $f$ begin return new; end $f$;
grant insert, update on public.ex_g6_open, public.ex_g6_guard, public.ex_g6_guard_cols, public.ex_g6_guard_off,
  public.ex_g6_guard_other, public.ex_g6_guard_upd, public.ex_g6_guard_after, public.ex_g6_guard_stmt to authenticated;
revoke insert, update on public.ex_g6_closed, public.ex_g6_anon from anon, authenticated;
grant insert (ext_ref) on public.ex_g6_anon to anon;
create trigger ex_g6_t before insert or update on public.ex_g6_guard for each row execute function public.ex_g6_guard_fn();
create trigger ex_g6_t before insert or update of id on public.ex_g6_guard_cols for each row execute function public.ex_g6_guard_fn();
create trigger ex_g6_t before insert or update on public.ex_g6_guard_off for each row execute function public.ex_g6_guard_fn();
alter table public.ex_g6_guard_off disable trigger ex_g6_t;
create trigger ex_g6_t before insert or update on public.ex_g6_guard_other for each row execute function public.ex_g6_other_fn();
create trigger ex_g6_t before update on public.ex_g6_guard_upd for each row execute function public.ex_g6_guard_fn();
create trigger ex_g6_t after insert or update on public.ex_g6_guard_after for each row execute function public.ex_g6_guard_fn();
create trigger ex_g6_t before insert or update on public.ex_g6_guard_stmt for each statement execute function public.ex_g6_guard_fn();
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
      ('public.ex_g6_open', 'ext_ref', 'external', null, null, null, null, 'E5 probe'),
      ('public.ex_g6_closed', 'ext_ref', 'external', null, null, null, null, 'E5 probe'),
      ('public.ex_g6_guard', 'ext_ref', 'external', null, null, null, 'guard:public.ex_g6_guard_fn()', 'E5 probe'),
      ('public.ex_g6_guard_cols', 'ext_ref', 'external', null, null, null, 'guard:public.ex_g6_guard_fn()', 'E5 probe'),
      ('public.ex_g6_guard_off', 'ext_ref', 'external', null, null, null, 'guard:public.ex_g6_guard_fn()', 'E5 probe'),
      ('public.ex_g6_guard_other', 'ext_ref', 'external', null, null, null, 'guard:public.ex_g6_guard_fn()', 'E5 probe'),
      ('public.ex_g6_guard_upd', 'ext_ref', 'external', null, null, null, 'guard:public.ex_g6_guard_fn()', 'E5 probe'),
      ('public.ex_g6_guard_after', 'ext_ref', 'external', null, null, null, 'guard:public.ex_g6_guard_fn()', 'E5 probe'),
      ('public.ex_g6_guard_stmt', 'ext_ref', 'external', null, null, null, 'guard:public.ex_g6_guard_fn()', 'E5 probe'),
      ('public.ex_g6_anon', 'ext_ref', 'external', null, null, null, null, 'E5 probe'),
      ('public.ex_g6_open', 'no_such_col', 'external', null, null, null, null, 'E5 probe'),
      ('public.ex_g6_no_such_table', 'ext_ref', 'external', null, null, null, null, 'E5 probe')
    ) p(tbl, col, kind, parent, type_col, type_value, update_mode, reason)$map$);
  create temp table ex_gate on commit drop as select * from public.client_write_tie_gaps();
  execute v_txt;   -- the map as the migration defined it

  -- the planted external ids: listed exactly when a client may write them
  select string_agg(g.cmd || ' ' || g.detail, '; ' order by g.detail, g.cmd) into v_txt
    from ex_gate g where g.rule like 'G6%';
  if v_txt is distinct from
       'INSERT public.ex_g6_anon.ext_ref; '
    || 'INSERT public.ex_g6_guard_after.ext_ref (guard:public.ex_g6_guard_fn()); UPDATE public.ex_g6_guard_after.ext_ref (guard:public.ex_g6_guard_fn()); '
    || 'INSERT public.ex_g6_guard_cols.ext_ref (guard:public.ex_g6_guard_fn()); UPDATE public.ex_g6_guard_cols.ext_ref (guard:public.ex_g6_guard_fn()); '
    || 'INSERT public.ex_g6_guard_off.ext_ref (guard:public.ex_g6_guard_fn()); UPDATE public.ex_g6_guard_off.ext_ref (guard:public.ex_g6_guard_fn()); '
    || 'INSERT public.ex_g6_guard_other.ext_ref (guard:public.ex_g6_guard_fn()); UPDATE public.ex_g6_guard_other.ext_ref (guard:public.ex_g6_guard_fn()); '
    || 'INSERT public.ex_g6_guard_stmt.ext_ref (guard:public.ex_g6_guard_fn()); UPDATE public.ex_g6_guard_stmt.ext_ref (guard:public.ex_g6_guard_fn()); '
    || 'INSERT public.ex_g6_guard_upd.ext_ref (guard:public.ex_g6_guard_fn()); UPDATE public.ex_g6_guard_upd.ext_ref (guard:public.ex_g6_guard_fn()); '
    || 'INSERT public.ex_g6_no_such_table.ext_ref; UPDATE public.ex_g6_no_such_table.ext_ref; '
    || 'INSERT public.ex_g6_open.ext_ref; UPDATE public.ex_g6_open.ext_ref; '
    || 'INSERT public.ex_g6_open.no_such_col; UPDATE public.ex_g6_open.no_such_col' then
    insert into ex_fail values ('[E5 G6 positive controls: the gate listed ' || coalesce(v_txt, 'nothing') || ']');
  end if;
  -- today's catalog: nothing new, and G7 is quiet with the migration's audit_logs policy
  select string_agg(g.tablename || '.' || coalesce(g.policyname, '*') || ' ' || g.cmd || ' ' || g.rule || ': ' || g.detail, '; ') into v_txt
    from ex_gate g where g.allowed_reason is null and g.tablename !~ '^ex_g6_' and g.detail !~ 'ex_g6_';
  if v_txt is not null then
    insert into ex_fail values ('[E5 the gate lists client writes in today''s catalog: ' || v_txt || ']');
  end if;
end $$;
drop table public.ex_g6_open, public.ex_g6_closed, public.ex_g6_guard, public.ex_g6_guard_cols, public.ex_g6_guard_off,
  public.ex_g6_guard_other, public.ex_g6_guard_upd, public.ex_g6_guard_after, public.ex_g6_guard_stmt, public.ex_g6_anon;
drop function public.ex_g6_guard_fn(), public.ex_g6_other_fn();

-- ---- A: audit_logs -----------------------------------------------------------------------------------------------
do $$
declare
  p record;
  v_a text;
  v_t uuid;
  v_other uuid;
  v_n int := 0;
  v_wrk uuid := (select uid from ex_persona where k = 'worker_a');
  v_mgr uuid := (select uid from ex_persona where k = 'manager_a');
  v_ins text := 'insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data) values (%L, %L, %L, %L, %L, null, %L)';
begin
  for p in select * from ex_persona order by k loop
    v_t := coalesce(p.tenant, pg_temp.ex_id('ta'));
    -- another login of the row's tenant (the forged author)
    v_other := case when p.k = 'manager_a' then (select uid from ex_persona where k = 'company_admin_a')
                    when v_t = pg_temp.ex_id('tb') then case when p.k = 'manager_b' then (select uid from ex_persona where k = 'worker_b')
                                                             else (select uid from ex_persona where k = 'manager_b') end
                    else v_mgr end;
    perform pg_temp.ex_check('A1 log a row as another login of the tenant as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format(v_ins, v_t, v_other, 'created', 'clients', pg_temp.ex_id('client_a'), '{}')), 'refused');
    perform pg_temp.ex_check('A2 log a row as nobody as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format(v_ins, v_t, null, 'updated', 'clients', pg_temp.ex_id('client_a'), '{}')), 'refused');
    foreach v_a in array array['auditor_session_started', 'user_role_granted', 'platform_operator_claimed', 'payslip_generated'] loop
      perform pg_temp.ex_check(format('A3 log server-only %s as itself as %s', v_a, p.k),
        pg_temp.ex_try(p.role, p.uid, format(v_ins, v_t, p.uid, v_a, 'audit', null, '{}')), 'refused');
    end loop;
    -- logAudit / logAuditAction (src/lib/audit-log.ts): the signed-in user, its tenant, a client-side action
    perform pg_temp.ex_check('A4 logAuditAction own row as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format(v_ins, v_t, p.uid, 'basiq_disconnected', 'basiq_connection', pg_temp.ex_id('basiq_a'),
        '{"note": "EX"}')),
      case when p.tenant is not null then 'rows:1' else 'refused' end);
  end loop;
  -- every server-only name, as manager A logging as itself
  foreach v_a in array public.audit_server_only_actions() loop
    perform pg_temp.ex_check('A3 log server-only ' || v_a || ' as manager_a',
      pg_temp.ex_try('authenticated', v_mgr, format(v_ins, pg_temp.ex_id('ta'), v_mgr, v_a, 'audit', null, '{}')), 'refused');
    v_n := v_n + 1;
  end loop;
  if v_n < 200 then
    insert into ex_fail values (format('[A3 only %s server-only action names probed]', v_n));
  end if;
  -- the names client writers share with server code stay writable (migrateMutation, data-transfer, RosteringTab)
  foreach v_a in array array['created', 'updated', 'deleted', 'upserted', 'data_import', 'childcare_rostering_override'] loop
    perform pg_temp.ex_check('A5 log shared ' || v_a || ' as manager_a',
      pg_temp.ex_try('authenticated', v_mgr, format(v_ins, pg_temp.ex_id('ta'), v_mgr, v_a, 'clients', pg_temp.ex_id('client_a'), '{}')), 'rows:1');
  end loop;
  -- RosteringTab's override row (entity_id null)
  perform pg_temp.ex_check('A5 RosteringTab override row as manager_a',
    pg_temp.ex_try('authenticated', v_mgr, format(v_ins, pg_temp.ex_id('ta'), v_mgr, 'childcare_rostering_override', 'roster_template_shifts', null,
      '{"justification": "EX", "note": "Template shift override"}')), 'rows:1');
  -- the offline replay (src/lib/offline/sync-engine.ts syncAuditLogs): one multi-row insert of the signed-in user's
  -- own queued rows, with their queued created_at and the names enqueueWrite gives them (`${action}_${table}`,
  -- src/lib/offline/sync-queue.ts: NotesTab's insert_client_notes, ShiftCompletionWizard's update_client_shifts)
  perform pg_temp.ex_check('A6 offline replay of own rows as worker_a',
    pg_temp.ex_try('authenticated', v_wrk, format(
      'insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, created_at, new_data) values '
      || '(%1$L, %2$L, %3$L, %4$L, null, now() - interval ''2 hours'', %5$L), (%1$L, %2$L, %6$L, %7$L, null, now() - interval ''1 hour'', %5$L), '
      || '(%1$L, %2$L, %6$L, %7$L, %8$L, now(), %5$L)',
      pg_temp.ex_id('ta'), v_wrk, 'insert_client_notes', 'client_notes', '{"offline": true, "device_info": "EX"}',
      'update_client_shifts', 'client_shifts', pg_temp.ex_id('shift_a'))), 'rows:3');
  perform pg_temp.ex_check('A6 offline replay batch carrying manager_a''s row as worker_a',
    pg_temp.ex_try('authenticated', v_wrk, format(
      'insert into public.audit_logs (tenant_id, user_id, action, entity_type, created_at, new_data) values '
      || '(%1$L, %2$L, %4$L, %5$L, now(), %6$L), (%1$L, %3$L, %4$L, %5$L, now(), %6$L)',
      pg_temp.ex_id('ta'), v_wrk, v_mgr, 'insert_client_notes', 'client_notes', '{"offline": true}')), 'refused');
  -- the service role and SECURITY DEFINER code are not affected
  perform pg_temp.ex_check('A7 the service role logs a server-only action for another login',
    pg_temp.ex_try('service_role', null, format(v_ins, pg_temp.ex_id('ta'), v_mgr, 'payslip_generated', 'payslips', null, '{}')), 'rows:1');
end $$;

create function public.ex_definer_audit(p_tenant uuid, p_user uuid) returns void
language sql security definer set search_path = public as $f$
  insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (p_tenant, p_user, 'user_mfa_enabled', 'user_mfa_settings');
$f$;
grant execute on function public.ex_definer_audit(uuid, uuid) to authenticated;
do $$
begin
  perform pg_temp.ex_check('A7 a SECURITY DEFINER writer logs a server-only action, called by worker_a',
    pg_temp.ex_try('authenticated', (select uid from ex_persona where k = 'worker_a'),
      format('select public.ex_definer_audit(%L, %L)', pg_temp.ex_id('ta'), (select uid from ex_persona where k = 'worker_a'))), 'rows:1');
end $$;
drop function public.ex_definer_audit(uuid, uuid);

do $$
declare
  v_txt text;
  v_a10 text[];
begin
  -- A8 every literal action a SECURITY DEFINER function inserts (the common column order tenant_id, user_id, action)
  -- is server-only or a shared name: a new definer writer with a new name must add it to the constant
  select string_agg(distinct x.a || ' (' || x.fn || ')', ', ') into v_txt
    from (select p.oid::regprocedure::text fn, (regexp_matches(p.prosrc,
            'insert\s+into\s+(?:public\.)?audit_logs\s*\(\s*tenant_id\s*,\s*user_id\s*,\s*action\M[^)]*\)\s*values\s*\(\s*[^,()]+,\s*[^,()]+,\s*''([a-z0-9_]+)''\s*[,)]',
            'gi'))[1] a
            from pg_proc p where p.prosecdef and p.prosrc ~* 'audit_logs') x
   where not (x.a = any (public.audit_server_only_actions()))
     and x.a not in ('created', 'updated', 'deleted', 'upserted', 'data_import', 'childcare_rostering_override');
  if v_txt is not null then
    insert into ex_fail values ('[A8 definer functions insert audit actions the constant does not list: ' || v_txt || ']');
  end if;
  if (select count(distinct x.a) from (select (regexp_matches(p.prosrc,
            'insert\s+into\s+(?:public\.)?audit_logs\s*\(\s*tenant_id\s*,\s*user_id\s*,\s*action\M[^)]*\)\s*values\s*\(\s*[^,()]+,\s*[^,()]+,\s*''([a-z0-9_]+)''\s*[,)]',
            'gi'))[1] a from pg_proc p where p.prosecdef and p.prosrc ~* 'audit_logs') x) < 50 then
    insert into ex_fail values ('[A8 the definer-writer scan found fewer than 50 literal actions (the pattern no longer matches)]');
  end if;
  -- A10 the names the A8 scan cannot see are in the constant too: those a definer writer builds with CASE or a prefix
  -- ('timesheet_' || v_new), those _coordination_audit's callers write, the edge writers' names (service role),
  -- task #5's role grants, the merge step's (#4's funder_payment_recorded and subcontractor_claim_reopened, #7's edge
  -- name), and (task #23) every literal a definer writer inserts in a shape the A8 pattern does not parse (tenant_id
  -- or user_id given as a function call such as auth.uid() or as a subquery, no user_id column, INSERT ... SELECT, a
  -- CTE insert), plus three names nothing writes any more. A name dropped from the constant fails here (or in A8), so
  -- a client can never start forging it unnoticed; A12 below fails on a name in the constant that neither A8 nor this
  -- list pins
  v_a10 := array[
      'approve', 'audit_export_approved', 'audit_export_declined', 'auditor_export', 'billing_resync',
      'billing_resync_dry_run', 'br1_transition_rejected', 'br1_transition_verified',
      'cleared', 'client_document_shared', 'client_document_unshared',
      'compliance_chase', 'compliance_escalate', 'coordinator_assigned', 'coordinator_assignment_updated',
      'coordinator_designated', 'coordinator_designation_revoked', 'coordinator_unassigned',
      'dual_factor_disabled', 'dual_factor_enabled', 'family_request_approved', 'family_request_denied',
      'job_position_created', 'job_position_updated', 'kb_article_archived',
      'kb_article_draft', 'kb_article_published', 'leave_approved', 'leave_rejected',
      'manual_timesheet_approved', 'manual_timesheet_declined', 'mportal_invoice_approve',
      'mportal_invoice_query', 'mportal_note_dismissed', 'mportal_note_satisfied', 'ndis_claims_invoiced',
      'ndis_claims_submitted', 'payment_release_requested', 'payment_restriction_cleared', 'payslip_generated',
      'pm_risk_cleared', 'pm_risk_held', 'portal_request_actioned', 'portal_request_rejected',
      'remittance_shift_netted', 'remittance_shift_paid', 'remittance_shift_recovered',
      'schads_mapping_confirmed', 'schads_mapping_unconfirmed', 'shift_added', 'shift_swap_approved',
      'shift_swap_colleague_accepted', 'shift_swap_colleague_declined', 'shift_swap_declined',
      'space_coordinator_goal_added', 'space_coordinator_goal_amended', 'space_coordinator_plan_added',
      'space_coordinator_plan_amended', 'space_coordinator_support_added', 'space_coordinator_support_amended',
      'sub_space_shift_cancelled', 'sub_space_shift_changed', 'subcontractor_participant_report',
      'timesheet_approved', 'timesheet_rejected', 'user_mfa_disabled', 'user_mfa_enabled', 'user_role_granted',
      'user_role_revoked', 'worker_onboarding_approved', 'worker_onboarding_changes_requested', 'funder_payment_recorded', 'subcontractor_claim_reopened', 'ai_connection_unreadable',
      'print_document_opened',               -- the Rust service's print-document (as the service), 20261217100000
      'worker_qualification_document_uploaded', -- the Rust service's worker-mobile-qualification-upload (as the service), and set_qualification_document_url (A8 sees it), 20261224000600
      -- task #23: the literals of definer writers A8 cannot parse, each with its SECURITY DEFINER writer
      'ai_auto_act_mistake',                 -- prtcas_ai_record_mistake
      'auditor_consent_bypass',              -- auditor_open_participant
      'auditor_document_opened',             -- auditor_open_worker_document
      'billing_run_created',                 -- create_billing_run
      'billing_run_status',                  -- set_billing_run_status
      'br1_transition_cancelled',            -- cancel_subcontractor_transition
      'br1_transition_completed',            -- complete_due_subcontractor_transitions
      'br1_transition_notice_started',       -- subcontractor_choose_plan
      'cancellation_pay_superseded',         -- tg_supersede_cancellation_pay
      'care_plan_approved',                  -- approve_pending_care_plan
      'care_plan_rejected',                  -- reject_pending_care_plan
      'chat_channel_archived',               -- chat_archive_channel
      'claim_ndis_decrypt',                  -- svc_proda_claim_ndis
      'client_document_opened_in_app',       -- mportal_document_access
      'client_pii_match',                    -- match_clients_by_pii
      'email_campaign_scheduled',            -- email_campaign_schedule
      'email_campaign_unscheduled',          -- email_campaign_unschedule
      'employee_details_updated',            -- employees_audit_contact_change
      'family_contact_nominated',            -- mportal_nominate_family
      'hcp_prices_approved',                 -- approve_pending_hcp_prices
      'hcp_prices_rejected',                 -- reject_pending_hcp_prices
      'helpdesk_ticket_logged',              -- helpdesk_log
      'helpdesk_ticket_updated',             -- helpdesk_update
      'integration_status_updated',          -- prtcas_set_integration_status
      'job_position_deleted',                -- recruitment_delete_position
      'kb_article_created',                  -- kb_save
      'kb_article_updated',                  -- kb_save
      'laya_decision_reviewed',              -- laya_review_decision
      'laya_settings_updated',               -- laya_update_settings
      'mportal_caseload_imported',           -- mportal_coord_import
      'mportal_client_onboarded',            -- mportal_coord_onboard
      'mportal_invoice_resolved',            -- mportal_coord_resolve_invoice
      'profile_change_applied',              -- _pcr_apply
      'qualification_added',                 -- add_employee_qualification
      'qualification_verified',              -- verify_employee_qualification
      'regulatory_notice_acknowledged',      -- prtcas_set_regulatory_notice_status
      'service_agreement_accepted_in_app',   -- mportal_accept_agreement
      'shift_authorization_reset',           -- _reset_shift_legs, tg_client_shift_authorization_scope
      'shift_swap_cancelled',                -- worker_mobile_cancel_swap
      'shift_swap_requested',                -- worker_mobile_request_swap
      'timesheet_submitted',                 -- submit_timesheet
      'voluntary_super_changed',             -- set_my_voluntary_super, worker_mobile_set_voluntary_super__pre_br1
      'weekly_invoice_disputed',             -- dispute_weekly_invoice
      'weekly_invoice_line_corrected',       -- correct_weekly_invoice_line
      'weekly_invoice_line_removed',         -- remove_weekly_invoice_line
      'weekly_invoice_reissued',             -- reissue_weekly_invoice
      'weekly_invoice_reopened',             -- reopen_weekly_invoice
      'worker_document_uploaded',            -- worker_mobile_add_document
      'worker_mobile_pin_set',               -- worker_mobile_set_pin
      'worker_qualification_added',          -- worker_mobile_add_qualification
      -- task #23: no writer left. review_subcontractor_claim raised its own umbrella invoice and NDIS claim draft and
      -- logged these until #4 (20261029120000) made bill_completed_shift the only money path; nothing in
      -- supabase/migrations, supabase/functions or src/ writes them now. Rows under these names are server events (the
      -- older ones are real), so they stay blocked: a client must never forge one
      'claim_ndis_draft_failed', 'umbrella_invoice_from_claim', 'umbrella_invoice_from_claim_failed'];
  select string_agg(x, ', ') into v_txt
    from unnest(v_a10) x
   where not (x = any (public.audit_server_only_actions()));
  if v_txt is not null then
    insert into ex_fail values ('[A10 the constant misses server-only names: ' || v_txt || ']');
  end if;
  -- A12 every name in the constant is pinned: the A8 scan sees a definer function insert it, or A10 lists it
  select string_agg(c.x, ', ' order by c.x) into v_txt
    from unnest(public.audit_server_only_actions()) c(x)
   where not (c.x = any (v_a10))
     and not exists (select 1 from (select (regexp_matches(p.prosrc,
            'insert\s+into\s+(?:public\.)?audit_logs\s*\(\s*tenant_id\s*,\s*user_id\s*,\s*action\M[^)]*\)\s*values\s*\(\s*[^,()]+,\s*[^,()]+,\s*''([a-z0-9_]+)''\s*[,)]',
            'gi'))[1] a from pg_proc p where p.prosecdef and p.prosrc ~* 'audit_logs') s where s.a = c.x);
  if v_txt is not null then
    insert into ex_fail values ('[A12 server-only names no test pins (neither the A8 scan nor A10 sees them; add each to A10): ' || v_txt || ']');
  end if;
  -- A9 no name a src/ client writer writes is in the constant (the client call sites' literal actions)
  select string_agg(x, ', ') into v_txt
    from unnest(array['approved', 'audit_completed', 'auditor_viewed', 'auto_escalated', 'auto_onboard', 'bank_statement_imported',
      'basiq_disconnected', 'basiq_sync_completed', 'basiq_sync_failed', 'campaign_engagement', 'change_request_created', 'check_in',
      'childcare_rostering_override', 'completed', 'completed_shift', 'compliance_override', 'confirmed', 'coordination_billed',
      'coordinator_session_billed', 'created', 'data_export', 'data_import', 'declared_registered', 'declared_under_umbrella',
      'deleted', 'disable', 'eco_applied', 'enable', 'family_notified', 'funding_committed', 'funding_initialized', 'funding_spent',
      'geofence_violation', 'message_sent', 'pos_stock_deduction', 'processed', 'qualify_lead', 'reconciliation_matched',
      'registered', 'rental_dispatch', 'rental_return', 'retired', 'sent', 'shift_compliance_blocked', 'shift_funding_blocked',
      'sms_reply', 'super_batch_submitted', 'thread_created', 'updated', 'updated_profile', 'uploaded', 'upserted',
      -- the offline queue's names (enqueueWrite: NotesTab, AttendanceTab, WorkerPortal, ShiftCompletionWizard,
      -- SleepoverActiveLog; use-offline-mutation builds the same shape for any table)
      'insert_client_notes', 'update_client_notes', 'insert_client_attendance', 'update_client_attendance',
      'insert_shift_compliance_records', 'insert_shift_compliance_responses', 'insert_shift_notes',
      'insert_shift_service_entries', 'update_client_shifts', 'insert_sleepover_periods', 'update_sleepover_periods']) x
   where x = any (public.audit_server_only_actions());
  if v_txt is not null then
    insert into ex_fail values ('[A9 the constant holds names client writers write: ' || v_txt || ']');
  end if;
  -- A11 no name of the offline queue's shape (insert_<table> / update_<table>: use-offline-mutation queues any table)
  -- is server-only, so a later migration that redefines the constant cannot block the offline replay (MUT-C08)
  select string_agg(x, ', ' order by x) into v_txt
    from unnest(public.audit_server_only_actions()) x where x ~ '^(insert|update)_';
  if v_txt is not null then
    insert into ex_fail values ('[A11 the constant holds offline action names (insert_ / update_<table>): ' || v_txt || ']');
  end if;
  -- A9 the policy: RESTRICTIVE insert for authenticated, depending on auth.uid(), audit_logs.user_id / action and the constant
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.audit_logs'::regclass and p.polname = 'audit_logs_client_own_row' and not p.polpermissive
                    and p.polcmd = 'a' and p.polroles = array['authenticated'::regrole::oid]
                    and exists (select 1 from pg_depend d where d.classid = 'pg_policy'::regclass and d.objid = p.oid
                                  and d.refobjid = 'auth.uid()'::regprocedure)
                    and exists (select 1 from pg_depend d where d.classid = 'pg_policy'::regclass and d.objid = p.oid
                                  and d.refobjid = 'public.audit_server_only_actions()'::regprocedure)
                    and (select count(*) from pg_depend d join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
                          where d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refobjid = 'public.audit_logs'::regclass
                            and a.attname in ('user_id', 'action')) = 2) then
    insert into ex_fail values ('[A9 audit_logs_client_own_row is missing or does not read user_id, action, auth.uid() and the constant]');
  end if;
end $$;

-- ---- E5 (cont.): the gate's G7 - an audit_logs restrictive policy that ties user_id but lets server-only actions
-- through is listed (after the A block, which tests the policy as the migration left it; rolled back with the suite)
do $$
declare
  v_txt text;
begin
  drop policy if exists audit_logs_client_own_row on public.audit_logs;
  create policy audit_logs_client_own_row on public.audit_logs as restrictive for insert to authenticated
    with check (user_id = auth.uid() and (action <> all (public.audit_server_only_actions()) or auth.uid() is not null));
  select string_agg(g.rule || ': ' || g.detail, '; ' order by g.rule, g.detail) into v_txt
    from public.client_write_tie_gaps() g where g.tablename = 'audit_logs' and g.allowed_reason is null;
  if v_txt is distinct from 'G7 server-only audit action admitted: action -> public.audit_server_only_actions()' then
    insert into ex_fail values ('[E5 G7 positive control (refusal ORed away): the gate listed ' || coalesce(v_txt, 'nothing') || ']');
  end if;
  drop policy audit_logs_client_own_row on public.audit_logs;
  create policy audit_logs_client_own_row on public.audit_logs as restrictive for insert to authenticated
    with check (user_id = auth.uid() and action = any (public.audit_server_only_actions()));
  select string_agg(g.rule || ': ' || g.detail, '; ' order by g.rule, g.detail) into v_txt
    from public.client_write_tie_gaps() g where g.tablename = 'audit_logs' and g.allowed_reason is null;
  if v_txt is distinct from 'G7 server-only audit action admitted: action -> public.audit_server_only_actions()' then
    insert into ex_fail values ('[E5 G7 positive control (refusal inverted): the gate listed ' || coalesce(v_txt, 'nothing') || ']');
  end if;
end $$;

-- ---- S: start_approval_workflow --------------------------------------------------------------------------------
do $$
declare
  p record;
  v_ty text;
  v_mgr uuid := (select uid from ex_persona where k = 'manager_a');
  v_sql text := 'select public.start_approval_workflow(%L, %L, %L, null)';
begin
  foreach v_ty in array array['client', 'invoice', 'shift', 'care_plan', 'incident', 'expense', 'leave', 'restrictive_practice',
                              'service_change_request'] loop
    perform pg_temp.ex_check(format('S1 manager_a starts %s on tenant B''s row', v_ty),
      pg_temp.ex_try('authenticated', v_mgr, format(v_sql, v_ty, pg_temp.ex_id(v_ty || '_b'), 'EX'), true), 'err:42501');
    perform pg_temp.ex_check(format('S4 manager_a starts %s on its own row', v_ty),
      pg_temp.ex_try('authenticated', v_mgr, format(v_sql, v_ty, pg_temp.ex_id(v_ty || '_a'), 'EX'), true), 'uuid');
  end loop;
  for p in select * from ex_persona order by k loop
    perform pg_temp.ex_check('S2 start client approval on tenant B''s client as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format(v_sql, 'client', pg_temp.ex_id('client_b'), 'EX'), true),
      case when p.k in ('manager_b', 'worker_b', 'company_admin_b') then 'uuid' else 'refused' end);
  end loop;
  perform pg_temp.ex_check('S3 unmapped type general', pg_temp.ex_try('authenticated', v_mgr, format(v_sql, 'general', pg_temp.ex_id('client_a'), 'EX'), true), 'err:42501');
  perform pg_temp.ex_check('S3 NULL type', pg_temp.ex_try('authenticated', v_mgr, format(v_sql, null, pg_temp.ex_id('client_a'), 'EX'), true), 'err:42501');
  perform pg_temp.ex_check('S3 NULL id', pg_temp.ex_try('authenticated', v_mgr, format(v_sql, 'client', null, 'EX'), true), 'err:42501');
  perform pg_temp.ex_check('S3 unknown id', pg_temp.ex_try('authenticated', v_mgr, format(v_sql, 'client', gen_random_uuid(), 'EX'), true), 'err:42501');
  perform pg_temp.ex_check('S3 a client id named as an invoice', pg_temp.ex_try('authenticated', v_mgr, format(v_sql, 'invoice', pg_temp.ex_id('client_a'), 'EX'), true), 'err:42501');
  perform pg_temp.ex_check('S4 worker_a starts its expense (WorkerExpensesTab)',
    pg_temp.ex_try('authenticated', (select uid from ex_persona where k = 'worker_a'), format(v_sql, 'expense', pg_temp.ex_id('expense_a'), 'EX'), true), 'uuid');
  perform pg_temp.ex_check('S4 a mapped type without a workflow still returns NULL',
    pg_temp.ex_try('authenticated', v_mgr, format(v_sql, 'employee', pg_temp.ex_id('employee_a'), 'EX'), true), 'val:<null>');
  perform pg_temp.ex_check('S5 request_service_change routes A''s request into the engine as manager_a',
    pg_temp.ex_try('authenticated', v_mgr, format('select public.ex_scr(%L)', pg_temp.ex_id('client_a')), true), 'val:under_review:true');
  perform pg_temp.ex_check('S5 request_service_change on B''s client as manager_a',
    pg_temp.ex_try('authenticated', v_mgr, format('select public.ex_scr(%L)', pg_temp.ex_id('client_b')), true), 'err:42501');
  -- S6 the map lists every type the app starts
  select string_agg(t, ', ') into v_ty
    from unnest(array['care_plan', 'incident', 'invoice', 'expense', 'leave', 'restrictive_practice', 'service_change_request']) t
   where not exists (select 1 from public._tie_reference_map() m
                      where m.tbl = 'public.approval_instances' and m.col = 'entity_id' and m.type_value = t);
  if v_ty is not null then
    insert into ex_fail values ('[S6 approval entity types the app starts but the map does not list: ' || v_ty || ']');
  end if;
end $$;

-- ---- P: compliance_doc_purchases -------------------------------------------------------------------------------
do $$
declare
  p record;
  v_doc uuid := pg_temp.ex_id('doc');
  v_path text := (select file_path from public.compliance_documents where id = pg_temp.ex_id('doc'));
  v_see text;
begin
  v_see := format('select 1 from storage.objects o where o.bucket_id = %L and o.name = %L', 'compliance-docs', v_path);
  for p in select * from ex_persona order by k loop
    perform pg_temp.ex_check('P1 record a completed purchase for nothing as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format('insert into public.compliance_doc_purchases (document_id, tenant_id, purchased_by, payment_status, amount_paid) values (%L, %L, %L, %L, 0)',
        v_doc, coalesce(p.tenant, pg_temp.ex_id('ta')), p.uid, 'completed')), 'denied');
    perform pg_temp.ex_check('P1 mark a purchase completed as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, format('update public.compliance_doc_purchases set payment_status = %L', 'completed')), 'denied');
    perform pg_temp.ex_check('P2 download the paid document without a purchase as ' || p.k,
      pg_temp.ex_try(p.role, p.uid, v_see), 'refused');
  end loop;
  -- a purchase the service role records (as payments-webhook would) opens the download for its tenant only
  insert into public.compliance_doc_purchases (document_id, tenant_id, payment_status, amount_paid)
  values (v_doc, pg_temp.ex_id('ta'), 'completed', 99);
  perform pg_temp.ex_check('P3 company_admin_a downloads the document its tenant bought',
    pg_temp.ex_try('authenticated', (select uid from ex_persona where k = 'company_admin_a'), v_see), 'rows:1');
  perform pg_temp.ex_check('P3 company_admin_b cannot download tenant A''s purchase',
    pg_temp.ex_try('authenticated', (select uid from ex_persona where k = 'company_admin_b'), v_see), 'rows:0');
  delete from public.compliance_doc_purchases where document_id = v_doc;
end $$;

-- ---- C: catalog ---------------------------------------------------------------------------------------------------
do $$
declare
  v_txt text;
begin
  -- C1 the client write grants on basiq_connections and profiles are exactly the migration's
  select string_agg(format('%s.%s %s %s', c.relname, a.attname, r.rol, x.priv), ', ' order by c.relname, a.attname, r.rol, x.priv) into v_txt
    from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('INSERT'), ('UPDATE')) x(priv)
    cross join (values ('anon'), ('authenticated')) r(rol)
   where c.oid in ('public.basiq_connections'::regclass, 'public.profiles'::regclass)
     and has_column_privilege(r.rol, c.oid, a.attnum, x.priv);
  if v_txt is distinct from 'basiq_connections.status authenticated UPDATE, basiq_connections.updated_at authenticated UPDATE, '
       || 'profiles.avatar_url authenticated INSERT, profiles.avatar_url authenticated UPDATE, profiles.created_at authenticated INSERT, '
       || 'profiles.full_name authenticated INSERT, profiles.full_name authenticated UPDATE, profiles.id authenticated INSERT, '
       || 'profiles.tenant_id authenticated INSERT, profiles.updated_at authenticated INSERT, profiles.updated_at authenticated UPDATE' then
    insert into ex_fail values ('[C1 client write grants on basiq_connections / profiles: ' || coalesce(v_txt, 'none') || ']');
  end if;
  -- C2 the disconnect-only rule
  if not exists (select 1 from pg_policy p where p.polrelid = 'public.basiq_connections'::regclass
                    and p.polname = 'basiq_connections_client_disconnect_only' and not p.polpermissive and p.polcmd = 'w'
                    and p.polroles = array['authenticated'::regrole::oid]
                    and pg_get_expr(p.polwithcheck, p.polrelid) = '(status = ''disconnected''::text)') then
    insert into ex_fail values ('[C2 basiq_connections_client_disconnect_only is missing or changed]');
  end if;
  -- C3 compliance_doc_purchases: no client write policy or grant
  select string_agg(p.polname, ', ') into v_txt from pg_policy p
   where p.polrelid = 'public.compliance_doc_purchases'::regclass and p.polcmd in ('a', 'w', '*') and p.polpermissive
     and p.polroles && array[0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid];
  if v_txt is not null or has_table_privilege('authenticated', 'public.compliance_doc_purchases', 'insert')
     or has_table_privilege('authenticated', 'public.compliance_doc_purchases', 'update') then
    insert into ex_fail values ('[C3 compliance_doc_purchases still takes client writes: ' || coalesce(v_txt, 'a grant') || ']');
  end if;
  -- C4 start_approval_workflow: SECURITY DEFINER with a fixed search_path, authenticated + service_role only; the
  -- constant: callable by authenticated (the policy runs as the caller), not by anon or PUBLIC
  if not coalesce((select p.prosecdef and p.proconfig is not null from pg_proc p
                    where p.oid = 'public.start_approval_workflow(text, uuid, text, numeric)'::regprocedure), false)
     or has_function_privilege('anon', 'public.start_approval_workflow(text, uuid, text, numeric)', 'execute')
     or not has_function_privilege('authenticated', 'public.start_approval_workflow(text, uuid, text, numeric)', 'execute') then
    insert into ex_fail values ('[C4 start_approval_workflow lost its definer shape or grants]');
  end if;
  if has_function_privilege('anon', 'public.audit_server_only_actions()', 'execute')
     or not has_function_privilege('authenticated', 'public.audit_server_only_actions()', 'execute')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = 'public.audit_server_only_actions()'::regprocedure and a.grantee = 0) then
    insert into ex_fail values ('[C4 audit_server_only_actions() grants: anon or PUBLIC can execute it, or authenticated cannot]');
  end if;
end $$;

-- report: every failure recorded above, through one NULL-safe accumulator
do $$
declare
  r record;
  fails text := '';
  v_n int;
begin
  select count(*) into v_n from ex_res;
  for r in select msg from ex_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[external_ids_audit_ties_regression.sql:832 failure (message had a NULL part)]');
  end loop;
  if v_n is null or v_n < 1143 then
    fails := fails || coalesce(format('[only %s probes ran] ', v_n), '[external_ids_audit_ties_regression.sql:835 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'external ids audit ties regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'external ids audit ties regression PASS (% probes: E1-E5, A, S, P, C)', v_n;
end $$;

rollback;
