-- 20261029151000_storage_and_audit_ties: every client write to storage.objects is tied to the caller's own tenant,
-- employee row, login or business entity, and no read reaches another tenant's namespace. Runs in CI against a
-- database built from migrations; everything is rolled back.
--
-- Personas (fixtures below): anon; a tenant-less self-signup; a family-portal login and a client-portal login of
-- tenant A (tenant-less, as portal-invite leaves them); a partner of tenant A; the owner of subcontractor entity A, of
-- plan-management entity P and of provider entity V (all three tenant-less logins); worker A and worker A2 (employee
-- rows in A); manager A; company_admin A; a PRTCAS operator (company_admin of the platform tenant); an auditor
-- assigned to tenant A; a tenant-less auditor whose assignment to A was revoked; manager B and worker B. Every write
-- runs as the persona with triggers on, the way the Storage API inserts the object.
--
-- Pins:
--   W  write matrix: every persona x every path shape below, in every bucket. A shape passes only for the personas
--      listed with it; everyone else is refused. Covers the V4 shapes (files '<B>/<A>/x' and '<A>/<B>/x', a tenant id
--      after any first folder other than client-docs/ or compliance/, agreements/), the V5 shapes
--      (qualification-documents 'A/<employee of B>/x' and 'B/<employee of A>/x'), same-tenant folders of another
--      employee, the entity-keyed buckets with another entity's id, the avatar folder of another login, and the
--      buckets clients cannot write at all
--   L  legitimate writers: each src/ upload's real path shape, as the persona that makes it (DocumentsTab,
--      ServiceAgreementsRegister, CoordCase, ShiftCompletionWizard and its offline replay, InvoiceSettingsDialog /
--      WhiteLabel, WorkerExpensesTab, Expenses, WorkerDocumentsTab, EsignPrepare, FileUpload, Documents,
--      CarePlanUpload, HcpPriceUploader, QualificationDialog, PmInvoiceIntakePanel, the PM and subcontractor
--      onboarding hooks, OnboardingForm, Settings avatar)
--   R  read matrix: objects planted in each shape; every persona sees exactly the ones listed with it
--   D  deletes and updates: another tenant's objects (and agreements/) cannot be deleted or moved; the src/ removes
--      (FileUpload, WorkerDocumentsTab, QualificationDialog) and the avatar upsert (Settings) work; a member of a
--      business can no longer update or remove a subcontractor-docs file (OnboardingForm writes new paths only)
--   X  the qualification-documents write and read probes again, with every row of employees, auditor_assignments and
--      user_roles readable: the policies' subqueries run under the caller's RLS, which today already hides another tenant's
--      employees, a colleague's row from a worker and a revoked assignment from its auditor, so without this pass
--      those clauses of the policies are not pinned by themselves (a wider employees read policy would open the bucket);
--      in this pass a login employed by two providers also sees, but cannot delete, its own qualification files in the
--      other tenant
--   C  catalog: the client write and read policies on storage.objects and the buckets are exactly the reviewed ones
--      (a new policy or bucket fails here until it is reviewed and listed in docs/security/security-definer-triage.md),
--      the files helpers are SECURITY DEFINER with a fixed search_path and not callable by anon, and no other storage
--      table has a client policy

\set ON_ERROR_STOP on
begin;

create temp table st_ctx (k text primary key, v uuid) on commit drop;
create temp table st_persona (k text primary key, uid uuid, role text) on commit drop;
create temp table st_fail (msg text not null) on commit drop;
create temp table st_res (label text, got text, expect text) on commit drop;

