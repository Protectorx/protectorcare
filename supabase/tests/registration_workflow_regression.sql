-- Provider-registration workflow regression: declare → notify → review queue → verify → claim.
--
-- Guards the defect found 2026-08-14: the loop was fully built (set_tenant_registration,
-- list_pending_tenant_registrations, verify_tenant_registration, validate_provider_registration +
-- auto-validate trigger + daily cron, get_claiming_context) but the FIRST HANDOFF was missing —
-- validate_provider_registration notifies only on a verified↔unverified TRANSITION, and a fresh
-- declaration goes NULL → NULL, which is not a transition. So a provider could declare and nobody,
-- on either side, was told. Declarations accumulated in a queue no one knew to open.
--
-- Also asserts the platform-only gates on the new operations surface, and that a register source
-- cannot be activated without a URL — an active-but-empty source is exactly what left
-- public.provider_register at 0 rows, which makes auto-verification silently impossible.
--
-- Runs inside one always-rolled-back transaction, so it is safe against any database and persists
-- nothing. It raises only on failure, so `psql -v ON_ERROR_STOP=1` gives the pass/fail exit code.
--
-- Run:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/registration_workflow_regression.sql

begin;

-- Privileges come from 20260814180000_codify_table_grants.sql — see the note in
-- plan_entitlement_regression.sql for why this suite must not grant them itself.

do $$
declare
  v_t uuid; v_uid uuid := gen_random_uuid(); v_pa uuid; v_pa_tenant uuid;
  v_fail text := '';
  v_n int; v_ctx jsonb; v_st jsonb;
