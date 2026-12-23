-- 20261223181600_auditor_logins_do_not_read_buyer_profiles: an auditor login reads no compliance-template buyer's
-- business profile, nor any purchase of theirs, through the data API, whichever of the rule's arms makes it an
-- auditor login; it still reads a purchase made under its own login; and a buyer's own login still reads its own
-- rows. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   F  the fixtures are what each probe needs: every login's address has a profile and a purchase, the permissive
--      read policies alone would admit each login to its own, each auditor login also has a purchase made under its
--      own id (another address), and each auditor login is one by exactly one arm of the rule (the role, an
--      assignment, the auditor_accounts mark, or account_type external_auditor on the login)
--   B  a buyer's login (no auditor arm) reads its own profile and purchase and no one else's
--   A  each auditor login reads no profile: not the one of the address it was made for, not any other; and of the
--      purchases only the one made under its own id, never the one of the address it was made for
--   C  _caller_is_auditor_login() answers about the caller only (true for each auditor login, false for the buyer),
--      takes no argument, is SECURITY DEFINER with an empty search_path, runs for authenticated and not for anon or
--      PUBLIC; _is_auditor_login(uuid) stays closed to clients and service_role holds EXECUTE on it in its own ACL
--      (the Rust service's auditor check and the edge resolver call it as service_role; the entry is the migration's
--      grant, or where default privileges give service_role functions anyway the same entry, which this cannot tell
--      apart)
--   P  the policies are RESTRICTIVE, SELECT, for authenticated, with their calls wrapped in (select ...) (the
--      purchases' keeping its user_id = auth.uid() arm), and each plan evaluates them once (an InitPlan); the buyers'
--      own permissive read policies are unchanged

begin;

create temp table ab_fail (msg text) on commit drop;
create temp table ab_res (probe text) on commit drop;
grant insert, select on ab_fail, ab_res to anon, authenticated;

-- As a signed-in login (its id and the email in its token), the given statement's single value; or 'err:<state>'.
create function pg_temp.ab_as(p_uid uuid, p_email text, p_sql text) returns text
language plpgsql as $f$
declare
  v text;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'email', p_email, 'aud', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into v;
  exception when others then
    v := 'err:' || sqlstate;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

create temp table ab_login (persona text primary key, uid uuid, email text) on commit drop;

do $$
declare
  v_tag text := substr(md5(random()::text), 1, 10);
  v_tenant uuid;
  r record;
begin
  insert into public.tenants (name, slug, plan) values ('AB Org', 'ab-' || v_tag, 'starter') returning id into v_tenant;
  insert into ab_login
  select p, gen_random_uuid(), 'ab-' || p || '-' || v_tag || '@example.test'
    from unnest(array['buyer', 'other', 'by_role', 'by_assignment', 'by_mark', 'by_metadata']) p;

  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select l.uid, l.email, 'x', now(), '{}'::jsonb,
         case when l.persona = 'by_metadata' then '{"full_name":"AB","account_type":"external_auditor"}'::jsonb
              else '{"full_name":"AB"}'::jsonb end,
         'authenticated', 'authenticated'
    from ab_login l;
  insert into public.profiles (id, full_name) select uid, 'AB ' || persona from ab_login on conflict (id) do nothing;

  -- the profile and a purchase of each login's own address, as a buyer of templates under it would have
  insert into public.compliance_business_profiles (email, business_name, abn)
  select l.email, 'AB ' || l.persona || ' Co', '11111111111' from ab_login l;
  insert into public.compliance_doc_entitlements (email, scope, status, paddle_transaction_id, amount_paid)
  select l.email, 'bundle_both', 'active', 'ab-txn-' || l.persona || '-' || v_tag, 65.99 from ab_login l;
  -- and, for each auditor login, a purchase made under its own login (another address: reached by the id alone)
  insert into public.compliance_doc_entitlements (email, scope, status, paddle_transaction_id, user_id)
  select 'ab-own-' || l.persona || '-' || v_tag || '@example.test', 'bundle_core', 'active',
         'ab-own-txn-' || l.persona || '-' || v_tag, l.uid
    from ab_login l where l.persona like 'by\_%';

  -- one arm each: the role, an assignment, the mark. Giving the role or an assignment also marks the login
  -- (20261029130000); the mark is taken off again (it is append-only, so with its triggers held off, as only a
  -- direct owner session can) so that the role and the assignment are each the only arm of their login.
  insert into public.user_roles (user_id, role)
  select uid, 'auditor' from ab_login where persona = 'by_role';
  insert into public.auditor_assignments (auditor_user_id, tenant_id, status)
  select uid, v_tenant, 'requested' from ab_login where persona = 'by_assignment';
  perform set_config('session_replication_role', 'replica', true);
  delete from public.auditor_accounts where user_id in (select uid from ab_login where persona in ('by_role', 'by_assignment'));
  perform set_config('session_replication_role', 'origin', true);
  insert into public.auditor_accounts (user_id, source)
  select uid, 'backfill' from ab_login where persona = 'by_mark';
end $$;

-- F
do $$
declare
  r record;
  v_arms int[];
begin
  for r in select * from ab_login order by persona loop
    insert into ab_res values ('F ' || r.persona);
    if (select count(*) from public.compliance_business_profiles where lower(email) = lower(r.email)) <> 1 then
      insert into ab_fail values ('[F ' || r.persona || ' has no profile of its own]');
    end if;
    if (select count(*) from public.compliance_doc_entitlements where lower(email) = lower(r.email) and user_id is null) <> 1
       or (select count(*) from public.compliance_doc_entitlements where user_id = r.uid)
          <> (case when r.persona like 'by\_%' then 1 else 0 end) then
      insert into ab_fail values ('[F ' || r.persona || ' purchases are not as the probes need]');
    end if;
    v_arms := array[
      (exists (select 1 from public.user_roles where user_id = r.uid and role = 'auditor'))::int,
      (exists (select 1 from public.auditor_assignments where auditor_user_id = r.uid))::int,
      (exists (select 1 from public.auditor_accounts where user_id = r.uid))::int,
      (exists (select 1 from auth.users where id = r.uid and raw_user_meta_data ->> 'account_type' = 'external_auditor'))::int];
    if v_arms <> (case r.persona
                    when 'by_role' then array[1, 0, 0, 0]
                    when 'by_assignment' then array[0, 1, 0, 0]
                    when 'by_mark' then array[0, 0, 1, 0]
                    when 'by_metadata' then array[0, 0, 0, 1]
                    else array[0, 0, 0, 0] end) then
      insert into ab_fail values (format('[F %s arms %s]', r.persona, v_arms));
    end if;
    -- the metadata arm is the one _is_auditor_login does not have
    if public._is_auditor_login(r.uid) is distinct from (r.persona in ('by_role', 'by_assignment', 'by_mark')) then
      insert into ab_fail values ('[F _is_auditor_login(' || r.persona || ') unexpected]');
    end if;
  end loop;
end $$;

-- B
do $$
declare
  b ab_login;
  v text;
begin
  select * into b from ab_login where persona = 'buyer';
  v := pg_temp.ab_as(b.uid, b.email, 'select count(*)::text from public.compliance_business_profiles');
  insert into ab_res values ('B count');
  if v <> '1' then insert into ab_fail values ('[B buyer read ' || v || ' rows, expected its own 1]'); end if;
  v := pg_temp.ab_as(b.uid, b.email, 'select string_agg(business_name, '','') from public.compliance_business_profiles');
  insert into ab_res values ('B own');
  if v <> 'AB buyer Co' then insert into ab_fail values ('[B buyer read ' || v || ']'); end if;
  v := pg_temp.ab_as(b.uid, b.email, 'select count(*)::text from public.compliance_doc_entitlements');
  insert into ab_res values ('B purchases count');
  if v <> '1' then insert into ab_fail values ('[B buyer read ' || v || ' purchases, expected its own 1]'); end if;
  v := pg_temp.ab_as(b.uid, b.email, 'select string_agg(lower(email), '','') from public.compliance_doc_entitlements');
  insert into ab_res values ('B purchases own');
  if v <> lower(b.email) then insert into ab_fail values ('[B buyer read the purchases of ' || v || ']'); end if;
  v := pg_temp.ab_as(b.uid, b.email, 'select public._caller_is_auditor_login()::text');
  insert into ab_res values ('C buyer');
  if v <> 'false' then insert into ab_fail values ('[C buyer is an auditor login? ' || v || ']'); end if;
end $$;

-- A
do $$
declare
  r record;
  v text;
begin
  for r in select * from ab_login where persona like 'by\_%' order by persona loop
    insert into ab_res values ('A ' || r.persona);
    v := pg_temp.ab_as(r.uid, r.email, 'select count(*)::text from public.compliance_business_profiles');
    if v <> '0' then insert into ab_fail values ('[A ' || r.persona || ' read ' || v || ' rows]'); end if;
    v := pg_temp.ab_as(r.uid, r.email,
      format('select count(*)::text from public.compliance_business_profiles where lower(email) = lower(%L)', r.email));
    if v <> '0' then insert into ab_fail values ('[A ' || r.persona || ' read its address''s row]'); end if;
    -- purchases: the address's (any column of it, the guest download token included) never; its own login's, still
    insert into ab_res values ('A purchases ' || r.persona);
    v := pg_temp.ab_as(r.uid, r.email,
      format('select count(*)::text from public.compliance_doc_entitlements where lower(email) = lower(%L)', r.email));
    if v <> '0' then insert into ab_fail values ('[A ' || r.persona || ' read its address''s purchases]'); end if;
    v := pg_temp.ab_as(r.uid, r.email,
      format('select count(*)::text from public.compliance_doc_entitlements where access_token is not null and user_id is distinct from %L', r.uid));
    if v <> '0' then insert into ab_fail values ('[A ' || r.persona || ' read ' || v || ' purchases not its own]'); end if;
    v := pg_temp.ab_as(r.uid, r.email,
      format('select string_agg(paddle_transaction_id, '','') from public.compliance_doc_entitlements where user_id = %L', r.uid));
    if v not like 'ab-own-txn-' || r.persona || '-%' then
      insert into ab_fail values ('[A ' || r.persona || ' lost the purchase made under its own login: ' || v || ']');
    end if;
    insert into ab_res values ('C ' || r.persona);
    v := pg_temp.ab_as(r.uid, r.email, 'select public._caller_is_auditor_login()::text');
    if v <> 'true' then insert into ab_fail values ('[C ' || r.persona || ' is not an auditor login to itself: ' || v || ']'); end if;
  end loop;
end $$;

-- C: grants and shape
do $$
declare
  f regprocedure := 'public._caller_is_auditor_login()'::regprocedure;
  p pg_proc;
begin
  insert into ab_res values ('C grants');
  select * into p from pg_proc where oid = f;
  if p.pronargs <> 0 or not p.prosecdef or p.provolatile <> 's'
     or p.proconfig is distinct from array['search_path=""'] then
    insert into ab_fail values ('[C _caller_is_auditor_login is not a no-argument STABLE SECURITY DEFINER with an empty search_path]');
  end if;
  if has_function_privilege('anon', f, 'EXECUTE') then insert into ab_fail values ('[C anon can run it]'); end if;
  if not has_function_privilege('authenticated', f, 'EXECUTE') then insert into ab_fail values ('[C authenticated cannot run it]'); end if;
  if exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))
              where grantee = 0 and privilege_type = 'EXECUTE') then
    insert into ab_fail values ('[C PUBLIC can run it]');
  end if;
  if has_function_privilege('authenticated', 'public._is_auditor_login(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public._is_auditor_login(uuid)', 'EXECUTE') then
    insert into ab_fail values ('[C _is_auditor_login opened to clients]');
  end if;
  insert into ab_res values ('C service_role grant');
  if not exists (select 1 from pg_proc x, aclexplode(x.proacl) a
                  where x.oid = 'public._is_auditor_login(uuid)'::regprocedure
                    and a.grantee = 'service_role'::regrole and a.privilege_type = 'EXECUTE') then
    insert into ab_fail values ('[C _is_auditor_login is not granted to service_role itself]');
  end if;
  if not has_function_privilege('service_role', 'public._caller_is_auditor_login()', 'EXECUTE') then
    insert into ab_fail values ('[C service_role cannot run _caller_is_auditor_login]');
  end if;