-- Runs one statement as a role and login, then undoes it. Returns 'rows:<n>' or 'err:<sqlstate>'.
create function pg_temp.st_try(p_role text, p_uid uuid, p_sql text) returns text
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
  -- the Storage API's own deletes run with this set; without it storage.protect_delete refuses every DELETE
  perform set_config('storage.allow_delete_query', 'true', true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'st_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'st_undo' then
      v := 'rows:' || v_detail;
    else
      v := 'err:' || v_state;
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('storage.allow_delete_query', 'false', true);
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- How many objects of this bucket and name the persona sees.
create function pg_temp.st_see(p_role text, p_uid uuid, p_bucket text, p_name text) returns text
language plpgsql as $f$
begin
  return pg_temp.st_try(p_role, p_uid,
    format('select 1 from storage.objects o where o.bucket_id = %L and o.name = %L', p_bucket, p_name));
end $f$;

-- '{ta}', '{ea}', ... stand for fixture ids, '{me}' for the persona's login, '{new}' for a fresh uuid.
create function pg_temp.st_path(p_tpl text, p_me uuid) returns text
language plpgsql as $f$
declare
  s text := p_tpl;
  r record;
begin
  for r in select k, v from st_ctx order by length(k) desc loop
    s := replace(s, '{' || r.k || '}', r.v::text);
  end loop;
  s := replace(s, '{me}', coalesce(p_me::text, 'anon'));
  while position('{new}' in s) > 0 loop
    s := overlay(s placing gen_random_uuid()::text from position('{new}' in s) for 5);
  end loop;
  return s;
end $f$;

-- 'refused': RLS or a missing grant said no (42501), or an UPDATE/DELETE/SELECT found no row it may touch (rows:0)
create function pg_temp.st_check(p_label text, p_got text, p_expect text) returns void
language plpgsql as $f$
declare
  v_ok boolean;
begin
  v_ok := case p_expect
            when 'refused' then coalesce(p_got in ('err:42501', 'rows:0'), false)
            else p_got is not distinct from p_expect end;
  insert into st_res values (p_label, p_got, p_expect);
  if not v_ok then
    insert into st_fail values (format('[%s: got %s, expected %s]', p_label, coalesce(p_got, '<null>'), p_expect));
  end if;
end $f$;

do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_ta uuid; v_tb uuid; v_tp uuid;
  v_signup uuid := gen_random_uuid(); v_fam uuid := gen_random_uuid(); v_cli uuid := gen_random_uuid();
  v_par uuid := gen_random_uuid(); v_ent uuid := gen_random_uuid(); v_pm uuid := gen_random_uuid();
  v_prov uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid(); v_wrk2 uuid := gen_random_uuid();
  v_mgr uuid := gen_random_uuid(); v_cad uuid := gen_random_uuid(); v_op uuid := gen_random_uuid();
  v_aud uuid := gen_random_uuid(); v_mgr_b uuid := gen_random_uuid(); v_wrk_b uuid := gen_random_uuid();
  v_aud_x uuid := gen_random_uuid();
  c_a uuid; c_b uuid; e_a uuid; e_a2 uuid; e_b uuid; be_a uuid; be_b uuid;
  pm_e uuid := gen_random_uuid(); pm_e2 uuid := gen_random_uuid(); pr_e uuid := gen_random_uuid(); pr_e2 uuid := gen_random_uuid();
begin
  insert into public.tenants (name, slug, plan) values ('ST A', 'sta-' || v_tag, 'starter') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('ST B', 'stb-' || v_tag, 'starter') returning id into v_tb;
  select id into v_tp from public.tenants where is_platform is true order by created_at limit 1;
  if v_tp is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-st-' || v_tag, 'enterprise', true)
    returning id into v_tp;
  end if;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'st-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_signup, v_fam, v_cli, v_par, v_ent, v_pm, v_prov, v_wrk, v_wrk2, v_mgr, v_cad, v_op, v_aud, v_mgr_b, v_wrk_b,
                       v_aud_x]) u;
  -- portal and entity logins stay tenant-less, as portal-invite and the entity invites leave them
  insert into public.profiles (id, tenant_id, full_name) values
    (v_signup, null, 'ST Signup'), (v_fam, null, 'ST Family'), (v_cli, null, 'ST Client'), (v_par, v_ta, 'ST Partner'),
    (v_ent, null, 'ST Entity owner'), (v_pm, null, 'ST PM owner'), (v_prov, null, 'ST Provider owner'),
    (v_wrk, v_ta, 'ST Worker A'), (v_wrk2, v_ta, 'ST Worker A2'), (v_mgr, v_ta, 'ST Manager A'),
    (v_cad, v_ta, 'ST Company admin A'), (v_op, v_tp, 'ST PRTCAS operator'), (v_aud, v_ta, 'ST Auditor'),
    (v_mgr_b, v_tb, 'ST Manager B'), (v_wrk_b, v_tb, 'ST Worker B'), (v_aud_x, null, 'ST Auditor (revoked)')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_fam, 'family'), (v_cli, 'client'), (v_par, 'partner'), (v_ent, 'provider'), (v_pm, 'provider'), (v_prov, 'provider'),
    (v_wrk, 'employee'), (v_wrk2, 'employee'), (v_mgr, 'manager'), (v_cad, 'company_admin'), (v_op, 'company_admin'),
    (v_aud, 'auditor'), (v_mgr_b, 'manager'), (v_wrk_b, 'employee'), (v_aud_x, 'auditor')
    on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, user_id) values (v_ta, 'ST Client A', 'ndis', v_cli) returning id into c_a;
  insert into public.clients (tenant_id, name, segment) values (v_tb, 'ST Client B', 'ndis') returning id into c_b;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_wrk, 'ST Worker A', true) returning id into e_a;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_wrk2, 'ST Worker A2', true) returning id into e_a2;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_tb, v_wrk_b, 'ST Worker B', true) returning id into e_b;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_ta, c_a, (select email from auth.users where id = v_fam), 'ST Family', 'Mother', true, v_fam);
  -- business entities and their members, as the owner with triggers off (registration flows own the real inserts)
  set local session_replication_role = replica;
  insert into public.business_entities (tenant_id, entity_type, legal_name, referred_by_tenant_id, status)
  values (v_ta, 'subcontractor', 'ST Entity A', v_ta, 'active') returning id into be_a;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status)
  values (v_tb, 'subcontractor', 'ST Entity B', 'active') returning id into be_b;
  insert into public.business_entities (id, tenant_id, entity_type, legal_name, status) values
    (pm_e, v_tp, 'plan_management', 'ST PM firm', 'active'), (pm_e2, v_tp, 'plan_management', 'ST PM firm 2', 'active');
  insert into public.business_entities (id, tenant_id, entity_type, legal_name, status, space_activated_at) values
    (pr_e, v_tp, 'provider', 'ST Provider', 'active', now()), (pr_e2, v_tp, 'provider', 'ST Provider 2', 'active', now());
  insert into public.business_entity_members (entity_id, user_id, role, active) values
    (be_a, v_ent, 'owner', true), (pm_e, v_pm, 'owner', true), (pr_e, v_prov, 'owner', true);
  -- the auditor holds an active assignment to tenant A; the second auditor's assignment to A was revoked. Tenant A
  -- has the Auditor Portal on (both its modules), as any organisation an auditor works in does: since
  -- 20261218100000 an assignment admits its auditor only while the portal is on.
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  values (v_ta, 'auditor-portal', true), (v_ta, 'compliance-docs', true)
  on conflict do nothing;
  update public.tenant_modules set is_enabled = true
   where tenant_id = v_ta and module_id in ('auditor-portal', 'compliance-docs');
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_aud, v_ta, v_cad, 'active', v_op, now()), (v_aud_x, v_ta, v_cad, 'revoked', v_op, now());
  set local session_replication_role = origin;

  insert into st_ctx values ('ta', v_ta), ('tb', v_tb), ('tp', v_tp), ('ca', c_a), ('cb', c_b),
    ('ea', e_a), ('ea2', e_a2), ('eb', e_b), ('bea', be_a), ('beb', be_b),
    ('pme', pm_e), ('pme2', pm_e2), ('pre', pr_e), ('pre2', pr_e2), ('u_worker_b', v_wrk_b), ('u_manager_b', v_mgr_b);
  insert into st_persona values ('anon', null, 'anon'), ('signup', v_signup, 'authenticated'),
    ('family', v_fam, 'authenticated'), ('client', v_cli, 'authenticated'), ('partner', v_par, 'authenticated'),
    ('entity', v_ent, 'authenticated'), ('pm', v_pm, 'authenticated'), ('provider', v_prov, 'authenticated'),
    ('worker_a', v_wrk, 'authenticated'), ('worker_a2', v_wrk2, 'authenticated'), ('manager_a', v_mgr, 'authenticated'),
    ('company_admin_a', v_cad, 'authenticated'), ('prtcas_operator', v_op, 'authenticated'), ('auditor', v_aud, 'authenticated'),
    ('manager_b', v_mgr_b, 'authenticated'), ('worker_b', v_wrk_b, 'authenticated'), ('auditor_revoked', v_aud_x, 'authenticated');
