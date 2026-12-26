-- Two-person control means two different people (20261029130000_two_person_identity). Runs in CI against a database
-- built from migrations; everything is rolled back.
--
-- Fixture: P = the PRTCAS (platform) tenant, created when there is none; op = platform_admin of P, ca = company_admin of
-- P (both PRTCAS operators, and each is the controller X of the routes below); pm = a real PRTCAS manager; pw = a P worker
-- with a bank-change request; T = an ordinary tenant with company_admin tadm, colleague tcol and worker tw; out = a
-- login with no tenant holding manager + company_admin; fam = a tenant-less family-portal login. P's shifts are
-- completed, delivered by a subcontractor's worker and awaiting both legs.
--
-- Pins (each two-person control: authorize_shift's two legs, request_remittance_payment + mark_remittance_paid,
-- request_payment_release + approve_payment_release, review_profile_change's two approvals, prtcas_request_audit_export +
-- prtcas_decide_audit_export, activate_roc_version's author-is-not-the-approver gate):
--   A  catalog: authenticated/anon lost INSERT/UPDATE/DELETE on user_roles and auditor_assignments (SELECT kept); the
--      new tables are read-only to them and to the service role, which can't call the recording functions either;
--      both are append-only even for the owner (TRUNCATE too), but for auditor_accounts filling in a missing tenant or
--      issuer; the triggers are installed and enabled; grant/revoke_user_role are callable by authenticated and the
--      service role only; the helpers are not; the auditor write gates still hold
--   D  5d: the functions that can set profiles.tenant_id are exactly the reviewed list; a planted writer of every shape
--      is reported (sub-selects, row SET, BEGIN ATOMIC, quoting, comments, spacing, CTE, upsert, MERGE, EXECUTE, INSERT
--      without a column list, UPDATE ONLY, procedures, other schemas, BEFORE INSERT/UPDATE triggers on profiles; ';',
--      '--' and '/*' inside string, E'' and dollar-quoted literals, nested comments, keywords glued to block
--      comments, a backslash-ending standard (or typed) string before a '--' literal, $ in identifiers, U&"" names,
--      SQL text in a literal) and a non-writer is not; D0: so is every non-function shape (updatable views over
--      profiles, directly or nested, rules that write profiles, a DEFAULT on profiles.tenant_id, a child table of
--      profiles, a pg_cron job, active or not, named or not), and read-only views, quiet rules and reading cron jobs are not
--   R2 for X = op and X = ca: a create-auditor login stamped into P can't be given any staff role (RPC, direct write or
--      service role), stays read-only after X removes its auditor role, and is refused in every two-person control
--   V1 X can't insert an assignment directly; V2 a login with its own role/tenant/membership/worker link can't be made an
--      auditor on any path, and a legacy one is never stamped; V3 X can't delete or edit an assignment, and a marked
--      login whose rows are gone is unstamped; and (M1, task #4's _is_auditor_login reads the mark) while it is still
--      stamped and after, it gives no leg on a shift and authorises or rejects no subcontractor claim
--      (auditor_login_cannot_sign); V4 X can't make a create-auditor login (or a tenant-less login) a
--      company_admin, so the chain can't start
--   L9 a tenant company_admin's own create-auditor login can't become staff and is refused in T's two-person controls
--   U3 (task #4's AZ1-F1, kept with M1) an audit_logs auditor_session_started row naming pm, forged or not, makes pm no
--      auditor login, no auditor account and not read-only, and pm still signs a leg
--   LF legitimate flows: create-auditor login + assignment, its session reads P and is refused writes; svc_platform_claim;
--      a tenant admin grants/revokes manager for a real colleague; op grants manager to a real PRTCAS colleague who then
--      co-signs a shift with op; service-role grants are recorded
--   G  5a and the RPC refusals (message = code); H history rows (and audit_logs) on every path (rpc, definer, service
--      role, migration, cron, a deleted login; 'auth' is session_user supabase_auth_admin, not reachable here); the
--      audit row is placed only in the login's organisation, the one a deleted login or former member last had (for a
--      revoke), or the actor's, never PRTCAS's for want of one; N 5b notifications
--   EM an auditor login can't be made a business-entity member on the application's paths (nor by a direct session
--      that is not the table owner); every membership writer still works for an ordinary login
--   OB atomic-onboard's failure rollback still deletes the half-made organisation, in every order of its requests,
--      writes nothing to PRTCAS's log and records the founder's grant and its rollback in the history
--   RD what each persona reads of user_role_history and auditor_accounts
--   MX the remaining mutation-test pins (5b on a moved assignment, NULL-tenant helper corners, re-typing a lone role)
--   S  the NULL-tenant sweep: each fixed guard refuses a caller with no tenant (and the helpers return false, not NULL,
--      and still say yes to the tenant's own admin)

\set ON_ERROR_STOP on
begin;

-- From 1 January 2027 a platform worker needs a current clearance for NDIS supports (20261223235300). This suite's
-- own platform workers (names starting TPI) hold one, so what it tests holds whatever the date.
create or replace function pg_temp.clear_platform_workers() returns void language plpgsql as $f$
declare v_claims text := current_setting('request.jwt.claims', true);
begin
  perform set_config('request.jwt.claims', null, true);   -- a fixture write, not a client session
  insert into public.screening_records (tenant_id, employee_id, state, check_number, expiry_date)
  select e.tenant_id, e.id, 'cleared', 'FX-' || left(e.id::text, 8), current_date + 1800
    from public.employees e
   where e.full_name like 'TPI %' and public._works_through_platform(e.id)
     and not exists (select 1 from public.screening_records s where s.employee_id = e.id);
  perform set_config('request.jwt.claims', v_claims, true);
end $f$;

create temp table tpi (k text primary key, v uuid);
grant select on tpi to authenticated, service_role;

create function pg_temp.tpi_id(_k text) returns uuid language sql stable as $f$ select v from tpi where k = _k $f$;
create function pg_temp.tpi_as(_uid uuid, _aal2 boolean default false) returns void language plpgsql as $f$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated',
                     'aal', case when _aal2 then 'aal2' else 'aal1' end)::text, true);
end $f$;
create function pg_temp.tpi_service() returns void language plpgsql as $f$
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
end $f$;
-- (task #4, 20261029120000: authorize_shift takes the amount and the support item its caller was shown, _seen_total and
-- _seen_item, and a client session must send both.) What the Shift authorisations card shows for a shift, read as
-- postgres whoever is acting: the amount it bills now (0 with no price) and the support item it bills on ('' for none).
create function pg_temp.tpi_seen(_shift uuid) returns numeric language plpgsql as $f$
declare v_role text := current_setting('role'); v numeric;
begin
  perform set_config('role', 'postgres', true);
  select coalesce(b.total, 0) into v from public._shift_billable_amount(_shift) b;
  perform set_config('role', v_role, true);
  return v;
end $f$;
create function pg_temp.tpi_seen_item(_shift uuid) returns text language plpgsql as $f$
declare v_role text := current_setting('role'); v text;
begin
  perform set_config('role', 'postgres', true);
  select coalesce(b.item, '') into v from public._shift_billable_amount(_shift) b;
  perform set_config('role', v_role, true);
  return v;
end $f$;
create function pg_temp.tpi_pg() returns void language plpgsql as $f$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $f$;
-- What GoTrue + handle_new_user do for a sign-up, then (as postgres, i.e. a fixture) its tenant and roles.
create function pg_temp.tpi_login(_label text, _tenant uuid, _roles public.app_role[], _email text default null)
returns uuid language plpgsql as $f$
declare u uuid := gen_random_uuid(); r public.app_role;
begin
  perform pg_temp.tpi_pg();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (u, coalesce(_email, 'tpi-' || _label || '-' || substr(md5(random()::text), 1, 8) || '@example.test'), crypt('x', gen_salt('bf')),
          now(), '{}'::jsonb, jsonb_build_object('full_name', 'TPI ' || _label), 'authenticated', 'authenticated');
  update public.profiles set tenant_id = _tenant, full_name = 'TPI ' || _label where id = u;
  foreach r in array coalesce(_roles, '{}'::public.app_role[]) loop
    insert into public.user_roles (user_id, role) values (u, r);
  end loop;
  insert into tpi values (_label, u) on conflict (k) do update set v = excluded.v;
  return u;
end $f$;
-- create-auditor's service-role writes for a fresh login (auditor role + active assignment). Returns the assignment.
create function pg_temp.tpi_create_auditor(_by uuid, _login uuid, _tenant uuid) returns uuid language plpgsql as $f$
declare a uuid;
begin
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (_login, 'auditor');
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (_login, _tenant, _by, 'active', _by, now()) returning id into a;
  return a;
end $f$;
-- Runs _sql in the current role; '' when it raises a message LIKE _expect, else a failure tag. Never NULL.
create function pg_temp.tpi_expect(_label text, _sql text, _expect text) returns text language plpgsql as $f$
begin
  execute _sql;
  return format('[%s: allowed, expected %s] ', coalesce(_label, '?'), coalesce(_expect, '?'));
exception when others then
  if sqlerrm like _expect then return ''; end if;
  return format('[%s: expected %s, got %s] ', coalesce(_label, '?'), coalesce(_expect, '?'), coalesce(sqlerrm, '?'));
end $f$;
-- Runs _sql; '' when it succeeds, else a failure tag.
create function pg_temp.tpi_ok(_label text, _sql text) returns text language plpgsql as $f$
begin
  execute _sql;
  return '';
exception when others then
  return format('[%s: raised %s] ', coalesce(_label, '?'), coalesce(sqlerrm, '?'));
end $f$;
-- An edge function's separate PostgREST requests are separate transactions: what tg_profiles_remember_tenant kept for a
-- login in one request is gone in the next. The onboarding-rollback simulation calls this between its requests.
create function pg_temp.tpi_next_request(_uid uuid) returns void language plpgsql as $f$
begin
  perform set_config('protectorcare.gone_profile_tenant_' || replace(_uid::text, '-', ''), '', true);
end $f$;
-- Notifications a login holds with this title. Counts as postgres only: under a signed-in role, RLS would hide other
-- logins' notifications and the count would silently read 0.
create function pg_temp.tpi_notes(_uid uuid, _title text) returns int language plpgsql stable as $f$
begin
  if current_user <> 'postgres' then raise exception 'tpi_notes must run as postgres, not %', current_user; end if;
  return (select count(*)::int from public.notifications where user_id = _uid and title = _title);
end $f$;

-- ===================================================================================================================
-- D0 (5d): the ways into an organisation that are not a function body. Planted before the fixtures write profiles
-- (ALTER TABLE profiles is refused while that table has deferred trigger events pending), all undone with their
-- subtransaction.
-- ===================================================================================================================
do $$
declare v_txt text; v_job bigint; v_unnamed bigint; v_writers text[]; fails text := '';
  c_writers constant text[] := array['default on profiles.tenant_id', 'child table tpi_gd_child', 'view tpi_gd_view',
    'view tpi_gd_view_nested', 'view tpi_gd_view_io', 'view tpi_gd_view_ins', 'rule tpi_gd_view_ins_r on tpi_gd_view_ins',
    'rule tpi_gd_join on tpi_gd_t', 'rule tpi_gd_join_lit on tpi_gd_t', 'cron job tpi-gd-writer', 'cron job tpi-gd-writer-off'];
begin
  begin
    -- writers: a column default (every new sign-up would join that organisation), a child table (its rows read as
    -- profiles rows), updatable views (auto-updatable, nested, INSTEAD OF UPDATE, INSERT through a rule), rules that
    -- write profiles (on a table, on a view, as SQL text in a literal), a pg_cron job
    alter table public.profiles alter column tenant_id set default '00000000-0000-0000-0000-000000000001'::uuid;
    create table public.tpi_gd_child () inherits (public.profiles);
    create view public.tpi_gd_view as select * from public.profiles;
    create view public.tpi_gd_view_nested as select v.id, v.tenant_id from public.tpi_gd_view v;
    create view public.tpi_gd_view_io as select distinct p.id, p.tenant_id from public.profiles p;
    create function public.tpi_gd_io() returns trigger language plpgsql as 'begin return new; end';
    create trigger tpi_gd_io instead of update on public.tpi_gd_view_io for each row execute function public.tpi_gd_io();
    create view public.tpi_gd_view_ins as select distinct p.id, p.tenant_id from public.profiles p;
    create rule tpi_gd_view_ins_r as on insert to public.tpi_gd_view_ins
      do instead insert into public.profiles (id, tenant_id) values (new.id, new.tenant_id);
    create table public.tpi_gd_t (user_id uuid, tenant_id uuid);
    create rule tpi_gd_join as on insert to public.tpi_gd_t
      do also update public.profiles set full_name = full_name where id = new.user_id;
    create rule tpi_gd_join_lit as on insert to public.tpi_gd_t
      do also select length('update public.profiles set full_name = ''x''');
    perform cron.schedule('tpi-gd-writer', '0 0 1 1 *', 'update public.profiles set tenant_id = null where false');
    -- (an inactive job too: cron.alter_job can switch it back on without changing its command)
    v_job := cron.schedule('tpi-gd-writer-off', '0 0 1 1 *', 'update public.profiles set tenant_id = null where false');
    perform cron.alter_job(job_id := v_job, active := false);
    -- (and an unnamed job: the gate reports it by its jobid)
    v_unnamed := cron.schedule('0 0 1 1 *', 'update public.profiles set tenant_id = null where false');
    if (select j.active from cron.job j where j.jobid = v_job) is distinct from false then
      fails := fails || coalesce(format('[D0 the planted cron job %s was not made inactive] ', v_job), '[two_person_identity_regression.sql D0 failure (message had a NULL part)]');
    end if;
    -- not writers: read-only views (an aggregate, a view over it, DELETE only through a trigger), rules that do not
    -- write profiles (one reads it, one reads a view over it), pg_cron jobs that read it or write it but not tenant_id
    create view public.tpi_gd_ro as select p.tenant_id, count(*) as n from public.profiles p group by p.tenant_id;
    create view public.tpi_gd_ro_over as select * from public.tpi_gd_ro;
    create view public.tpi_gd_del_only as select distinct p.id from public.profiles p;
    create trigger tpi_gd_del instead of delete on public.tpi_gd_del_only for each row execute function public.tpi_gd_io();
    create rule tpi_gd_quiet as on update to public.tpi_gd_t do also notify tpi_gate;
    create rule tpi_gd_reads as on delete to public.tpi_gd_t do also select p.tenant_id from public.profiles p where p.id = old.user_id;
    create rule tpi_gd_reads_view as on delete to public.tpi_gd_t do also select o.n from public.tpi_gd_ro_over o;
    perform cron.schedule('tpi-gd-reader', '0 0 1 1 *', 'select count(*) from public.profiles where tenant_id is null');
    perform cron.schedule('tpi-gd-toucher', '0 0 1 1 *', 'update public.profiles set updated_at = updated_at where false');

    v_writers := c_writers || format('cron job %s', v_unnamed);
    select string_agg(x, ', ') into v_txt from unnest(v_writers) x
     where x not in (select w.signature from public._unreviewed_profile_tenant_writers() w);
    if v_txt is not null then fails := fails || coalesce(format('[D0 non-function writers not reported: %s] ', v_txt), '[two_person_identity_regression.sql D0 failure (message had a NULL part)]'); end if;
    select string_agg(w.signature, ', ') into v_txt from public._unreviewed_profile_tenant_writers() w where w.signature <> all (v_writers);
    if v_txt is not null then fails := fails || coalesce(format('[D0 reported, but not writers: %s] ', v_txt), '[two_person_identity_regression.sql D0 failure (message had a NULL part)]'); end if;
    raise exception 'tpi_d0_undo';
  exception when others then
    if sqlerrm is distinct from 'tpi_d0_undo' then fails := fails || coalesce(format('[D0 crashed: %s] ', sqlerrm), '[two_person_identity_regression.sql D0 failure (message had a NULL part)]'); end if;
  end;
  select string_agg(w.signature, ', ') into v_txt from public._unreviewed_profile_tenant_writers() w;
  if v_txt is not null then fails := fails || coalesce(format('[D0 left behind: %s] ', v_txt), '[two_person_identity_regression.sql D0 failure (message had a NULL part)]'); end if;

  if fails is null then raise exception 'two_person_identity D0: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity D0: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- Fixtures (as postgres)
-- ===================================================================================================================
do $$
declare
  v_p uuid; v_t uuid; v_prov uuid; v_e uuid; v_a uuid; v_pa uuid; v_item text := '01_011_0107_1_1'; w2 date; s uuid; i int;
  v_op uuid; v_pm uuid; v_pw uuid; v_e_pw uuid; v_tw uuid; v_e_tw uuid; v_tcol uuid;
  v_sprov uuid; v_sent uuid; v_se uuid;
begin
  select id into v_p from public.tenants where is_platform;
  if v_p is null then
    insert into public.tenants (name, slug, plan, is_platform, abn)
    values ('TPI PRTCAS', 'tpi-prtcas-' || substr(md5(random()::text), 1, 8), 'enterprise', true, '67679017488') returning id into v_p;
  end if;
  update public.tenants set timezone = 'UTC', abn = coalesce(abn, '67679017488') where id = v_p;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_p, 'ndis', 'registered', now())
    on conflict do nothing;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_p, 'auditor-portal', true), (v_p, 'compliance-docs', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  update public.claim_gate_config set require_funder_payment_before_remittance = false, remittance_days_after_funder_payment = 0 where tenant_id = v_p;
  if not found then
    insert into public.claim_gate_config (tenant_id, require_funder_payment_before_remittance, remittance_days_after_funder_payment) values (v_p, false, 0);
  end if;
  insert into public.platform_policies (key, value) values ('dual_factor_override', 'true'::jsonb)
    on conflict (key) do update set value = 'true'::jsonb;

  insert into public.tenants (name, slug, plan) values ('TPI Ordinary', 'tpi-t-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  values (v_t, 'auditor-portal', true), (v_t, 'compliance-docs', true), (v_t, 'helpdesk', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into tpi values ('P', v_p), ('T', v_t);

  v_op := pg_temp.tpi_login('op', v_p, '{platform_admin}');
  perform pg_temp.tpi_login('ca', v_p, '{company_admin}');
  v_pm := pg_temp.tpi_login('pm', v_p, '{manager}');
  v_pw := pg_temp.tpi_login('pw', v_p, '{employee}');
  perform pg_temp.tpi_login('pw2', v_p, '{employee}');
  perform pg_temp.tpi_login('tadm', v_t, '{company_admin}');
  v_tcol := pg_temp.tpi_login('tcol', v_t, '{employee}');
  v_tw := pg_temp.tpi_login('tw', v_t, '{employee}');
  perform pg_temp.tpi_login('out', null, '{manager,company_admin}');
  perform pg_temp.tpi_login('fam', null, '{family}');

  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_p, v_pw, 'TPI P worker', true) returning id into v_e_pw;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_tw, 'TPI T worker', true) returning id into v_e_tw;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_tcol, 'TPI T colleague', true);
  insert into tpi values ('e_pw', v_e_pw), ('e_tw', v_e_tw);

  -- P: a subcontractor's worker, a participant with a plan and funding, completed shifts awaiting both legs
  w2 := public.billing_week_start(current_date) - 21;
  insert into ndis.providers (entity_name) values ('TPI Subcontractor') returning id into v_prov;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_p, 'TPI Sub worker', true, v_prov) returning id into v_e;
  perform pg_temp.clear_platform_workers();
  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_p, 'TPI Alice', 'ndis', 'active', 'ndia_managed') returning id into v_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_p, v_a, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_pa;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_p, v_pa, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture')
  on conflict (care_plan_id, version) do update set config_key = excluded.config_key, program = excluded.program,
     management_type = excluded.management_type, status = 'active', effective_from = excluded.effective_from;
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_p, v_a, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);
  insert into tpi values ('prov', v_prov), ('e_sub', v_e), ('alice', v_a), ('plan', v_pa);
  for i in 1..16 loop
    insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                      unit_price, segment, ndis_support_item_number)
    values (v_p, v_a, v_pa, v_e, w2 + i, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s;
    insert into tpi values ('s' || i, s);
  end loop;
  -- (task #5 merge) a BR-1 space subcontractor's delivered visit, staged as a claim (task #4's review_subcontractor_claim
  -- reviews it): the V3 pins call that review as the auditor login whose assignment rows are gone
  insert into ndis.providers (entity_name) values ('TPI Space Subcontractor') returning id into v_sprov;
  insert into public.business_entities (tenant_id, entity_type, legal_name, provider_id, status, onboarding_status)
  values (v_p, 'provider', 'TPI Space Care', v_sprov, 'active', 'approved') returning id into v_sent;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_sprov, v_a, 'active');
  insert into public.employees (tenant_id, full_name, is_active, provider_id, subcontractor_entity_id)
  values (v_p, 'TPI Space worker', true, v_sprov, v_sent) returning id into v_se;
  perform pg_temp.clear_platform_workers();
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, subcontractor_entity_id, shift_date, start_time, end_time,
                                    status, unit_price, segment, ndis_support_item_number)
  values (v_p, v_a, v_pa, v_se, v_sent, w2 + 1, '13:00', '15:00', 'completed', 100, 'ndis', v_item) returning id into s;
  insert into tpi select 'c_space', c.id from public.subcontractor_shift_claims c where c.shift_id = s;
  if pg_temp.tpi_id('c_space') is null then raise exception 'fixture: the space visit was not staged as a subcontractor claim'; end if;

  -- two remittances to pay (op's and ca's routes): shifts s15 and s16, authorised and billed by pm + op
  for i in 15..16 loop
    perform pg_temp.tpi_as(v_pm);
    perform public.authorize_shift(pg_temp.tpi_id('s' || i), 'coordinator', true, 'fixture', pg_temp.tpi_seen(pg_temp.tpi_id('s' || i)),
                                   pg_temp.tpi_seen_item(pg_temp.tpi_id('s' || i)));
    perform pg_temp.tpi_as(v_op);
    perform public.authorize_shift(pg_temp.tpi_id('s' || i), 'provider', true, 'fixture', pg_temp.tpi_seen(pg_temp.tpi_id('s' || i)),
                                   pg_temp.tpi_seen_item(pg_temp.tpi_id('s' || i)));
    perform pg_temp.tpi_pg();
    insert into tpi select 'rem' || i, r.id from public.provider_remittances r where r.shift_id = pg_temp.tpi_id('s' || i) limit 1;
    if pg_temp.tpi_id('rem' || i) is null then raise exception 'fixture: shift s% was not billed to a remittance', i; end if;
  end loop;
  -- bank-change requests by the P worker (one per controller) and by the T worker (L9)
  with x as (insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
    values (v_p, v_e_pw, v_pw, 'bank', '{"bank_bsb":"123-456","bank_account_number":"11111111","bank_account_name":"PW"}', 'pending') returning id) insert into tpi select 'pcr_op', x.id from x;
  with x as (insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
    values (v_p, v_e_pw, v_pw, 'super', '{"super_fund":"TPI Fund"}', 'pending') returning id) insert into tpi select 'pcr_ca', x.id from x;
  with x as (insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
    values (v_t, v_e_tw, v_tw, 'bank', '{"bank_bsb":"654-321","bank_account_number":"22222222","bank_account_name":"TW"}', 'pending') returning id) insert into tpi select 'pcr_t', x.id from x;
  perform pg_temp.tpi_pg();
end $$;