begin
  -- A platform_admin is required to exercise the review side. Create one if this database has none
  -- (a fresh migration-built DB will not).
  select ur.user_id into v_pa from public.user_roles ur where ur.role='platform_admin'::app_role limit 1;
  if v_pa is null then
    select id into v_pa_tenant from public.tenants where is_platform is true order by created_at limit 1;
    if v_pa_tenant is null then
      insert into public.tenants (name, slug, is_platform)
        values ('REGFLOW platform','regflow-plat-'||substr(md5(clock_timestamp()::text),1,8), true)
        returning id into v_pa_tenant;
    end if;
    v_pa := gen_random_uuid();
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change, email_change_token_new,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token
    ) values ('00000000-0000-0000-0000-000000000000', v_pa, 'authenticated','authenticated',
      'regflow-pa-'||substr(v_pa::text,1,8)||'@prtcas.test', crypt('x', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
      '','','','','','','','');
    insert into public.profiles (id, tenant_id) values (v_pa, v_pa_tenant)
      on conflict (id) do update set tenant_id=excluded.tenant_id;
    insert into public.user_roles (user_id, role) values (v_pa,'platform_admin') on conflict do nothing;
  end if;

  -- ================= FIXTURES: a provider tenant with an NDIS capability =================
  insert into public.tenants (name, slug, plan)
    values ('REGFLOW provider','regflow-'||substr(md5(clock_timestamp()::text),1,8), 'starter')
    returning id into v_t;
  insert into public.tenant_capabilities (tenant_id, capability, enabled)
    values (v_t, 'care.ndis', true) on conflict do nothing;
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change, email_change_token_new,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token
  ) values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated','authenticated',
    'regflow-'||substr(v_uid::text,1,8)||'@prtcas.test', crypt('x', gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    '','','','','','','','');
  insert into public.profiles (id, tenant_id) values (v_uid, v_t)
    on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_uid,'company_admin') on conflict do nothing;

  -- ================= STEP 1: the provider declares "registered" =================
  -- BOTH role and JWT claims are required or RLS/auth.uid() are never evaluated.
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
  perform public.set_tenant_registration('ndis','registered','4050001234');

  -- Self-declaring must NOT grant direct claiming — that is the whole point of verification.
  v_ctx := public.get_claiming_context('ndis');
  if coalesce((v_ctx->>'can_claim_directly')::boolean, true) then
    v_fail := v_fail || coalesce(' [D1 a self-declared registration was allowed to claim directly]', '[registration_workflow_regression.sql:83 failure (message had a NULL part)]');
  end if;
  reset role; perform set_config('request.jwt.claims', null, true);

  -- ================= STEP 2: both sides were actually told =================
  select count(*) into v_n from public.notifications
   where tenant_id = v_t and title like '%registration submitted for verification%';
  if v_n < 1 then
    v_fail := v_fail || coalesce(' [D2 the declaring provider was not notified]', '[registration_workflow_regression.sql:91 failure (message had a NULL part)]');
  end if;

  -- Scoped to THIS tenant's name, not just the title: a title-only match would pass vacuously off
  -- any pre-existing notification in the database.
  select count(*) into v_n from public.notifications n
    join public.tenants t on t.id = n.tenant_id
   where t.is_platform
     and n.title = 'Provider registration awaiting verification'
     and n.message like '%REGFLOW provider%'
     and n.message like '%4050001234%';
  if v_n < 1 then
    v_fail := v_fail || coalesce(' [D3 PRTCAS was not notified that THIS declaration is awaiting review]', '[registration_workflow_regression.sql:103 failure (message had a NULL part)]');
  end if;

  -- ================= STEP 3: it reaches the review queue =================
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims', json_build_object('sub',v_pa,'role','authenticated')::text, true);
  select count(*) into v_n from public.list_pending_tenant_registrations() q where q.tenant_id = v_t;
  if v_n <> 1 then
    v_fail := v_fail || coalesce(format(' [D4 expected 1 pending row in the review queue, got %s]', v_n), '[registration_workflow_regression.sql:111 failure (message had a NULL part)]');
  end if;

  -- ================= STEP 4: approval unlocks direct claiming =================
  perform public.verify_tenant_registration(v_t, 'ndis', true);
  reset role; perform set_config('request.jwt.claims', null, true);
  if not coalesce(public.tenant_can_claim_directly(v_t, 'ndis'), false) then
    v_fail := v_fail || coalesce(' [D5 still cannot claim directly after platform approval]', '[registration_workflow_regression.sql:118 failure (message had a NULL part)]');
  end if;

  -- ================= STEP 5: the new surfaces are platform-only =================
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
  begin
    perform public.registration_workflow_status();
    v_fail := v_fail || coalesce(' [D6 a company_admin read the platform workflow status]', '[registration_workflow_regression.sql:126 failure (message had a NULL part)]');
  exception when others then null;
  end;
  begin
    perform public.set_provider_register_source('ndis','x','https://example.gov.au/a.csv','csv',true);
    v_fail := v_fail || coalesce(' [D7 a company_admin configured a register source]', '[registration_workflow_regression.sql:131 failure (message had a NULL part)]');
  exception when others then null;
  end;
  begin
    perform public.nudge_undeclared_registrations(null);
    v_fail := v_fail || coalesce(' [D8 a company_admin sent platform nudges]', '[registration_workflow_regression.sql:136 failure (message had a NULL part)]');
  exception when others then null;
  end;
  reset role; perform set_config('request.jwt.claims', null, true);

  -- ================= STEP 6: dormancy is reported, not hidden =================
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims', json_build_object('sub',v_pa,'role','authenticated')::text, true);
  v_st := public.registration_workflow_status();
  if v_st->'programs' is null
     or not exists (select 1 from jsonb_array_elements(v_st->'programs') x where x->>'program'='ndis') then
    v_fail := v_fail || coalesce(' [D9 workflow status does not report the ndis programme]', '[registration_workflow_regression.sql:147 failure (message had a NULL part)]');
  end if;
  if (select x->'register_rows' from jsonb_array_elements(v_st->'programs') x
       where x->>'program'='ndis') is null then
    v_fail := v_fail || coalesce(' [D10 workflow status omits register_rows — the number that reveals dormancy]', '[registration_workflow_regression.sql:151 failure (message had a NULL part)]');
  end if;

  -- An active source with no URL is the exact state that made auto-verification impossible.
  begin
    perform public.set_provider_register_source('ndis','REGFLOW probe','','csv',true);
    v_fail := v_fail || coalesce(' [D11 activated a register source with no url]', '[registration_workflow_regression.sql:157 failure (message had a NULL part)]');
  exception when others then null;
  end;
  -- …but saving it inactive for later configuration must work.
  begin
    perform public.set_provider_register_source('ndis','REGFLOW probe','','csv',false);
  exception when others then
    v_fail := v_fail || coalesce(format(' [D12 could not save an inactive unconfigured source: %s]', sqlerrm), '[registration_workflow_regression.sql:164 failure (message had a NULL part)]');
  end;
  -- A non-http URL must be refused.
  begin
    perform public.set_provider_register_source('ndis','REGFLOW probe','ftp://x/y.csv','csv',false);
    v_fail := v_fail || coalesce(' [D13 accepted a non-http register url]', '[registration_workflow_regression.sql:169 failure (message had a NULL part)]');
  exception when others then null;
  end;
  reset role; perform set_config('request.jwt.claims', null, true);

  -- ================= STEP 7: declaring "unregistered" routes to the umbrella =================
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
  perform public.set_tenant_registration('aged_care','unregistered', null);
  v_ctx := public.get_claiming_context('aged_care');
  reset role; perform set_config('request.jwt.claims', null, true);
  if coalesce((v_ctx->>'can_claim_directly')::boolean, true) then
    v_fail := v_fail || coalesce(' [D14 an unregistered declaration was allowed to claim directly]', '[registration_workflow_regression.sql:181 failure (message had a NULL part)]');
  end if;
  if v_ctx->>'umbrella_tenant_id' is null then
    v_fail := v_fail || coalesce(' [D15 an unregistered provider was not linked to an umbrella]', '[registration_workflow_regression.sql:184 failure (message had a NULL part)]');
  end if;

  if v_fail is distinct from '' then
    raise exception 'REGISTRATION WORKFLOW REGRESSION FAILED:%', coalesce(v_fail, '<a failure message contained NULL; see the suite>');
  end if;

  raise notice 'registration_workflow_regression: all checks passed';
end $$;

rollback;