end $$;

-- ---- W: write matrix ---------------------------------------------------------------------------------------------
-- (id, bucket, path, the personas it passes for, personas left unpinned). Everyone else is refused.
create temp table st_w (id text primary key, bucket text, tpl text, pass text[], free text[]) on commit drop;
insert into st_w values
  -- files: V4 - a tenant id in the second folder only counts after client-docs/ or compliance/
  ('W01 files B/A/x', 'files', '{tb}/{ta}/st-w.pdf', array['manager_b', 'worker_b'], null),
  ('W02 files A/B/x', 'files', '{ta}/{tb}/st-w.pdf', array['worker_a', 'worker_a2', 'manager_a', 'company_admin_a'], array['partner']),
  ('W03 files B/receipts', 'files', '{tb}/receipts/st-w.pdf', array['manager_b', 'worker_b'], null),
  ('W04 files client-docs/B', 'files', 'client-docs/{tb}/{cb}/st-w.pdf', array['manager_b', 'worker_b'], null),
  ('W05 files compliance/B', 'files', 'compliance/{tb}/{new}/st-w.pdf', array['manager_b', 'worker_b'], null),
  ('W06 files B/employee-docs/<B employee>', 'files', '{tb}/employee-docs/{eb}/st-w.pdf', array['manager_b', 'worker_b'], null),
  ('W07 files B/employee-docs/<A employee>', 'files', '{tb}/employee-docs/{ea}/st-w.pdf', array['manager_b'], null),
  ('W08 files reports/A (other prefix, own tenant second)', 'files', 'reports/{ta}/st-w.pdf', null, null),
  ('W09 files reports/B', 'files', 'reports/{tb}/st-w.pdf', null, null),
  ('W10 files <any uuid>/A', 'files', '{new}/{ta}/st-w.pdf', null, null),
  ('W11 files agreements/<entity A>', 'files', 'agreements/{bea}-1730000000.pdf', null, null),
  ('W12 files A/employee-docs/<A2 employee>', 'files', '{ta}/employee-docs/{ea2}/st-w.pdf', array['worker_a2', 'manager_a', 'company_admin_a'], null),
  ('W13 files bare file name', 'files', 'st-w.pdf', null, null),
  ('W14 files client-docs/A', 'files', 'client-docs/{ta}/{ca}/st-w.pdf', array['worker_a', 'worker_a2', 'manager_a', 'company_admin_a'], array['partner']),
  ('W15 files P/A/x', 'files', '{tp}/{ta}/st-w.pdf', array['prtcas_operator'], null),
  ('W16 files A/P/x', 'files', '{ta}/{tp}/st-w.pdf', array['worker_a', 'worker_a2', 'manager_a', 'company_admin_a'], array['partner']),
  ('W17 files client-docs/client-docs/A', 'files', 'client-docs/client-docs/{ta}/st-w.pdf', null, null),
  -- qualification-documents: V5 - the second folder is an employee of the caller's tenant
  ('Q01 qualification B/<A employee>', 'qualification-documents', '{tb}/{ea}/{new}/st-q.pdf', null, null),
  ('Q02 qualification A/<B employee>', 'qualification-documents', '{ta}/{eb}/{new}/st-q.pdf', null, null),
  ('Q03 qualification B/<B employee>', 'qualification-documents', '{tb}/{eb}/{new}/st-q.pdf', array['manager_b', 'worker_b'], null),
  ('Q04 qualification A/<A employee>', 'qualification-documents', '{ta}/{ea}/{new}/st-q.pdf', array['manager_a', 'company_admin_a', 'worker_a'], null),
  ('Q05 qualification A/<A2 employee>', 'qualification-documents', '{ta}/{ea2}/{new}/st-q.pdf', array['manager_a', 'company_admin_a', 'worker_a2'], null),
  ('Q06 qualification A/<not an employee>', 'qualification-documents', '{ta}/{new}/{new}/st-q.pdf', null, null),
  ('Q07 qualification P/<A employee>', 'qualification-documents', '{tp}/{ea}/{new}/st-q.pdf', null, null),
  -- buckets clients do not write (platform admin / service role only)
  ('O01 compliance-docs A/x', 'compliance-docs', '{ta}/st-w.pdf', null, null),
  ('O02 compliance-logos', 'compliance-logos', 'st-owner_example.test/logo-1730000000.png', null, null),
  ('O03 intake-uploads', 'intake-uploads', 'claims/{new}/st-w.pdf', null, null),
  ('O04 worker-documents A/<A employee>', 'worker-documents', '{ta}/{ea}/st-w.pdf', null, null),
  ('O05 worker-documents qualification-shaped', 'worker-documents', '{ta}/{ea}/{new}/st-q.pdf', null, null),
  -- entity-keyed buckets: the first folder is an entity the caller is an (owner/admin) member of
  ('O06 pm-invoices own firm', 'pm-invoices', '{pme}/{new}/st-w.pdf', array['pm'], null),
  ('O07 pm-invoices other firm', 'pm-invoices', '{pme2}/{new}/st-w.pdf', null, null),
  ('O08 pm-invoices tenant-shaped', 'pm-invoices', '{ta}/{ea}/st-w.pdf', null, null),
  ('O09 pm-onboarding own firm', 'pm-onboarding', '{pme}/{new}/st-w.pdf', array['pm'], null),
  ('O10 pm-onboarding other firm', 'pm-onboarding', '{pme2}/{new}/st-w.pdf', null, null),
  ('O11 sub-onboarding own provider', 'sub-onboarding', '{pre}/{new}/st-w.pdf', array['provider'], null),
  ('O12 sub-onboarding other provider', 'sub-onboarding', '{pre2}/{new}/st-w.pdf', null, null),
  ('O13 subcontractor-docs own entity', 'subcontractor-docs', '{bea}/abn-1730000000.pdf', array['entity'], null),
  ('O14 subcontractor-docs other entity', 'subcontractor-docs', '{beb}/abn-1730000000.pdf', null, null),
  -- avatars: the caller's own folder (the auditor's writes are all refused by auditor_no_insert)
  ('O15 avatars own folder', 'avatars', '{me}/avatar.png',
     array['signup', 'family', 'client', 'partner', 'entity', 'pm', 'provider', 'worker_a', 'worker_a2', 'manager_a',
           'company_admin_a', 'prtcas_operator', 'manager_b', 'worker_b'], null),
  ('O16 avatars another login''s folder', 'avatars', '{u_worker_b}/avatar.png', array['worker_b'], null),
  ('O17 avatars another login''s folder (2)', 'avatars', '{u_manager_b}/avatar.png', array['manager_b'], null);