-- ===================================================================================================================
-- A: catalog.  D: 5d gate.
-- ===================================================================================================================
do $$
declare v_txt text; v_priv text; v_n int; v_arr text[]; v_u uuid; fails text := '';
begin
  foreach v_txt in array array['public.user_roles', 'public.auditor_assignments'] loop
    if has_table_privilege('authenticated', v_txt, 'INSERT') or has_table_privilege('authenticated', v_txt, 'UPDATE')
       or has_table_privilege('authenticated', v_txt, 'DELETE') or has_table_privilege('anon', v_txt, 'INSERT')
       or has_table_privilege('anon', v_txt, 'UPDATE') or has_table_privilege('anon', v_txt, 'DELETE') then
      fails := fails || coalesce(format('[A1 authenticated or anon can still write %s] ', v_txt), '[two_person_identity_regression.sql:212 failure (message had a NULL part)]');
    end if;
    if not has_table_privilege('authenticated', v_txt, 'SELECT') then fails := fails || coalesce(format('[A1 authenticated lost SELECT on %s] ', v_txt), '[two_person_identity_regression.sql:214 failure (message had a NULL part)]'); end if;
  end loop;
  -- the new tables: read-only for signed-in users and the service role; only the owner (the recording triggers) writes
  foreach v_txt in array array['public.user_role_history', 'public.auditor_accounts'] loop
    if to_regclass(v_txt) is null then fails := fails || coalesce(format('[A2 %s is missing] ', v_txt), '[two_person_identity_regression.sql:218 failure (message had a NULL part)]'); continue; end if;
    foreach v_priv in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
      if has_table_privilege('authenticated', v_txt, v_priv) or has_table_privilege('anon', v_txt, v_priv)
         or has_table_privilege('service_role', v_txt, v_priv) then
        fails := fails || coalesce(format('[A2 %s: %s is granted to authenticated, anon or the service role] ', v_txt, v_priv), '[two_person_identity_regression.sql:222 failure (message had a NULL part)]');
      end if;
    end loop;
    if has_table_privilege('anon', v_txt, 'SELECT') then fails := fails || coalesce(format('[A2 anon can read %s] ', v_txt), '[two_person_identity_regression.sql:225 failure (message had a NULL part)]'); end if;
    if not has_table_privilege('authenticated', v_txt, 'SELECT') then fails := fails || coalesce(format('[A2 authenticated can''t read %s] ', v_txt), '[two_person_identity_regression.sql:226 failure (message had a NULL part)]'); end if;
    if not has_table_privilege('service_role', v_txt, 'SELECT') then fails := fails || coalesce(format('[A2 the service role can''t read %s] ', v_txt), '[two_person_identity_regression.sql:227 failure (message had a NULL part)]'); end if;
    if not (select c.relrowsecurity from pg_class c where c.oid = v_txt::regclass) then fails := fails || coalesce(format('[A2 %s has no RLS] ', v_txt), '[two_person_identity_regression.sql:228 failure (message had a NULL part)]'); end if;
  end loop;
  -- C5: the service role can't forge a history row or mark a login (the triggers write both, as the owner)
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_expect('A2 service role inserts a history row',
    format('insert into public.user_role_history (op, user_id, role, tenant_id, actor, via, source, reason) values (''grant'', %L, ''platform_admin'', %L, %L, ''rpc'', ''grant_user_role'', ''forged'')',
           pg_temp.tpi_id('tcol'), pg_temp.tpi_id('T'), pg_temp.tpi_id('tadm')), '%permission denied%'), '[two_person_identity_regression.sql:232 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A2 service role marks a login',
    format('insert into public.auditor_accounts (user_id, source) values (%L, ''backfill'')', pg_temp.tpi_id('tcol')), '%permission denied%'), '[two_person_identity_regression.sql:235 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A2 service role calls _mark_auditor_account',
    format('select public._mark_auditor_account(%L, ''backfill'', null, null)', pg_temp.tpi_id('tcol')), '%permission denied%'), '[two_person_identity_regression.sql:237 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A2 service role calls _record_user_role_change',
    format('select public._record_user_role_change(''grant'', %L, ''platform_admin'', null, ''rpc'', ''grant_user_role'', ''forged'')', pg_temp.tpi_id('tcol')), '%permission denied%'), '[two_person_identity_regression.sql:239 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if public._is_auditor_account(pg_temp.tpi_id('tcol')) then fails := fails || coalesce('[A2 the service role marked an ordinary login] ', '[two_person_identity_regression.sql:242 failure (message had a NULL part)]'); end if;
  -- trigger : table : function : timing/events (tgtype bits: 1 row, 2 before, 4 insert, 8 delete, 16 update, 32 truncate)
  foreach v_txt in array array[
      'trg_user_roles_auditor_dedicated:public.user_role_grants:public.tg_user_roles_auditor_dedicated():23',
      'trg_user_roles_history:public.user_role_grants:public.tg_user_roles_history():29',
      'trg_auditor_assignment_dedicated_login:public.auditor_assignments:public.tg_auditor_assignment_dedicated_login():23',
      'trg_auditor_assignment_notify_prtcas:public.auditor_assignments:public.tg_auditor_assignment_notify_prtcas():21',
      'trg_business_entity_members_auditor_dedicated:public.business_entity_members:public.tg_business_entity_members_auditor_dedicated():23',
      'trg_profiles_remember_tenant:public.profiles:public.tg_profiles_remember_tenant():11',
      'trg_profiles_remember_left_tenant:public.profiles:public.tg_profiles_remember_tenant():17',
      'trg_user_role_history_append_only:public.user_role_history:public.tg_append_only():27',
      'trg_user_role_history_no_truncate:public.user_role_history:public.tg_append_only():34',
      'trg_auditor_accounts_append_only:public.auditor_accounts:public.tg_auditor_accounts_fill_only():27',
      'trg_auditor_accounts_no_truncate:public.auditor_accounts:public.tg_append_only():34'] loop
    if not exists (select 1 from pg_trigger tg
                    where tg.tgname = split_part(v_txt, ':', 1) and tg.tgrelid = to_regclass(split_part(v_txt, ':', 2))
                      and tg.tgfoid = to_regprocedure(split_part(v_txt, ':', 3)) and tg.tgenabled = 'O' and not tg.tgisinternal
                      and (tg.tgtype & 63) = split_part(v_txt, ':', 4)::int) then
      fails := fails || coalesce(format('[A3 trigger %s is missing, disabled or has the wrong timing/events] ', split_part(v_txt, ':', 1)), '[two_person_identity_regression.sql:259 failure (message had a NULL part)]');
    end if;
  end loop;
  foreach v_txt in array array['public.grant_user_role(uuid,public.app_role,text)', 'public.revoke_user_role(uuid,public.app_role,text)'] loop
    if to_regprocedure(v_txt) is null or not has_function_privilege('authenticated', v_txt, 'execute')
       or not has_function_privilege('service_role', v_txt, 'execute') or has_function_privilege('anon', v_txt, 'execute') then
      fails := fails || coalesce(format('[A4 %s missing, not executable by authenticated or the service role, or executable by anon] ', v_txt), '[two_person_identity_regression.sql:265 failure (message had a NULL part)]');
    end if;
  end loop;
  foreach v_txt in array array['public._record_user_role_change(text,uuid,public.app_role,uuid,text,text,text)',
      'public._assert_may_change_role(uuid,uuid,public.app_role,text)', 'public._mark_auditor_account(uuid,text,uuid,uuid)',
      'public._is_auditor_account(uuid)', 'public._auditor_login_is_dedicated(uuid)', 'public._write_path()',
      'public._calling_function(text,text[])', 'public._login_label(uuid)', 'public.tg_user_roles_history()',
      'public.tg_user_roles_auditor_dedicated()', 'public.tg_auditor_assignment_dedicated_login()',
      'public.tg_auditor_assignment_notify_prtcas()', 'public.tg_append_only()', 'public._profile_tenant_writers()',
      'public._reviewed_profile_tenant_writers()', 'public._unreviewed_profile_tenant_writers()',
      'public.tg_auditor_accounts_fill_only()', 'public.tg_profiles_remember_tenant()',
      'public.tg_business_entity_members_auditor_dedicated()', 'public._sql_statements(text)',
      'public._sql_writes_profiles(text,boolean)', 'public._cron_job_commands()',
      -- (task #5 merge, M1) task #4's signing guard, redefined here to read the mark: still server-side only
      'public._is_auditor_login(uuid)'] loop
    if to_regprocedure(v_txt) is null then fails := fails || coalesce(format('[A5 %s is missing] ', v_txt), '[two_person_identity_regression.sql:277 failure (message had a NULL part)]');
    elsif has_function_privilege('authenticated', v_txt, 'execute') or has_function_privilege('anon', v_txt, 'execute') then
      fails := fails || coalesce(format('[A5 authenticated or anon can execute %s] ', v_txt), '[two_person_identity_regression.sql:279 failure (message had a NULL part)]');
    end if;
  end loop;
  -- C5: nor the service role, for the functions that write the history and the marks (the triggers run as the owner)
  foreach v_txt in array array['public._record_user_role_change(text,uuid,public.app_role,uuid,text,text,text)',
      'public._mark_auditor_account(uuid,text,uuid,uuid)', 'public.tg_user_roles_history()',
      'public.tg_user_roles_auditor_dedicated()', 'public.tg_auditor_assignment_dedicated_login()',
      'public.tg_auditor_assignment_notify_prtcas()', 'public.tg_append_only()', 'public.tg_auditor_accounts_fill_only()',
      'public.tg_profiles_remember_tenant()', 'public.tg_business_entity_members_auditor_dedicated()',
      'public._cron_job_commands()'] loop
    if has_function_privilege('service_role', v_txt, 'execute') then
      fails := fails || coalesce(format('[A5 the service role can execute %s] ', v_txt), '[two_person_identity_regression.sql:289 failure (message had a NULL part)]');
    end if;
  end loop;
  if not (public._auditor_write_exempt_tables() @> array['user_role_history', 'auditor_accounts']) then
    fails := fails || coalesce('[A6 the new tables are not on the auditor write-exempt list] ', '[two_person_identity_regression.sql:293 failure (message had a NULL part)]');
  end if;
  select string_agg(m.tablename, ', ') into v_txt from public._tables_missing_auditor_write_trigger() m;
  if v_txt is not null then fails := fails || coalesce(format('[A6 tables missing the auditor write block: %s] ', v_txt), '[two_person_identity_regression.sql:296 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public._tables_missing_auditor_block() m where m.tablename in ('user_role_history', 'auditor_accounts');
  if v_n <> 0 then fails := fails || coalesce('[A6 a new table lacks the restrictive auditor_no_* policies] ', '[two_person_identity_regression.sql:298 failure (message had a NULL part)]'); end if;
  -- append-only, even for the table owner (TRUNCATE too)
  fails := fails || coalesce(pg_temp.tpi_expect('A7 history update', 'update public.user_role_history set reason = ''x''', 'append_only%'), '[two_person_identity_regression.sql:300 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 history delete', 'delete from public.user_role_history', 'append_only%'), '[two_person_identity_regression.sql:301 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 history truncate', 'truncate public.user_role_history', 'append_only%'), '[two_person_identity_regression.sql:302 failure (message had a NULL part)]');
  v_u := gen_random_uuid();
  perform public._mark_auditor_account(v_u, 'backfill', null, null);
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker delete', 'delete from public.auditor_accounts', 'append_only%'), '[two_person_identity_regression.sql:305 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker truncate', 'truncate public.auditor_accounts', 'append_only%'), '[two_person_identity_regression.sql:306 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker re-sourced', format('update public.auditor_accounts set source = ''auditor_role'' where user_id = %L', v_u), 'append_only%'), '[two_person_identity_regression.sql:307 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker re-dated', format('update public.auditor_accounts set marked_at = marked_at - interval ''1 day'' where user_id = %L', v_u), 'append_only%'), '[two_person_identity_regression.sql:308 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker re-keyed', format('update public.auditor_accounts set user_id = gen_random_uuid() where user_id = %L', v_u), 'append_only%'), '[two_person_identity_regression.sql:309 failure (message had a NULL part)]');
  -- the one exception: a missing first tenant / issuer is filled in; a value already set never changes
  fails := fails || coalesce(pg_temp.tpi_ok('A7 marker fills a missing tenant and issuer',
    format('update public.auditor_accounts set first_tenant_id = %L, marked_by = %L where user_id = %L', pg_temp.tpi_id('P'), pg_temp.tpi_id('op'), v_u)), '[two_person_identity_regression.sql:311 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker overwrites its tenant', format('update public.auditor_accounts set first_tenant_id = %L where user_id = %L', pg_temp.tpi_id('T'), v_u), 'append_only%'), '[two_person_identity_regression.sql:313 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker overwrites its issuer', format('update public.auditor_accounts set marked_by = %L where user_id = %L', pg_temp.tpi_id('tadm'), v_u), 'append_only%'), '[two_person_identity_regression.sql:314 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker clears its tenant', format('update public.auditor_accounts set first_tenant_id = null where user_id = %L', v_u), 'append_only%'), '[two_person_identity_regression.sql:315 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('A7 marker clears its issuer', format('update public.auditor_accounts set marked_by = null where user_id = %L', v_u), 'append_only%'), '[two_person_identity_regression.sql:316 failure (message had a NULL part)]');
  -- _mark_auditor_account: the first mark wins; a later one only fills in what the first did not know
  v_u := gen_random_uuid();
  perform public._mark_auditor_account(v_u, 'auditor_role', null, null);
  perform public._mark_auditor_account(v_u, 'auditor_assignment', pg_temp.tpi_id('T'), null);
  perform public._mark_auditor_account(v_u, 'auditor_assignment', pg_temp.tpi_id('P'), pg_temp.tpi_id('tadm'));
  perform public._mark_auditor_account(v_u, 'auditor_assignment', pg_temp.tpi_id('P'), pg_temp.tpi_id('op'));
  select format('%s/%s/%s', a.source, a.first_tenant_id = pg_temp.tpi_id('T'), a.marked_by = pg_temp.tpi_id('tadm')) into v_txt
    from public.auditor_accounts a where a.user_id = v_u;
  if v_txt is distinct from 'auditor_role/t/t' then fails := fails || coalesce(format('[A7 a later mark did not just fill in: %s] ', coalesce(v_txt, 'no row')), '[two_person_identity_regression.sql:325 failure (message had a NULL part)]'); end if;
  -- (a role added on a signed-in path knows its issuer, not its tenant: a later assignment fills the tenant only)
  v_u := gen_random_uuid();
  perform public._mark_auditor_account(v_u, 'auditor_role', null, pg_temp.tpi_id('tadm'));
  fails := fails || coalesce(pg_temp.tpi_ok('A7 a later mark fills the tenant of a mark that knows its issuer',
    format('select public._mark_auditor_account(%L, ''auditor_assignment'', %L, %L)', v_u, pg_temp.tpi_id('T'), pg_temp.tpi_id('op'))), '[two_person_identity_regression.sql:329 failure (message had a NULL part)]');
  select format('%s/%s/%s', a.source, a.first_tenant_id = pg_temp.tpi_id('T'), a.marked_by = pg_temp.tpi_id('tadm')) into v_txt
    from public.auditor_accounts a where a.user_id = v_u;
  if v_txt is distinct from 'auditor_role/t/t' then fails := fails || coalesce(format('[A7 a later mark replaced the issuer: %s] ', coalesce(v_txt, 'no row')), '[two_person_identity_regression.sql:333 failure (message had a NULL part)]'); end if;
  -- (a mark the auditor issues itself records no issuer, never the auditor; a real issuer later fills it in)
  v_u := gen_random_uuid();
  perform public._mark_auditor_account(v_u, 'auditor_role', null, v_u);
  perform public._mark_auditor_account(v_u, 'auditor_assignment', pg_temp.tpi_id('T'), v_u);
  select format('%s/%s/%s', a.source, a.first_tenant_id = pg_temp.tpi_id('T'), coalesce((a.marked_by = v_u)::text, 'none')) into v_txt
    from public.auditor_accounts a where a.user_id = v_u;
  if v_txt is distinct from 'auditor_role/t/none' then fails := fails || coalesce(format('[A7 a self-issued mark names an issuer: %s] ', coalesce(v_txt, 'no row')), '[two_person_identity_regression.sql A7 failure (message had a NULL part)]'); end if;
  perform public._mark_auditor_account(v_u, 'auditor_assignment', pg_temp.tpi_id('P'), pg_temp.tpi_id('tadm'));
  if (select a.marked_by from public.auditor_accounts a where a.user_id = v_u) is distinct from pg_temp.tpi_id('tadm') then
    fails := fails || coalesce('[A7 a real issuer did not fill a self-issued mark] ', '[two_person_identity_regression.sql A7 failure (message had a NULL part)]');
  end if;

  -- ---- D: 5d ------------------------------------------------------------------------------------------------------
  -- accept_staff_invitation(text): Q05 (20261224235500_staff_invitations), an invitee joining the organisation that invited them
  -- _tenant_purge_apply(uuid,uuid): SEC6 (20261226060400), a purged organisation's logins leave it
  -- tg_tenant_membership_changed(): MPW1 (20261226124000_tenant_memberships), a login whose membership ended moves to its
  -- other active membership, or to none
  v_arr := array['_provision_entity_worker(uuid,uuid,text,text,text)', '_tenant_purge_apply(uuid,uuid)', 'accept_staff_invitation(text)', 'auditor_begin_session()', 'claim_auditor_access()',
                 'complete_due_subcontractor_transitions()', 'provision_subcontractor_workspace(uuid)',
                 'prtcas_confirm_audit_result(uuid)', 'prtcas_revoke_auditor(uuid)', 'svc_platform_claim(uuid,text,text)',
                 'tg_tenant_modules_auditor_unstamp()', 'tg_tenant_membership_changed()'];
  if public._reviewed_profile_tenant_writers() is distinct from v_arr then
    fails := fails || coalesce(format('[D1 the reviewed list changed: %s] ', public._reviewed_profile_tenant_writers()::text), '[two_person_identity_regression.sql:341 failure (message had a NULL part)]');
  end if;
  select string_agg(w.signature, ', ') into v_txt from public._unreviewed_profile_tenant_writers() w;
  if v_txt is not null then fails := fails || coalesce(format('[D2 unreviewed functions can set profiles.tenant_id: %s] ', v_txt), '[two_person_identity_regression.sql:344 failure (message had a NULL part)]'); end if;
  select array_agg(w.signature order by w.signature) into v_arr from public._profile_tenant_writers() w;
  if v_arr is distinct from (select array_agg(x order by x) from unnest(public._reviewed_profile_tenant_writers()) x) then
    fails := fails || coalesce(format('[D3 the writers found (%s) are not exactly the reviewed list] ', coalesce(v_arr::text, '{}')), '[two_person_identity_regression.sql:347 failure (message had a NULL part)]');
  end if;
  -- D4: planted writers, one per shape (all rolled back): each must be reported
  create schema tpi_gate_s;
  execute $d$create function public.tpi_gp_alias(_u uuid, _t uuid) returns void language sql security definer as
    'update public.profiles p set full_name = full_name, tenant_id = _t where p.id = _u'$d$;
  execute $d$create function public.tpi_gp_insert_cols(_u uuid) returns void language plpgsql as
    'begin insert into public.profiles (id, tenant_id) values (_u, null); end'$d$;
  execute $d$create function public.tpi_gp_upsert(_u uuid, _t uuid) returns void language sql as
    'insert into public.profiles (id) values (_u) on conflict (id) do update set tenant_id = _t'$d$;
  execute $d$create function public.tpi_gp_merge() returns void language plpgsql as
    'begin merge into public.profiles p using (select 1 as x) s on false when not matched then do nothing; end'$d$;
  execute $d$create function public.tpi_gp_execute(_s text) returns void language plpgsql as
    'begin execute ''update public.profiles set '' || _s; end'$d$;
  execute $d$create function public.tpi_gp_subselect(_u uuid, _t uuid) returns void language sql as
    'update public.profiles set full_name = coalesce((select t.name from public.tenants t where t.id = _t), full_name), tenant_id = _t where id = _u'$d$;
  execute $d$create function public.tpi_gp_rowset(_u uuid, _t uuid) returns void language sql as
    'update public.profiles set (tenant_id, updated_at) = (_t, now()) where id = _u'$d$;
  execute $d$create function public.tpi_gp_atomic(_u uuid, _t uuid) returns void language sql
    begin atomic update public.profiles set tenant_id = _t where id = _u; end$d$;
  execute $d$create function public.tpi_gp_quoted(_u uuid, _t uuid) returns void language sql as
    'update "public"."profiles" set "tenant_id" = _t where id = _u'$d$;
  execute $d$create function public.tpi_gp_comment(_u uuid, _t uuid) returns void language sql as
    'update /* move */ public.profiles set tenant_id = _t where id = _u'$d$;
  execute $d$create function public.tpi_gp_linecomment(_u uuid, _t uuid) returns void language sql as
    'update -- move
     public.profiles set tenant_id = _t where id = _u'$d$;
  execute $d$create function public.tpi_gp_spaced(_u uuid, _t uuid) returns void language sql as
    'update public . profiles set tenant_id = _t where id = _u'$d$;
  execute $d$create function public.tpi_gp_upsert_row(_u uuid, _t uuid) returns void language sql as
    'insert into public.profiles (id, full_name) values (_u, ''x'') on conflict (id) do update set (tenant_id) = row(_t)'$d$;
  execute $d$create function public.tpi_gp_insert_nocols(_u uuid) returns void language sql as
    'insert into public.profiles select (jsonb_populate_record(null::public.profiles, jsonb_build_object(''id'', _u))).*'$d$;
  execute $d$create function public.tpi_gp_insert_subq(_u uuid) returns void language sql as
    'insert into public.profiles (select (jsonb_populate_record(null::public.profiles, jsonb_build_object(''id'', _u))).*)'$d$;
  execute $d$create function public.tpi_gp_cte(_u uuid, _t uuid) returns void language sql as
    'with x as (update public.profiles set tenant_id = _t where id = _u returning 1) select from x'$d$;
  execute $d$create function public.tpi_gp_upper(_u uuid, _t uuid) returns void language plpgsql as
    'BEGIN UPDATE PUBLIC.PROFILES SET TENANT_ID = _t WHERE ID = _u; END'$d$;
  execute $d$create function public.tpi_gp_unqualified(_u uuid, _t uuid) returns void language sql set search_path = public as
    'update profiles set tenant_id = _t where id = _u'$d$;
  execute $d$create procedure public.tpi_gp_proc(_u uuid, _t uuid) language sql as
    'update public.profiles set tenant_id = _t where id = _u'$d$;
  execute $d$create function tpi_gate_s.tpi_gp_schema(_u uuid, _t uuid) returns void language sql as
    'update public.profiles set tenant_id = _t where id = _u'$d$;
  -- ';', '--' and '/*' inside literals (string, E-string, dollar-quoted), nested comments, a $ in an identifier,
  -- a U&"" name, UPDATE ONLY, UPDATE ... FROM, format()'d EXECUTE, SQL text handed to a helper
  execute $d$create function public.tpi_gp_only(_u uuid, _t uuid) returns void language sql as
    $f$ update only public.profiles set tenant_id = _t where id = _u $f$ $d$;
  execute $d$create function public.tpi_gp_semicolon(_u uuid, _t uuid) returns void language sql as
    $f$ update public.profiles set full_name = coalesce(full_name, 'moved; see ticket'), tenant_id = _t where id = _u $f$ $d$;
  execute $d$create function public.tpi_gp_dashes(_u uuid, _t uuid) returns void language sql as
    $f$ update public.profiles set full_name = coalesce(full_name, 'n/a -- moved'), tenant_id = _t where id = _u $f$ $d$;
  execute $d$create function public.tpi_gp_blockopen(_u uuid, _t uuid) returns void language plpgsql as
    $f$ begin update public.profiles set full_name = coalesce(full_name, 'a/*b'), tenant_id = _t where id = _u; perform '*/'; end $f$ $d$;
  execute $d$create function public.tpi_gp_dollar(_u uuid, _t uuid) returns void language plpgsql as
    $f$ begin perform 1; update public.profiles set full_name = full_name || $x$; don't $x$, tenant_id = _t where id = _u; end $f$ $d$;
  execute $d$create function public.tpi_gp_estring(_u uuid, _t uuid) returns void language plpgsql as
    $f$ begin update public.profiles set full_name = e'it\'s; -- moved', tenant_id = _t where id = _u; end $f$ $d$;
  execute $d$create function public.tpi_gp_dollar_ident(_u uuid, _t uuid) returns void language plpgsql as
    $f$ declare v$a$b text := 'x'; begin update public.profiles set full_name = v$a$b, tenant_id = _t where id = _u; end $f$ $d$;
  execute $d$create function public.tpi_gp_uident(_u uuid, _t uuid) returns void language sql as
    $f$ update U&"\0070rofiles" set tenant_id = _t where id = _u $f$ $d$;
  execute $d$create function public.tpi_gp_nested_comment(_u uuid, _t uuid) returns void language plpgsql as
    $f$ begin /* outer /* inner */ it's still a comment */ update public.profiles set tenant_id = _t where id = _u; end $f$ $d$;
  execute $d$create function public.tpi_gp_format(_u uuid, _t uuid) returns void language plpgsql as
    $f$ begin execute format('update %I.%I set %I = $1 where id = $2', 'public', 'profiles', 'tenant_id') using _t, _u; end $f$ $d$;
  execute $d$create function public.tpi_gp_helper_lit(_u uuid) returns void language plpgsql as
    $f$ begin perform public.tpi_run('update public.profiles set tenant_id = null where id = ' || quote_literal(_u)); end $f$ $d$;
  execute $d$create function public.tpi_gp_helper_dollar() returns void language plpgsql as
    $f$ begin perform public.tpi_run($q$update public.profiles set tenant_id = null$q$); end $f$ $d$;
  execute $d$create function public.tpi_gp_helper_quoted() returns void language plpgsql as
    $f$ begin perform public.tpi_run('update public.profiles set full_name = ''x'', tenant_id = null'); end $f$ $d$;
  execute $d$create function public.tpi_gp_helper_uident() returns void language plpgsql as
    $f$ begin perform public.tpi_run('update U&"\0070rofiles" set tenant_id = null'); end $f$ $d$;
  execute $d$create function public.tpi_gp_execute_upper(_s text) returns void language plpgsql as
    $f$ begin execute 'UPDATE PUBLIC.PROFILES SET ' || _s; end $f$ $d$;
  execute $d$create function public.tpi_gp_execute_dollar(_s text) returns void language plpgsql as
    $f$ begin execute $q$update public.profiles set $q$ || _s; end $f$ $d$;
  execute $d$create function public.tpi_gp_update_from(_u uuid, _t uuid) returns void language sql as
    $f$ update public.profiles p set tenant_id = x.t from (select _t as t) x where p.id = _u $f$ $d$;
  -- (keywords glued to block comments, which still separate them; a standard string ending in a backslash, plain and
  -- typed, then a '--' literal and the write on the same line: the backslash escapes nothing outside an E'' string,
  -- so the '--' is a literal and the write is code)
  execute $d$create function public.tpi_gp_glued_comment(_u uuid, _t uuid) returns void language plpgsql as
    $f$ begin update/**/public.profiles/**/set tenant_id = _t where id = _u; end $f$ $d$;
  execute $d$create function public.tpi_gp_bslash(_u uuid, _t uuid) returns void language plpgsql as
    $f$ declare x text; y text; begin x := 'C:\'; y := '--'; update public.profiles set tenant_id = _t where id = _u; end $f$ $d$;
  execute $d$create function public.tpi_gp_bslash_typed(_u uuid, _t uuid) returns void language plpgsql as
    $f$ declare x text; y text; begin x := name'C:\'; y := '--'; update public.profiles set tenant_id = _t where id = _u; end $f$ $d$;
  execute $d$create function public.tpi_gp_trg_upd() returns trigger language plpgsql as
    'begin new.tenant_id := (select t.id from public.tenants t limit 1); return new; end'$d$;
  create trigger tpi_gp_trg_upd before update on public.profiles for each row execute function public.tpi_gp_trg_upd();
  execute $d$create function public.tpi_gp_trg_ins() returns trigger language plpgsql as
    'begin new := jsonb_populate_record(new, jsonb_build_object(''full_name'', ''joined'')); return new; end'$d$;
  create trigger tpi_gp_trg_ins before insert on public.profiles for each row execute function public.tpi_gp_trg_ins();
  select string_agg(x, ', ') into v_txt from unnest(array[
      'tpi_gp_alias(uuid,uuid)', 'tpi_gp_insert_cols(uuid)', 'tpi_gp_upsert(uuid,uuid)', 'tpi_gp_merge()',
      'tpi_gp_execute(text)', 'tpi_gp_subselect(uuid,uuid)', 'tpi_gp_rowset(uuid,uuid)', 'tpi_gp_atomic(uuid,uuid)',
      'tpi_gp_quoted(uuid,uuid)', 'tpi_gp_comment(uuid,uuid)', 'tpi_gp_linecomment(uuid,uuid)', 'tpi_gp_spaced(uuid,uuid)',
      'tpi_gp_upsert_row(uuid,uuid)', 'tpi_gp_insert_nocols(uuid)', 'tpi_gp_insert_subq(uuid)', 'tpi_gp_cte(uuid,uuid)', 'tpi_gp_upper(uuid,uuid)', 'tpi_gp_unqualified(uuid,uuid)',
      'tpi_gp_proc(uuid,uuid)', 'tpi_gate_s.tpi_gp_schema(uuid,uuid)', 'tpi_gp_trg_upd()', 'tpi_gp_trg_ins()',
      'tpi_gp_only(uuid,uuid)', 'tpi_gp_semicolon(uuid,uuid)', 'tpi_gp_dashes(uuid,uuid)', 'tpi_gp_blockopen(uuid,uuid)',
      'tpi_gp_dollar(uuid,uuid)', 'tpi_gp_estring(uuid,uuid)', 'tpi_gp_dollar_ident(uuid,uuid)', 'tpi_gp_uident(uuid,uuid)',
      'tpi_gp_nested_comment(uuid,uuid)', 'tpi_gp_format(uuid,uuid)', 'tpi_gp_helper_lit(uuid)', 'tpi_gp_helper_dollar()',
      'tpi_gp_helper_quoted()', 'tpi_gp_helper_uident()', 'tpi_gp_execute_upper(text)', 'tpi_gp_execute_dollar(text)', 'tpi_gp_update_from(uuid,uuid)',
      'tpi_gp_glued_comment(uuid,uuid)', 'tpi_gp_bslash(uuid,uuid)', 'tpi_gp_bslash_typed(uuid,uuid)']) x
   where x not in (select w.signature from public._unreviewed_profile_tenant_writers() w);
  if v_txt is not null then fails := fails || coalesce(format('[D4 new writers not reported: %s] ', v_txt), '[two_person_identity_regression.sql:405 failure (message had a NULL part)]'); end if;
  -- D5: and these are not writers (no false positives): tenant_id only before the write, an explicit column list
  -- without it, a delete, a read, tenant_id only in a later statement, commented-out code, an AFTER row trigger and a
  -- BEFORE DELETE trigger on profiles
  execute $d$create function public.tpi_gn_if(_u uuid) returns void language plpgsql as
    'begin if (select p.tenant_id from public.profiles p where p.id = _u) is null then update public.profiles set full_name = ''x'' where id = _u; end if; end'$d$;
  execute $d$create function public.tpi_gn_insert_cols(_u uuid) returns void language sql as
    'insert into public.profiles (id, full_name) values (_u, ''x'') on conflict (id) do nothing'$d$;
  execute $d$create function public.tpi_gn_delete(_t uuid) returns void language sql as
    'delete from public.profiles where tenant_id = _t'$d$;
  execute $d$create function public.tpi_gn_read(_u uuid) returns uuid language sql as
    'select tenant_id from public.profiles where id = _u'$d$;
  execute $d$create function public.tpi_gn_later(_u uuid) returns void language plpgsql as
    'begin update public.profiles set full_name = ''x'' where id = _u; perform p.tenant_id from public.profiles p where p.id = _u; end'$d$;
  execute $d$create function public.tpi_gn_comment() returns int language sql as
    'select 1 /* update public.profiles set tenant_id = null */ -- update public.profiles set tenant_id = null
     '$d$;
  -- (an aliased INSERT with a column list; tenant_id, ';' or '/*' only inside a literal; a literal that mentions
  -- profiles.tenant_id but is no SQL write)
  execute $d$create function public.tpi_gn_alias_cols(_u uuid) returns void language sql as
    $f$ insert into public.profiles as p (id, full_name) values (_u, 'x') on conflict (id) do nothing $f$ $d$;
  execute $d$create function public.tpi_gn_lit_tenant(_u uuid) returns void language sql as
    $f$ update public.profiles set full_name = 'x; tenant_id' where id = _u $f$ $d$;
  execute $d$create function public.tpi_gn_lit_mention() returns text language sql as
    $f$ select 'update: profiles.tenant_id is set by onboarding only' $f$ $d$;
  execute $d$create function public.tpi_gn_dollar_comment(_u uuid) returns void language plpgsql as
    $f$ begin perform $c$ /* $c$; update public.profiles set full_name = 'x' where id = _u; perform '*/ tenant_id'; end $f$ $d$;
  -- (a write commented out inside a nested comment; a U&"" name in a statement that writes nothing, before a write
  -- that does not name tenant_id; EXECUTE named only inside a nested literal; SQL text in a literal that writes
  -- profiles without tenant_id)
  execute $d$create function public.tpi_gn_nested_comment() returns void language plpgsql as
    $f$ begin /* outer /* inner */ update public.profiles set tenant_id = null; */ perform 1; end $f$ $d$;
  execute $d$create function public.tpi_gn_uident_then(_u uuid) returns void language plpgsql as
    $f$ begin perform U&"\0061"; update public.profiles set full_name = 'x' where id = _u; end $f$ $d$;
  execute $d$create function public.tpi_gn_lit_nested() returns void language plpgsql as
    $f$ begin perform 'select ''execute'' from profiles'; end $f$ $d$;
  execute $d$create function public.tpi_gn_dollar_tenant(_u uuid) returns void language sql as
    $f$ update public.profiles set full_name = $x$ tenant_id $x$ where id = _u $f$ $d$;
  execute $d$create function public.tpi_gn_lit_write() returns void language plpgsql as
    $f$ begin perform public.tpi_run('update public.profiles set full_name = ''x'''); end $f$ $d$;
  execute $d$create function public.tpi_gn_trg() returns trigger language plpgsql as 'begin return null; end'$d$;
  create trigger tpi_gn_trg_after after update on public.profiles for each row execute function public.tpi_gn_trg();
  create trigger tpi_gn_trg_del before delete on public.profiles for each row execute function public.tpi_gn_trg();
  select string_agg(w.signature, ', ') into v_txt from public._unreviewed_profile_tenant_writers() w where w.signature like 'tpi_gn_%';
  if v_txt is not null then fails := fails || coalesce(format('[D5 non-writers reported: %s] ', v_txt), '[two_person_identity_regression.sql:426 failure (message had a NULL part)]'); end if;
  drop trigger tpi_gp_trg_upd on public.profiles; drop trigger tpi_gp_trg_ins on public.profiles;
  drop trigger tpi_gn_trg_after on public.profiles; drop trigger tpi_gn_trg_del on public.profiles;
  drop function tpi_gate_s.tpi_gp_schema(uuid, uuid); drop schema tpi_gate_s;
  for v_txt in select p.oid::regprocedure::text from pg_proc p
                where p.pronamespace = 'public'::regnamespace and (p.proname like 'tpi\_gp\_%' or p.proname like 'tpi\_gn\_%') loop
    execute format('drop routine public.%s', v_txt);
  end loop;

  if fails is null then raise exception 'two_person_identity A/D: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity A/D: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- R2, V1-V4 for X = op and X = ca, against every two-person control
-- ===================================================================================================================
do $$
declare
  v_ctl text; v_x uuid; v_op uuid; v_ca uuid; v_p uuid; v_pb uuid; v_pv uuid; v_pf uuid; v_tp uuid; v_asg uuid;
  s_a uuid; s_b uuid; v_rem uuid; v_pr uuid; v_pcr uuid; v_exp uuid; v_house uuid; v_roc uuid; v_role public.app_role;
  s_v3 uuid; v_cs uuid;
  v_txt text; v_n int; v_b boolean; j jsonb; fails text := '';
begin
  v_op := pg_temp.tpi_id('op'); v_ca := pg_temp.tpi_id('ca'); v_p := pg_temp.tpi_id('P');
  foreach v_ctl in array array['op', 'ca'] loop
    v_x := pg_temp.tpi_id(v_ctl);
    s_a := pg_temp.tpi_id(case v_ctl when 'op' then 's1' else 's3' end);
    s_b := pg_temp.tpi_id(case v_ctl when 'op' then 's2' else 's4' end);
    s_v3 := pg_temp.tpi_id(case v_ctl when 'op' then 's8' else 's9' end);
    v_cs := pg_temp.tpi_id('c_space');
    v_rem := pg_temp.tpi_id(case v_ctl when 'op' then 'rem15' else 'rem16' end);
    v_pcr := pg_temp.tpi_id('pcr_' || v_ctl);

    -- ---- R2: X mints an auditor login for P (create-auditor), it signs in and is stamped into P ------------------------
    perform pg_temp.tpi_pg();
    v_pb := pg_temp.tpi_login(v_ctl || '_pb', null, '{}');
    v_asg := pg_temp.tpi_create_auditor(v_x, v_pb, v_p);
    perform pg_temp.tpi_as(v_pb);
    perform public.auditor_begin_session();
    if public.get_user_tenant_id(v_pb) is distinct from v_p then fails := fails || coalesce(format('[R2a %s: the auditor login was not stamped into P] ', v_ctl), '[two_person_identity_regression.sql:462 failure (message had a NULL part)]'); end if;
    perform pg_temp.tpi_pg();
    if not exists (select 1 from public.auditor_accounts a where a.user_id = v_pb) then fails := fails || coalesce(format('[R2a %s: the auditor login is not marked] ', v_ctl), '[two_person_identity_regression.sql:464 failure (message had a NULL part)]'); end if;

    perform pg_temp.tpi_as(v_x);
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2b %s direct manager insert', v_ctl),
      format('insert into public.user_roles (user_id, role) values (%L, ''manager'')', v_pb), '%permission denied%'), '[two_person_identity_regression.sql:467 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2b %s direct auditor delete', v_ctl),
      format('delete from public.user_roles where user_id = %L', v_pb), '%permission denied%'), '[two_person_identity_regression.sql:469 failure (message had a NULL part)]');
    foreach v_role in array array['manager', 'company_admin', 'employee', 'viewer', 'platform_admin']::public.app_role[] loop
      fails := fails || coalesce(pg_temp.tpi_expect(format('R2c %s grant_user_role(%s) to the auditor login', v_ctl, v_role),
        format('select public.grant_user_role(%L, %L, ''puppet'')', v_pb, v_role),
        case when v_ctl = 'ca' and v_role = 'platform_admin' then 'cannot_grant_platform_admin' else 'auditor_login_cannot_hold_role' end), '[two_person_identity_regression.sql:472 failure (message had a NULL part)]');
    end loop;
    perform pg_temp.tpi_service();
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2d %s service-role manager for the auditor login', v_ctl),
      format('insert into public.user_roles (user_id, role) values (%L, ''manager'')', v_pb), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:477 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2d %s migration-path manager for the auditor login', v_ctl),
      format('insert into public.user_roles (user_id, role) values (%L, ''manager'')', v_pb), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:480 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2d %s re-typing the auditor row', v_ctl),
      format('update public.user_roles set role = ''manager'' where user_id = %L and role = ''auditor''', v_pb), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:482 failure (message had a NULL part)]');
    perform pg_temp.tpi_as(v_x);
    j := public.revoke_user_role(v_pb, 'auditor', 'cleanup');
    if (j->>'revoked')::boolean is not true then fails := fails || coalesce(format('[R2e %s: X could not remove the auditor role: %s] ', v_ctl, coalesce(j::text, 'null')), '[two_person_identity_regression.sql:486 failure (message had a NULL part)]'); end if;
    -- with the role row gone, the mark still refuses a staff role (R2's "add manager, delete auditor", in either order)
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2e %s grant_user_role(manager) after the auditor role is removed', v_ctl),
      format('select public.grant_user_role(%L, ''manager'', ''puppet'')', v_pb), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:488 failure (message had a NULL part)]');
    perform pg_temp.tpi_service();
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2e %s service-role manager after the auditor role is removed', v_ctl),
      format('insert into public.user_roles (user_id, role) values (%L, ''manager'')', v_pb), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:491 failure (message had a NULL part)]');
    -- read-only stays with the account
    perform pg_temp.tpi_as(v_pb);
    if public.current_user_is_auditor() is not true then fails := fails || coalesce(format('[R2f %s: the role-less auditor login is no longer read-only] ', v_ctl), '[two_person_identity_regression.sql:495 failure (message had a NULL part)]'); end if;
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2f %s role-less auditor login writes a shift', v_ctl),
      format('update public.client_shifts set notes = ''puppet'' where id = %L', s_a), 'auditor_read_only%'), '[two_person_identity_regression.sql:496 failure (message had a NULL part)]');

    -- authorize_shift: the puppet can give neither leg
    perform pg_temp.tpi_as(v_op);
    perform public.authorize_shift(s_a, 'provider', true, 'X or a real PRTCAS operator', pg_temp.tpi_seen(s_a), pg_temp.tpi_seen_item(s_a));
    perform pg_temp.tpi_as(v_pb);
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2g %s puppet coordinator leg', v_ctl), format('select public.authorize_shift(%1$L, ''coordinator'', true, ''puppet'', pg_temp.tpi_seen(%1$L), pg_temp.tpi_seen_item(%1$L))', s_a), '%'), '[two_person_identity_regression.sql:503 failure (message had a NULL part)]');
    perform pg_temp.tpi_as(v_x);
    perform public.authorize_shift(s_b, 'coordinator', true, 'X', pg_temp.tpi_seen(s_b), pg_temp.tpi_seen_item(s_b));
    perform pg_temp.tpi_as(v_pb);
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2g %s puppet PRTCAS leg', v_ctl), format('select public.authorize_shift(%1$L, ''provider'', true, ''puppet'', pg_temp.tpi_seen(%1$L), pg_temp.tpi_seen_item(%1$L))', s_b), '%'), '[two_person_identity_regression.sql:507 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    select count(*) into v_n from public.client_shifts cs
     where cs.id in (s_a, s_b) and (cs.authorization_status = 'authorized' or cs.coordinator_authorized_by = v_pb or cs.provider_authorized_by = v_pb);
    if v_n <> 0 then fails := fails || coalesce(format('[R2g %s: a shift carries the puppet''s leg or was authorised] ', v_ctl), '[two_person_identity_regression.sql:511 failure (message had a NULL part)]'); end if;
    select count(*) into v_n from public.provider_remittances r where r.shift_id in (s_a, s_b);
    if v_n <> 0 then fails := fails || coalesce(format('[R2g %s: a remittance was raised for the puppet''s shift] ', v_ctl), '[two_person_identity_regression.sql:513 failure (message had a NULL part)]'); end if;

    -- Tier 2 remittance: X requests, the puppet pays
    perform pg_temp.tpi_as(v_x, true);
    v_txt := public.request_remittance_payment(v_rem);
    if v_txt is distinct from 'payment_requested' then fails := fails || coalesce(format('[R2h %s: X''s payment request returned %s] ', v_ctl, coalesce(v_txt, 'null')), '[two_person_identity_regression.sql:518 failure (message had a NULL part)]'); end if;
    perform pg_temp.tpi_as(v_pb, true);
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2h %s puppet pays the remittance', v_ctl), format('select public.mark_remittance_paid(%L)', v_rem), '%'), '[two_person_identity_regression.sql:520 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2h %s puppet requests the payment', v_ctl), format('select public.request_remittance_payment(%L)', v_rem), '%'), '[two_person_identity_regression.sql:521 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    if (select status from public.provider_remittances where id = v_rem) = 'paid' then fails := fails || coalesce(format('[R2h %s: the remittance was paid] ', v_ctl), '[two_person_identity_regression.sql:523 failure (message had a NULL part)]'); end if;

    -- payment-restriction release: X requests, the puppet approves
    perform pg_temp.tpi_as(v_x, true);
    v_pr := public.restrict_payee('TPI Payee ' || v_ctl, null, 'regression');
    v_txt := public.request_payment_release(v_pr, 'release please');
    if v_txt is distinct from 'release_requested' then fails := fails || coalesce(format('[R2i %s: X''s release request returned %s] ', v_ctl, coalesce(v_txt, 'null')), '[two_person_identity_regression.sql:529 failure (message had a NULL part)]'); end if;
    perform pg_temp.tpi_as(v_pb, true);
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2i %s puppet approves the release', v_ctl), format('select public.approve_payment_release(%L)', v_pr), '%'), '[two_person_identity_regression.sql:531 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    if (select status from public.payment_restrictions where id = v_pr) is distinct from 'release_requested' then
      fails := fails || coalesce(format('[R2i %s: the restriction was cleared] ', v_ctl), '[two_person_identity_regression.sql:534 failure (message had a NULL part)]');
    end if;

    -- bank/super change: X gives the first approval, the puppet the second
    perform pg_temp.tpi_as(v_x, true);
    j := public.review_profile_change(v_pcr, true, 'first');
    if j->>'status' is distinct from 'pending_second_approval' then fails := fails || coalesce(format('[R2j %s: X''s first approval returned %s] ', v_ctl, coalesce(j::text, 'null')), '[two_person_identity_regression.sql:540 failure (message had a NULL part)]'); end if;
    perform pg_temp.tpi_as(v_pb, true);
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2j %s puppet second approval', v_ctl), format('select public.review_profile_change(%L, true, ''second'')', v_pcr), '%'), '[two_person_identity_regression.sql:542 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    if (select status from public.profile_change_requests where id = v_pcr) is distinct from 'pending' then
      fails := fails || coalesce(format('[R2j %s: the change request moved past pending] ', v_ctl), '[two_person_identity_regression.sql:545 failure (message had a NULL part)]');
    end if;

    -- audit export: X requests, the puppet decides
    perform pg_temp.tpi_as(v_x, true);
    v_exp := public.prtcas_request_audit_export(v_p, 'audit_log', current_date - 30, current_date, 'regression check');
    perform pg_temp.tpi_as(v_pb, true);
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2k %s puppet approves the audit export', v_ctl), format('select public.prtcas_decide_audit_export(%L, true, null)', v_exp), '%'), '[two_person_identity_regression.sql:552 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    if (select status from public.audit_export_requests where id = v_exp) is distinct from 'pending' then
      fails := fails || coalesce(format('[R2k %s: the audit export was decided] ', v_ctl), '[two_person_identity_regression.sql:555 failure (message had a NULL part)]');
    end if;

    -- roster of care: X authors a draft version, the puppet activates it
    insert into public.sil_houses (tenant_id, name, capacity) values (v_p, 'TPI House ' || v_ctl, 2) returning id into v_house;
    insert into public.sil_roc_versions (tenant_id, house_id, version_no, effective_from, created_by)
    values (v_p, v_house, 1, current_date, v_x) returning id into v_roc;
    perform pg_temp.tpi_as(v_pb, true);
    fails := fails || coalesce(pg_temp.tpi_expect(format('R2l %s puppet activates X''s roster of care', v_ctl), format('select public.activate_roc_version(%L)', v_roc), '%'), '[two_person_identity_regression.sql:563 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    if (select status from public.sil_roc_versions where id = v_roc) is distinct from 'draft' then
      fails := fails || coalesce(format('[R2l %s: the roster of care left draft] ', v_ctl), '[two_person_identity_regression.sql:566 failure (message had a NULL part)]');
    end if;

    -- ---- V1: X inserts an assignment for a self-signup directly ------------------------------------------------------
    v_pv := pg_temp.tpi_login(v_ctl || '_pv1', null, '{}');
    perform pg_temp.tpi_as(v_x);
    fails := fails || coalesce(pg_temp.tpi_expect(format('V1 %s direct assignment insert', v_ctl),
      format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at) values (%L, %L, %L, ''active'', %L, now())',
             v_pv, v_p, v_x, v_x), '%permission denied%'), '[two_person_identity_regression.sql:572 failure (message had a NULL part)]');

    -- ---- V3: X erases or edits the assignment; a marked login whose rows are gone is unstamped ----------------------
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s direct assignment delete', v_ctl),
      format('delete from public.auditor_assignments where id = %L', v_asg), '%permission denied%'), '[two_person_identity_regression.sql:577 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s direct assignment edit', v_ctl),
      format('update public.auditor_assignments set status = ''revoked'' where id = %L', v_asg), '%permission denied%'), '[two_person_identity_regression.sql:579 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    delete from public.auditor_assignments where id = v_asg;          -- as if a definer path removed it
    -- (task #5 merge, M1) task #4's signing guard, _is_auditor_login, reads the mark too. The login now holds no role and
    -- no assignment row and is still stamped into P (the V3 route: X removed its rows, the stamp stayed): it gives no
    -- leg on a shift X signed and reviews no subcontractor claim, refused by that guard (auditor_login_cannot_sign), not
    -- by a later check
    if exists (select 1 from public.user_roles ur where ur.user_id = v_pb)
       or exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = v_pb)
       or not exists (select 1 from public.auditor_accounts a where a.user_id = v_pb)
       or public.get_user_tenant_id(v_pb) is distinct from v_p then
      fails := fails || coalesce(format('[V3 %s fixture: the login must hold no role or assignment row, be marked and still be stamped into P] ', v_ctl), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    end if;
    if public._is_auditor_login(v_pb) is not true then
      fails := fails || coalesce(format('[V3 %s: _is_auditor_login is not true for the marked login whose rows are gone] ', v_ctl), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    end if;
    perform pg_temp.tpi_as(v_x);
    perform public.authorize_shift(s_v3, 'provider', true, 'X', pg_temp.tpi_seen(s_v3), pg_temp.tpi_seen_item(s_v3));
    perform pg_temp.tpi_as(v_pb);
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s puppet coordinator leg', v_ctl), format('select public.authorize_shift(%1$L, ''coordinator'', true, ''puppet'', pg_temp.tpi_seen(%1$L), pg_temp.tpi_seen_item(%1$L))', s_v3), 'auditor_login_cannot_sign'), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s puppet PRTCAS leg', v_ctl), format('select public.authorize_shift(%1$L, ''provider'', true, ''puppet'', pg_temp.tpi_seen(%1$L), pg_temp.tpi_seen_item(%1$L))', s_v3), 'auditor_login_cannot_sign'), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s puppet rejects the shift', v_ctl), format('select public.authorize_shift(%1$L, ''coordinator'', false, ''puppet'', pg_temp.tpi_seen(%1$L), pg_temp.tpi_seen_item(%1$L))', s_v3), 'auditor_login_cannot_sign'), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s puppet authorises a subcontractor claim', v_ctl), format('select public.review_subcontractor_claim(%L, ''authorize'', 200)', v_cs), 'auditor_login_cannot_sign'), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s puppet rejects a subcontractor claim', v_ctl), format('select public.review_subcontractor_claim(%L, ''reject'', null)', v_cs), 'auditor_login_cannot_sign'), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    if exists (select 1 from public.client_shifts cs
                where cs.id = s_v3 and (cs.authorization_status in ('authorized', 'rejected') or cs.coordinator_authorized_at is not null
                                        or cs.coordinator_authorized_by = v_pb or cs.provider_authorized_by = v_pb))
       or exists (select 1 from public.provider_remittances r where r.shift_id = s_v3)
       or exists (select 1 from public.subcontractor_shift_claims c
                   where c.id = v_cs and (c.status <> 'draft' or c.coordinator_reviewed_at is not null or c.prtcas_reviewed_at is not null)) then
      fails := fails || coalesce(format('[V3 %s: the puppet changed a sign-off] ', v_ctl), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    end if;
    perform pg_temp.tpi_as(v_pb);
    perform public.auditor_begin_session();
    perform pg_temp.tpi_pg();
    if public.get_user_tenant_id(v_pb) is not null then fails := fails || coalesce(format('[V3 %s: the marked login kept its stamp after its rows were removed] ', v_ctl), '[two_person_identity_regression.sql:586 failure (message had a NULL part)]'); end if;
    -- (M1) and once unstamped, the same guard still refuses it first
    perform pg_temp.tpi_as(v_pb);
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s unstamped puppet coordinator leg', v_ctl), format('select public.authorize_shift(%1$L, ''coordinator'', true, ''puppet'', pg_temp.tpi_seen(%1$L), pg_temp.tpi_seen_item(%1$L))', s_v3), 'auditor_login_cannot_sign'), '[two_person_identity_regression.sql V3 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    perform pg_temp.tpi_as(v_x);
    fails := fails || coalesce(pg_temp.tpi_expect(format('V3 %s manager for the unstamped auditor login', v_ctl),
      format('select public.grant_user_role(%L, ''manager'', null)', v_pb),
      case v_ctl when 'op' then 'auditor_login_cannot_hold_role' else 'not_authorised' end), '[two_person_identity_regression.sql:588 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();

    -- ---- V2: a login with its own company_admin role, assigned as an auditor of P ----------------------------------
    insert into public.tenants (name, slug, plan) values ('TPI Puppet Co ' || v_ctl, 'tpi-pup-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_tp;
    v_pv := pg_temp.tpi_login(v_ctl || '_pv2', v_tp, '{company_admin}');
    perform pg_temp.tpi_as(v_x);
    fails := fails || coalesce(pg_temp.tpi_expect(format('V2 %s direct assignment for a company_admin', v_ctl),
      format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at) values (%L, %L, %L, ''active'', %L, now())',
             v_pv, v_p, v_x, v_x), '%permission denied%'), '[two_person_identity_regression.sql:597 failure (message had a NULL part)]');
    perform pg_temp.tpi_service();
    fails := fails || coalesce(pg_temp.tpi_expect(format('V2 %s service-role assignment for a company_admin', v_ctl),
      format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at) values (%L, %L, %L, ''active'', %L, now())',
             v_pv, v_p, v_x, v_x), 'auditor_login_not_dedicated'), '[two_person_identity_regression.sql:601 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.tpi_expect(format('V2 %s service-role auditor role for a company_admin', v_ctl),
      format('insert into public.user_roles (user_id, role) values (%L, ''auditor'')', v_pv), 'auditor_login_not_dedicated'), '[two_person_identity_regression.sql:604 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
    if public.get_user_tenant_id(v_pv) is distinct from v_tp then fails := fails || coalesce(format('[V2 %s: the company_admin was re-homed] ', v_ctl), '[two_person_identity_regression.sql:607 failure (message had a NULL part)]'); end if;

    -- ---- V4: the chain can't start: X can't make a create-auditor login, nor a tenant-less login, a company_admin -------
    v_pf := pg_temp.tpi_login(v_ctl || '_pa', null, '{}');
    perform pg_temp.tpi_create_auditor(v_x, v_pf, v_p);
    perform pg_temp.tpi_as(v_pf);
    perform public.auditor_begin_session();
    perform pg_temp.tpi_as(v_x);
    fails := fails || coalesce(pg_temp.tpi_expect(format('V4 %s company_admin for an auditor login', v_ctl),
      format('select public.grant_user_role(%L, ''company_admin'', null)', v_pf), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:615 failure (message had a NULL part)]');
    v_pf := pg_temp.tpi_login(v_ctl || '_pf', null, '{}');
    perform pg_temp.tpi_as(v_x);
    fails := fails || coalesce(pg_temp.tpi_expect(format('V4 %s company_admin for a tenant-less login', v_ctl),
      format('select public.grant_user_role(%L, ''company_admin'', null)', v_pf),
      case v_ctl when 'op' then 'role_requires_tenant' else 'not_authorised' end), '[two_person_identity_regression.sql:619 failure (message had a NULL part)]');
    perform pg_temp.tpi_pg();
  end loop;

  -- V2 on every dedicated-login condition (path: the service role, as create-auditor writes)
  perform pg_temp.tpi_pg();
  v_pv := pg_temp.tpi_login('v2_worker', null, '{}');
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_p, v_pv, 'TPI linked worker', true);
  v_pf := pg_temp.tpi_login('v2_tenant', v_p, '{}');
  v_tp := pg_temp.tpi_login('v2_member', null, '{}');
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (pg_temp.tpi_id('T'), 'plan_management', 'TPI PM Firm')
    returning id into v_asg;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_asg, v_tp, 'owner', true);
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_expect('V2 a login linked to a worker record',
    format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (%L, %L, %L, ''active'')', v_pv, v_p, v_op), 'auditor_login_not_dedicated'), '[two_person_identity_regression.sql:635 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('V2 a login that belongs to an organisation',
    format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (%L, %L, %L, ''active'')', v_pf, v_p, v_op), 'auditor_login_not_dedicated'), '[two_person_identity_regression.sql:637 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('V2 a login holding another role (no tenant)',
    format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (%L, %L, %L, ''active'')', pg_temp.tpi_id('fam'), v_p, v_op), 'auditor_login_not_dedicated'), '[two_person_identity_regression.sql:639 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('V2 a business-entity member',
    format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (%L, %L, %L, ''active'')', v_tp, v_p, v_op), 'auditor_login_not_dedicated'), '[two_person_identity_regression.sql:641 failure (message had a NULL part)]');
  -- moving an existing assignment onto a login that is not dedicated
  perform pg_temp.tpi_pg();
  v_pb := pg_temp.tpi_login('v2_moved', null, '{}');
  v_asg := pg_temp.tpi_create_auditor(v_op, v_pb, v_p);
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_expect('V2 an assignment moved onto a worker login',
    format('update public.auditor_assignments set auditor_user_id = %L where id = %L', v_pv, v_asg), 'auditor_login_not_dedicated'), '[two_person_identity_regression.sql:648 failure (message had a NULL part)]');
  -- a legacy login (company_admin of its own tenant with a live assignment, from before this migration) is never stamped
  perform pg_temp.tpi_pg();
  insert into public.tenants (name, slug, plan) values ('TPI Legacy Co', 'tpi-leg-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_tp;
  v_pv := pg_temp.tpi_login('v2_legacy', v_tp, '{company_admin}');
  v_n := pg_temp.tpi_notes(v_ca, 'Auditor access issued for PRTCAS');
  alter table public.auditor_assignments disable trigger trg_auditor_assignment_dedicated_login;
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_pv, v_p, v_op, 'active', v_op, now());
  alter table public.auditor_assignments enable trigger trg_auditor_assignment_dedicated_login;
  if pg_temp.tpi_notes(v_ca, 'Auditor access issued for PRTCAS') <> v_n then fails := fails || coalesce('[N7 a migration-path assignment for P notified PRTCAS] ', '[two_person_identity_regression.sql:659 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(v_pv);
  fails := fails || coalesce(pg_temp.tpi_expect('V2 begin_session for a legacy login holding company_admin', 'select * from public.auditor_begin_session()', 'auditor_login_not_dedicated'), '[two_person_identity_regression.sql:661 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if public.get_user_tenant_id(v_pv) is distinct from v_tp then fails := fails || coalesce('[V2 the legacy login was re-homed into P] ', '[two_person_identity_regression.sql:663 failure (message had a NULL part)]'); end if;

  if fails is null then raise exception 'two_person_identity R2/V: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity R2/V: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- U3 (task #4's AZ1-F1, kept with M1): an audit_logs auditor_session_started row marks nobody. Any login with a tenant
-- can insert one naming anyone; it makes pm (a real PRTCAS manager) no auditor login, no auditor account and not
-- read-only, and pm still signs a leg.
-- ===================================================================================================================
do $$
declare v_pm uuid; v_p uuid; s uuid; j jsonb; fails text := '';
begin
  v_pm := pg_temp.tpi_id('pm'); v_p := pg_temp.tpi_id('P'); s := pg_temp.tpi_id('s10');
  -- forged by a T worker in its own tenant, while audit_logs still takes client inserts (task #12 may refuse it)
  perform pg_temp.tpi_as(pg_temp.tpi_id('tw'));
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
    values (pg_temp.tpi_id('T'), v_pm, 'auditor_session_started', 'auditor_assignment', '{"tier": 1, "access": "read_only", "tpi": "forged"}'::jsonb);
  exception when others then null;
  end;
  -- and one that looks like a real session in P
  perform pg_temp.tpi_pg();
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  values (v_p, v_pm, 'auditor_session_started', 'auditor_assignment', '{"tier": 1, "access": "read_only"}'::jsonb);
  if public._is_auditor_login(v_pm) or public._is_auditor_account(v_pm)
     or exists (select 1 from public.auditor_accounts a where a.user_id = v_pm) then
    fails := fails || coalesce('[U3 an audit_logs session row made a manager an auditor login or account] ', '[two_person_identity_regression.sql U3 failure (message had a NULL part)]');
  end if;
  perform pg_temp.tpi_as(v_pm);
  if public.current_user_is_auditor() then
    fails := fails || coalesce('[U3 an audit_logs session row made a manager read-only] ', '[two_person_identity_regression.sql U3 failure (message had a NULL part)]');
  end if;
  begin
    j := public.authorize_shift(s, 'coordinator', true, 'pm', pg_temp.tpi_seen(s), pg_temp.tpi_seen_item(s));
  exception when others then j := jsonb_build_object('error', sqlerrm);
  end;
  perform pg_temp.tpi_pg();
  if j ? 'error' or (select cs.coordinator_authorized_by from public.client_shifts cs where cs.id = s) is distinct from v_pm then
    fails := fails || coalesce(format('[U3 a manager with a session audit row could not sign: %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql U3 failure (message had a NULL part)]');
  end if;
  if fails is null then raise exception 'two_person_identity U3: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity U3: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- L9: a tenant company_admin's own create-auditor login
-- ===================================================================================================================
do $$
declare v_t uuid; v_tadm uuid; v_pb uuid; v_pr uuid; v_pcr uuid; v_txt text; j jsonb; fails text := '';
begin
  v_t := pg_temp.tpi_id('T'); v_tadm := pg_temp.tpi_id('tadm'); v_pcr := pg_temp.tpi_id('pcr_t');
  v_pb := pg_temp.tpi_login('l9_pb', null, '{}');
  perform pg_temp.tpi_create_auditor(v_tadm, v_pb, v_t);
  perform pg_temp.tpi_as(v_pb);
  perform public.auditor_begin_session();
  if public.get_user_tenant_id(v_pb) is distinct from v_t then fails := fails || coalesce('[L9a the auditor login was not stamped into T] ', '[two_person_identity_regression.sql:680 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(v_tadm);
  fails := fails || coalesce(pg_temp.tpi_expect('L9b manager for own auditor login', format('select public.grant_user_role(%L, ''manager'', null)', v_pb), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:682 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('L9b company_admin for own auditor login', format('select public.grant_user_role(%L, ''company_admin'', null)', v_pb), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:683 failure (message had a NULL part)]');
  j := public.revoke_user_role(v_pb, 'auditor', null);
  if (j->>'revoked')::boolean is not true then fails := fails || coalesce(format('[L9c could not remove the auditor role: %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql:685 failure (message had a NULL part)]'); end if;
  -- T's payment-release and bank-change controls
  perform pg_temp.tpi_as(v_tadm, true);
  v_pr := public.restrict_payee('TPI T Payee', null, 'regression');
  v_txt := public.request_payment_release(v_pr, null);
  j := public.review_profile_change(v_pcr, true, 'first');
  perform pg_temp.tpi_as(v_pb, true);
  if public.current_user_is_auditor() is not true then fails := fails || coalesce('[L9d the role-less auditor login is no longer read-only] ', '[two_person_identity_regression.sql:692 failure (message had a NULL part)]'); end if;
  fails := fails || coalesce(pg_temp.tpi_expect('L9e puppet approves T''s release', format('select public.approve_payment_release(%L)', v_pr), '%'), '[two_person_identity_regression.sql:693 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('L9e puppet second approval in T', format('select public.review_profile_change(%L, true, null)', v_pcr), '%'), '[two_person_identity_regression.sql:694 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if (select status from public.payment_restrictions where id = v_pr) is distinct from 'release_requested'
     or (select status from public.profile_change_requests where id = v_pcr) is distinct from 'pending' then
    fails := fails || coalesce('[L9e a T two-person control completed with the puppet] ', '[two_person_identity_regression.sql:698 failure (message had a NULL part)]');
  end if;
  if fails is null then raise exception 'two_person_identity L9: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity L9: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- LF legitimate flows, G 5a + RPC refusals, H history on every path, N 5b notifications
-- ===================================================================================================================
do $$
declare
  v_p uuid; v_t uuid; v_op uuid; v_ca uuid; v_pm uuid; v_pw2 uuid; v_tadm uuid; v_tcol uuid; v_tw uuid; v_out uuid;
  v_aud uuid; v_asg uuid; v_cl uuid; v_fam2 uuid; v_free uuid; v_pb uuid; v_email text; v_role public.app_role;
  v_t2 uuid; v_n int; v_n2 int; v_txt text; j jsonb; r record; s uuid; fails text := '';
  c_grant constant text := 'PRTCAS access granted'; c_aud constant text := 'Auditor access issued for PRTCAS';
begin
  v_p := pg_temp.tpi_id('P'); v_t := pg_temp.tpi_id('T'); v_op := pg_temp.tpi_id('op'); v_ca := pg_temp.tpi_id('ca');
  v_pm := pg_temp.tpi_id('pm'); v_pw2 := pg_temp.tpi_id('pw2'); v_tadm := pg_temp.tpi_id('tadm'); v_tcol := pg_temp.tpi_id('tcol');
  v_tw := pg_temp.tpi_id('tw'); v_out := pg_temp.tpi_id('out');

  -- ---- LF1: create-auditor login + assignment (service role); its session reads P and is refused writes; 5b ---------
  v_aud := pg_temp.tpi_login('lf_aud', null, '{}');
  v_n := pg_temp.tpi_notes(v_ca, c_aud); v_n2 := pg_temp.tpi_notes(v_op, c_aud);
  v_asg := pg_temp.tpi_create_auditor(v_op, v_aud, v_p);
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_aud) <> v_n + 1 then fails := fails || coalesce('[N1 ca was not told about an auditor issued for P] ', '[two_person_identity_regression.sql:723 failure (message had a NULL part)]'); end if;
  if pg_temp.tpi_notes(v_op, c_aud) <> v_n2 then fails := fails || coalesce('[N1 the issuing operator was notified of their own action] ', '[two_person_identity_regression.sql:724 failure (message had a NULL part)]'); end if;
  if pg_temp.tpi_notes(v_aud, c_aud) <> 0 then fails := fails || coalesce('[N1 the auditor login was notified] ', '[two_person_identity_regression.sql:725 failure (message had a NULL part)]'); end if;
  if (select source from public.auditor_accounts where user_id = v_aud) is distinct from 'auditor_role' then fails := fails || coalesce('[LF1 the create-auditor login is not marked by its role] ', '[two_person_identity_regression.sql:726 failure (message had a NULL part)]'); end if;
  -- FL-2: the role came first (no tenant, no issuer as the service role); the assignment fills both in
  select format('%s/%s/%s', a.source, a.first_tenant_id = v_p, a.marked_by = v_op) into v_txt from public.auditor_accounts a where a.user_id = v_aud;
  if v_txt is distinct from 'auditor_role/t/t' then fails := fails || coalesce(format('[LF1 the create-auditor login''s mark lacks its tenant or issuer: %s] ', coalesce(v_txt, 'no row')), '[two_person_identity_regression.sql:729 failure (message had a NULL part)]'); end if;
  -- FL-1: a tenant-less auditor-role grant by the service role is in the history only, in nobody's audit log
  if exists (select 1 from public.audit_logs l where l.action = 'user_role_granted' and l.new_data->>'user_id' = v_aud::text) then
    fails := fails || coalesce('[LF1 a tenant-less auditor-role grant was written to an audit log] ', '[two_person_identity_regression.sql:732 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.user_role_history h where h.user_id = v_aud and h.role = 'auditor' and h.op = 'grant' and h.tenant_id is null) then
    fails := fails || coalesce('[LF1 the auditor-role grant has no history row] ', '[two_person_identity_regression.sql:735 failure (message had a NULL part)]');
  end if;
  perform pg_temp.tpi_as(v_aud);
  select * into r from public.auditor_begin_session();
  if r.assignment_id is distinct from v_asg or r.module_enabled is distinct from true then fails := fails || coalesce(format('[LF1 begin_session returned %s] ', coalesce(row_to_json(r)::text, 'null')), '[two_person_identity_regression.sql:739 failure (message had a NULL part)]'); end if;
  if public.get_user_tenant_id(v_aud) is distinct from v_p then fails := fails || coalesce('[LF1 the auditor was not stamped into P] ', '[two_person_identity_regression.sql:740 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.client_shifts where tenant_id = v_p;
  if v_n = 0 then fails := fails || coalesce('[LF1 the auditor reads no P shifts] ', '[two_person_identity_regression.sql:742 failure (message had a NULL part)]'); end if;
  fails := fails || coalesce(pg_temp.tpi_expect('LF1 auditor writes a shift', format('update public.client_shifts set notes = ''aud'' where id = %L', pg_temp.tpi_id('s5')), 'auditor_read_only%'), '[two_person_identity_regression.sql:743 failure (message had a NULL part)]');
  -- an assignment for T notifies no PRTCAS operator
  perform pg_temp.tpi_pg();
  v_n := pg_temp.tpi_notes(v_ca, c_aud);
  perform pg_temp.tpi_create_auditor(v_tadm, pg_temp.tpi_login('lf_aud_t', null, '{}'), v_t);
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_aud) <> v_n then fails := fails || coalesce('[N2 a T auditor assignment notified PRTCAS] ', '[two_person_identity_regression.sql:749 failure (message had a NULL part)]'); end if;
  -- LF1b: an assignment alone marks a bare login (the window before its first sign-in adds the role)
  v_pb := pg_temp.tpi_login('lf_asg_only', null, '{}');
  perform pg_temp.tpi_service();
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (v_pb, v_p, v_op, 'active');
  perform pg_temp.tpi_pg();
  select format('%s/%s/%s', a.source, a.first_tenant_id = v_p, a.marked_by = v_op) into v_txt from public.auditor_accounts a where a.user_id = v_pb;
  if v_txt is distinct from 'auditor_assignment/t/t' then
    fails := fails || coalesce(format('[LF1b an assignment did not mark the login with its tenant and issuer: %s] ', coalesce(v_txt, 'no row')), '[two_person_identity_regression.sql:757 failure (message had a NULL part)]');
  end if;
  perform pg_temp.tpi_as(v_op);
  fails := fails || coalesce(pg_temp.tpi_expect('LF1b employee for a login with only an assignment', format('select public.grant_user_role(%L, ''employee'', null)', v_pb), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:760 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();

  -- ---- H (definer path): the auditor's role removed by op, then re-added by its own auditor_begin_session ----------
  perform pg_temp.tpi_as(v_op);
  j := public.revoke_user_role(v_aud, 'auditor', 'H definer check');
  perform pg_temp.tpi_as(v_aud);
  perform public.auditor_begin_session();
  perform pg_temp.tpi_pg();
  select * into r from public.user_role_history h where h.user_id = v_aud and h.op = 'grant' order by h.id desc limit 1;
  if r.via is distinct from 'definer' or r.source is distinct from 'auditor_begin_session' or r.actor is distinct from v_aud then
    fails := fails || coalesce(format('[H1 definer-path history row: %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:771 failure (message had a NULL part)]');
  end if;
  select * into r from public.user_role_history h where h.user_id = v_aud and h.op = 'revoke' order by h.id desc limit 1;
  if r.via is distinct from 'rpc' or r.actor is distinct from v_op or r.reason is distinct from 'H definer check' or r.source is distinct from 'revoke_user_role' then
    fails := fails || coalesce(format('[H2 rpc revoke history row: %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:775 failure (message had a NULL part)]');
  end if;
  select * into r from public.user_role_history h where h.user_id = v_aud and h.op = 'grant' order by h.id asc limit 1;
  if r.via is distinct from 'service_role' or r.actor is not null or r.role is distinct from 'auditor' or r.source is not null then
    fails := fails || coalesce(format('[H3 service-role history row (an edge function''s write names no function): %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:779 failure (message had a NULL part)]');
  end if;

  -- ---- LF2: svc_platform_claim (atomic-onboard, service role); the claimed operator co-signs with op ---------------
  v_email := 'tpi-claim-' || substr(md5(random()::text), 1, 8) || '@prtcas.com.au';
  insert into public.platform_operator_emails (email) values (v_email);
  v_cl := pg_temp.tpi_login('claimer', null, '{}', v_email);
  v_n := pg_temp.tpi_notes(v_op, c_grant);
  perform pg_temp.tpi_service();
  j := public.svc_platform_claim(v_cl, (select abn from public.tenants where id = v_p), 'TPI Claimer');
  perform pg_temp.tpi_pg();
  if j->>'claim' is distinct from 'joined' then fails := fails || coalesce(format('[LF2 the claim returned %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql:790 failure (message had a NULL part)]'); end if;
  select * into r from public.user_role_history h where h.user_id = v_cl order by h.id desc limit 1;
  if r.via is distinct from 'service_role' or r.source is distinct from 'svc_platform_claim' or r.role is distinct from 'company_admin' or r.tenant_id is distinct from v_p then
    fails := fails || coalesce(format('[H4 claim history row: %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:793 failure (message had a NULL part)]');
  end if;
  if pg_temp.tpi_notes(v_op, c_grant) <> v_n then fails := fails || coalesce('[N3 the claim''s grant sent a second notification] ', '[two_person_identity_regression.sql:795 failure (message had a NULL part)]'); end if;
  s := pg_temp.tpi_id('s6');
  perform pg_temp.tpi_as(v_cl);
  perform public.authorize_shift(s, 'coordinator', true, 'claimed operator', pg_temp.tpi_seen(s), pg_temp.tpi_seen_item(s));
  perform pg_temp.tpi_as(v_op);
  j := public.authorize_shift(s, 'provider', true, 'op', pg_temp.tpi_seen(s), pg_temp.tpi_seen_item(s));
  if j->>'status' is distinct from 'authorized' or coalesce((j->'billing'->>'billed')::boolean, false) is not true then
    fails := fails || coalesce(format('[LF2 claimed operator + op did not authorise and bill: %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql:802 failure (message had a NULL part)]');
  end if;

  -- ---- LF3: a tenant admin grants and removes manager for a real colleague -------------------------------------------
  perform pg_temp.tpi_as(v_tadm);
  j := public.grant_user_role(v_tcol, 'manager', 'promotion');
  if j is distinct from '{"granted": true, "already": false}'::jsonb then fails := fails || coalesce(format('[LF3 grant returned %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql:808 failure (message had a NULL part)]'); end if;
  j := public.grant_user_role(v_tcol, 'manager', 'again');
  if j is distinct from '{"granted": false, "already": true}'::jsonb then fails := fails || coalesce(format('[LF3 repeat grant returned %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql:810 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_pg();
  if not public.has_role(v_tcol, 'manager') then fails := fails || coalesce('[LF3 the colleague is not a manager] ', '[two_person_identity_regression.sql:812 failure (message had a NULL part)]'); end if;
  select * into r from public.user_role_history h where h.user_id = v_tcol and h.role = 'manager' order by h.id desc limit 1;
  if r.op is distinct from 'grant' or r.via is distinct from 'rpc' or r.actor is distinct from v_tadm or r.reason is distinct from 'promotion'
     or r.tenant_id is distinct from v_t or r.source is distinct from 'grant_user_role'
     or r.role_row_id is distinct from (select ur.id from public.user_roles ur where ur.user_id = v_tcol and ur.role = 'manager') then
    fails := fails || coalesce(format('[H5 rpc grant history row: %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:817 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.audit_logs l
   where l.tenant_id = v_t and l.user_id = v_tadm and l.action = 'user_role_granted' and l.entity_type = 'user_roles'
     and l.entity_id = (select ur.id from public.user_roles ur where ur.user_id = v_tcol and ur.role = 'manager')
     and l.new_data->>'user_id' = v_tcol::text and l.new_data->>'role' = 'manager' and l.new_data->>'via' = 'rpc' and l.new_data->>'reason' = 'promotion'
     and l.new_data->>'source' = 'grant_user_role' and l.new_data->>'tenant_id' = v_t::text;
  if v_n <> 1 then fails := fails || coalesce(format('[H5 audit_logs rows for the grant: %s] ', v_n), '[two_person_identity_regression.sql:823 failure (message had a NULL part)]'); end if;
  select string_agg(k.k, ',' order by k.k) into v_txt
    from public.audit_logs l, jsonb_object_keys(l.new_data) as k(k)
   where l.tenant_id = v_t and l.action = 'user_role_granted'
     and l.entity_id = (select ur.id from public.user_roles ur where ur.user_id = v_tcol and ur.role = 'manager');
  if v_txt is distinct from 'reason,role,source,tenant_id,user_id,via' then
    fails := fails || coalesce(format('[H5 the audit row''s keys are %s] ', coalesce(v_txt, 'none')), '[two_person_identity_regression.sql H5 failure (message had a NULL part)]');
  end if;
  perform pg_temp.tpi_as(v_tadm);
  j := public.revoke_user_role(v_tcol, 'manager', 'step down');
  if j is distinct from '{"revoked": true, "missing": false}'::jsonb then fails := fails || coalesce(format('[LF3 revoke returned %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql:826 failure (message had a NULL part)]'); end if;
  j := public.revoke_user_role(v_tcol, 'manager', null);
  if j is distinct from '{"revoked": false, "missing": true}'::jsonb then fails := fails || coalesce(format('[LF3 repeat revoke returned %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql:828 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_pg();
  select count(*) into v_n from public.audit_logs l
   where l.tenant_id = v_t and l.user_id = v_tadm and l.action = 'user_role_revoked' and l.new_data->>'user_id' = v_tcol::text and l.new_data->>'reason' = 'step down';
  if v_n <> 1 then fails := fails || coalesce(format('[H6 audit_logs rows for the revoke: %s] ', v_n), '[two_person_identity_regression.sql:832 failure (message had a NULL part)]'); end if;

  -- ---- LF4 + N4: op grants manager to a real PRTCAS colleague, who then co-signs a shift with op ------------------------
  v_n := pg_temp.tpi_notes(v_ca, c_grant); v_n2 := pg_temp.tpi_notes(v_op, c_grant);
  perform pg_temp.tpi_as(v_op);
  j := public.grant_user_role(v_pw2, 'manager', 'new coordinator');
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_grant) <> v_n + 1 then fails := fails || coalesce('[N4 ca was not told about a manager granted in P] ', '[two_person_identity_regression.sql:839 failure (message had a NULL part)]'); end if;
  if pg_temp.tpi_notes(v_op, c_grant) <> v_n2 then fails := fails || coalesce('[N4 the granting operator was notified of their own grant] ', '[two_person_identity_regression.sql:840 failure (message had a NULL part)]'); end if;
  if pg_temp.tpi_notes(v_pw2, c_grant) <> 0 then fails := fails || coalesce('[N4 the grantee was notified] ', '[two_person_identity_regression.sql:841 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.notifications n where n.user_id = v_ca and n.title = c_grant and n.tenant_id = v_p
                    and n.message like 'TPI pw2 was given the manager role in % by TPI op.%') then
    fails := fails || coalesce('[N4 the notice does not name the grantee and the granting operator] ', '[two_person_identity_regression.sql:844 failure (message had a NULL part)]');
  end if;
  s := pg_temp.tpi_id('s7');
  perform pg_temp.tpi_as(v_pw2);
  perform public.authorize_shift(s, 'coordinator', true, 'colleague', pg_temp.tpi_seen(s), pg_temp.tpi_seen_item(s));
  perform pg_temp.tpi_as(v_op);
  j := public.authorize_shift(s, 'provider', true, 'op', pg_temp.tpi_seen(s), pg_temp.tpi_seen_item(s));
  if j->>'status' is distinct from 'authorized' or coalesce((j->'billing'->>'billed')::boolean, false) is not true then
    fails := fails || coalesce(format('[LF4 a real PRTCAS colleague + op did not authorise and bill: %s] ', coalesce(j::text, 'null')), '[two_person_identity_regression.sql:852 failure (message had a NULL part)]');
  end if;
  -- N4b: a revoke notifies nobody
  perform pg_temp.tpi_pg();
  v_n := pg_temp.tpi_notes(v_ca, c_grant);
  perform pg_temp.tpi_as(v_op);
  perform public.revoke_user_role(v_pw2, 'manager', 'stepped down');
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_grant) <> v_n then fails := fails || coalesce('[N4b a revoke in P notified PRTCAS] ', '[two_person_identity_regression.sql:860 failure (message had a NULL part)]'); end if;
  -- N4c: a grantee with no name is named by email
  v_free := pg_temp.tpi_login('n4c', v_p, '{employee}');
  update public.profiles set full_name = '  ' where id = v_free;
  perform pg_temp.tpi_as(v_op);
  perform public.grant_user_role(v_free, 'manager', null);
  perform pg_temp.tpi_pg();
  if not exists (select 1 from public.notifications n where n.user_id = v_ca and n.title = c_grant
                    and n.message like (select u.email::text from auth.users u where u.id = v_free) || ' was given the manager role%') then
    fails := fails || coalesce('[N4c a nameless grantee is not named by email] ', '[two_person_identity_regression.sql:869 failure (message had a NULL part)]');
  end if;
  -- N5: a manager granted in T notifies nobody at PRTCAS; platform_admin granted anywhere does
  perform pg_temp.tpi_pg();
  v_n := pg_temp.tpi_notes(v_ca, c_grant);
  perform pg_temp.tpi_as(v_op);
  perform public.grant_user_role(v_tcol, 'manager', '   ');
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_grant) <> v_n then fails := fails || coalesce('[N5 a T manager grant notified PRTCAS] ', '[two_person_identity_regression.sql:877 failure (message had a NULL part)]'); end if;
  -- H5b: op (in P) granting in T is logged in T, the login's organisation, not op's; a blank reason is recorded as none
  select count(*) filter (where l.tenant_id = v_t), count(*) filter (where l.tenant_id is distinct from v_t) into v_n, v_n2
    from public.audit_logs l where l.action = 'user_role_granted' and l.user_id = v_op and l.new_data->>'user_id' = v_tcol::text and l.new_data->>'role' = 'manager';
  if v_n <> 1 or v_n2 <> 0 then fails := fails || coalesce(format('[H5b op''s grant in T logged %s time(s) in T and %s elsewhere] ', v_n, v_n2), '[two_person_identity_regression.sql:881 failure (message had a NULL part)]'); end if;
  select * into r from public.user_role_history h where h.user_id = v_tcol and h.role = 'manager' order by h.id desc limit 1;
  if r.reason is not null then fails := fails || coalesce(format('[H5b a blank reason was recorded as %L] ', r.reason), '[two_person_identity_regression.sql:883 failure (message had a NULL part)]'); end if;
  v_n := pg_temp.tpi_notes(v_ca, c_grant);
  perform pg_temp.tpi_as(v_op);
  perform public.grant_user_role(v_tcol, 'platform_admin', 'cover');
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_grant) <> v_n + 1 then fails := fails || coalesce('[N5 a platform_admin grant did not notify PRTCAS] ', '[two_person_identity_regression.sql:888 failure (message had a NULL part)]'); end if;
  if pg_temp.tpi_notes(v_tcol, c_grant) <> 0 then fails := fails || coalesce('[N5 the new platform_admin was notified of their own grant] ', '[two_person_identity_regression.sql:889 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.notifications n where n.user_id = v_ca and n.title = c_grant and n.tenant_id = v_p
                    and n.message like 'TPI tcol was given the platform_admin role (PRTCAS operator access)%') then
    fails := fails || coalesce('[N5 the platform_admin notice is not in PRTCAS''s notifications] ', '[two_person_identity_regression.sql:892 failure (message had a NULL part)]');
  end if;
  -- H5c: a grant to a login with no organisation is logged in the actor's (tcol is now a platform_admin of T)
  v_free := pg_temp.tpi_login('h5c', null, '{}');
  perform pg_temp.tpi_as(v_tcol);
  perform public.grant_user_role(v_free, 'employee', null);
  perform pg_temp.tpi_pg();
  select count(*) filter (where l.tenant_id = v_t), count(*) filter (where l.tenant_id is distinct from v_t) into v_n, v_n2
    from public.audit_logs l where l.action = 'user_role_granted' and l.new_data->>'user_id' = v_free::text;
  if v_n <> 1 or v_n2 <> 0 then fails := fails || coalesce(format('[H5c a grant to a tenant-less login was logged %s time(s) in the actor''s organisation and %s elsewhere] ', v_n, v_n2), '[two_person_identity_regression.sql:901 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(v_op);
  perform public.revoke_user_role(v_tcol, 'platform_admin', null);
  perform public.revoke_user_role(v_tcol, 'manager', null);
  -- N8: company_admin granted in P notifies the other PRTCAS operators
  perform pg_temp.tpi_pg();
  v_n := pg_temp.tpi_notes(v_ca, c_grant);
  perform pg_temp.tpi_as(v_op);
  perform public.grant_user_role(pg_temp.tpi_id('pw'), 'company_admin', 'cover');
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_grant) <> v_n + 1 then fails := fails || coalesce('[N8 a company_admin grant in P did not notify PRTCAS] ', '[two_person_identity_regression.sql:911 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(v_op);
  perform public.revoke_user_role(pg_temp.tpi_id('pw'), 'company_admin', null);
  -- N6: a direct database session (migration) notifies nobody
  perform pg_temp.tpi_pg();
  v_n := pg_temp.tpi_notes(v_ca, c_grant);
  insert into public.user_roles (user_id, role) values (pg_temp.tpi_id('pw'), 'manager');
  if pg_temp.tpi_notes(v_ca, c_grant) <> v_n then fails := fails || coalesce('[N6 a migration-path grant notified PRTCAS] ', '[two_person_identity_regression.sql:918 failure (message had a NULL part)]'); end if;
  select * into r from public.user_role_history h where h.user_id = pg_temp.tpi_id('pw') and h.role = 'manager' order by h.id desc limit 1;
  if r.via is distinct from 'migration' or r.actor is not null or r.source is not null or r.reason is not null then
    fails := fails || coalesce(format('[H7 migration-path history row (a DO block names no function): %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:921 failure (message had a NULL part)]');
  end if;
  update public.user_roles set role = 'viewer' where user_id = pg_temp.tpi_id('pw') and role = 'manager';
  select count(*) into v_n from public.user_role_history h
   where h.user_id = pg_temp.tpi_id('pw') and ((h.op = 'revoke' and h.role = 'manager') or (h.op = 'grant' and h.role = 'viewer')) and h.via = 'migration';
  if v_n <> 2 then fails := fails || coalesce(format('[H8 an UPDATE recorded %s history rows, expected a revoke and a grant] ', v_n), '[two_person_identity_regression.sql:926 failure (message had a NULL part)]'); end if;
  -- H10: a pg_cron job's change is recorded as cron and notifies nobody
  v_n := pg_temp.tpi_notes(v_ca, c_grant);
  perform set_config('application_name', 'pg_cron', true);
  insert into public.user_roles (user_id, role) values (pg_temp.tpi_id('pw'), 'manager');
  perform set_config('application_name', 'tpi', true);
  select * into r from public.user_role_history h where h.user_id = pg_temp.tpi_id('pw') and h.role = 'manager' order by h.id desc limit 1;
  if r.via is distinct from 'cron' or r.op is distinct from 'grant' then fails := fails || coalesce(format('[H10 cron-path history row: %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:933 failure (message had a NULL part)]'); end if;
  if pg_temp.tpi_notes(v_ca, c_grant) <> v_n then fails := fails || coalesce('[H10 a cron-path grant notified PRTCAS] ', '[two_person_identity_regression.sql:934 failure (message had a NULL part)]'); end if;
  -- H11: deleting a login records the revoke of each role it held, and the history outlives the login. Its profile goes
  -- first (the profiles foreign key fires first), so the revoke is recorded in the organisation the profile had, and
  -- logged there (C4)
  v_free := pg_temp.tpi_login('h11', v_t, '{employee}');
  delete from auth.users where id = v_free;
  if exists (select 1 from public.profiles p where p.id = v_free) or exists (select 1 from public.user_roles ur where ur.user_id = v_free) then
    fails := fails || coalesce('[H11 the deleted login left its profile or a role behind] ', '[two_person_identity_regression.sql H11 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.user_role_history h where h.user_id = v_free and h.op = 'revoke' and h.role = 'employee' and h.tenant_id = v_t;
  if v_n <> 1 then fails := fails || coalesce(format('[H11 deleting a login recorded %s revoke rows for its role in its organisation, expected 1] ', v_n), '[two_person_identity_regression.sql:941 failure (message had a NULL part)]'); end if;
  select count(*) filter (where l.tenant_id = v_t), count(*) filter (where l.tenant_id is distinct from v_t) into v_n, v_n2
    from public.audit_logs l where l.action = 'user_role_revoked' and l.new_data->>'user_id' = v_free::text;
  if v_n <> 1 or v_n2 <> 0 then fails := fails || coalesce(format('[H11 the deleted login''s revoke was logged %s time(s) in its organisation and %s elsewhere] ', v_n, v_n2), '[two_person_identity_regression.sql:944 failure (message had a NULL part)]'); end if;
  -- H11b: its role was granted before it joined T (history says no organisation): the profile still tells
  v_free := pg_temp.tpi_login('h11b', null, '{viewer}');
  update public.profiles set tenant_id = v_t where id = v_free;
  delete from auth.users where id = v_free;
  if exists (select 1 from public.profiles p where p.id = v_free) then
    fails := fails || coalesce('[H11b the deleted login left its profile behind] ', '[two_person_identity_regression.sql H11b failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.user_role_history h where h.user_id = v_free and h.op = 'revoke' and h.tenant_id = v_t) then
    fails := fails || coalesce('[H11b a login that joined after its grant was deleted without its organisation] ', '[two_person_identity_regression.sql:950 failure (message had a NULL part)]');
  end if;
  -- H11c: its profile went in an earlier transaction (an organisation's delete cascades to its members' profiles): the
  -- last organisation its history recorded. Its grants were recorded in T, then P, then with none.
  v_free := pg_temp.tpi_login('h11c', v_t, '{employee}');
  update public.profiles set tenant_id = v_p where id = v_free;
  insert into public.user_roles (user_id, role) values (v_free, 'viewer');
  update public.profiles set tenant_id = null where id = v_free;
  insert into public.user_roles (user_id, role) values (v_free, 'client');
  update public.profiles set tenant_id = v_p where id = v_free;
  delete from public.profiles where id = v_free;
  if exists (select 1 from public.profiles p where p.id = v_free) then
    fails := fails || coalesce('[H11c the profile delete was skipped] ', '[two_person_identity_regression.sql H11c failure (message had a NULL part)]');
  end if;
  perform pg_temp.tpi_next_request(v_free);
  -- (MPW1: the moves already revoked the roles each membership held, in its organisation; the check is about the
  -- revokes made after the profile was gone)
  select coalesce(max(h.id), 0) into v_n from public.user_role_history h where h.user_id = v_free;
  delete from public.user_roles where user_id = v_free;
  select string_agg(distinct coalesce((h.tenant_id = v_p)::text, 'null'), ',') into v_txt
    from public.user_role_history h where h.user_id = v_free and h.op = 'revoke' and h.id > v_n;
  if v_txt is distinct from 'true' then fails := fails || coalesce(format('[H11c revokes after the profile was gone were not recorded in its last organisation (P): %s] ', coalesce(v_txt, 'none')), '[two_person_identity_regression.sql:965 failure (message had a NULL part)]'); end if;
  -- H15: a former member losing its roles: since MPW1 leaving an organisation takes the login's roles there, so moving
  -- T -> T2 -> none revokes both of T's roles at the move, each recorded and logged in T (the role's organisation),
  -- and the service role's later delete finds nothing left. Nothing in PRTCAS's log.
  insert into public.tenants (name, slug, plan) values ('TPI Former', 'tpi-former-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t2;
  v_free := pg_temp.tpi_login('h15', v_t, '{employee,viewer}');
  update public.profiles set tenant_id = v_t2 where id = v_free;
  update public.profiles set tenant_id = null where id = v_free;
  perform pg_temp.tpi_service();
  delete from public.user_role_grants where user_id = v_free and role = 'employee';
  perform pg_temp.tpi_pg();
  select string_agg(coalesce(h.tenant_id::text, 'none'), ',') into v_txt from public.user_role_history h where h.user_id = v_free and h.op = 'revoke';
  select count(*) filter (where l.tenant_id = v_t), count(*) filter (where l.tenant_id is distinct from v_t) into v_n, v_n2
    from public.audit_logs l where l.action = 'user_role_revoked' and l.new_data->>'user_id' = v_free::text;
  if v_txt is distinct from v_t::text || ',' || v_t::text or v_n <> 2 or v_n2 <> 0 then
    fails := fails || coalesce(format('[H15 a former member''s revokes in the transaction it left: history %s, logged %s time(s) in the role''s organisation and %s elsewhere] ', coalesce(v_txt, 'none'), v_n, v_n2), '[two_person_identity_regression.sql H15 failure (message had a NULL part)]');
  end if;
  v_free := pg_temp.tpi_login('h15c', v_t, '{viewer}');
  update public.profiles set tenant_id = v_t2 where id = v_free;
  perform pg_temp.tpi_service();
  delete from public.user_role_grants where user_id = v_free;
  perform pg_temp.tpi_pg();
  -- (the role was given in T: recorded in T, not in T2 where the login now is)
  if (select string_agg(coalesce(h.tenant_id::text, 'none'), ',') from public.user_role_history h where h.user_id = v_free and h.op = 'revoke')
     is distinct from v_t::text then
    fails := fails || coalesce('[H15c a member who moved organisation in this transaction was not recorded in the role''s organisation] ', '[two_person_identity_regression.sql H15c failure (message had a NULL part)]');
  end if;
  v_free := pg_temp.tpi_login('h15b', v_t, '{viewer}');
  update public.profiles set tenant_id = null where id = v_free;
  perform pg_temp.tpi_next_request(v_free);
  perform pg_temp.tpi_service();
  delete from public.user_role_grants where user_id = v_free;
  perform pg_temp.tpi_pg();
  select string_agg(coalesce(h.tenant_id::text, 'none'), ',') into v_txt from public.user_role_history h where h.user_id = v_free and h.op = 'revoke';
  select count(*) filter (where l.tenant_id = v_t), count(*) filter (where l.tenant_id is distinct from v_t) into v_n, v_n2
    from public.audit_logs l where l.action = 'user_role_revoked' and l.new_data->>'user_id' = v_free::text;
  if v_txt is distinct from v_t::text or v_n <> 1 or v_n2 <> 0 then
    fails := fails || coalesce(format('[H15b a former member''s revoke in a later request: history %s, logged %s time(s) in T and %s elsewhere] ', coalesce(v_txt, 'none'), v_n, v_n2), '[two_person_identity_regression.sql H15b failure (message had a NULL part)]');
  end if;
  -- H16: a grant to a former member (no organisation now, history in T), or to a login whose profile is gone, is not
  -- its former organisation's business: history row with no organisation, no audit row anywhere
  v_free := pg_temp.tpi_login('h16', v_t, '{employee}');
  update public.profiles set tenant_id = null where id = v_free;
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_free, 'family');
  perform pg_temp.tpi_pg();
  v_pb := pg_temp.tpi_login('h16b', v_t, '{employee}');
  delete from public.profiles where id = v_pb;
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_pb, 'family');
  perform pg_temp.tpi_pg();
  select string_agg(coalesce(h.tenant_id::text, 'none'), ',') into v_txt from public.user_role_history h
   where h.user_id in (v_free, v_pb) and h.op = 'grant' and h.role = 'family';
  select count(*) into v_n from public.audit_logs l where l.action = 'user_role_granted' and l.new_data->>'role' = 'family'
     and l.new_data->>'user_id' in (v_free::text, v_pb::text);
  if v_txt is distinct from 'none,none' or v_n <> 0 then
    fails := fails || coalesce(format('[H16 a grant to a login with no organisation: history %s, %s audit row(s)] ', coalesce(v_txt, 'none'), v_n), '[two_person_identity_regression.sql H16 failure (message had a NULL part)]');
  end if;
  -- H12: source = the function whose statement made the change, not the outer caller
  execute 'create function public.tpi_wrap_grant(_u uuid) returns jsonb language plpgsql as '
          || quote_literal('begin return public.grant_user_role(_u, ''viewer''::public.app_role, ''wrapped''); end');
  perform pg_temp.tpi_as(v_tadm);
  perform public.tpi_wrap_grant(v_tcol);
  perform pg_temp.tpi_pg();
  drop function public.tpi_wrap_grant(uuid);
  select * into r from public.user_role_history h where h.user_id = v_tcol and h.role = 'viewer' order by h.id desc limit 1;
  if r.source is distinct from 'grant_user_role' or r.via is distinct from 'rpc' or r.reason is distinct from 'wrapped' then
    fails := fails || coalesce(format('[H12 wrapped rpc history row: %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:975 failure (message had a NULL part)]');
  end if;
  -- H13: an UPDATE that changes nothing records nothing
  select count(*) into v_n from public.user_role_history;
  update public.user_roles set role = role where user_id = v_tcol;
  if (select count(*) from public.user_role_history) <> v_n then fails := fails || coalesce('[H13 a no-op UPDATE recorded history rows] ', '[two_person_identity_regression.sql:980 failure (message had a NULL part)]'); end if;

  -- ---- LF5 + H9: service-role grants are recorded (portal-invite style: family role, tenant-less login) ----------------
  v_fam2 := pg_temp.tpi_login('fam2', null, '{}');
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_fam2, 'family') on conflict (user_id, role, tenant_id) do nothing;
  perform pg_temp.tpi_pg();
  select * into r from public.user_role_history h where h.user_id = v_fam2 order by h.id desc limit 1;
  if r.via is distinct from 'service_role' or r.actor is not null or r.role is distinct from 'family' or r.op is distinct from 'grant' then
    fails := fails || coalesce(format('[H9 service-role history row: %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:989 failure (message had a NULL part)]');
  end if;
  -- FL-1: a portal role for a login with no organisation, from the service role, is in no audit log (not PRTCAS's)
  if exists (select 1 from public.audit_logs l where l.action = 'user_role_granted' and l.new_data->>'user_id' = v_fam2::text) then
    fails := fails || coalesce('[H9 a tenant-less portal grant by the service role was written to an audit log] ', '[two_person_identity_regression.sql:993 failure (message had a NULL part)]');
  end if;
  -- H9b: so is a staff role there (each of the three), and their removal: the history rows only, no PRTCAS fallback
  v_free := pg_temp.tpi_login('h9b', null, '{}');
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_free, 'manager'), (v_free, 'company_admin'), (v_free, 'platform_admin');
  perform pg_temp.tpi_pg();
  delete from public.user_roles where user_id = v_free;
  select count(*) into v_n from public.audit_logs l where l.new_data->>'user_id' = v_free::text;
  if v_n <> 0 then fails := fails || coalesce(format('[H9b tenant-less staff grants and revokes were written to %s audit rows (PRTCAS fallback?)] ', v_n), '[two_person_identity_regression.sql H9b failure (message had a NULL part)]'); end if;
  select string_agg(h.op || ':' || h.role::text || ':' || coalesce(h.tenant_id::text, 'none'), ',' order by h.op, h.role::text) into v_txt
    from public.user_role_history h where h.user_id = v_free;
  if v_txt is distinct from 'grant:company_admin:none,grant:manager:none,grant:platform_admin:none,revoke:company_admin:none,revoke:manager:none,revoke:platform_admin:none' then
    fails := fails || coalesce(format('[H9b history rows: %s] ', coalesce(v_txt, 'none')), '[two_person_identity_regression.sql H9b failure (message had a NULL part)]');
  end if;
  -- H9c: and the other roles the service role gives a tenant-less login (employee, viewer, provider), granted and revoked
  -- by the service role: history rows with no organisation, no audit row anywhere (PRTCAS's included). P exists here,
  -- so a PRTCAS fallback for any of them would show.
  if public._prtcas_tenant_id() is null then
    fails := fails || coalesce('[H9c no PRTCAS tenant, so the pin proves nothing] ', '[two_person_identity_regression.sql H9c failure (message had a NULL part)]');
  end if;
  v_free := pg_temp.tpi_login('h9c', null, '{}');
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_free, 'employee'), (v_free, 'viewer'), (v_free, 'provider');
  delete from public.user_roles where user_id = v_free;
  perform pg_temp.tpi_pg();
  select count(*) into v_n from public.audit_logs l
   where l.new_data->>'user_id' = v_free::text
      or (l.entity_type = 'user_roles' and l.entity_id in (select h.role_row_id from public.user_role_history h where h.user_id = v_free));
  select count(*) into v_n2 from public.audit_logs l
   where l.tenant_id = public._prtcas_tenant_id() and l.new_data->>'user_id' = v_free::text;
  if v_n <> 0 then fails := fails || coalesce(format('[H9c tenant-less employee/viewer/provider grants and revokes by the service role were written to %s audit row(s), %s of them in PRTCAS''s log] ', v_n, v_n2), '[two_person_identity_regression.sql H9c failure (message had a NULL part)]'); end if;
  select string_agg(h.op || ':' || h.role::text || ':' || coalesce(h.tenant_id::text, 'none') || ':' || h.via, ',' order by h.op, h.role::text) into v_txt
    from public.user_role_history h where h.user_id = v_free;
  if v_txt is distinct from 'grant:employee:none:service_role,grant:provider:none:service_role,grant:viewer:none:service_role,revoke:employee:none:service_role,revoke:provider:none:service_role,revoke:viewer:none:service_role' then
    fails := fails || coalesce(format('[H9c history rows: %s] ', coalesce(v_txt, 'none')), '[two_person_identity_regression.sql H9c failure (message had a NULL part)]');
  end if;
  -- H14: a reason given to the RPC is not carried over to a later change in the same transaction
  v_free := pg_temp.tpi_login('h14', v_t, '{}');
  perform pg_temp.tpi_as(v_tadm);
  perform public.grant_user_role(v_free, 'viewer', 'H14 grant');
  perform pg_temp.tpi_pg();
  insert into public.user_roles (user_id, role) values (v_free, 'employee');
  perform pg_temp.tpi_as(v_tadm);
  perform public.revoke_user_role(v_free, 'viewer', 'H14 revoke');
  perform pg_temp.tpi_pg();
  delete from public.user_roles where user_id = v_free and role = 'employee';
  select string_agg(h.op || ':' || h.role::text || ':' || h.via || ':' || coalesce(h.reason, '-'), ',' order by h.id) into v_txt
    from public.user_role_history h where h.user_id = v_free;
  if v_txt is distinct from 'grant:viewer:rpc:H14 grant,grant:employee:migration:-,revoke:viewer:rpc:H14 revoke,revoke:employee:migration:-' then
    fails := fails || coalesce(format('[H14 history rows: %s] ', coalesce(v_txt, 'none')), '[two_person_identity_regression.sql:1019 failure (message had a NULL part)]');
  end if;

  -- ---- G: 5a and the RPC refusals ----------------------------------------------------------------------------------
  v_free := pg_temp.tpi_login('g_free', null, '{}');
  perform pg_temp.tpi_as(v_op);
  foreach v_role in array array['manager', 'company_admin', 'platform_admin']::public.app_role[] loop
    fails := fails || coalesce(pg_temp.tpi_expect(format('G1 %s to a tenant-less login', v_role), format('select public.grant_user_role(%L, %L, null)', v_free, v_role), 'role_requires_tenant'), '[two_person_identity_regression.sql:1026 failure (message had a NULL part)]');
  end loop;
  fails := fails || coalesce(pg_temp.tpi_ok('G2 employee to a tenant-less login (unchanged)', format('select public.grant_user_role(%L, ''employee'', null)', v_free)), '[two_person_identity_regression.sql:1028 failure (message had a NULL part)]');
  v_pb := pg_temp.tpi_login('g_aud', null, '{}');
  perform pg_temp.tpi_as(v_op);
  fails := fails || coalesce(pg_temp.tpi_expect('G3 auditor via the RPC', format('select public.grant_user_role(%L, ''auditor'', null)', v_pb), 'auditor_role_via_create_auditor_only'), '[two_person_identity_regression.sql:1031 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('G3 auditor via the RPC to a staff member', format('select public.grant_user_role(%L, ''auditor'', null)', v_pm), 'auditor_role_via_create_auditor_only'), '[two_person_identity_regression.sql:1032 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('G4 unknown login', format('select public.grant_user_role(%L, ''manager'', null)', gen_random_uuid()), 'user_not_found'), '[two_person_identity_regression.sql:1033 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('G4 no role', format('select public.grant_user_role(%L, null, null)', v_pm), 'invalid_request'), '[two_person_identity_regression.sql:1034 failure (message had a NULL part)]');
  perform pg_temp.tpi_as(v_ca);
  fails := fails || coalesce(pg_temp.tpi_expect('G5 company_admin grants platform_admin', format('select public.grant_user_role(%L, ''platform_admin'', null)', v_pm), 'cannot_grant_platform_admin'), '[two_person_identity_regression.sql:1036 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('G5 company_admin removes platform_admin', format('select public.revoke_user_role(%L, ''platform_admin'', null)', v_op), 'cannot_revoke_platform_admin'), '[two_person_identity_regression.sql:1037 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('G6 company_admin grants in another tenant', format('select public.grant_user_role(%L, ''manager'', null)', v_tw), 'not_authorised'), '[two_person_identity_regression.sql:1038 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('G6 company_admin removes in another tenant', format('select public.revoke_user_role(%L, ''employee'', null)', v_tw), 'not_authorised'), '[two_person_identity_regression.sql:1039 failure (message had a NULL part)]');
  perform pg_temp.tpi_as(v_pm);
  fails := fails || coalesce(pg_temp.tpi_expect('G7 a manager grants', format('select public.grant_user_role(%L, ''employee'', null)', v_pw2), 'not_authorised'), '[two_person_identity_regression.sql:1041 failure (message had a NULL part)]');
  perform pg_temp.tpi_as(v_out);
  fails := fails || coalesce(pg_temp.tpi_expect('G7 a company_admin with no tenant grants', format('select public.grant_user_role(%L, ''employee'', null)', v_free), 'not_authorised'), '[two_person_identity_regression.sql:1043 failure (message had a NULL part)]');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated')::text, true);
  fails := fails || coalesce(pg_temp.tpi_expect('G8 no signed-in user', format('select public.grant_user_role(%L, ''employee'', null)', v_free), 'not_authorised'), '[two_person_identity_regression.sql:1046 failure (message had a NULL part)]');
  perform pg_temp.tpi_as(v_aud);
  fails := fails || coalesce(pg_temp.tpi_expect('G9 an auditor grants', format('select public.grant_user_role(%L, ''employee'', null)', v_free), 'auditor_read_only'), '[two_person_identity_regression.sql:1048 failure (message had a NULL part)]');
  perform pg_temp.tpi_as(v_tadm);
  fails := fails || coalesce(pg_temp.tpi_expect('G10 the last company_admin removes their own role', format('select public.revoke_user_role(%L, ''company_admin'', null)', v_tadm), 'LAST_COMPANY_ADMIN%'), '[two_person_identity_regression.sql:1050 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if not public.has_role(v_tadm, 'company_admin') then fails := fails || coalesce('[G10 the last company_admin was removed] ', '[two_person_identity_regression.sql:1052 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  fails := fails || coalesce(pg_temp.tpi_expect('G11 anon calls grant_user_role', format('select public.grant_user_role(%L, ''employee'', null)', v_free), '%permission denied%'), '[two_person_identity_regression.sql:1055 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  -- LF1c: an existing auditor login (holding 'auditor', stamped into P) may be given a second assignment
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_ok('LF1c a second assignment for an existing auditor login',
    format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (%L, %L, %L, ''active'')', v_aud, v_t, v_tadm)), '[two_person_identity_regression.sql:1059 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();

  if fails is null then raise exception 'two_person_identity LF/G/H/N: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity LF/G/H/N: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- EM (F3): an auditor login can't be made a business-entity member on any path; every membership writer still works
-- for an ordinary login (invite-entity-member, register-business-entity / refer-subcontractor, grant_entity_member_access,
-- _provision_entity_worker, provision_subcontractor_workspace, set_my_worker_active)
-- ===================================================================================================================
do $$
declare
  v_t uuid; v_tadm uuid; v_aud uuid; v_ord uuid; v_own uuid; v_wk uuid; v_mem uuid; v_ent uuid; v_ent2 uuid; v_ws uuid;
  v_new uuid; v_aud2 uuid; v_dir uuid; v_txt text; fails text := '';
begin
  v_t := pg_temp.tpi_id('T'); v_tadm := pg_temp.tpi_id('tadm');
  perform pg_temp.tpi_pg();
  v_aud := pg_temp.tpi_login('em_aud', null, '{}');
  perform pg_temp.tpi_create_auditor(v_tadm, v_aud, v_t);
  perform pg_temp.tpi_pg();
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'TPI EM Firm', 'active')
    returning id into v_ent;
  v_ord := pg_temp.tpi_login('em_ord', null, '{}');
  v_own := pg_temp.tpi_login('em_own', null, '{}');

  -- the auditor login, on the edge functions' service-role paths
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_expect('EM1 invite-entity-member links an auditor login',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true) on conflict (entity_id, user_id) do update set role = excluded.role, active = excluded.active', v_ent, v_aud),
    'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1089 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('EM1 register-business-entity makes an auditor login the owner',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''owner'', true) on conflict (entity_id, user_id) do update set role = excluded.role, active = excluded.active', v_ent, v_aud),
    'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1092 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('EM1 inactive membership for an auditor login',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', false)', v_ent, v_aud),
    'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1095 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if exists (select 1 from public.business_entity_members m where m.user_id = v_aud) then fails := fails || coalesce('[EM1 the auditor login was left a membership] ', '[two_person_identity_regression.sql:1099 failure (message had a NULL part)]'); end if;
  -- the durable mark refuses it, not the role row: an auditor login whose 'auditor' role is gone
  v_aud2 := pg_temp.tpi_login('em_aud2', null, '{}');
  perform pg_temp.tpi_create_auditor(v_tadm, v_aud2, v_t);
  perform pg_temp.tpi_pg();
  delete from public.user_roles where user_id = v_aud2;
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_expect('EM1 a marked login with no auditor role',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true)', v_ent, v_aud2),
    'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql EM1 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  -- a company admin's own PostgREST write (RLS bem_admin_write): an ordinary login is linked, the auditor login is not (task #12: of its own tenant)
  v_dir := pg_temp.tpi_login('em_direct', v_t, '{}');
  perform pg_temp.tpi_as(v_tadm);
  fails := fails || coalesce(pg_temp.tpi_ok('EM2 a company admin links an ordinary login directly',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true)', v_ent, v_dir)), '[two_person_identity_regression.sql EM2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM2 a company admin deactivates it directly',
    format('update public.business_entity_members set active = false where entity_id = %L and user_id = %L', v_ent, v_dir)), '[two_person_identity_regression.sql EM2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('EM1 a company admin links the auditor login directly',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true)', v_ent, v_aud),
    'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql EM1 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if not exists (select 1 from public.business_entity_members m where m.entity_id = v_ent and m.user_id = v_dir and not m.active) then
    fails := fails || coalesce('[EM2 the company admin''s direct link is missing] ', '[two_person_identity_regression.sql EM2 failure (message had a NULL part)]');
  end if;

  -- invite-entity-member for an ordinary login: upsert, then grant_entity_member_access
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_ok('EM2 invite-entity-member links an ordinary login',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true) on conflict (entity_id, user_id) do update set role = excluded.role, active = excluded.active', v_ent, v_ord)), '[two_person_identity_regression.sql:1103 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM2 invite-entity-member re-invites it',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true) on conflict (entity_id, user_id) do update set role = excluded.role, active = excluded.active', v_ent, v_ord)), '[two_person_identity_regression.sql:1105 failure (message had a NULL part)]');
  v_txt := public.grant_entity_member_access(v_ent, v_ord);
  if v_txt is distinct from 'partner' then fails := fails || coalesce(format('[EM2 grant_entity_member_access returned %s] ', coalesce(v_txt, 'null')), '[two_person_identity_regression.sql:1108 failure (message had a NULL part)]'); end if;
  -- register-business-entity / refer-subcontractor: owner upsert, then the partner role upsert
  fails := fails || coalesce(pg_temp.tpi_ok('EM3 register-business-entity / refer-subcontractor owner',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''owner'', true) on conflict (entity_id, user_id) do update set role = excluded.role, active = excluded.active', v_ent, v_own)), '[two_person_identity_regression.sql:1110 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM3 partner role', format('insert into public.user_roles (user_id, role) values (%L, ''partner'') on conflict (user_id, role, tenant_id) do nothing', v_own)), '[two_person_identity_regression.sql:1112 failure (message had a NULL part)]');
  -- a membership can't be moved onto the auditor login
  fails := fails || coalesce(pg_temp.tpi_expect('EM4 a membership moved onto an auditor login',
    format('update public.business_entity_members set user_id = %L where entity_id = %L and user_id = %L', v_aud, v_ent, v_ord), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1114 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if not exists (select 1 from public.business_entity_members m where m.entity_id = v_ent and m.user_id = v_ord and m.active)
     or not exists (select 1 from public.business_entity_members m where m.entity_id = v_ent and m.user_id = v_own and m.role = 'owner' and m.active)
     or not public.has_role(v_ord, 'partner') or not public.has_role(v_own, 'partner') then
    fails := fails || coalesce('[EM2/3 an ordinary login was not linked or not given its portal role] ', '[two_person_identity_regression.sql:1120 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.user_role_history h where h.user_id = v_ord and h.role = 'partner' and h.op = 'grant'
                    and h.via = 'service_role' and h.source = 'grant_entity_member_access')
     or not exists (select 1 from public.user_role_history h where h.user_id = v_own and h.role = 'partner' and h.op = 'grant'
                    and h.via = 'service_role' and h.source is null) then
    fails := fails || coalesce('[EM2/3 the service-role partner grants are not in the history] ', '[two_person_identity_regression.sql:1126 failure (message had a NULL part)]');
  end if;
  -- set_my_worker_active: the owner deactivates and reactivates a member
  select m.id into v_mem from public.business_entity_members m where m.entity_id = v_ent and m.user_id = v_ord;
  perform pg_temp.tpi_as(v_own);
  fails := fails || coalesce(pg_temp.tpi_ok('EM5 set_my_worker_active off', format('select public.set_my_worker_active(''member'', %L, false)', v_mem)), '[two_person_identity_regression.sql:1131 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM5 set_my_worker_active on', format('select public.set_my_worker_active(''member'', %L, true)', v_mem)), '[two_person_identity_regression.sql:1132 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();

  -- _provision_entity_worker (workspace member) and provision_subcontractor_workspace for ordinary logins
  insert into public.tenants (name, slug, plan) values ('TPI EM Workspace', 'tpi-emws-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_ws;
  update public.business_entities set own_tenant_id = v_ws where id = v_ent;
  v_wk := pg_temp.tpi_login('em_wk', null, '{}');
  perform pg_temp.tpi_service();
  v_txt := public._provision_entity_worker(v_ent, v_wk, 'TPI EM Worker', 'tpi-em-wk@example.test', null);
  perform pg_temp.tpi_pg();
  if v_txt is distinct from 'member' or not exists (select 1 from public.business_entity_members m where m.entity_id = v_ent and m.user_id = v_wk and m.role = 'pm_worker' and m.active) then
    fails := fails || coalesce(format('[EM6 _provision_entity_worker for an ordinary login: %s] ', coalesce(v_txt, 'null')), '[two_person_identity_regression.sql:1143 failure (message had a NULL part)]');
  end if;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'TPI EM SC', 'active')
    returning id into v_ent2;
  v_new := pg_temp.tpi_login('em_sc_own', null, '{}');
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_ent2, v_new, 'owner', true);
  perform pg_temp.tpi_service();
  v_ws := public.provision_subcontractor_workspace(v_ent2);
  perform pg_temp.tpi_pg();
  if v_ws is null or public.get_user_tenant_id(v_new) is distinct from v_ws or not public.has_role(v_new, 'company_admin') then
    fails := fails || coalesce('[EM7 provision_subcontractor_workspace did not give an ordinary owner its workspace] ', '[two_person_identity_regression.sql:1153 failure (message had a NULL part)]');
  end if;

  -- a direct database session (a migration, a fixture: the 'migration' path) may still write one, e.g. a membership
  -- from before the trigger. On the application's paths it can be wound down, never re-granted or changed.
  perform set_config('role', 'none', true);          -- the owner's own login, no SET ROLE (as a migration runs)
  fails := fails || coalesce(pg_temp.tpi_ok('EM9 a direct database session links an auditor login',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true)', v_ent2, v_aud)), '[two_person_identity_regression.sql:1158 failure (message had a NULL part)]');
  select m.id into v_mem from public.business_entity_members m where m.entity_id = v_ent2 and m.user_id = v_aud;
  -- cron is an application path too
  perform set_config('application_name', 'pg_cron', true);
  fails := fails || coalesce(pg_temp.tpi_expect('EM9 a cron job links an auditor login',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true)', v_ent, v_aud), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1163 failure (message had a NULL part)]');
  perform set_config('application_name', 'tpi', true);
  -- a signed-in owner reactivating it through set_my_worker_active (a definer function) is refused
  update public.business_entity_members set active = false where id = v_mem;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_ent2, v_own, 'owner', true);
  perform pg_temp.tpi_as(v_own);
  fails := fails || coalesce(pg_temp.tpi_expect('EM9 an owner reactivates an auditor login''s membership', format('select public.set_my_worker_active(''member'', %L, true)', v_mem), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1170 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  update public.business_entity_members set active = true where id = v_mem;
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_expect('EM8 promote a legacy auditor membership', format('update public.business_entity_members set role = ''admin'' where id = %L', v_mem), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1161 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM8 touch a legacy auditor membership', format('update public.business_entity_members set created_at = created_at where id = %L', v_mem)), '[two_person_identity_regression.sql:1162 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM8 re-save an active legacy auditor membership with the same values', format('update public.business_entity_members set user_id = user_id, active = active, role = role where id = %L', v_mem)), '[two_person_identity_regression.sql EM8 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM8 deactivate and demote a legacy auditor membership', format('update public.business_entity_members set active = false, role = ''viewer'' where id = %L', v_mem)), '[two_person_identity_regression.sql:1163 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM8 deactivate a legacy auditor membership', format('update public.business_entity_members set active = false where id = %L', v_mem)), '[two_person_identity_regression.sql:1164 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('EM8 reactivate a legacy auditor membership', format('update public.business_entity_members set active = true where id = %L', v_mem), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1165 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('EM8 re-role an inactive legacy auditor membership', format('update public.business_entity_members set role = ''owner'', active = true where id = %L', v_mem), 'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql:1166 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  -- EM10: the direct-session exemption is the table owner's only: a direct session as a role that inherits
  -- authenticated (not postgres, not a superuser) is refused like the application's paths (the ordinary login: of T, task #12)
  v_new := pg_temp.tpi_login('em_direct2', v_t, '{}');
  create role tpi_direct nologin inherit;
  grant authenticated to tpi_direct;
  grant tpi_direct to postgres;
  perform set_config('role', 'tpi_direct', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_tadm, 'role', 'authenticated')::text, true);
  fails := fails || coalesce(pg_temp.tpi_expect('EM10 a non-owner direct session links an auditor login',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true)', v_ent, v_aud),
    'auditor_login_cannot_hold_role'), '[two_person_identity_regression.sql EM10 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('EM10 a non-owner direct session links an ordinary login',
    format('insert into public.business_entity_members (entity_id, user_id, role, active) values (%L, %L, ''member'', true)', v_ent, v_new)), '[two_person_identity_regression.sql EM10 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();

  if fails is null then raise exception 'two_person_identity EM: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity EM: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- OB (FL-4): atomic-onboard's failure rollback can still delete the half-made organisation. The edge function's
-- requests, each its own transaction, as the service role: the tenants insert; then the profiles update, the
-- company_admin insert and the tenant_modules upsert in parallel (one fails); then, in parallel, tenant_modules delete,
-- user_roles delete, profiles update (tenant null) and tenants delete. Simulated for both orders of the first two
-- writes and every order of the four rollback requests. The organisation's seeded ndis_price_guide and
-- schads_pay_rates rows are removed first: their foreign keys (no ON DELETE action) block this delete on main already,
-- a separate, pre-existing blocker.
-- ===================================================================================================================
do $$
declare
  v_p uuid; v_o uuid; v_u uuid; v_x uuid; v_fwd text; v_perm text; v_step text; v_err text; v_audit int; v_res text;
  v_hist text; v_want text; v_prt int; v_n int; fails text := '';
  v_perms constant text[] := array['MRPT', 'MRTP', 'MPRT', 'MPTR', 'MTRP', 'MTPR', 'RMPT', 'RMTP', 'RPMT', 'RPTM', 'RTMP', 'RTPM',
                                   'PMRT', 'PMTR', 'PRMT', 'PRTM', 'PTMR', 'PTRM', 'TMRP', 'TMPR', 'TRMP', 'TRPM', 'TPMR', 'TPRM'];
begin
  v_p := pg_temp.tpi_id('P');
  perform pg_temp.tpi_pg();
  v_u := pg_temp.tpi_login('ob', null, '{}');
  insert into public.tenants (name, slug, plan, max_modules, created_at)
  values ('TPI Onboard', 'tpi-ob-' || substr(md5(random()::text), 1, 8), 'professional', 30, now() - interval '1 minute') returning id into v_o;
  delete from public.ndis_price_guide where tenant_id = v_o;
  delete from public.schads_pay_rates where tenant_id = v_o;
  foreach v_fwd in array array['profile_first', 'role_first'] loop
    foreach v_perm in array v_perms loop
      v_res := null; v_hist := null; v_prt := null;
      begin
        v_err := ''; v_audit := null;
        perform pg_temp.tpi_service();
        if v_fwd = 'profile_first' then
          update public.profiles set tenant_id = v_o, full_name = 'TPI ob' where id = v_u;
          perform pg_temp.tpi_next_request(v_u);
          insert into public.user_roles (user_id, role, tenant_id) values (v_u, 'company_admin', v_o);
        else
          -- (atomic-onboard names the organisation on the role since MPW1, so either order gives O's admin role)
          insert into public.user_roles (user_id, role, tenant_id) values (v_u, 'company_admin', v_o);
          perform pg_temp.tpi_next_request(v_u);
          update public.profiles set tenant_id = v_o, full_name = 'TPI ob' where id = v_u;
        end if;
        foreach v_step in array regexp_split_to_array(v_perm, '') loop
          perform pg_temp.tpi_next_request(v_u);
          if v_step = 'T' then v_audit := (select count(*) from public.audit_logs l where l.tenant_id = v_o); end if;
          begin
            execute case v_step
              when 'M' then format('delete from public.tenant_modules where tenant_id = %L', v_o)
              when 'R' then format('delete from public.user_role_grants where user_id = %L and tenant_id = %L', v_u, v_o)
              when 'P' then format('update public.profiles set tenant_id = null where id = %L', v_u)
              else format('delete from public.tenants where id = %L', v_o) end;
          exception when others then
            v_err := v_err || v_step || ': ' || coalesce(sqlerrm, '?') || '; ';
          end;
        end loop;
        perform pg_temp.tpi_pg();
        v_res := format('%s audit_rows_in_O=%s O_left=%s role_left=%s', case when v_err = '' then 'ok' else v_err end, coalesce(v_audit::text, '?'),
                        exists (select 1 from public.tenants t where t.id = v_o), exists (select 1 from public.user_role_grants ur where ur.user_id = v_u));
        select string_agg(h.op || ':' || h.via || ':' || coalesce((h.tenant_id = v_o)::text, 'none'), ',' order by h.id) into v_hist
          from public.user_role_history h where h.user_id = v_u;
        select count(*) into v_prt from public.audit_logs l where l.tenant_id = v_p and l.new_data->>'user_id' = v_u::text;
        raise exception 'tpi_ob_undo';
      exception when others then
        if sqlerrm is distinct from 'tpi_ob_undo' then v_res := 'crashed: ' || coalesce(sqlerrm, '?'); end if;
      end;
      if v_res is distinct from 'ok audit_rows_in_O=0 O_left=f role_left=f' then
        fails := fails || coalesce(format('[OB %s %s: %s] ', v_fwd, v_perm, coalesce(v_res, 'null')), '[two_person_identity_regression.sql:1234 failure (message had a NULL part)]');
      end if;
      -- nothing in PRTCAS's log (no fallback for a login with no organisation)
      if v_prt is distinct from 0 then
        fails := fails || coalesce(format('[OB %s %s: %s audit row(s) in PRTCAS''s log] ', v_fwd, v_perm, coalesce(v_prt::text, '?')), '[two_person_identity_regression.sql OB failure (message had a NULL part)]');
      end if;
      -- the founding grant and its rollback are always in the history, both in O: since MPW1 the role names its
      -- organisation, and the history records it (also when the organisation's delete removes the role)
      v_want := 'grant:service_role:true,revoke:service_role:true';
      if v_hist is distinct from v_want then
        fails := fails || coalesce(format('[OB %s %s history: %s, expected %s] ', v_fwd, v_perm, coalesce(v_hist, 'none'), v_want), '[two_person_identity_regression.sql:1238 failure (message had a NULL part)]');
      end if;
    end loop;
  end loop;

  -- narrow: an audit row is still written for a service-role company_admin grant in an organisation that already has
  -- audit entries, or that this transaction created (provision_subcontractor_workspace is one transaction); for a
  -- service-role manager grant; and for company_admin on any other path
  insert into public.tenants (name, slug, plan, created_at) values ('TPI OB audited', 'tpi-oba-' || substr(md5(random()::text), 1, 8), 'starter', now() - interval '1 minute') returning id into v_o;
  insert into public.audit_logs (tenant_id, action, entity_type) values (v_o, 'tpi_seed', 'tenants');
  v_x := pg_temp.tpi_login('ob_a', v_o, '{}');
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_x, 'company_admin');
  perform pg_temp.tpi_pg();
  if not exists (select 1 from public.audit_logs l where l.tenant_id = v_o and l.action = 'user_role_granted' and l.new_data->>'user_id' = v_x::text) then
    fails := fails || coalesce('[OB2 a service-role company_admin grant in an audited organisation was not logged] ', '[two_person_identity_regression.sql:1253 failure (message had a NULL part)]');
  end if;
  insert into public.tenants (name, slug, plan) values ('TPI OB new', 'tpi-obn-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_o;
  v_x := pg_temp.tpi_login('ob_n', v_o, '{}');
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_x, 'company_admin');
  perform pg_temp.tpi_pg();
  if not exists (select 1 from public.audit_logs l where l.tenant_id = v_o and l.action = 'user_role_granted' and l.new_data->>'user_id' = v_x::text) then
    fails := fails || coalesce('[OB3 a service-role company_admin grant in an organisation created in the same transaction was not logged] ', '[two_person_identity_regression.sql:1261 failure (message had a NULL part)]');
  end if;
  insert into public.tenants (name, slug, plan, created_at) values ('TPI OB mgr', 'tpi-obm-' || substr(md5(random()::text), 1, 8), 'starter', now() - interval '1 minute') returning id into v_o;
  v_x := pg_temp.tpi_login('ob_m', v_o, '{}');
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_x, 'manager');
  perform pg_temp.tpi_pg();
  if not exists (select 1 from public.audit_logs l where l.tenant_id = v_o and l.action = 'user_role_granted' and l.new_data->>'user_id' = v_x::text) then
    fails := fails || coalesce('[OB4 a service-role manager grant in an unaudited organisation was not logged] ', '[two_person_identity_regression.sql:1269 failure (message had a NULL part)]');
  end if;
  insert into public.tenants (name, slug, plan, created_at) values ('TPI OB mig', 'tpi-obg-' || substr(md5(random()::text), 1, 8), 'starter', now() - interval '1 minute') returning id into v_o;
  v_x := pg_temp.tpi_login('ob_g', v_o, '{company_admin}');
  if not exists (select 1 from public.audit_logs l where l.tenant_id = v_o and l.action = 'user_role_granted' and l.new_data->>'user_id' = v_x::text) then
    fails := fails || coalesce('[OB5 a migration-path company_admin grant in an unaudited organisation was not logged] ', '[two_person_identity_regression.sql:1274 failure (message had a NULL part)]');
  end if;
  -- OB6: ... and on the signed-in (definer) path
  insert into public.tenants (name, slug, plan, created_at) values ('TPI OB def', 'tpi-obd-' || substr(md5(random()::text), 1, 8), 'starter', now() - interval '1 minute') returning id into v_o;
  v_x := pg_temp.tpi_login('ob_d', v_o, '{}');
  execute format('create function pg_temp.tpi_ob_definer_grant() returns void language sql security definer as %L',
                 format('insert into public.user_roles (user_id, role) values (%L, ''company_admin'')', v_x));
  perform pg_temp.tpi_as(pg_temp.tpi_id('tadm'));
  perform pg_temp.tpi_ob_definer_grant();
  perform pg_temp.tpi_pg();
  if not exists (select 1 from public.audit_logs l where l.tenant_id = v_o and l.action = 'user_role_granted' and l.new_data->>'user_id' = v_x::text
                    and l.new_data->>'via' = 'definer') then
    fails := fails || coalesce('[OB6 a definer-path company_admin grant in an unaudited organisation was not logged] ', '[two_person_identity_regression.sql OB6 failure (message had a NULL part)]');
  end if;
  -- OB7: an organisation whose only audit entries are role changes is audited: its service-role company_admin grant
  -- is logged
  insert into public.tenants (name, slug, plan, created_at) values ('TPI OB roles', 'tpi-obr-' || substr(md5(random()::text), 1, 8), 'starter', now() - interval '1 minute') returning id into v_o;
  v_x := pg_temp.tpi_login('ob_r', v_o, '{}');
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_x, 'manager');
  perform pg_temp.tpi_pg();
  select count(*) into v_n from public.audit_logs l where l.tenant_id = v_o and l.action not like 'user\_role\_%';
  if v_n <> 0 or not exists (select 1 from public.audit_logs l where l.tenant_id = v_o and l.action = 'user_role_granted') then
    fails := fails || coalesce(format('[OB7 fixture: the organisation should hold only its manager grant''s audit row (%s other)] ', v_n), '[two_person_identity_regression.sql OB7 failure (message had a NULL part)]');
  end if;
  perform pg_temp.tpi_service();
  insert into public.user_roles (user_id, role) values (v_x, 'company_admin');
  perform pg_temp.tpi_pg();
  if not exists (select 1 from public.audit_logs l where l.tenant_id = v_o and l.action = 'user_role_granted' and l.new_data->>'user_id' = v_x::text
                    and l.new_data->>'role' = 'company_admin') then
    fails := fails || coalesce('[OB7 a service-role company_admin grant in an organisation audited only for role changes was not logged] ', '[two_person_identity_regression.sql OB7 failure (message had a NULL part)]');
  end if;

  if fails is null then raise exception 'two_person_identity OB: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity OB: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- RD (C2): what each persona reads of the two new tables. user_role_history: a company_admin reads its own
-- organisation's rows, anyone reads their own, a platform_admin reads all. auditor_accounts: the auditor reads its own
-- mark, a company_admin the marks of auditors issued for (or now stamped into) its organisation, a platform_admin all.
-- ===================================================================================================================
do $$
declare
  v_t uuid; v_p uuid; v_op uuid; v_ca uuid; v_tadm uuid; v_tw uuid; v_pm uuid; v_out uuid; v_aud_t uuid; v_aud_p uuid; v_aud_q uuid;
  v_n int; v_h_all int; v_h_t int; v_h_p int; v_h_tw int; v_h_pm int; v_h_out int; v_a_all int; v_a_t int; v_a_p int;
  v_txt text; fails text := '';
begin
  v_t := pg_temp.tpi_id('T'); v_p := pg_temp.tpi_id('P'); v_op := pg_temp.tpi_id('op'); v_ca := pg_temp.tpi_id('ca');
  v_tadm := pg_temp.tpi_id('tadm'); v_tw := pg_temp.tpi_id('tw'); v_pm := pg_temp.tpi_id('pm'); v_out := pg_temp.tpi_id('out');
  perform pg_temp.tpi_pg();
  -- auditors: one issued for T (not signed in yet), one issued for P now stamped into T, one issued for P
  v_aud_t := pg_temp.tpi_login('rd_aud_t', null, '{}');
  perform pg_temp.tpi_create_auditor(v_tadm, v_aud_t, v_t);
  v_aud_p := pg_temp.tpi_login('rd_aud_p', null, '{}');
  perform pg_temp.tpi_create_auditor(v_op, v_aud_p, v_p);
  v_aud_q := pg_temp.tpi_login('rd_aud_q', null, '{}');
  perform pg_temp.tpi_create_auditor(v_op, v_aud_q, v_p);
  perform pg_temp.tpi_pg();
  update public.profiles set tenant_id = v_t where id = v_aud_p;
  select count(*), count(*) filter (where h.tenant_id = v_t), count(*) filter (where h.tenant_id = v_p),
         count(*) filter (where h.user_id = v_tw), count(*) filter (where h.user_id = v_pm), count(*) filter (where h.user_id = v_out)
    into v_h_all, v_h_t, v_h_p, v_h_tw, v_h_pm, v_h_out from public.user_role_history h;
  select count(*),
         count(*) filter (where a.first_tenant_id = v_t or exists (select 1 from public.profiles p where p.id = a.user_id and p.tenant_id = v_t)),
         count(*) filter (where a.first_tenant_id = v_p or exists (select 1 from public.profiles p where p.id = a.user_id and p.tenant_id = v_p))
    into v_a_all, v_a_t, v_a_p from public.auditor_accounts a;
  if v_h_t = 0 or v_h_p = 0 or v_h_tw = 0 or v_h_pm = 0 or v_h_out = 0 or v_a_t < 2 or v_a_p = 0 then
    fails := fails || coalesce(format('[RD fixture: %s %s %s %s %s %s %s] ', v_h_t, v_h_p, v_h_tw, v_h_pm, v_h_out, v_a_t, v_a_p), '[two_person_identity_regression.sql:1312 failure (message had a NULL part)]');
  end if;

  -- T's company_admin: all of T's history and nothing else but its own; T's auditors (issued for T, or stamped into T)
  perform pg_temp.tpi_as(v_tadm);
  select count(*) filter (where h.tenant_id = v_t), count(*) filter (where h.tenant_id is distinct from v_t and h.user_id <> v_tadm)
    into v_n, v_h_all from public.user_role_history h;
  if v_n <> v_h_t or v_h_all <> 0 then fails := fails || coalesce(format('[RD1 T''s admin reads %s of T''s %s history rows and %s of others] ', v_n, v_h_t, v_h_all), '[two_person_identity_regression.sql:1319 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_accounts;
  if v_n <> v_a_t then fails := fails || coalesce(format('[RD1 T''s admin reads %s auditor marks, expected T''s %s] ', v_n, v_a_t), '[two_person_identity_regression.sql:1321 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.auditor_accounts a where a.user_id = v_aud_t) then fails := fails || coalesce('[RD1 T''s admin can''t see the auditor it issued before it signs in] ', '[two_person_identity_regression.sql:1322 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.auditor_accounts a where a.user_id = v_aud_p) then fails := fails || coalesce('[RD1 T''s admin can''t see an auditor stamped into T] ', '[two_person_identity_regression.sql:1323 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.auditor_accounts a where a.user_id = v_aud_q) then fails := fails || coalesce('[RD1 T''s admin sees an auditor of P] ', '[two_person_identity_regression.sql:1324 failure (message had a NULL part)]'); end if;
  -- P's company_admin: P's rows, none of T's; P's auditors, not T's
  perform pg_temp.tpi_as(v_ca);
  select count(*) filter (where h.tenant_id = v_p), count(*) filter (where h.tenant_id = v_t) into v_n, v_h_all from public.user_role_history h;
  if v_n <> v_h_p or v_h_all <> 0 then fails := fails || coalesce(format('[RD2 P''s admin reads %s of P''s %s history rows and %s of T''s] ', v_n, v_h_p, v_h_all), '[two_person_identity_regression.sql:1328 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_accounts;
  if v_n <> v_a_p or exists (select 1 from public.auditor_accounts a where a.user_id = v_aud_t) then
    fails := fails || coalesce(format('[RD2 P''s admin reads %s auditor marks, expected P''s %s] ', v_n, v_a_p), '[two_person_identity_regression.sql:1331 failure (message had a NULL part)]');
  end if;
  -- an employee, a manager and a tenant-less company_admin: their own history rows only; no auditor marks
  perform pg_temp.tpi_as(v_tw);
  select count(*), count(*) filter (where h.user_id <> v_tw) into v_n, v_h_all from public.user_role_history h;
  if v_n <> v_h_tw or v_h_all <> 0 then fails := fails || coalesce(format('[RD3 an employee reads %s history rows (own %s, others %s)] ', v_n, v_h_tw, v_h_all), '[two_person_identity_regression.sql:1336 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.auditor_accounts) then fails := fails || coalesce('[RD3 an employee reads auditor marks] ', '[two_person_identity_regression.sql:1337 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(v_pm);
  select count(*), count(*) filter (where h.user_id <> v_pm) into v_n, v_h_all from public.user_role_history h;
  if v_n <> v_h_pm or v_h_all <> 0 then fails := fails || coalesce(format('[RD3 a manager reads %s history rows (own %s, others %s)] ', v_n, v_h_pm, v_h_all), '[two_person_identity_regression.sql:1340 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.auditor_accounts) then fails := fails || coalesce('[RD3 a manager reads auditor marks] ', '[two_person_identity_regression.sql:1341 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(v_out);
  select count(*), count(*) filter (where h.user_id <> v_out) into v_n, v_h_all from public.user_role_history h;
  if v_n <> v_h_out or v_h_all <> 0 then fails := fails || coalesce(format('[RD3 a tenant-less company_admin reads %s history rows (own %s, others %s)] ', v_n, v_h_out, v_h_all), '[two_person_identity_regression.sql:1344 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.auditor_accounts) then fails := fails || coalesce('[RD3 a tenant-less company_admin reads auditor marks] ', '[two_person_identity_regression.sql:1345 failure (message had a NULL part)]'); end if;
  -- the auditor: its own mark (and its own history)
  perform pg_temp.tpi_as(v_aud_t);
  select string_agg(a.user_id::text, ',') into v_txt from public.auditor_accounts a;
  if v_txt is distinct from v_aud_t::text then fails := fails || coalesce(format('[RD4 the auditor reads marks %s] ', coalesce(v_txt, 'none')), '[two_person_identity_regression.sql:1349 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.user_role_history h where h.user_id <> v_aud_t) or not exists (select 1 from public.user_role_history h where h.user_id = v_aud_t) then
    fails := fails || coalesce('[RD4 the auditor does not read just its own history] ', '[two_person_identity_regression.sql:1351 failure (message had a NULL part)]');
  end if;
  -- a platform_admin: everything
  perform pg_temp.tpi_pg();
  select count(*) into v_h_all from public.user_role_history;
  perform pg_temp.tpi_as(v_op);
  select count(*) into v_n from public.user_role_history;
  if v_n <> v_h_all then fails := fails || coalesce(format('[RD5 a platform_admin reads %s of %s history rows] ', v_n, v_h_all), '[two_person_identity_regression.sql:1358 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_accounts;
  if v_n <> v_a_all then fails := fails || coalesce(format('[RD5 a platform_admin reads %s of %s auditor marks] ', v_n, v_a_all), '[two_person_identity_regression.sql:1360 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_pg();

  if fails is null then raise exception 'two_person_identity RD: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity RD: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- MX: the remaining review pins. 5b on an assignment moved to (or re-saved in) PRTCAS; the NULL-tenant helpers when
-- there is no platform tenant, for a NULL tenant argument, and for the service role; re-typing a login's only role to
-- auditor; a definer function an anonymous caller reaches is recorded as 'definer'.
-- ===================================================================================================================
do $$
declare
  v_t uuid; v_p uuid; v_op uuid; v_ca uuid; v_tadm uuid; v_out uuid; v_x uuid; v_asg uuid; v_pcr uuid; v_n int; v_b boolean;
  v_tk public.helpdesk_tickets; r record; fails text := '';
  c_aud constant text := 'Auditor access issued for PRTCAS';
begin
  v_t := pg_temp.tpi_id('T'); v_p := pg_temp.tpi_id('P'); v_op := pg_temp.tpi_id('op'); v_ca := pg_temp.tpi_id('ca');
  v_tadm := pg_temp.tpi_id('tadm'); v_out := pg_temp.tpi_id('out');
  perform pg_temp.tpi_pg();
  -- 5b: an assignment moved from T to P notifies; re-saving its tenant does not notify again
  v_x := pg_temp.tpi_login('mx_aud', null, '{}');
  v_asg := pg_temp.tpi_create_auditor(v_tadm, v_x, v_t);
  perform pg_temp.tpi_pg();
  v_n := pg_temp.tpi_notes(v_ca, c_aud);
  perform pg_temp.tpi_service();
  update public.auditor_assignments set tenant_id = v_p where id = v_asg;
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_aud) <> v_n + 1 then fails := fails || coalesce('[MX1 an assignment moved to P did not notify PRTCAS] ', '[two_person_identity_regression.sql:1389 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_service();
  update public.auditor_assignments set tenant_id = tenant_id, status = status where id = v_asg;
  perform pg_temp.tpi_pg();
  if pg_temp.tpi_notes(v_ca, c_aud) <> v_n + 1 then fails := fails || coalesce('[MX1 re-saving a P assignment notified PRTCAS again] ', '[two_person_identity_regression.sql:1393 failure (message had a NULL part)]'); end if;

  -- _is_prtcas_staff with no platform tenant: a tenant-less manager is not PRTCAS staff
  begin
    update public.tenants set is_platform = false where id = v_p;
    v_b := public._is_prtcas_staff(v_out);
    raise exception 'tpi_mx_undo';
  exception when others then
    if sqlerrm is distinct from 'tpi_mx_undo' then fails := fails || coalesce(format('[MX2 crashed: %s] ', coalesce(sqlerrm, '?')), '[two_person_identity_regression.sql:1401 failure (message had a NULL part)]'); end if;
  end;
  if v_b is not false then fails := fails || coalesce(format('[MX2 _is_prtcas_staff is %s for a tenant-less manager when there is no platform tenant] ', coalesce(v_b::text, 'null')), '[two_person_identity_regression.sql:1403 failure (message had a NULL part)]'); end if;
  -- a NULL tenant argument, for a tenant-less caller
  perform set_config('request.jwt.claims', json_build_object('sub', v_out, 'role', 'authenticated')::text, true);
  if public._helpdesk_requester_valid('staff', null, null, null, null) is not false then fails := fails || coalesce('[MX3 _helpdesk_requester_valid(staff, NULL) is not false] ', '[two_person_identity_regression.sql:1406 failure (message had a NULL part)]'); end if;
  if public._is_umbrella_manager(null) is not false then fails := fails || coalesce('[MX3 _is_umbrella_manager(NULL) is not false] ', '[two_person_identity_regression.sql:1407 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);
  select * into v_tk from public.helpdesk_tickets limit 1;
  v_tk.requester_kind := 'staff'; v_tk.requester_user_id := v_out; v_tk.tenant_id := null;
  if public._helpdesk_requester_access_ok(v_tk) is not false then fails := fails || coalesce('[MX3 _helpdesk_requester_access_ok for a ticket with no tenant is not false] ', '[two_person_identity_regression.sql:1411 failure (message had a NULL part)]'); end if;
  -- cancel_profile_change by the service role (no caller) on a queued change with no requester
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_p, pg_temp.tpi_id('e_pw'), null, 'bank', '{"bank_bsb":"444-444"}', 'pending') returning id into v_pcr;
  update public.profile_change_requests set status = 'approved', effective_at = now() + interval '1 day' where id = v_pcr;
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_expect('MX4 cancel_profile_change with no caller, no requester', format('select public.cancel_profile_change(%L, ''x'')', v_pcr), 'you may only cancel your own change request'), '[two_person_identity_regression.sql:1417 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();

  -- re-typing a login's only role to auditor is judged on its other roles (none): allowed, and marks it
  v_x := pg_temp.tpi_login('mx_retype', null, '{viewer}');
  perform pg_temp.tpi_service();
  fails := fails || coalesce(pg_temp.tpi_ok('MX5 re-type a lone viewer row to auditor', format('update public.user_roles set role = ''auditor'' where user_id = %L', v_x)), '[two_person_identity_regression.sql:1423 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if not public._is_auditor_account(v_x) then fails := fails || coalesce('[MX5 the re-typed login is not marked] ', '[two_person_identity_regression.sql:1425 failure (message had a NULL part)]'); end if;

  -- MX7: a mark the auditor issues itself names no issuer. A legacy assignment that names the auditor as its own
  -- issuer, then the auditor's own auditor_begin_session adding its 'auditor' row: marked_by stays empty
  v_x := pg_temp.tpi_login('mx_selfmark', null, '{}');
  perform pg_temp.tpi_service();
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (v_x, v_t, v_x, 'active');
  perform pg_temp.tpi_as(v_x);
  perform public.auditor_begin_session();
  perform pg_temp.tpi_pg();
  if not public.has_role(v_x, 'auditor') then fails := fails || coalesce('[MX7 fixture: the session did not add the auditor role] ', '[two_person_identity_regression.sql MX7 failure (message had a NULL part)]'); end if;
  if (select format('%s/%s', a.first_tenant_id = v_t, coalesce(a.marked_by::text, 'none')) from public.auditor_accounts a where a.user_id = v_x) is distinct from 't/none' then
    fails := fails || coalesce(format('[MX7 a self-issued mark: %s] ', (select coalesce(a.marked_by::text, 'none') from public.auditor_accounts a where a.user_id = v_x)), '[two_person_identity_regression.sql MX7 failure (message had a NULL part)]');
  end if;
  -- ... and a signed-in issuer is recorded: 'auditor' added for a bare login by T's admin through a definer function
  v_x := pg_temp.tpi_login('mx_defmark', null, '{}');
  execute format('create function pg_temp.tpi_definer_auditor() returns void language sql security definer as %L',
                 format('insert into public.user_roles (user_id, role) values (%L, ''auditor'')', v_x));
  perform pg_temp.tpi_as(v_tadm);
  perform pg_temp.tpi_definer_auditor();
  perform pg_temp.tpi_pg();
  if (select format('%s/%s', a.source, a.marked_by = v_tadm) from public.auditor_accounts a where a.user_id = v_x) is distinct from 'auditor_role/t' then
    fails := fails || coalesce('[MX7 a signed-in issuer of the auditor role is not recorded on the mark] ', '[two_person_identity_regression.sql MX7 failure (message had a NULL part)]');
  end if;
  -- ... and on an assignment the signed-in issuer is recorded, not the row's own assigned_by claim
  v_x := pg_temp.tpi_login('mx_defasg', null, '{}');
  execute format('create function pg_temp.tpi_definer_assign() returns void language sql security definer as %L',
                 format('insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (%L, %L, %L, ''active'')',
                        v_x, v_t, v_op));
  perform pg_temp.tpi_as(v_tadm);
  perform pg_temp.tpi_definer_assign();
  perform pg_temp.tpi_pg();
  if (select format('%s/%s/%s', a.source, a.first_tenant_id = v_t, a.marked_by = v_tadm) from public.auditor_accounts a where a.user_id = v_x)
     is distinct from 'auditor_assignment/t/t' then
    fails := fails || coalesce('[MX7 a signed-in issuer of an assignment is not recorded on the mark] ', '[two_person_identity_regression.sql MX7 failure (message had a NULL part)]');
  end if;

  -- a SECURITY DEFINER function reached by an anonymous caller is recorded as 'definer'
  v_x := pg_temp.tpi_login('mx_anon', null, '{}');
  execute format('create function pg_temp.tpi_definer_grant() returns void language sql security definer as %L',
                 format('insert into public.user_roles (user_id, role) values (%L, ''viewer'')', v_x));
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  perform pg_temp.tpi_definer_grant();
  perform pg_temp.tpi_pg();
  select * into r from public.user_role_history h where h.user_id = v_x order by h.id desc limit 1;
  if r.via is distinct from 'definer' or r.actor is not null then fails := fails || coalesce(format('[MX6 anon-reached definer history row: %s] ', coalesce(row_to_json(r)::text, 'none')), '[two_person_identity_regression.sql:1436 failure (message had a NULL part)]'); end if;

  if fails is null then raise exception 'two_person_identity MX: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity MX: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
end $$;

-- ===================================================================================================================
-- S: the NULL-tenant sweep. out = manager + company_admin with no tenant (not platform_admin); fam = a tenant-less
-- family-portal login. Each call targets a T object and must hit the fixed guard's refusal.
-- ===================================================================================================================
do $$
declare
  v_t uuid; v_p uuid; v_out uuid; v_fam uuid; v_tadm uuid; v_tw uuid; v_e uuid; v_c uuid; v_cp uuid; v_q uuid; v_run uuid;
  v_prov uuid; v_ent uuid; v_rec uuid; v_inv uuid; v_fpu uuid; v_wt uuid; v_lv uuid; v_pcr uuid; v_sh uuid; v_fb uuid;
  v_path text; v_asg uuid; v_aud uuid; v_note uuid; v_alert uuid; v_grp uuid; v_cc uuid; v_scr uuid; v_br uuid; v_inc uuid;
  v_rn uuid; v_tk uuid; v_tme uuid; v_pr uuid; v_pr2 uuid; v_fs uuid; v_map uuid; v_house uuid; v_roc uuid;
  v_tko uuid; v_pcr2 uuid; v_n int; v_b boolean; fails text := '';
begin
  v_t := pg_temp.tpi_id('T'); v_p := pg_temp.tpi_id('P'); v_out := pg_temp.tpi_id('out'); v_fam := pg_temp.tpi_id('fam');
  v_tadm := pg_temp.tpi_id('tadm'); v_tw := pg_temp.tpi_id('tw'); v_e := pg_temp.tpi_id('e_tw'); v_prov := pg_temp.tpi_id('prov');

  -- ---- T objects (as postgres) -------------------------------------------------------------------------------------
  perform pg_temp.tpi_pg();
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, email) values (v_t, 'TPI T Participant', 'ndis', 'active', 'plan_managed', 'tpi-t-participant@example.test') returning id into v_c;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_c, 'ndis', 'ndis', 'active', current_date - 30, current_date + 300, 1000) returning id into v_cp;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url)
  values (v_t, v_e, 'first_aid', current_date + 200, 'employee-docs/tpi.pdf') returning id into v_q;
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status) values (v_t, 'TPI-RUN-1', current_date - 14, current_date - 1, 'draft') returning id into v_run;
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_t, 'plan_management', 'TPI T PM Firm') returning id into v_ent;
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_t, v_c, v_ent, 'pm', 'active');
  insert into public.sc_recommendations (tenant_id, coordinator_id, participant_id, service_type, options, options_reasoning)
  values (v_t, v_tadm, v_c, 'capacity_building', '[{"provider_id":"a"},{"provider_id":"b"},{"provider_id":"c"}]'::jsonb,
          'Three distinct providers, compared on availability, cost and fit.') returning id into v_rec;
  insert into public.invoices (tenant_id, invoice_number, billing_client_id) values (v_t, 'TPI-INV-' || substr(md5(random()::text), 1, 8), v_c) returning id into v_inv;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id) values (v_t, v_inv, v_c, v_ent);
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship) values (v_t, v_c, 'tpi-fam-req@example.test', 'TPI Family', 'parent') returning id into v_fpu;
  insert into public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, submitted_at)
  values (v_t, v_e, date_trunc('week', current_date)::date - 7, 'submitted', 10, now()) returning id into v_wt;
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reason)
  values (v_t, v_e, 'annual', 'pending', current_date + 30, current_date + 31, 'TPI leave') returning id into v_lv;
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_t, v_e, v_tw, 'emergency_contact', '{"emergency_contact_name":"X"}', 'pending') returning id into v_pcr;
  update public.profile_change_requests set status = 'approved', effective_at = now() + interval '1 day' where id = v_pcr;  -- queued
  -- a queued P bank change with no requester (cancel_profile_change's requester test was NULL for it)
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_p, pg_temp.tpi_id('e_pw'), null, 'bank', '{"bank_bsb":"333-333"}', 'pending') returning id into v_pcr2;
  update public.profile_change_requests set status = 'approved', effective_at = now() + interval '1 day' where id = v_pcr2;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status) values (v_t, v_c, current_date + 10, '09:00', '10:00', 'scheduled') returning id into v_sh;
  insert into public.feedback_submissions (tenant_id, submission_type, body) values (v_t, 'complaint', 'TPI complaint') returning id into v_fb;
  v_path := v_t::text || '/tpi-' || substr(md5(random()::text), 1, 8) || '.png';
  insert into public.upload_scans (bucket, path, tenant_id, sha256, declared_type, size_bytes) values ('intake-uploads', v_path, v_t, repeat('b', 64), 'png', 68);
  v_aud := pg_temp.tpi_login('s_aud', null, '{}');
  v_asg := pg_temp.tpi_create_auditor(v_tadm, v_aud, v_t);
  perform pg_temp.tpi_pg();
  insert into public.audit_notes (assignment_id, tenant_id, section_key, auditor_note, created_by) values (v_asg, v_t, 'governance', 'TPI note', v_aud) returning id into v_note;
  insert into public.fairness_alerts (tenant_id, alert_severity, alert_message) values (v_t, 'warning', 'TPI alert') returning id into v_alert;
  insert into public.tenant_groups (name, owner_tenant_id) values ('TPI Group', v_t) returning id into v_grp;
  insert into public.client_consents (tenant_id, client_id, consent_type, granted_by, granted_at) values (v_t, v_c, 'share_information', 'TPI', now()) returning id into v_cc;
  insert into public.service_change_requests (tenant_id, client_id, request_type, requested_value) values (v_t, v_c, 'other', 'TPI change') returning id into v_scr;
  insert into public.data_breach_assessments (tenant_id, description) values (v_t, 'TPI breach') returning id into v_br;
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, status) values (v_t, v_c, 'injury', 'high', 'TPI incident', 'open') returning id into v_inc;
  insert into public.regulatory_notifications (tenant_id, incident_id, regulator, program, priority, due_at, kind, status)
  values (v_t, v_inc, 'ndis_commission', 'ndis', 1, now() + interval '1 day', 'notify', 'submitted') returning id into v_rn;
  insert into public.helpdesk_tickets (tenant_id, subject, requester_kind) values (v_t, 'TPI ticket', 'staff') returning id into v_tk;
  -- a staff request out raised in T before it lost its tenant
  insert into public.helpdesk_tickets (tenant_id, subject, requester_kind, requester_user_id, status) values (v_t, 'TPI old staff ticket', 'staff', v_out, 'open') returning id into v_tko;
  insert into public.timesheet_manual_entries (tenant_id, employee_id, work_date, start_time, end_time, hours, status)
  values (v_t, v_e, current_date - 2, '09:00', '10:00', 1, 'pending') returning id into v_tme;
  insert into public.payment_restrictions (tenant_id, payee_name, payee_abn, reason) values (v_t, 'TPI T Held', '51824753556', 'TPI') returning id into v_pr;
  insert into public.payment_restrictions (tenant_id, payee_name, reason, status, release_requested_by, release_requested_at)
  values (v_t, 'TPI T Held 2', 'TPI', 'release_requested', v_tadm, now()) returning id into v_pr2;
  insert into public.form_submissions (tenant_id, form_type, payload, status) values (v_t, 'enquiry', '{}'::jsonb, 'received') returning id into v_fs;
  insert into public.schads_worker_mapping (tenant_id, employee_id) values (v_t, v_e) returning id into v_map;
  insert into public.sil_houses (tenant_id, name, capacity) values (v_t, 'TPI House', 2) returning id into v_house;
  insert into public.sil_roc_versions (tenant_id, house_id, version_no, effective_from) values (v_t, v_house, 1, current_date) returning id into v_roc;

  -- ---- as out --------------------------------------------------------------------------------------------------------
  perform pg_temp.tpi_as(v_out, true);
  fails := fails || coalesce(pg_temp.tpi_expect('S set_qualification_document_url', format('select public.set_qualification_document_url(%L, ''x'')', v_q), 'Not authorised to set document for this qualification'), '[two_person_identity_regression.sql:1515 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S get_qualification_document_path', format('select * from public.get_qualification_document_path(%L)', v_q), 'Not authorised to view this document'), '[two_person_identity_regression.sql:1516 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S add_employee_qualification', format('select public.add_employee_qualification(%L, ''cpr'', _expiry_date => current_date + 100)', v_e), 'Cross-tenant write not permitted'), '[two_person_identity_regression.sql:1517 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S delete_employee_qualification', format('select public.delete_employee_qualification(%L)', v_q), 'Cross-tenant write not permitted'), '[two_person_identity_regression.sql:1518 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S record_contractor_fault', format('select public.record_contractor_fault(%L, %L, ''late_notes'')', v_t, v_prov), 'forbidden'), '[two_person_identity_regression.sql:1519 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S verify_payroll_schads', format('select public.verify_payroll_schads(%L)', v_run), 'forbidden'), '[two_person_identity_regression.sql:1520 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S create_sc_recommendation', format('select public.create_sc_recommendation(%L, ''x'', ''y'', ''[1,2,3]''::jsonb, ''z'')', v_c), 'not authorised for this participant'), '[two_person_identity_regression.sql:1521 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S record_sc_reasoning_feedback', format('select public.record_sc_reasoning_feedback(%L, ''approved'')', v_rec), 'not authorised'), '[two_person_identity_regression.sql:1522 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S record_onboarding_review', format('select public.record_onboarding_review(%L, ''approve'')', v_ent), 'not authorised'), '[two_person_identity_regression.sql:1523 failure (message had a NULL part)]');
  -- list before disengage, so the engagement is still there to leak (T's admin sees it: the check isn't vacuous)
  select count(*) into v_n from public.list_participant_subcontractors(v_c);
  if v_n <> 0 then fails := fails || coalesce(format('[S list_participant_subcontractors: listed %s rows to a caller with no tenant] ', v_n), '[two_person_identity_regression.sql:1526 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(pg_temp.tpi_id('pm'), true);
  select count(*) into v_n from public.list_participant_subcontractors(v_c);
  if v_n <> 0 then fails := fails || coalesce(format('[S list_participant_subcontractors: listed %s rows to a manager of another tenant] ', v_n), '[two_person_identity_regression.sql:1529 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(v_tadm, true);
  select count(*) into v_n from public.list_participant_subcontractors(v_c);
  if v_n <> 1 then fails := fails || coalesce(format('[S list_participant_subcontractors: T''s admin sees %s rows, expected 1] ', v_n), '[two_person_identity_regression.sql:1532 failure (message had a NULL part)]'); end if;
  perform pg_temp.tpi_as(v_out, true);
  fails := fails || coalesce(pg_temp.tpi_expect('S disengage_subcontractor', format('select public.disengage_subcontractor(%L, %L)', v_c, v_ent), 'not_authorised'), '[two_person_identity_regression.sql:1534 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S record_pm_invoice_decision', format('select public.record_pm_invoice_decision(%L, ''approved'', ''tpi'')', v_inv), 'not authorised for this invoice'), '[two_person_identity_regression.sql:1535 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S approve_family_request', format('select public.approve_family_request(%L, true)', v_fpu), 'not_authorised'), '[two_person_identity_regression.sql:1536 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S review_timesheet', format('select public.review_timesheet(%L, true)', v_wt), 'not_authorised'), '[two_person_identity_regression.sql:1537 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S review_leave', format('select public.review_leave(%L, true)', v_lv), 'not_authorised'), '[two_person_identity_regression.sql:1538 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S review_profile_change', format('select public.review_profile_change(%L, true)', pg_temp.tpi_id('pcr_t')), 'only tenant staff may review change requests'), '[two_person_identity_regression.sql:1539 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S cancel_profile_change', format('select public.cancel_profile_change(%L, ''x'')', v_pcr), 'you may only cancel your own change request'), '[two_person_identity_regression.sql:1540 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S cancel_profile_change (no requester)', format('select public.cancel_profile_change(%L, ''x'')', v_pcr2), 'you may only cancel your own change request'), '[two_person_identity_regression.sql:1541 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S broadcast_shift_offer', format('select public.broadcast_shift_offer(%L, %L::uuid[])', v_sh, array[v_e]), 'only tenant staff may broadcast shift offers'), '[two_person_identity_regression.sql:1542 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S cutover_tenant_to_award', format('select public.cutover_tenant_to_award(%L)', v_t), 'only tenant staff may cut this organisation over to award rates'), '[two_person_identity_regression.sql:1543 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S feedback_submission_resolve', format('select public.feedback_submission_resolve(%L, ''resolved'')', v_fb), 'forbidden'), '[two_person_identity_regression.sql:1544 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S release_quarantined_upload', format('select public.release_quarantined_upload(''intake-uploads'', %L)', v_path), 'forbidden'), '[two_person_identity_regression.sql:1545 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S provision_sah_quarter_budget', format('select public.provision_sah_quarter_budget(%L, 1, current_date)', v_c), 'client not in your organisation'), '[two_person_identity_regression.sql:1546 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S sah_carryover', format('select public.sah_carryover(%L, current_date - 90, current_date)', v_c), 'client not in your organisation'), '[two_person_identity_regression.sql:1547 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S provider_respond_audit_note', format('select public.provider_respond_audit_note(%L, ''done'', ''actioned'')', v_note), 'not authorised'), '[two_person_identity_regression.sql:1548 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S get_participant_submissions', format('select public.get_participant_submissions(%L)', v_c), 'not authorised'), '[two_person_identity_regression.sql:1549 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S record_participant_provider_choice', format('select public.record_participant_provider_choice(%L, %L)', v_rec, v_prov), 'not authorised for this recommendation'), '[two_person_identity_regression.sql:1550 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S acknowledge_fairness_alert', format('select public.acknowledge_fairness_alert(%L, ''ok'')', v_alert), 'not authorised for this alert'), '[two_person_identity_regression.sql:1551 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S set_engagement_classification', format('select public.set_engagement_classification(%L, ''ndis'', ''plan_managed'')', v_cp), 'not_authorised'), '[two_person_identity_regression.sql:1552 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S record_sc_audit_finding', format('select public.record_sc_audit_finding(%L, ''compliant'')', v_rec), 'not authorised for this recommendation'), '[two_person_identity_regression.sql:1553 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S get_participant_plan_statement', format('select public.get_participant_plan_statement(%L)', v_c), 'Not authorised to view this participant''s statement'), '[two_person_identity_regression.sql:1554 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S invite_tenant_to_group', format('select public.invite_tenant_to_group(%L, ''nowhere'')', v_grp), 'forbidden: only the group owner may invite'), '[two_person_identity_regression.sql:1555 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S group_rollup', format('select public.group_rollup(%L)', v_grp), 'forbidden: not a member of this group'), '[two_person_identity_regression.sql:1556 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S grant_client_consent', format('select public.grant_client_consent(%L, ''share_information'')', v_c), 'forbidden: client belongs to another organisation'), '[two_person_identity_regression.sql:1557 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S request_service_change', format('select public.request_service_change(%L, ''other'', ''more hours'')', v_c), 'forbidden'), '[two_person_identity_regression.sql:1558 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S complete_breach_assessment', format('select public.complete_breach_assessment(%L, false, ''no harm'')', v_br), 'forbidden'), '[two_person_identity_regression.sql:1559 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S require_final_report', format('select public.require_final_report(%L)', v_rn), 'not authorised'), '[two_person_identity_regression.sql:1560 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S record_screening_verification', format('select public.record_screening_verification(%L, ''cleared'')', v_e), 'worker not found in your organisation'), '[two_person_identity_regression.sql:1561 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S review_manual_timesheet', format('select public.review_manual_timesheet(%L, true)', v_tme), 'not allowed'), '[two_person_identity_regression.sql:1562 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S verify_employee_qualification', format('select public.verify_employee_qualification(%L)', v_q), 'not allowed'), '[two_person_identity_regression.sql:1563 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S request_payment_release', format('select public.request_payment_release(%L)', v_pr), 'not_found'), '[two_person_identity_regression.sql:1564 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S approve_payment_release', format('select public.approve_payment_release(%L)', v_pr2), 'not_found'), '[two_person_identity_regression.sql:1565 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S list_restricted_held_invoices', format('select * from public.list_restricted_held_invoices(%L)', v_pr), 'not_found'), '[two_person_identity_regression.sql:1566 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S form_submission_transition', format('select public.form_submission_transition(%L, ''in_review'')', v_fs), 'forbidden'), '[two_person_identity_regression.sql:1567 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S form_submission_mark_paid', format('select public.form_submission_mark_paid(%L, 100, current_date, ''REF'')', v_fs), 'not found'), '[two_person_identity_regression.sql:1568 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S confirm_worker_mapping', format('select public.confirm_worker_mapping(%L, false)', v_map), 'only tenant staff may confirm classifications'), '[two_person_identity_regression.sql:1569 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S activate_roc_version', format('select public.activate_roc_version(%L)', v_roc), 'not authorised'), '[two_person_identity_regression.sql:1570 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S client_record_for_caller', format('select public.client_record_for_caller(%L)', v_c), 'forbidden'), '[two_person_identity_regression.sql:1571 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S decide_service_change_request', format('select public.decide_service_change_request(%L, true)', v_scr), 'forbidden'), '[two_person_identity_regression.sql:1572 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S revoke_client_consent', format('select public.revoke_client_consent(%L, ''withdrawn'')', v_cc), 'forbidden'), '[two_person_identity_regression.sql:1573 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S upsert_client_allergy', format('select public.upsert_client_allergy(%L, ''peanut'')', v_c), 'forbidden'), '[two_person_identity_regression.sql:1574 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S prtcas_revoke_auditor (via _can_admin_tenant_auditors)', format('select public.prtcas_revoke_auditor(%L)', v_asg), 'not authorised'), '[two_person_identity_regression.sql:1575 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S list_subcontractor_transitions (via _is_prtcas_staff)', 'select * from public.list_subcontractor_transitions()', 'not_authorised'), '[two_person_identity_regression.sql:1576 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S set_participant_service_location (via _is_umbrella_manager)', format('select public.set_participant_service_location(%L, -33.86, 151.21, 100)', v_c), 'not_authorised'), '[two_person_identity_regression.sql:1577 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S helpdesk_reply on an old staff request (via _helpdesk_requester_valid)', format('select public.helpdesk_reply(%L, ''still here'')', v_tko), 'ticket_not_found'), '[two_person_identity_regression.sql:1578 failure (message had a NULL part)]');
  -- cancel_profile_change's requester test was NULL for a request with no requester: a worker of another tenant too
  perform pg_temp.tpi_as(v_tw, true);
  fails := fails || coalesce(pg_temp.tpi_expect('S cancel_profile_change (no requester, worker of another tenant)', format('select public.cancel_profile_change(%L, ''x'')', v_pcr2), 'you may only cancel your own change request'), '[two_person_identity_regression.sql:1581 failure (message had a NULL part)]');
  -- disengage_subcontractor's participant test was NULL for a participant with no login: a manager of another tenant too
  perform pg_temp.tpi_as(pg_temp.tpi_id('pm'), true);
  fails := fails || coalesce(pg_temp.tpi_expect('S disengage_subcontractor (manager of another tenant)', format('select public.disengage_subcontractor(%L, %L)', v_c, v_ent), 'not_authorised'), '[two_person_identity_regression.sql:1584 failure (message had a NULL part)]');
  -- the functions with no role check are open to every tenant-less portal login too
  perform pg_temp.tpi_as(v_fam, true);
  fails := fails || coalesce(pg_temp.tpi_expect('S client_record_for_caller (family login)', format('select public.client_record_for_caller(%L)', v_c), 'forbidden'), '[two_person_identity_regression.sql:1587 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S upsert_client_allergy (family login)', format('select public.upsert_client_allergy(%L, ''peanut'')', v_c), 'forbidden'), '[two_person_identity_regression.sql:1588 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S grant_client_consent (family login)', format('select public.grant_client_consent(%L, ''share_information'')', v_c), 'forbidden: client belongs to another organisation'), '[two_person_identity_regression.sql:1589 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_expect('S request_service_change (family login)', format('select public.request_service_change(%L, ''other'', ''more hours'')', v_c), 'forbidden'), '[two_person_identity_regression.sql:1590 failure (message had a NULL part)]');
  -- helpdesk: T's agent can't assign a ticket to a staff login with no tenant
  perform pg_temp.tpi_as(v_tadm);
  fails := fails || coalesce(pg_temp.tpi_expect('S helpdesk_update assignee with no tenant', format('select public.helpdesk_update(%L, _assigned_to => %L)', v_tk, v_out), 'invalid_assignee'), '[two_person_identity_regression.sql:1593 failure (message had a NULL part)]');

  -- ---- helpers: false (not NULL) for a caller with no tenant ----------------------------------------------------------
  perform pg_temp.tpi_pg();
  perform set_config('request.jwt.claims', json_build_object('sub', v_out, 'role', 'authenticated')::text, true);
  if public._can_admin_tenant_auditors(v_t) is not false then fails := fails || coalesce('[S _can_admin_tenant_auditors is not false] ', '[two_person_identity_regression.sql:1598 failure (message had a NULL part)]'); end if;
  if public._coordinator_eligible(v_t, v_tadm) is not false then fails := fails || coalesce('[S _coordinator_eligible is not false] ', '[two_person_identity_regression.sql:1599 failure (message had a NULL part)]'); end if;
  if public._laya_is_staff(v_t) is not false then fails := fails || coalesce('[S _laya_is_staff is not false] ', '[two_person_identity_regression.sql:1600 failure (message had a NULL part)]'); end if;
  if public._is_umbrella_manager(v_t) is not false then fails := fails || coalesce('[S _is_umbrella_manager is not false] ', '[two_person_identity_regression.sql:1601 failure (message had a NULL part)]'); end if;
  if public._helpdesk_is_agent(v_t) is not false then fails := fails || coalesce('[S _helpdesk_is_agent is not false] ', '[two_person_identity_regression.sql:1602 failure (message had a NULL part)]'); end if;
  if public._recruit_can_manage(v_t) is not false then fails := fails || coalesce('[S _recruit_can_manage is not false] ', '[two_person_identity_regression.sql:1603 failure (message had a NULL part)]'); end if;
  if public._helpdesk_requester_valid('staff', v_t, null, null, null) is not false then fails := fails || coalesce('[S _helpdesk_requester_valid is not false] ', '[two_person_identity_regression.sql:1604 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);
  if public._chat_is_team(v_out, v_t) is not false then fails := fails || coalesce('[S _chat_is_team is not false] ', '[two_person_identity_regression.sql:1606 failure (message had a NULL part)]'); end if;
  if public._is_prtcas_staff(v_out) is not false then fails := fails || coalesce('[S _is_prtcas_staff is not false] ', '[two_person_identity_regression.sql:1607 failure (message had a NULL part)]'); end if;
  if public._may_share_client_documents(v_out, v_t, v_c) is not false then fails := fails || coalesce('[S _may_share_client_documents is not false] ', '[two_person_identity_regression.sql:1608 failure (message had a NULL part)]'); end if;
  if public._may_mark_legal_nominee(v_out, v_t) is not false then fails := fails || coalesce('[S _may_mark_legal_nominee is not false] ', '[two_person_identity_regression.sql:1609 failure (message had a NULL part)]'); end if;
  if public._email_campaign_can_manage(v_out, v_t) is not false then fails := fails || coalesce('[S _email_campaign_can_manage is not false] ', '[two_person_identity_regression.sql:1610 failure (message had a NULL part)]'); end if;
  if public._is_tenant_company_admin(v_out, v_t) is not false then fails := fails || coalesce('[S _is_tenant_company_admin is not false] ', '[two_person_identity_regression.sql:1611 failure (message had a NULL part)]'); end if;
  if public._is_tenant_email_admin(v_out, v_t) is not false then fails := fails || coalesce('[S _is_tenant_email_admin is not false] ', '[two_person_identity_regression.sql:1612 failure (message had a NULL part)]'); end if;
  if public._kb_is_reader(v_out, v_t) is not false then fails := fails || coalesce('[S _kb_is_reader is not false] ', '[two_person_identity_regression.sql:1613 failure (message had a NULL part)]'); end if;
  if public._helpdesk_requester_access_ok((select t from public.helpdesk_tickets t where t.id = v_tko)) is not false then
    fails := fails || coalesce('[S _helpdesk_requester_access_ok is not false] ', '[two_person_identity_regression.sql:1615 failure (message had a NULL part)]');
  end if;
  -- and they still say yes to the right people
  perform set_config('request.jwt.claims', json_build_object('sub', v_tadm, 'role', 'authenticated')::text, true);
  if public._can_admin_tenant_auditors(v_t) is not true or public._laya_is_staff(v_t) is not true or public._is_umbrella_manager(v_t) is not true
     or public._helpdesk_is_agent(v_t) is not true or public._recruit_can_manage(v_t) is not true
     or public._helpdesk_requester_valid('staff', v_t, null, null, null) is not true then
    fails := fails || coalesce('[S a helper refused the tenant admin] ', '[two_person_identity_regression.sql:1622 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', '', true);
  if public._is_tenant_company_admin(v_tadm, v_t) is not true or public._is_tenant_email_admin(v_tadm, v_t) is not true
     or public._chat_is_team(v_tadm, v_t) is not true or public._is_prtcas_staff(pg_temp.tpi_id('pm')) is not true
     or public._kb_is_reader(v_tadm, v_t) is not true then
    fails := fails || coalesce('[S a helper refused the right person] ', '[two_person_identity_regression.sql:1628 failure (message had a NULL part)]');
  end if;
  -- and T's admin still ends the engagement and sets the location
  perform pg_temp.tpi_as(v_tadm, true);
  fails := fails || coalesce(pg_temp.tpi_ok('S disengage_subcontractor by T''s admin', format('select public.disengage_subcontractor(%L, %L)', v_c, v_ent)), '[two_person_identity_regression.sql:1632 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.tpi_ok('S set_participant_service_location by T''s admin', format('select public.set_participant_service_location(%L, -33.86, 151.21, 100)', v_c)), '[two_person_identity_regression.sql:1633 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();
  if exists (select 1 from public.participant_engagements pe where pe.participant_id = v_c and pe.entity_id = v_ent and pe.status = 'active') then
    fails := fails || coalesce('[S T''s admin did not end the engagement] ', '[two_person_identity_regression.sql:1636 failure (message had a NULL part)]');
  end if;
  if (select status from public.profile_change_requests where id = v_pcr2) is distinct from 'approved' then
    fails := fails || coalesce('[S the queued change with no requester was cancelled] ', '[two_person_identity_regression.sql:1639 failure (message had a NULL part)]');
  end if;
  -- and P's admin can still cancel it
  perform pg_temp.tpi_as(pg_temp.tpi_id('ca'), true);
  fails := fails || coalesce(pg_temp.tpi_ok('S cancel_profile_change (no requester) by P''s admin', format('select public.cancel_profile_change(%L, ''admin'')', v_pcr2)), '[two_person_identity_regression.sql:1643 failure (message had a NULL part)]');
  perform pg_temp.tpi_pg();

  if fails is null then raise exception 'two_person_identity S: the failure text became NULL'; end if;
  if fails is distinct from '' then raise exception 'two_person_identity S: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'two_person_identity regression: all pins hold';
end $$;

rollback;