end $$;

-- C: service_role can ask _is_auditor_login, as the Rust service and the edge resolver do
do $$
declare
  r ab_login;
  v boolean;
begin
  select * into r from ab_login where persona = 'by_mark';
  perform set_config('role', 'service_role', true);
  begin
    v := public._is_auditor_login(r.uid);
  exception when insufficient_privilege then
    v := null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  insert into ab_res values ('C service_role asks');
  if v is distinct from true then
    insert into ab_fail values (format('[C service_role asked _is_auditor_login(by_mark): %s]', coalesce(v::text, 'refused')));
  end if;
end $$;

-- C: anon cannot ask
set local role anon;
do $$
begin
  begin
    perform public._caller_is_auditor_login();
    insert into ab_fail values ('[C anon ran _caller_is_auditor_login]');
  exception when insufficient_privilege then insert into ab_res values ('C anon refused');
  end;
end $$;
reset role;

-- P
do $$
declare
  b ab_login;
  v_plan text := '';
  v_plan_e text := '';
  r record;
begin
  insert into ab_res values ('P policy');
  if not exists (
    select 1 from pg_policies p
     where p.schemaname = 'public' and p.tablename = 'compliance_business_profiles'
       and p.policyname = 'auditor_logins_no_read' and p.permissive = 'RESTRICTIVE' and p.cmd = 'SELECT'
       and p.roles = '{authenticated}'::name[] and p.with_check is null
       and regexp_replace(p.qual, '\s+', ' ', 'g') ~* '^\(NOT \( ?SELECT (public\.)?_caller_is_auditor_login\(\)') then
    insert into ab_fail values ('[P auditor_logins_no_read is not a RESTRICTIVE SELECT policy for authenticated with (select ...)]');
  end if;
  insert into ab_res values ('P own read kept');
  if not exists (
    select 1 from pg_policies p
     where p.schemaname = 'public' and p.tablename = 'compliance_business_profiles'
       and p.policyname = 'Users view their own business profile' and p.permissive = 'PERMISSIVE'
       and p.cmd = 'SELECT' and p.roles = '{authenticated}'::name[]
       and regexp_replace(p.qual, '\s+', ' ', 'g') ~* 'lower\(email\) = lower\(\(auth\.jwt\(\) ->> ''email''::text\)\)') then
    insert into ab_fail values ('[P the buyers'' own read policy changed]');
  end if;
  insert into ab_res values ('P purchases policy');
  if not exists (
    select 1 from pg_policies p
     where p.schemaname = 'public' and p.tablename = 'compliance_doc_entitlements'
       and p.policyname = 'auditor_logins_no_read' and p.permissive = 'RESTRICTIVE' and p.cmd = 'SELECT'
       and p.roles = '{authenticated}'::name[] and p.with_check is null
       and regexp_replace(p.qual, '\s+', ' ', 'g')
           ~* '^\(\(user_id = \( ?SELECT auth\.uid\(\) AS uid\)\) OR \(NOT \( ?SELECT (public\.)?_caller_is_auditor_login\(\)') then
    insert into ab_fail values ('[P compliance_doc_entitlements auditor_logins_no_read is not a RESTRICTIVE SELECT policy for authenticated: own id, or (select ...)]');
  end if;
  insert into ab_res values ('P purchases own read kept');
  if not exists (
    select 1 from pg_policies p
     where p.schemaname = 'public' and p.tablename = 'compliance_doc_entitlements'
       and p.policyname = 'Users see their own entitlements' and p.permissive = 'PERMISSIVE'
       and p.cmd = 'SELECT' and p.roles = '{authenticated}'::name[]
       and regexp_replace(p.qual, '\s+', ' ', 'g')
           ~* '^\(\(user_id = auth\.uid\(\)\) OR \(lower\(email\) = lower\(\(auth\.jwt\(\) ->> ''email''::text\)\)\)\)$') then
    insert into ab_fail values ('[P the buyers'' own purchases read policy changed]');
  end if;
  -- evaluated once per query: an InitPlan, not a call per row
  select * into b from ab_login where persona = 'buyer';
  perform set_config('request.jwt.claims',
    json_build_object('sub', b.uid, 'role', 'authenticated', 'email', b.email)::text, true);
  perform set_config('role', 'authenticated', true);
  for r in execute 'explain (costs off) select * from public.compliance_business_profiles' loop
    v_plan := v_plan || r."QUERY PLAN" || E'\n';
  end loop;
  for r in execute 'explain (costs off) select * from public.compliance_doc_entitlements' loop
    v_plan_e := v_plan_e || r."QUERY PLAN" || E'\n';
  end loop;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  insert into ab_res values ('P initplan');
  if v_plan !~ 'InitPlan' then
    insert into ab_fail values ('[P no InitPlan: ' || v_plan || ']');
  end if;
  -- two: the caller's id and whether the caller is an auditor login, each once
  insert into ab_res values ('P purchases initplan');
  if (select count(*) from regexp_matches(v_plan_e, 'InitPlan', 'g')) < 2 then
    insert into ab_fail values ('[P purchases: not two InitPlans: ' || v_plan_e || ']');
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from ab_res;
  for r in select msg from ab_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[auditor_logins_buyer_profiles_regression:328 failure (message had a NULL part)] ');
  end loop;
  if v_n is null or v_n < 33 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[auditor_logins_buyer_profiles_regression:331 failure (message had a NULL part)] ');
  end if;
  if fails is distinct from '' then
    raise exception 'auditor logins buyer profiles regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'auditor logins buyer profiles regression PASS (% probes: F, B, A, C, P)', v_n;
end $$;

rollback;