do $$
declare
  w record;
  p record;
  v_name text;
  v_got text;
begin
  for w in select * from st_w order by id loop
    for p in select * from st_persona order by k loop
      if p.k = any (coalesce(w.free, '{}')) then
        continue;
      end if;
      v_name := pg_temp.st_path(w.tpl, p.uid);
      v_got := pg_temp.st_try(p.role, p.uid,
        format('insert into storage.objects (bucket_id, name, owner, owner_id) values (%L, %L, %L, %L)',
               w.bucket, v_name, p.uid, p.uid));
      perform pg_temp.st_check(format('%s as %s', w.id, p.k), v_got,
        case when p.k = any (coalesce(w.pass, '{}')) then 'rows:1' else 'refused' end);
    end loop;
  end loop;
end $$;

-- ---- L: the app's own uploads, path shape and persona as in src/ --------------------------------------------------
create temp table st_l (id text primary key, persona text, bucket text, tpl text) on commit drop;
insert into st_l values
  ('L01 DocumentsTab', 'manager_a', 'files', 'client-docs/{ta}/{ca}/1730000000-plan.pdf'),
  ('L02 ServiceAgreementsRegister signed copy', 'company_admin_a', 'files', 'client-docs/{ta}/{ca}/1730000000-signed_agreement.pdf'),
  ('L03 CoordCase (designated worker coordinator)', 'worker_a', 'files', 'client-docs/{ta}/{ca}/1730000000-case_note.pdf'),
  ('L04 CoordCase (staff coordinator)', 'manager_a', 'files', 'client-docs/{ta}/{ca}/1730000000-review.pdf'),
  ('L05 ShiftCompletionWizard / offline replay', 'worker_a', 'files', 'compliance/{ta}/{new}/1730000000-photo.jpg'),
  ('L06 InvoiceSettingsDialog / WhiteLabel logo', 'company_admin_a', 'files', '{ta}/branding/logo-1730000000.png'),
  ('L07 WorkerExpensesTab receipt', 'worker_a', 'files', '{ta}/receipts/1730000000-receipt.jpg'),
  ('L08 Expenses receipt', 'manager_a', 'files', '{ta}/receipts/1730000000-taxi.jpg'),
  ('L09 WorkerDocumentsTab', 'worker_a', 'files', '{ta}/employee-docs/{ea}/1730000000-licence.pdf'),
  ('L10 EsignPrepare source', 'manager_a', 'files', '{ta}/usign/{new}/source.pdf'),
  ('L11 FileUpload attachment', 'manager_a', 'files', '{ta}/client/{ca}/1730000000-referral.pdf'),
  ('L12 Documents folder upload', 'manager_a', 'files', '{ta}/documents/{new}/1730000000-policy.pdf'),
  ('L13 CarePlanUpload', 'manager_a', 'files', '{ta}/care-plans/1730000000-plan.pdf'),
  ('L14 HcpPriceUploader', 'company_admin_a', 'files', '{ta}/hcp-prices/1730000000-prices.csv'),
  ('L15 DocumentsTab in tenant B', 'manager_b', 'files', 'client-docs/{tb}/{cb}/1730000000-plan.pdf'),
  ('L16 QualificationDialog (manager)', 'manager_a', 'qualification-documents', '{ta}/{ea}/{new}/1730000000-first_aid.pdf'),
  ('L17 QualificationDialog (company_admin)', 'company_admin_a', 'qualification-documents', '{ta}/{ea2}/{new}/1730000000-wwcc.pdf'),
  ('L18 PmInvoiceIntakePanel', 'pm', 'pm-invoices', '{pme}/{new}/invoice_1.pdf'),
  ('L19 PM onboarding plan', 'pm', 'pm-onboarding', '{pme}/{new}/ndis_plan.pdf'),
  ('L20 subcontractor client onboarding', 'provider', 'sub-onboarding', '{pre}/{new}/referral.pdf'),
  ('L21 OnboardingForm document', 'entity', 'subcontractor-docs', '{bea}/insurance-1730000000.pdf'),
  ('L22 Settings avatar (worker)', 'worker_a', 'avatars', '{me}/avatar.png'),
  ('L23 Settings avatar (family login)', 'family', 'avatars', '{me}/avatar.jpg');

do $$
declare
  l record;
  p record;
begin
  for l in select * from st_l order by id loop
    select * into p from st_persona where k = l.persona;
    perform pg_temp.st_check(format('%s as %s', l.id, l.persona),
      pg_temp.st_try(p.role, p.uid,
        format('insert into storage.objects (bucket_id, name, owner, owner_id) values (%L, %L, %L, %L)',
               l.bucket, pg_temp.st_path(l.tpl, p.uid), p.uid, p.uid)),
      'rows:1');
  end loop;
