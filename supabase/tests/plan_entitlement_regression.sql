-- Plan/module entitlement regression.
--
-- Guards two defects found on 2026-08-14, both of which were live in production:
--
--   1. ESCALATION. `authenticated` held UPDATE on tenants.plan and tenants.max_modules, the RLS
--      UPDATE policy had no column restriction (Postgres RLS cannot restrict columns), and no
--      trigger guarded them. A company_admin could set their own tenant to 'enterprise' — and
--      trg_tenant_plan_sync_modules would then enable ~50 modules including payroll / ai / agents /
--      auditor-portal. Alternatively they could skip the plan column entirely and upsert the
--      premium rows straight into tenant_modules, whose policy was FOR ALL with only a tenant check.
--      Evidence it was exercised: one free-plan tenant had 30 modules enabled, and 6 non-enterprise
--      tenants had premium modules on.
--
--   2. UNDER-DELIVERY. The paid Starter tier (A$199/mo) mapped onto the FREE module set in both
--      billing bridges, so a paying customer could not reach compliance docs, the family portal,
--      claiming or rostering — all four advertised on the tier.
--
-- Runs inside one always-rolled-back transaction, so it is safe against any database and persists
-- nothing. It raises only on failure, so `psql -v ON_ERROR_STOP=1` gives the pass/fail exit code.
--
-- Run:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/plan_entitlement_regression.sql

begin;

-- Privileges now come from 20260814180000_codify_table_grants.sql, NOT from this file. They were
-- briefly granted here to get the gate green, but a test that grants what it needs cannot detect the
-- migration failing to grant it — it would mask exactly the drift this suite is meant to catch. The
-- assertion below verifies the migration did its job instead.

do $$
declare
  v_t uuid; v_uid uuid := gen_random_uuid();
  v_fail text := '';
  v_plan text; v_cap integer; v_n integer; v_attr int2vector;
