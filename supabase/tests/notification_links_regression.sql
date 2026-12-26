-- Q61: a notification written by the database links to a page the app has (20261226151600_notification_links_routed).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   N1 a phone worker's manual timesheet entry notifies the organisation's manager with a link to
--      /admin/timesheet-approvals (it named /timesheet-approvals, which the app does not route)
--   N2 a support coordinator's chase for a service agreement links to /client-management?tab=agreements, and one for
--      consent to /client-management?tab=consent (both named /clients)
--   N3 a support coordinator's release of a shift for payment links to /admin/billing-ops (it named /billing-ops)
--   N4 every page link in a public function that writes notifications (directly, or through any helper that does) names a
--      page in the list below, which src/test/notification-links-routes.test.ts holds to src/App.tsx's routes. A new
--      notification that links to a page the app has: add the page here. A link to a page the app lacks: fix the link.
--   N5 the three unrouted links are in no function

\set ON_ERROR_STOP on
begin;

create temp table nl_fail (msg text) on commit drop;
create temp table nl_res (probe text) on commit drop;

-- The app's pages that notifications link to (the path only: no query or fragment). One ending in '/' is followed by
-- an id (a route with a parameter, such as /hr/employees/:id).
create temp table nl_pages (path text primary key) on commit drop;
insert into nl_pages (path) values
-- app pages: begin
  ('/admin'), ('/admin/access'), ('/admin/audit-reports'), ('/admin/billing-ops'), ('/admin/email-domains'),
  ('/admin/ndis-providers'), ('/admin/sales-enquiries'), ('/admin/subcontractor-claims'), ('/admin/submissions'),
  ('/admin/support-inbox'), ('/admin/timesheet-approvals'), ('/approvals'), ('/audit-reports'), ('/client'),
  ('/client-management'), ('/coordination'), ('/dashboard'), ('/discuss'), ('/entity'), ('/expenses'), ('/finance'),
  ('/helpdesk'), ('/hr'), ('/hr/employees/'), ('/hr/onboarding-approvals'), ('/incidents'), ('/job-board-approvals'),
  ('/knowledge-base'), ('/laya-review'), ('/live-chat'), ('/m/c'), ('/m/f/forms'), ('/m/p/forms'), ('/m/p/messages'),
  ('/m/qualifications'), ('/m/today'), ('/m/work'), ('/manager-dashboard'), ('/ops-inbox'), ('/ops/compliance'),
  ('/ops/roster'), ('/payroll'), ('/planning'), ('/portals'), ('/provider-portal'), ('/provider-portal/clients'),
  ('/provider-portal/jobs'), ('/provider-portal/messages'), ('/recruitment'), ('/regulatory-notifications'),
  ('/request-plan-review'), ('/requests'), ('/settings'), ('/settings/email-domain'), ('/settings/subscription'),
  ('/support-requests'), ('/time-off'), ('/timesheets'), ('/worker'), ('/workflows')
-- app pages: end
;
-- Literals in those functions that look like a page but are not a notification's link.
create temp table nl_not_links (lit text primary key) on commit drop;
insert into nl_not_links values
  ('/functions/v1/billing/grace-sms');   -- run_billing_grace_notices: the edge function it calls

do $$
declare
  v_t uuid; v_c uuid; v_e uuid; v_emp uuid; v_shift uuid;
  v_mgr uuid := gen_random_uuid(); v_sc uuid := gen_random_uuid();
  v_tok text; v_today date; v_m uuid; v_s text; v_n int;