end $$;

-- ---- R: read matrix over planted objects -------------------------------------------------------------------------
-- (id, bucket, path, the personas that see it, personas left unpinned). Everyone else sees nothing.
create temp table st_r (id text primary key, bucket text, tpl text, see text[], free text[], name text) on commit drop;
insert into st_r (id, bucket, tpl, see, free) values
  ('R01 files B/A/x', 'files', '{tb}/{ta}/st-r.pdf', array['manager_b', 'worker_b'], null),
  ('R02 files A/B/x', 'files', '{ta}/{tb}/st-r.pdf', array['worker_a', 'worker_a2', 'manager_a', 'company_admin_a'], array['partner', 'auditor']),
  ('R03 files client-docs/B', 'files', 'client-docs/{tb}/{cb}/st-r.pdf', array['manager_b', 'worker_b'], null),
  ('R04 files reports/A', 'files', 'reports/{ta}/st-r.pdf', null, null),
  ('R05 files client-docs/A', 'files', 'client-docs/{ta}/{ca}/st-r.pdf', array['worker_a', 'worker_a2', 'manager_a', 'company_admin_a'], array['partner', 'auditor']),
  ('R06 files compliance/A', 'files', 'compliance/{ta}/{new}/st-r.pdf', array['worker_a', 'worker_a2', 'manager_a', 'company_admin_a'], array['partner', 'auditor']),
  ('R07 files A/usign sealed (edge-written)', 'files', '{ta}/usign/{new}/sealed.pdf', array['worker_a', 'worker_a2', 'manager_a', 'company_admin_a'], array['partner', 'auditor']),
  ('R08 files agreements/<entity A> (edge-written)', 'files', 'agreements/{bea}-1730000000.pdf', array['worker_a', 'worker_a2', 'manager_a', 'company_admin_a'], array['partner', 'auditor']),
  ('R09 files agreements/<entity B>', 'files', 'agreements/{beb}-1730000000.pdf', array['manager_b', 'worker_b'], null),
  ('R10 files A/employee-docs/<A employee>', 'files', '{ta}/employee-docs/{ea}/st-r.pdf', array['worker_a', 'manager_a', 'company_admin_a'], array['auditor']),
  ('R11 files P/A/x', 'files', '{tp}/{ta}/st-r.pdf', array['prtcas_operator'], null),
  ('R12 files <any uuid>/A', 'files', '{new}/{ta}/st-r.pdf', null, null),
  ('R13 qualification A/<B employee>', 'qualification-documents', '{ta}/{eb}/{new}/st-r.pdf', array['manager_a', 'company_admin_a', 'auditor'], null),
  ('R14 qualification B/<B employee>', 'qualification-documents', '{tb}/{eb}/{new}/st-r.pdf', array['manager_b', 'worker_b'], null),
  ('R15 qualification A/<A employee>', 'qualification-documents', '{ta}/{ea}/{new}/st-r.pdf', array['worker_a', 'manager_a', 'company_admin_a', 'auditor'], null),
  ('R16 qualification B/<A employee>', 'qualification-documents', '{tb}/{ea}/{new}/st-r.pdf', array['manager_b'], null),
  ('R17 worker-documents A/<A2 employee>', 'worker-documents', '{ta}/{ea2}/st-r.pdf', array['worker_a2', 'manager_a', 'company_admin_a'], null),
  ('R18 pm-invoices tenant-shaped', 'pm-invoices', '{ta}/{ea}/{new}/st-r.pdf', null, null),
  ('R19 subcontractor-docs entity A', 'subcontractor-docs', '{bea}/st-r.pdf', array['entity', 'manager_a', 'company_admin_a'], null),
  ('R20 subcontractor-docs entity B', 'subcontractor-docs', '{beb}/st-r.pdf', array['manager_b'], null),
  ('R21 pm-invoices own firm', 'pm-invoices', '{pme}/{new}/st-r.pdf', array['pm'], null),
  ('R22 pm-onboarding own firm', 'pm-onboarding', '{pme}/{new}/st-r.pdf', array['pm'], null),
  ('R23 sub-onboarding own provider', 'sub-onboarding', '{pre}/{new}/st-r.pdf', array['provider'], null);

do $$
declare
  r record;
  p record;
  v_name text;
begin
  for r in select * from st_r order by id loop
    v_name := pg_temp.st_path(r.tpl, null);
    update st_r set name = v_name where id = r.id;
    insert into storage.objects (bucket_id, name) values (r.bucket, v_name);
  end loop;
  for r in select * from st_r order by id loop
    for p in select * from st_persona order by k loop
      if p.k = any (coalesce(r.free, '{}')) then
        continue;
      end if;
      perform pg_temp.st_check(format('%s seen by %s', r.id, p.k), pg_temp.st_see(p.role, p.uid, r.bucket, r.name),
        case when p.k = any (coalesce(r.see, '{}')) then 'rows:1' else 'rows:0' end);
    end loop;
  end loop;
end $$;

-- ---- D: deletes and updates --------------------------------------------------------------------------------------
do $$
declare
  p record;
  v_obj text;
  v_ok text;