begin
  -- ================= FIXTURES =================
  insert into public.tenants (name, slug, plan)
    values ('ENTTEST tenant', 'enttest-'||substr(md5(clock_timestamp()::text),1,8), 'professional')
    returning id into v_t;

  -- profiles and user_roles both FK to auth.users, so a real auth row is required. Column set
  -- mirrors the seed migrations (20260725120000_seed_prtcas_test_accounts.sql).
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change, email_change_token_new,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token
  ) values (
    '00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated',
    'enttest-'||substr(v_uid::text,1,8)||'@prtcas.test', crypt('x', gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    jsonb_build_object('full_name','Ent Test Admin'),
    now(), now(), '', '', '', '', '', '', '', ''
  );

  -- on_auth_user_created may have created the profile already; make sure it points at our tenant.
  insert into public.profiles (id, tenant_id) values (v_uid, v_t)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_uid, 'company_admin')
    on conflict do nothing;

  -- ================= PRIVILEGES ARE CODIFIED, NOT INHERITED FROM PROD =================
  -- The gate first went red here because `authenticated` had no privileges on a fresh build: prod had
  -- them only as out-of-band GRANTs no migration recorded. If this fails, the migrations again produce
  -- a schema that is correct but an app that cannot function.
  if not has_table_privilege('authenticated', 'public.tenants', 'UPDATE')
     or not has_table_privilege('authenticated', 'public.tenant_modules', 'INSERT') then
    v_fail := v_fail || coalesce(' [P1 authenticated lacks the table privileges the app needs — the grant migration did not run]', '[plan_entitlement_regression.sql:68 failure (message had a NULL part)]');
  end if;
  -- TRUNCATE bypasses RLS, so no client role may ever hold it.
  if has_table_privilege('authenticated', 'public.tenants', 'TRUNCATE')
     or has_table_privilege('anon', 'public.tenants', 'TRUNCATE') then
    v_fail := v_fail || coalesce(' [P2 a client role holds TRUNCATE, which is not row-filtered]', '[plan_entitlement_regression.sql:73 failure (message had a NULL part)]');
  end if;
  -- anon must not have regained DML beyond the two deliberate public-form tables.
  if has_table_privilege('anon', 'public.tenants', 'INSERT')
     or has_table_privilege('anon', 'public.tenant_modules', 'INSERT') then
    v_fail := v_fail || coalesce(' [P3 anon can write tenant tables]', '[plan_entitlement_regression.sql:78 failure (message had a NULL part)]');
  end if;

  -- P4: NO permissive policy anywhere may be declared `TO public`, for any command. In Postgres that
  -- means every role, anon included, so such a policy reads as "anon is welcome here" even when its
  -- predicate denies anon — which is precisely how a grant-derivation script (mine, on 2026-08-14) was
  -- misled into handing anon INSERT/UPDATE/DELETE on 20/17/15 tables. 33 policies were narrowed to
  -- their real audience (22 write + 11 read); a policy must state who it is for.
  declare v_loose text;
  begin
    select string_agg(tablename || '.' || policyname || '(' || cmd || ')', ', ' order by tablename)
      into v_loose
      from pg_policies
     where schemaname = 'public' and permissive = 'PERMISSIVE' and 'public' = any(roles);
    if v_loose is not null then
      v_fail := v_fail || coalesce(format(' [P4 permissive policies still declared TO public: %s]', v_loose), '[plan_entitlement_regression.sql:93 failure (message had a NULL part)]');
    end if;
  end;

  -- P6: anon's entire reachable surface. Reads are the two genuine public-reference tables; writes are
  -- the deliberate public form(s). Anything else appearing here means the surface widened.
  declare v_anon text;
  begin
    select string_agg(distinct table_name || ':' || privilege_type, ', ' order by table_name || ':' || privilege_type)
      into v_anon
      from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'anon';
    -- demo_requests:INSERT left the surface in 20260929070000 (demo requests go through the
    -- Turnstile-verified submit-demo-request function), family_verification_attempts:INSERT in 20261029150000 (its only
    -- writer is the service-role family-verify function), so anon writes nothing.
    if coalesce(v_anon,'') <> 'ndis_support_category_rules:SELECT, subscription_plans:SELECT' then
      v_fail := v_fail || coalesce(format(' [P6 anon grant surface changed: %s]', coalesce(v_anon,'(none)')), '[plan_entitlement_regression.sql:109 failure (message had a NULL part)]');
    end if;
  end;

  -- P5: every table anon can still READ must have a policy that admits anon, so the grant surface and
  -- the policy surface cannot drift apart again.
  declare v_unbacked int;
  begin
    select count(*) into v_unbacked
      from information_schema.role_table_grants g
     where g.table_schema = 'public' and g.grantee = 'anon' and g.privilege_type = 'SELECT'
       and not exists (
         select 1 from pg_policies p
          where p.schemaname = 'public' and p.tablename = g.table_name
            and p.permissive = 'PERMISSIVE' and p.cmd in ('SELECT','ALL')
            and ('anon' = any(p.roles) or 'public' = any(p.roles)));
    if v_unbacked > 0 then
      v_fail := v_fail || coalesce(format(' [P5 %s anon SELECT grant(s) have no backing policy]', v_unbacked), '[plan_entitlement_regression.sql:126 failure (message had a NULL part)]');
    end if;
  end;

  -- ================= STRUCTURAL: the guard must not be column-scoped =================
  -- `BEFORE UPDATE OF plan` matches the columns named in the UPDATE *statement*, not the columns
  -- whose values changed — so a client sending only {max_modules: 999} would never fire it. A guard
  -- that is skippable by choosing your column list is not a guard. tgattr must be empty (all cols).
  select t.tgattr into v_attr from pg_trigger t
   where t.tgrelid = 'public.tenants'::regclass and t.tgname = 'trg_tenants_guard_billing_columns';
  if v_attr is null then
    v_fail := v_fail || coalesce(' [S1 trg_tenants_guard_billing_columns is missing]', '[plan_entitlement_regression.sql:137 failure (message had a NULL part)]');
  elsif trim(v_attr::text) <> '' then
    -- A non-empty tgattr means the trigger was declared `UPDATE OF <cols>`.
    v_fail := v_fail || coalesce(format(' [S2 guard trigger is column-scoped (tgattr=%s); it must fire on ALL updates]', v_attr), '[plan_entitlement_regression.sql:140 failure (message had a NULL part)]');
  end if;

  -- No blanket FOR ALL policy may remain on tenant_modules.
  if exists (select 1 from pg_policies
              where schemaname='public' and tablename='tenant_modules' and cmd='ALL'
                and permissive='PERMISSIVE') then
    v_fail := v_fail || coalesce(' [S3 a blanket PERMISSIVE FOR ALL policy is back on tenant_modules]', '[plan_entitlement_regression.sql:147 failure (message had a NULL part)]');
  end if;

  -- ================= STARTER TIER CONTENTS =================
  select count(*) into v_n from (select unnest(public.plan_default_modules('starter')) m) s
   where s.m in ('compliance-docs','family-portal','finance','planning','timesheets');
  if v_n <> 5 then
    v_fail := v_fail || coalesce(format(' [E1 starter must grant its 4 advertised features, only %s/5 present]', v_n), '[plan_entitlement_regression.sql:154 failure (message had a NULL part)]');
  end if;

  if public.plan_max_modules('starter') is distinct from 14 then
    v_fail := v_fail || coalesce(format(' [E2 starter cap should be 14, got %s]', public.plan_max_modules('starter')), '[plan_entitlement_regression.sql:158 failure (message had a NULL part)]');
  end if;

  -- Pricing v3 ladder: the published module counts must reconcile exactly, 14 -> 24 -> 36 -> 53
  -- (non-platform). Growth SHRANK from 29 when Business was introduced, then gained U-Sign; if
  -- someone widens it further, Business stops being a distinct tier and the sheet becomes false.
  if cardinality(public.plan_default_modules('starter'))      - 5 is distinct from 14 then
    v_fail := v_fail || coalesce(format(' [E6 starter should grant 14 billable modules, got %s]',
                               cardinality(public.plan_default_modules('starter')) - 5), '[plan_entitlement_regression.sql:165 failure (message had a NULL part)]'); end if;
  if cardinality(public.plan_default_modules('professional')) - 5 is distinct from 24 then
    v_fail := v_fail || coalesce(format(' [E7 growth should grant 24 billable modules, got %s]',
                               cardinality(public.plan_default_modules('professional')) - 5), '[plan_entitlement_regression.sql:168 failure (message had a NULL part)]'); end if;
  if cardinality(public.plan_default_modules('business'))     - 5 is distinct from 36 then
    v_fail := v_fail || coalesce(format(' [E8 business should grant 36 billable modules, got %s]',
                               cardinality(public.plan_default_modules('business')) - 5), '[plan_entitlement_regression.sql:171 failure (message had a NULL part)]'); end if;
  if cardinality(public.plan_default_modules('enterprise'))   - 5 is distinct from 53 then
    v_fail := v_fail || coalesce(format(' [E9 enterprise should grant 53 billable modules, got %s]',
                               cardinality(public.plan_default_modules('enterprise')) - 5), '[plan_entitlement_regression.sql:174 failure (message had a NULL part)]'); end if;

  -- Strict nesting all the way up, so every "Everything in <lower tier>" claim is literally true.
  if exists (select unnest(public.plan_default_modules('professional')) except
             select unnest(public.plan_default_modules('business'))) then
    v_fail := v_fail || coalesce(' [E10 growth is not a subset of business]', '[plan_entitlement_regression.sql:180 failure (message had a NULL part)]'); end if;
  if exists (select unnest(public.plan_default_modules('business')) except
             select unnest(public.plan_default_modules('enterprise'))) then
    v_fail := v_fail || coalesce(' [E11 business is not a subset of enterprise]', '[plan_entitlement_regression.sql:183 failure (message had a NULL part)]'); end if;

  -- Premium add-ons are Enterprise-only under v3 — Business must not carry any.
  if exists (select 1 from (select unnest(public.plan_default_modules('business')) m) s
              where s.m in ('payroll','ai','agents','auditor-portal','field-service','sales-agent')) then
    v_fail := v_fail || coalesce(' [E12 a premium add-on leaked into the business tier]', '[plan_entitlement_regression.sql:188 failure (message had a NULL part)]'); end if;

  -- The billing table must agree with the published sheet — PER-WORKER since pricing v4
  -- (2026-12-17, v5): A$9 / A$15 / A$22 per worker per month, minimum 5 workers, unlimited clients.
  if not exists (select 1 from public.subscription_plans
                  where code='starter' and monthly_price_cents=900 and annual_price_cents=9000
                    and billing_unit='worker' and min_seats=5) then
    v_fail := v_fail || coalesce(' [E13 starter is not priced A$9 / A$90 per worker with a 5-worker minimum]', '[plan_entitlement_regression.sql:195 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.subscription_plans
                  where code='business' and monthly_price_cents=2200 and annual_price_cents=22000
                    and billing_unit='worker' and min_seats=5 and is_public) then
    v_fail := v_fail || coalesce(' [E14 the business tier is missing or mispriced]', '[plan_entitlement_regression.sql:199 failure (message had a NULL part)]'); end if;
  -- E17: every public tier bills per worker with the same 5-worker floor. A flat-priced public
  -- tier reappearing here means the old model leaked back — its Stripe ids would bill 5x.
  if exists (select 1 from public.subscription_plans
              where is_public and (billing_unit is distinct from 'worker' or min_seats is distinct from 5)) then
    v_fail := v_fail || coalesce(' [E17 a public tier is not per-worker with a 5-worker minimum]', '[plan_entitlement_regression.sql:204 failure (message had a NULL part)]'); end if;
  -- E18: per-worker means unlimited clients; no public tier may carry a client cap.
  if exists (select 1 from public.subscription_plans
              where is_public and max_active_clients_per_capability is not null) then
    v_fail := v_fail || coalesce(' [E18 a public tier still carries an active-client cap]', '[plan_entitlement_regression.sql:208 failure (message had a NULL part)]'); end if;
  -- E19: the seat definition exists, is INVOKER (not definer), and anon cannot call it.
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname='public' and p.proname='tenant_billable_seats' and not p.prosecdef) then
    v_fail := v_fail || coalesce(' [E19 tenant_billable_seats is missing or SECURITY DEFINER]', '[plan_entitlement_regression.sql:212 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.tenant_billable_seats(uuid)', 'EXECUTE') then
    v_fail := v_fail || coalesce(' [E19 anon can execute tenant_billable_seats]', '[plan_entitlement_regression.sql:214 failure (message had a NULL part)]'); end if;
  -- E20: the 30-day trial (2026-09-23). New tenants get a clock by default, the status function is
  -- INVOKER and closed to anon, the expiry job is scheduled, and the guard covers the clock.
  if not exists (select 1 from information_schema.columns
                  where table_name='tenants' and column_name='trial_ends_at'
                    and column_default ilike '%30 days%') then
    v_fail := v_fail || coalesce(' [E20 tenants.trial_ends_at is missing or has no 30-day default]', '[plan_entitlement_regression.sql:220 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname='public' and p.proname='tenant_trial_status' and not p.prosecdef) then
    v_fail := v_fail || coalesce(' [E20 tenant_trial_status is missing or SECURITY DEFINER]', '[plan_entitlement_regression.sql:223 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.tenant_trial_status(uuid)', 'EXECUTE') then
    v_fail := v_fail || coalesce(' [E20 anon can execute tenant_trial_status]', '[plan_entitlement_regression.sql:225 failure (message had a NULL part)]'); end if;
  if has_function_privilege('authenticated', 'public.expire_trials()', 'EXECUTE') then
    v_fail := v_fail || coalesce(' [E20 authenticated can run expire_trials]', '[plan_entitlement_regression.sql:227 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from cron.job where jobname = 'expire-trials') then
    v_fail := v_fail || coalesce(' [E20 expire-trials cron is not scheduled]', '[plan_entitlement_regression.sql:229 failure (message had a NULL part)]'); end if;
  if position('trial_ends_at' in pg_get_functiondef('public.tg_tenants_guard_billing_columns()'::regprocedure)) = 0 then
    v_fail := v_fail || coalesce(' [E20 the billing guard does not cover trial_ends_at]', '[plan_entitlement_regression.sql:231 failure (message had a NULL part)]'); end if;
  -- E21: the consent oracle is tenant-guarded (2026-09-24). has_active_consent and
  -- has_participant_consent must stay SECURITY DEFINER — client_consents is append-only and its RLS
  -- is deliberately narrow — and they take a bare client id, so before the guard any authenticated
  -- user could ask them about any client in any tenant and get a true/false answer about that
  -- person's consent. No row crosses the boundary; the answer is the disclosure. The guard admits
  -- service_role (the edge functions, where auth.uid() is NULL) or a caller whose tenant owns the
  -- client, so both names must remain in the body. Dropping either one silently reopens the oracle.
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname='public' and p.proname in ('has_active_consent','has_participant_consent')
         and p.prosecdef) <> 2 then
    v_fail := v_fail || coalesce(' [E21 a consent predicate is missing or no longer SECURITY DEFINER]', '[plan_entitlement_regression.sql:242 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.has_active_consent(uuid,text,text,text,uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public.has_participant_consent(uuid)', 'EXECUTE') then
    v_fail := v_fail || coalesce(' [E21 anon can execute a consent predicate]', '[plan_entitlement_regression.sql:245 failure (message had a NULL part)]'); end if;
  if position('get_user_tenant_id' in pg_get_functiondef('public.has_active_consent(uuid,text,text,text,uuid)'::regprocedure)) = 0
     or position('service_role' in pg_get_functiondef('public.has_active_consent(uuid,text,text,text,uuid)'::regprocedure)) = 0 then
    v_fail := v_fail || coalesce(' [E21 has_active_consent lost its tenant guard — it is a cross-tenant oracle again]', '[plan_entitlement_regression.sql:248 failure (message had a NULL part)]'); end if;
  if position('get_user_tenant_id' in pg_get_functiondef('public.has_participant_consent(uuid)'::regprocedure)) = 0
     or position('service_role' in pg_get_functiondef('public.has_participant_consent(uuid)'::regprocedure)) = 0 then
    v_fail := v_fail || coalesce(' [E21 has_participant_consent lost its tenant guard — it is a cross-tenant oracle again]', '[plan_entitlement_regression.sql:251 failure (message had a NULL part)]'); end if;
  -- E22: the employees RLS fall-through stays closed (2026-09-24). worker_self_scope used to read
  -- "… OR my_employee_id() IS NULL", which is true both for a non-worker AND for a worker whose
  -- login is not yet linked to their employees row — and every employee created in HR or by the CSV
  -- bulk invite starts unlinked. Those accounts fell through to the tenant-wide permissive policy
  -- and could read bank, super and salary for the whole tenant. An unlinked caller must match
  -- nothing; link_my_employee_record() (SECURITY DEFINER, unaffected by RLS) is the way out.
  if exists (select 1 from pg_policies
              where schemaname='public' and tablename='employees'
                and policyname in ('worker_self_scope','worker_no_delete')
                and (coalesce(qual,'') like '%my_employee_id() IS NULL%'
                  or coalesce(with_check,'') like '%my_employee_id() IS NULL%')) then
    v_fail := v_fail || coalesce(' [E22 employees worker scope still falls through when my_employee_id() IS NULL]', '[plan_entitlement_regression.sql:263 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from pg_policies
                  where schemaname='public' and tablename='employees'
                    and policyname='worker_self_scope' and permissive='RESTRICTIVE') then
    v_fail := v_fail || coalesce(' [E22 worker_self_scope on employees is missing or no longer RESTRICTIVE]', '[plan_entitlement_regression.sql:267 failure (message had a NULL part)]'); end if;
  -- E23: the ABN checksum lives in the database, not only in the form. business_entities.abn is
  -- plain text and the write paths that matter (the public registration edge function, the
  -- update_my_onboarding RPC) never load src/lib/abn.ts. The constraint is deliberately NOT VALID —
  -- pre-existing rows are a human's problem, every new write is enforced — so this checks the
  -- function's arithmetic rather than the constraint's convalidated flag.
  if not coalesce(public.is_valid_abn('51824753556') and public.is_valid_abn('51 824 753 556'), false)
     or public.is_valid_abn('12345678901') is not false     -- eleven digits, not an ABN
     or public.is_valid_abn('00000000019') is not false then -- passes the modulus, never issued
    v_fail := v_fail || coalesce(' [E23 is_valid_abn is missing or is not the ATO modulus-89 check]', '[plan_entitlement_regression.sql:276 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from pg_constraint
                  where conname='business_entities_abn_ck'
                    and conrelid='public.business_entities'::regclass) then
    v_fail := v_fail || coalesce(' [E23 business_entities has no ABN checksum constraint]', '[plan_entitlement_regression.sql:280 failure (message had a NULL part)]'); end if;
  -- Annual must be exactly ten months (two free) on every PUBLIC tier that has an annual price.
  -- Scoped to is_public deliberately: the retired multi_segment row keeps its pre-v3 annual price
  -- (which used the old 0.85 x 10 formula) and must not be dragged into the new rule.
  if exists (select 1 from public.subscription_plans
              where is_public
                and annual_price_cents is not null and monthly_price_cents is not null
                and annual_price_cents <> monthly_price_cents * 10) then
    v_fail := v_fail || coalesce(' [E15 a public annual price is not exactly 10x monthly (two months free)]', '[plan_entitlement_regression.sql:288 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.subscription_plans where code='multi_segment' and is_public) then
    v_fail := v_fail || coalesce(' [E16 the retired multi_segment tier is still public]', '[plan_entitlement_regression.sql:290 failure (message had a NULL part)]'); end if;

  -- Starter must be a strict superset of free (it costs money) …
  if exists (select unnest(public.plan_default_modules('free')) except
             select unnest(public.plan_default_modules('starter'))) then
    v_fail := v_fail || coalesce(' [E3 starter is not a superset of free]', '[plan_entitlement_regression.sql:295 failure (message had a NULL part)]');
  end if;
  -- … and a subset of Growth, or Growth''s published "Everything in Starter" is false.
  if exists (select unnest(public.plan_default_modules('starter')) except
             select unnest(public.plan_default_modules('professional'))) then
    v_fail := v_fail || coalesce(' [E4 starter is not a subset of professional]', '[plan_entitlement_regression.sql:300 failure (message had a NULL part)]');
  end if;
  -- Premium add-ons must never leak into free or starter.
  if exists (select 1 from (select unnest(public.plan_default_modules('starter')) m) s
              where s.m in ('payroll','ai','agents','auditor-portal','field-service','sales-agent')) then
    v_fail := v_fail || coalesce(' [E5 a premium add-on leaked into the starter tier]', '[plan_entitlement_regression.sql:305 failure (message had a NULL part)]');
  end if;

  -- ================= BEHAVIOUR AS A REAL COMPANY_ADMIN =================
  -- BOTH the role and the JWT claims are required. Set only one and RLS is never evaluated, so
  -- every negative assertion below would pass vacuously.
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims',
                     json_build_object('sub', v_uid, 'role','authenticated')::text, true);

  begin
    update public.tenants set plan='enterprise' where id=v_t;
    v_fail := v_fail || coalesce(' [A1 company_admin self-granted the enterprise plan]', '[plan_entitlement_regression.sql:317 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%plan_change_forbidden%' then
      v_fail := v_fail || coalesce(format(' [A1 blocked by the wrong error: %s]', sqlerrm), '[plan_entitlement_regression.sql:320 failure (message had a NULL part)]');
    end if;
  end;

  begin
    update public.tenants set max_modules=999 where id=v_t;
    v_fail := v_fail || coalesce(' [A2 company_admin raised their own module cap]', '[plan_entitlement_regression.sql:326 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%plan_change_forbidden%' then
      v_fail := v_fail || coalesce(format(' [A2 blocked by the wrong error: %s]', sqlerrm), '[plan_entitlement_regression.sql:329 failure (message had a NULL part)]');
    end if;
  end;

  -- The guard must not be a blanket lock on the table.
  begin
    update public.tenants set name = name where id=v_t;
  exception when others then
    v_fail := v_fail || coalesce(format(' [A3 guard blocked a benign settings update: %s]', sqlerrm), '[plan_entitlement_regression.sql:337 failure (message had a NULL part)]');
  end;

  -- payroll is an enterprise add-on; this tenant is professional.
  begin
    insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_t,'payroll',true);
    v_fail := v_fail || coalesce(' [A4 enabled a non-entitled premium module via tenant_modules]', '[plan_entitlement_regression.sql:343 failure (message had a NULL part)]');
  exception when others then null;  -- RLS refusal is the expected outcome
  end;

  -- An entitled module must still install, or the app store is broken. Uses `reporting`, which is in
  -- Growth's set. This assertion previously used `helpdesk` and started failing when pricing v3 shrank
  -- Growth from 29 modules to 19+usign and moved helpdesk up to Business — the RLS refusal was correct
  -- and the fixture was stale. Keep this module inside plan_default_modules('professional').
  begin
    insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_t,'reporting',true)
      on conflict (tenant_id, module_id) do update set is_enabled=true;
  exception when others then
    v_fail := v_fail || coalesce(format(' [A5 an ENTITLED module was refused: %s]', sqlerrm), '[plan_entitlement_regression.sql:355 failure (message had a NULL part)]');
  end;

  -- Guard the fixture itself, so a future tier reshuffle fails loudly here rather than as a confusing
  -- RLS error above.
  if not coalesce('reporting' = any(public.plan_default_modules('professional')), false) then
    v_fail := v_fail || coalesce(' [A5b fixture stale: reporting is no longer in the Growth module set]', '[plan_entitlement_regression.sql:361 failure (message had a NULL part)]');
  end if;

  -- Disabling anything must always be allowed, including a module the plan no longer grants —
  -- otherwise a tenant is stranded, unable to uninstall legacy rows.
  begin
    insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_t,'inventory',false)
      on conflict (tenant_id, module_id) do update set is_enabled=false;
  exception when others then
    v_fail := v_fail || coalesce(format(' [A6 could not record a DISABLED non-entitled module: %s]', sqlerrm), '[plan_entitlement_regression.sql:370 failure (message had a NULL part)]');
  end;

  -- The platform-staff RPCs must refuse a non-platform caller. Since Q06 (20261225094900) a browser login may not
  -- call set_tenant_plan at all, and platform_set_tenant_plan, the audited path Admin uses, refuses it itself.
  begin
    perform public.set_tenant_plan(v_t, 'enterprise');
    v_fail := v_fail || coalesce(' [A7 a non-platform caller changed a plan via set_tenant_plan]', '[plan_entitlement_regression.sql:376 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'permission denied for function set_tenant_plan%' then
      v_fail := v_fail || coalesce(format(' [A7 refused by the wrong error: %s]', sqlerrm), '[plan_entitlement_regression.sql:379 failure (message had a NULL part)]');
    end if;
  end;
  begin
    perform public.platform_set_tenant_plan(v_t, 'enterprise');
    v_fail := v_fail || coalesce(' [A7b a non-platform caller changed a plan via platform_set_tenant_plan]', '[A7b failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'not_authorised' then
      v_fail := v_fail || coalesce(format(' [A7b refused by the wrong error: %s]', sqlerrm), '[A7b failure (message had a NULL part)]');
    end if;
  end;

  reset role;
  perform set_config('request.jwt.claims', null, true);

  -- The plan must be untouched by all of the above.
  select plan::text into v_plan from public.tenants where id=v_t;
  if v_plan is distinct from 'professional' then
    v_fail := v_fail || coalesce(format(' [A8 plan drifted to %s despite every write being refused]', v_plan), '[plan_entitlement_regression.sql:389 failure (message had a NULL part)]');
  end if;

  if v_fail is distinct from '' then
    raise exception 'PLAN ENTITLEMENT REGRESSION FAILED:%', coalesce(v_fail, '<a failure message contained NULL; see the suite>');
  end if;

  raise notice 'plan_entitlement_regression: all checks passed';
end $$;

rollback;