begin
  insert into public.tenants (name, slug, plan, timezone)
  values ('NL Sydney', 'nl-' || substr(md5(random()::text), 1, 8), 'business', 'Australia/Sydney') returning id into v_t;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'nl-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb,
         '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr, v_sc]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'NL Manager'), (v_sc, null, 'NL Coordinator')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  -- N1: a phone (PIN) worker's manual entry for today
  insert into public.employees (tenant_id, full_name, is_active, hire_date)
  values (v_t, 'NL Phone Worker', true, current_date - 400) returning id into v_emp;
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);
  v_today := (now() at time zone 'Australia/Sydney')::date;
  v_m := public.worker_mobile_add_manual_timesheet(v_tok, v_today, '05:00', '06:00', 'forgot to check in');
  select string_agg(coalesce(n.link, '<null>'), ',' order by n.link) into v_s
    from public.notifications n where n.user_id = v_mgr and n.title = 'Timesheet correction';
  insert into nl_res values ('N1');
  if v_m is null or v_s is distinct from '/admin/timesheet-approvals' then
    insert into nl_fail values (coalesce(format('[N1 the manager''s timesheet notification links to %s]', coalesce(v_s, 'nothing')),
                                         '[notification_links_regression.sql: the N1 message had a NULL part]'));
  end if;

  -- N2, N3: a support coordinator engaged for a participant of the organisation
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'NL Participant', 'ndis', 'active') returning id into v_c;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status)
  values (v_t, 'support_coordination', 'NL Coordination', 'active') returning id into v_e;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_sc, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status)
  values (v_t, v_c, v_e, 'sc', 'active');
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, current_date - 2, '09:00', '12:00', 'completed') returning id into v_shift;

  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.sc_request_instrument(v_c, 'agreement');
  perform public.sc_request_instrument(v_c, 'consent');
  perform public.sc_release_shift(v_shift);
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);

  select string_agg(coalesce(n.link, '<null>'), ',' order by n.link) into v_s
    from public.notifications n where n.user_id = v_mgr and n.title = 'Service agreement signature awaited';
  insert into nl_res values ('N2a');
  if v_s is distinct from '/client-management?tab=agreements' then
    insert into nl_fail values (coalesce(format('[N2a the agreement chase links to %s]', coalesce(v_s, 'nothing')),
                                         '[notification_links_regression.sql: the N2a message had a NULL part]'));
  end if;
  select string_agg(coalesce(n.link, '<null>'), ',' order by n.link) into v_s
    from public.notifications n where n.user_id = v_mgr and n.title = 'Consent requested by the support coordinator';
  insert into nl_res values ('N2b');
  if v_s is distinct from '/client-management?tab=consent' then
    insert into nl_fail values (coalesce(format('[N2b the consent chase links to %s]', coalesce(v_s, 'nothing')),
                                         '[notification_links_regression.sql: the N2b message had a NULL part]'));
  end if;
  select string_agg(coalesce(n.link, '<null>'), ',' order by n.link) into v_s
    from public.notifications n where n.user_id = v_mgr and n.title = 'Coordinator released a shift for payment';
  insert into nl_res values ('N3');
  if v_s is distinct from '/admin/billing-ops' then
    insert into nl_fail values (coalesce(format('[N3 the shift release links to %s]', coalesce(v_s, 'nothing')),
                                         '[notification_links_regression.sql: the N3 message had a NULL part]'));
  end if;
end $$;

-- N4: a page link is a literal that starts with '/' and a letter, and is a path with an optional query or fragment; a
-- storage path (with % or an id glued on) or a lone '/' is not one.
create temp table nl_defs on commit drop as
  select p.oid, p.proname::text proname, p.oid::regprocedure::text fn, pg_get_functiondef(p.oid) d
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f';

do $$
declare v_n int; v_bad text; v_fns int;
begin
  -- the functions that write notifications, and every function that calls one of them (at any depth), since a helper
  -- such as _notify_tenant_managers or _so_notify is handed its link by its caller
  with recursive w as (
    select x.oid, x.proname from nl_defs x where x.d ~* 'insert\s+into\s+(public\.)?notifications\M'
    union
    select c.oid, c.proname from w join nl_defs c on c.d ~ ('\m' || w.proname || '\s*\(')
  ), f as (
    select x.fn, x.d from nl_defs x where x.oid in (select oid from w)
  ), l as (
    select f.fn, m[1] lit, m[2] path
      from f, regexp_matches(f.d, '''((/[a-z][a-z0-9/_-]*)(?:[?#][^''[:space:]]*)?)''', 'gi') m
  )
  select (select count(distinct fn) from f), count(*),
         string_agg(distinct l.lit || ' (' || l.fn || ')', '; ')
           filter (where not exists (select 1 from nl_pages g where g.path = l.path)
                     and not exists (select 1 from nl_not_links x where x.lit = l.lit))
    into v_fns, v_n, v_bad
    from l;
  insert into nl_res values ('N4');
  if v_bad is not null or coalesce(v_fns, 0) < 100 or coalesce(v_n, 0) < 150 then
    insert into nl_fail values (coalesce(format('[N4 %s functions, %s links read; links to no listed page: %s]',
                                                v_fns, v_n, coalesce(v_bad, '-')),
                                         '[notification_links_regression.sql: the N4 message had a NULL part]'));
  end if;
end $$;

do $$
declare v_bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into v_bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
     and pg_get_functiondef(p.oid) ~ '''/(timesheet-approvals|billing-ops|clients)[''?#]';
  insert into nl_res values ('N5');
  if v_bad is not null then
    insert into nl_fail values (coalesce(format('[N5 an unrouted link is still in: %s]', v_bad),
                                         '[notification_links_regression.sql: the N5 message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from nl_res;
  for r in select msg from nl_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 6 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)),
                               '[notification_links_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'notification links regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'notification links regression PASS (% probes: N1-N5)', v_n;
end $$;

rollback;