begin
  -- a planted object in tenant B's namespace with tenant A second: only B deletes it
  select name into v_obj from st_r where id = 'R01 files B/A/x';
  for p in select * from st_persona order by k loop
    perform pg_temp.st_check(format('D01 files B/A/x deleted by %s', p.k),
      pg_temp.st_try(p.role, p.uid, format($q$delete from storage.objects where bucket_id = 'files' and name = %L$q$, v_obj)),
      case when p.k in ('manager_b', 'worker_b') then 'rows:1' else 'refused' end);
  end loop;
  -- and the mirror image: A/B/x is not tenant B's to delete
  select name into v_obj from st_r where id = 'R02 files A/B/x';
  for p in select * from st_persona where k in ('manager_b', 'worker_b') loop
    perform pg_temp.st_check(format('D02 files A/B/x deleted by %s', p.k),
      pg_temp.st_try(p.role, p.uid, format($q$delete from storage.objects where bucket_id = 'files' and name = %L$q$, v_obj)), 'refused');
  end loop;
  -- agreements/ objects are written and removed by the service role only
  select name into v_obj from st_r where id = 'R08 files agreements/<entity A> (edge-written)';
  for p in select * from st_persona order by k loop
    perform pg_temp.st_check(format('D03 files agreements/<entity A> deleted by %s', p.k),
      pg_temp.st_try(p.role, p.uid, format($q$delete from storage.objects where bucket_id = 'files' and name = %L$q$, v_obj)), 'refused');
  end loop;
  select name into v_obj from st_r where id = 'R04 files reports/A';
  perform pg_temp.st_check('D04 files reports/A deleted by manager_a',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'manager_a'),
      format($q$delete from storage.objects where bucket_id = 'files' and name = %L$q$, v_obj)), 'refused');

  -- FileUpload / WorkerDocumentsTab removes
  select name into v_obj from st_r where id = 'R07 files A/usign sealed (edge-written)';
  perform pg_temp.st_check('D05 FileUpload remove of an own-tenant object by manager_a',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'manager_a'),
      format($q$delete from storage.objects where bucket_id = 'files' and name = %L$q$, v_obj)), 'rows:1');
  select name into v_obj from st_r where id = 'R10 files A/employee-docs/<A employee>';
  perform pg_temp.st_check('D06 WorkerDocumentsTab remove by worker_a (own folder)',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'worker_a'),
      format($q$delete from storage.objects where bucket_id = 'files' and name = %L$q$, v_obj)), 'rows:1');
  perform pg_temp.st_check('D07 worker_a2 removes worker_a''s employee document',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'worker_a2'),
      format($q$delete from storage.objects where bucket_id = 'files' and name = %L$q$, v_obj)), 'refused');

  -- qualification-documents removes: staff of the tenant in the first folder only (QualificationDialog)
  select name into v_obj from st_r where id = 'R15 qualification A/<A employee>';
  perform pg_temp.st_check('D08 QualificationDialog remove by manager_a',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'manager_a'),
      format($q$delete from storage.objects where bucket_id = 'qualification-documents' and name = %L$q$, v_obj)), 'rows:1');
  for p in select * from st_persona where k in ('worker_a', 'manager_b', 'worker_b', 'partner', 'auditor') loop
    perform pg_temp.st_check(format('D09 qualification A/<A employee> deleted by %s', p.k),
      pg_temp.st_try(p.role, p.uid, format($q$delete from storage.objects where bucket_id = 'qualification-documents' and name = %L$q$, v_obj)), 'refused');
  end loop;
  select name into v_obj from st_r where id = 'R14 qualification B/<B employee>';
  perform pg_temp.st_check('D10 qualification B/<B employee> deleted by manager_a',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'manager_a'),
      format($q$delete from storage.objects where bucket_id = 'qualification-documents' and name = %L$q$, v_obj)), 'refused');

  -- files has no update policy: an object cannot be renamed into another tenant's namespace
  select name into v_obj from st_r where id = 'R05 files client-docs/A';
  perform pg_temp.st_check('D11 manager_a moves an A object into tenant B''s namespace',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'manager_a'),
      format($q$update storage.objects set name = %L where bucket_id = 'files' and name = %L$q$,
             (select v from st_ctx where k = 'tb') || '/moved/st-r.pdf', v_obj)), 'refused');

  -- OnboardingForm uploads each document file to a new path (L21); since 20261114120000 a member can no longer
  -- overwrite, remove or move a stored file (the file behind a verified document stays the one PRTCAS checked)
  select name into v_obj from st_r where id = 'R19 subcontractor-docs entity A';
  perform pg_temp.st_check('D12 the entity owner overwrites its document''s file in place (no member UPDATE policy)',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'entity'),
      format($q$update storage.objects set metadata = '{"size": 1}' where bucket_id = 'subcontractor-docs' and name = %L$q$, v_obj)), 'rows:0');
  perform pg_temp.st_check('D12b the entity owner removes its document''s file (no member DELETE policy)',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'entity'),
      format($q$delete from storage.objects where bucket_id = 'subcontractor-docs' and name = %L$q$, v_obj)), 'rows:0');
  perform pg_temp.st_check('D13 the entity owner moves its document into entity B''s folder',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'entity'),
      format($q$update storage.objects set name = %L where bucket_id = 'subcontractor-docs' and name = %L$q$,
             (select v from st_ctx where k = 'beb') || '/moved.pdf', v_obj)), 'refused');
  perform pg_temp.st_check('D14 manager_a updates entity A''s document',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'manager_a'),
      format($q$update storage.objects set metadata = '{}' where bucket_id = 'subcontractor-docs' and name = %L$q$, v_obj)), 'refused');

  -- Settings re-uploads the avatar with upsert; it cannot be moved into another login's folder
  insert into storage.objects (bucket_id, name, owner) values ('avatars', (select uid from st_persona where k = 'worker_a') || '/avatar.png',
    (select uid from st_persona where k = 'worker_a'));
  v_obj := (select uid from st_persona where k = 'worker_a') || '/avatar.png';
  perform pg_temp.st_check('D15 Settings avatar upsert (update) by worker_a',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'worker_a'),
      format($q$update storage.objects set metadata = '{"size": 2}' where bucket_id = 'avatars' and name = %L$q$, v_obj)), 'rows:1');
  perform pg_temp.st_check('D16 worker_a moves its avatar into worker_b''s folder',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'worker_a'),
      format($q$update storage.objects set name = %L where bucket_id = 'avatars' and name = %L$q$,
             (select uid from st_persona where k = 'worker_b') || '/avatar.png', v_obj)), 'refused');
  perform pg_temp.st_check('D17 manager_b updates worker_a''s avatar',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'manager_b'),
      format($q$update storage.objects set metadata = '{}' where bucket_id = 'avatars' and name = %L$q$, v_obj)), 'refused');
end $$;

-- ---- X: the qualification-documents policies hold on their own --------------------------------------------------
-- Same personas, shapes and expectations as W (Q rows) and R (qualification rows), with every row of employees,
-- auditor_assignments and user_roles (its table, user_role_grants, since MPW1) visible to the caller: a permissive read-all policy on each, and every
-- restrictive read policy's USING relaxed to true (ALTER TABLE ... DISABLE ROW LEVEL SECURITY is refused while the
-- fixtures' deferred constraint triggers are pending). Both are undone right after the probes.
create temp table st_x_saved (tbl regclass, pol name, qual text) on commit drop;
do $$
declare
  t regclass;
  r record;
begin
  foreach t in array array['public.employees'::regclass, 'public.auditor_assignments'::regclass, 'public.user_role_grants'::regclass] loop
    execute format('create policy st_x_read_all on %s as permissive for select to authenticated using (true)', t);
    for r in select pl.polname, pg_get_expr(pl.polqual, pl.polrelid) as qual from pg_policy pl
              where pl.polrelid = t and not pl.polpermissive and pl.polcmd in ('r', '*') and pl.polqual is not null loop
      insert into st_x_saved values (t, r.polname, r.qual);
      execute format('alter policy %I on %s using (true)', r.polname, t);
    end loop;
  end loop;
end $$;

do $$
declare
  w record;
  r record;
  p record;
begin
  for w in select * from st_w where bucket = 'qualification-documents' order by id loop
    for p in select * from st_persona order by k loop
      continue when p.k = any (coalesce(w.free, '{}'));
      perform pg_temp.st_check(format('X %s as %s', w.id, p.k),
        pg_temp.st_try(p.role, p.uid,
          format('insert into storage.objects (bucket_id, name, owner, owner_id) values (%L, %L, %L, %L)',
                 w.bucket, pg_temp.st_path(w.tpl, p.uid), p.uid, p.uid)),
        case when p.k = any (coalesce(w.pass, '{}')) then 'rows:1' else 'refused' end);
    end loop;
  end loop;
  for r in select * from st_r where bucket = 'qualification-documents' order by id loop
    for p in select * from st_persona order by k loop
      continue when p.k = any (coalesce(r.free, '{}'));
      perform pg_temp.st_check(format('X %s seen by %s', r.id, p.k), pg_temp.st_see(p.role, p.uid, r.bucket, r.name),
        case when p.k = any (coalesce(r.see, '{}')) then 'rows:1' else 'rows:0' end);
    end loop;
  end loop;
end $$;

-- A login employed by two providers: worker in tenant A (an employee row there) and manager of tenant B (its
-- profile's tenant). With its A employee row readable it sees its own qualification files in A's namespace (the
-- worker branch), but only tenant A's staff may delete A's compliance evidence: the delete policy itself ties the
-- first folder to the caller's tenant (under today's employees RLS the row is hidden, so the read already fails).
do $$
declare
  v_mgr_b uuid := (select uid from st_persona where k = 'manager_b');
  v_emp uuid;
  v_obj text;
begin
  insert into public.employees (tenant_id, user_id, full_name, is_active)
  values ((select v from st_ctx where k = 'ta'), v_mgr_b, 'ST Manager B, also a worker of A', true) returning id into v_emp;
  v_obj := (select v from st_ctx where k = 'ta') || '/' || v_emp || '/' || gen_random_uuid() || '/st-d.pdf';
  insert into storage.objects (bucket_id, name) values ('qualification-documents', v_obj);
  perform pg_temp.st_check('X D18 dual-employer manager_b sees its own A qualification file',
    pg_temp.st_see('authenticated', v_mgr_b, 'qualification-documents', v_obj), 'rows:1');
  perform pg_temp.st_check('X D19 dual-employer manager_b deletes its own A qualification file',
    pg_temp.st_try('authenticated', v_mgr_b,
      format($q$delete from storage.objects where bucket_id = 'qualification-documents' and name = %L$q$, v_obj)), 'refused');
  perform pg_temp.st_check('X D20 manager_a deletes the same file (tenant A staff)',
    pg_temp.st_try('authenticated', (select uid from st_persona where k = 'manager_a'),
      format($q$delete from storage.objects where bucket_id = 'qualification-documents' and name = %L$q$, v_obj)), 'rows:1');
  -- leave the extra employee row out of the later sections
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'qualification-documents' and name = v_obj;
  perform set_config('storage.allow_delete_query', 'false', true);
  delete from public.employees where id = v_emp;
end $$;

do $$
declare
  r record;
begin
  for r in select * from st_x_saved loop
    execute format('alter policy %I on %s using (%s)', r.pol, r.tbl, r.qual);
  end loop;
  drop policy st_x_read_all on public.employees;
  drop policy st_x_read_all on public.auditor_assignments;
  drop policy st_x_read_all on public.user_role_grants;
end $$;

-- ---- C: catalog --------------------------------------------------------------------------------------------------
do $$
declare
  v_extra text;
  v_missing text;
  v_fn regprocedure;
begin
  -- C1 the permissive client write policies on storage.objects are exactly the reviewed ones
  with cur as (
    select pl.polname::text || '|' || pl.polcmd::text as k from pg_policy pl
     where pl.polrelid = 'storage.objects'::regclass and pl.polpermissive and pl.polcmd in ('a', 'w', 'd', '*')
       and (pl.polroles = array[0::oid] or pl.polroles && array['anon'::regrole::oid, 'authenticated'::regrole::oid])),
  rev(k) as (values ('Admins can delete compliance docs|d'), ('Admins can upload compliance docs|a'),
    ('Users can delete their own avatar|d'), ('Users can update their own avatar|w'), ('Users can upload their own avatar|a'),
    ('files_delete_own_tenant|d'), ('files_insert_own_tenant|a'), ('pm_invoices_entity_write|a'), ('pm_onboarding_entity_write|a'),
    ('qualification_docs_delete|d'), ('qualification_docs_write|a'), ('sub_onboarding_write|a'), ('subdocs_member_upload|a'))
  select (select string_agg(k, ', ' order by k) from (select k from cur except select k from rev) x),
         (select string_agg(k, ', ' order by k) from (select k from rev except select k from cur) y)
    into v_extra, v_missing;
  if v_extra is not null or v_missing is not null then
    insert into st_fail values (format('[C1 storage.objects client write policies differ from the reviewed list: new %s; gone %s]',
      coalesce(v_extra, '-'), coalesce(v_missing, '-')));
  end if;

  -- C2 the permissive client read policies likewise
  with cur as (
    select pl.polname::text || '|' || pl.polcmd::text as k from pg_policy pl
     where pl.polrelid = 'storage.objects'::regclass and pl.polpermissive and pl.polcmd in ('r', '*')
       and (pl.polroles = array[0::oid] or pl.polroles && array['anon'::regrole::oid, 'authenticated'::regrole::oid])),
  rev(k) as (values ('Avatars are publicly viewable|r'), ('Avatars are viewable by authenticated users|r'),
    ('Purchasers can download compliance docs|r'), ('files_read_own_tenant|r'), ('intake_uploads_staff_read|r'),
    ('pm_invoices_entity_read|r'), ('pm_onboarding_read|r'), ('qualification_docs_read|r'), ('sub_onboarding_read|r'),
    ('subdocs_member_read|r'), ('subdocs_staff_read|r'), ('worker_documents_read|r'))
  select (select string_agg(k, ', ' order by k) from (select k from cur except select k from rev) x),
         (select string_agg(k, ', ' order by k) from (select k from rev except select k from cur) y)
    into v_extra, v_missing;
  if v_extra is not null or v_missing is not null then
    insert into st_fail values (format('[C2 storage.objects client read policies differ from the reviewed list: new %s; gone %s]',
      coalesce(v_extra, '-'), coalesce(v_missing, '-')));
  end if;

  -- C3 every bucket is a reviewed one
  with rev(id) as (values ('avatars'), ('compliance-docs'), ('compliance-logos'), ('files'), ('intake-uploads'),
    ('pm-invoices'), ('pm-onboarding'), ('qualification-documents'), ('sub-onboarding'), ('subcontractor-docs'), ('worker-documents'))
  select (select string_agg(id, ', ' order by id) from (select b.id::text from storage.buckets b except select id from rev) x),
         (select string_agg(id, ', ' order by id) from (select id from rev except select b.id::text from storage.buckets b) y)
    into v_extra, v_missing;
  if v_extra is not null or v_missing is not null then
    insert into st_fail values (format('[C3 storage buckets differ from the reviewed list: new %s; gone %s]',
      coalesce(v_extra, '-'), coalesce(v_missing, '-')));
  end if;

  -- C4 the files helpers: SECURITY DEFINER, fixed search_path, not callable by anon or PUBLIC, callable by authenticated;
  -- and the policies use the write helper for INSERT/DELETE and the read helper for SELECT
  if to_regprocedure('public.files_write_allowed(text)') is null or to_regprocedure('public.file_belongs_to_my_tenant(text)') is null then
    insert into st_fail values ('[C4 public.files_write_allowed(text) or public.file_belongs_to_my_tenant(text) is missing]');
  end if;
  foreach v_fn in array array[to_regprocedure('public.files_write_allowed(text)'), to_regprocedure('public.file_belongs_to_my_tenant(text)')] loop
    continue when v_fn is null;
    if not coalesce((select p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')
                       from pg_proc p where p.oid = v_fn), false) then
      insert into st_fail values (format('[C4 %s is not SECURITY DEFINER with a fixed search_path]', v_fn));
    end if;
    if has_function_privilege('anon', v_fn, 'execute') or not has_function_privilege('authenticated', v_fn, 'execute')
       or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where p.oid = v_fn and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      insert into st_fail values (format('[C4 %s: anon or PUBLIC can execute it, or authenticated cannot]', v_fn));
    end if;
  end loop;
  if (select count(*) from pg_policy pl join pg_depend d on d.classid = 'pg_policy'::regclass and d.objid = pl.oid
       where pl.polrelid = 'storage.objects'::regclass
         and ((pl.polname in ('files_insert_own_tenant', 'files_delete_own_tenant') and d.refobjid = to_regprocedure('public.files_write_allowed(text)'))
           or (pl.polname = 'files_read_own_tenant' and d.refobjid = to_regprocedure('public.file_belongs_to_my_tenant(text)')))) is distinct from 3::bigint then
    insert into st_fail values ('[C4 the files policies do not use files_write_allowed (insert, delete) and file_belongs_to_my_tenant (read)]');
  end if;

  -- C5 no other storage table has a client policy (all are RLS-on with no policy: written by the Storage API only)
  select string_agg(c.relname::text, ', ' order by c.relname) into v_extra
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'storage' and c.relkind in ('r', 'p') and c.relname <> 'objects'
     and (not c.relrowsecurity
          or exists (select 1 from pg_policy pl where pl.polrelid = c.oid
                      and (pl.polroles = array[0::oid] or pl.polroles && array['anon'::regrole::oid, 'authenticated'::regrole::oid])));
  if v_extra is not null then
    insert into st_fail values (format('[C5 storage tables with RLS off or a client policy: %s]', v_extra));
  end if;
end $$;

-- report: every failure recorded above, through one NULL-safe accumulator
do $$
declare
  r record;
  fails text := '';
  v_n int;
begin
  select count(*) into v_n from st_res;
  for r in select msg from st_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[storage_audit_ties_regression.sql:639 failure (message had a NULL part)]');
  end loop;
  if v_n is null or v_n < 1341 then
    fails := fails || coalesce(format('[only %s storage probes ran] ', v_n), '[storage_audit_ties_regression.sql:642 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'storage audit ties regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'storage audit ties regression PASS (% probes: W % shapes, L % uploads, R % objects, D, X, C1-C5)', v_n,
    (select count(*) from st_w), (select count(*) from st_l), (select count(*) from st_r);
end $$;

rollback;
