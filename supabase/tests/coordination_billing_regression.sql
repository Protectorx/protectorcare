-- Support coordination billing on the server (20261225150100_coordination_billing_server, board task SEC11).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- now() is fixed for the whole transaction, so time passing is simulated by moving a session's stored times back
-- (as the owner) before the next call.
--
-- Pins:
--   B1  a session's time is counted by the server: each ping counts the time since the last one, at most 60
--       seconds (phone calls too); the end adds the last stretch, at most 30 seconds, and never more than the
--       session was open; ending twice changes nothing; a ping after the end is refused; under 36 seconds (0.01
--       hours) makes no entry; a person has one open session: starting another closes it (and bills it), a unique
--       index allows one open server-timed session per person, and a session the old browser code opened is
--       closed without a draft
--   B2  the draft entry is priced on the server: 07_002_0106_8_3 at the national price limit on the organisation's
--       date of the session, hours rounded to 0.01, total = hours x price
--   B3  who may record: staff of the participant's organisation only; not an employee, an auditor account, a
--       signed-out caller, staff of another organisation; only the session's own person may ping or end it
--   B4  a browser login cannot insert, update or delete coordinator_sessions or coordinator_billing_entries
--   B5  coordination_billing_drafts lists each draft with the server's quote (or why it cannot be billed), and
--       approve_coordination_billing works the hours out again from what was recorded (a tampered entry is billed
--       at the server's numbers; a case-note entry at the minutes add_sc_case_note wrote, whatever its note now
--       says), refuses a total other than the one shown, and writes the invoice, its line, the Coordination budget
--       debit, the NDIS claim draft and the audit row; the claim only for an NDIA-managed participant of an
--       organisation that claims directly; the invoice names the participant; the claim, line and audit carry the
--       organisation's date of the support, not the day of approval
--   B6  approval refusals: not a draft, another organisation's entry, an employee, an auditor account, a
--       signed-out caller, an entry not tied to recorded activity (its session deleted, a note pointing at it
--       without its key, or keyed to a note that does not point at it, or written by someone else, or over 600
--       minutes; no key; an open session; a session another entry was made for), a session the old browser code
--       timed, another support item, an entry that already has a coordination invoice; a budget debit or an NDIS
--       claim that fails fails the whole approval; void_coordination_draft sets a draft aside, with a reason, audited
--   B7  hygiene: security definer with a pinned search_path; anon cannot call them; the helpers are not callable by
--       a browser login; the table grants; the two audit actions are server-only
--   B8  (Q50, 20261225220000) only an NDIS participant's time is billed as NDIS Support Coordination, judged on the
--       day of the support: an aged care (Support at Home) client's session makes no draft (and says not_ndis), a
--       draft for one is not billable (not_ndis) and approval refuses it; an aged care client with an active,
--       reviewed NDIS plan covering the day is billed and approved, even when the plan has ended since; a plan that
--       starts after the day does not count

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_item constant text := '07_002_0106_8_3';
  v_a uuid; v_b uuid; v_ca uuid; v_cpm uuid; v_cb uuid; v_bucket uuid;
  v_mgr uuid; v_admin uuid; v_emp uuid; v_aud uuid; v_mgr_b uuid;
  v_s uuid; v_call uuid; v_x uuid; v_y uuid; v_xb uuid; v_note uuid;
  v_e uuid; v_e2 uuid; v_e_note uuid; v_e_pm uuid; v_e_orphan uuid; v_e_item uuid; v_e_legacy uuid; v_e_gone uuid;
  v_e_nokey uuid; v_e_open uuid; v_e_other uuid; v_e_wrongnote uuid; v_e_author uuid; v_e_long uuid; v_e_inv uuid; v_e_old uuid;
  v_open uuid; v_legacy_open uuid; v_note2 uuid; v_d3 date; v_q record;
  v_e_twonotes uuid; v_e_otherclient uuid; v_sx uuid;
  v_cag uuid; v_cagp uuid; v_sag uuid; v_e_ag uuid; v_e_agp uuid; v_cagx uuid; v_cagf uuid; v_e_agx uuid; v_dx date; v_cagr uuid;
  v_date date; v_cap numeric; v_res jsonb; v_err text; n int; r record;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('CB Coord A', 'cba-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('CB Coord B', 'cbb-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_b;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_a, 'ndis', 'registered', now());
  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_a, 'CB Participant', 'ndis', 'active', 'ndia_managed') returning id into v_ca;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_a, 'CB Plan-managed Participant', 'ndis', 'active', 'plan_managed') returning id into v_cpm;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_b, 'CB Other Participant', 'ndis', 'active', 'ndia_managed') returning id into v_cb;
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_a, v_ca, 'ndis', 'Coordination', public.ndis_item_bucket_code(v_item), 10000, true) returning id into v_bucket;

  v_mgr := gen_random_uuid(); v_admin := gen_random_uuid(); v_emp := gen_random_uuid(); v_aud := gen_random_uuid(); v_mgr_b := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'cb-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_admin, v_emp, v_aud, v_mgr_b]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_a, 'CB Manager'), (v_admin, v_a, 'CB Admin'), (v_emp, v_a, 'CB Employee'), (v_aud, v_a, 'CB Auditor'), (v_mgr_b, v_b, 'CB Other Manager')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_admin, 'company_admin'), (v_emp, 'employee'), (v_aud, 'auditor'), (v_mgr_b, 'manager')
  on conflict do nothing;

  -- ---- B1 / B2 a profile session, timed by the server ---------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.coordinator_session_start(v_ca, 'care_plans');
  perform set_config('role', 'postgres', true); reset role;
  if (select count(*) from public.coordinator_sessions where id = v_s and started_at = now() and last_seen_at = now()
         and coalesce(active_duration_seconds, 0) = 0 and user_id = v_mgr and tenant_id = v_a) is distinct from 1::bigint then
    fails := fails || coalesce('[B1a a session does not start at the server''s time for its person and organisation] ', '[B1a failure (message had a NULL part)]');
  end if;
  -- 10 minutes ago, 300 seconds already counted, last seen 45 seconds ago.
  update public.coordinator_sessions set started_at = now() - interval '10 minutes', active_duration_seconds = 300,
         last_seen_at = now() - interval '45 seconds' where id = v_s;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_ping(v_s);
  perform set_config('role', 'postgres', true); reset role;
  if (v_res ->> 'credited')::int is distinct from 45 or (select active_duration_seconds from public.coordinator_sessions where id = v_s) is distinct from 345 then
    fails := fails || coalesce('[B1b a ping does not count the 45 seconds since the last one: ' || v_res::text || '] ', '[B1b failure (message had a NULL part)]');
  end if;
  -- An idle gap of 20 minutes counts at most 60 seconds.
  update public.coordinator_sessions set last_seen_at = now() - interval '20 minutes' where id = v_s;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_ping(v_s);
  perform set_config('role', 'postgres', true); reset role;
  if (v_res ->> 'credited')::int is distinct from 60 or (select active_duration_seconds from public.coordinator_sessions where id = v_s) is distinct from 405 then
    fails := fails || coalesce('[B1c an idle gap counts more than 60 seconds: ' || v_res::text || '] ', '[B1c failure (message had a NULL part)]');
  end if;
  -- The end, 25 minutes after the last ping, adds at most 30 seconds: 435 seconds, 7.25 minutes, 0.12 hours.
  update public.coordinator_sessions set last_seen_at = now() - interval '25 minutes' where id = v_s;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_s);
  v_e := (v_res ->> 'billing_entry_id')::uuid;
  perform set_config('role', 'postgres', true); reset role;
  v_date := ((now() - interval '10 minutes') at time zone public.tenant_tz(v_a))::date;
  v_cap := public.ndis_price_cap(v_item, 'national', v_date);
  if (v_res ->> 'active_seconds')::int is distinct from 435
     or (select count(*) from public.coordinator_sessions where id = v_s and ended_at = now() and active_duration_seconds = 435
            and idle_duration_seconds = 165 and billing_processed) is distinct from 1::bigint then
    fails := fails || coalesce('[B1d the end does not close the session with 435 active and 165 idle seconds: ' || v_res::text || '] ', '[B1d failure (message had a NULL part)]');
  end if;
  if v_cap is null or (select count(*) from public.coordinator_billing_entries where id = v_e and status = 'draft' and session_id = v_s
         and client_id = v_ca and user_id = v_mgr and support_item_number = v_item and duration_minutes = 7.25 and unit_price = v_cap
         and total_amount = round(0.12 * v_cap, 2) and idempotency_key = 'billing_' || v_s) is distinct from 1::bigint then
    fails := fails || coalesce('[B2a the draft is not priced on the server (0.12 h at the price limit of ' || coalesce(v_cap::text, 'none') || ')] ', '[B2a failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_s);
  v_err := null;
  begin perform public.coordinator_session_ping(v_s); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  if v_res ->> 'already_ended' is distinct from 'true' or (v_res ->> 'billing_entry_id')::uuid is distinct from v_e
     or (select count(*) from public.coordinator_billing_entries where session_id = v_s) is distinct from 1::bigint
     or (select active_duration_seconds from public.coordinator_sessions where id = v_s) is distinct from 435 then
    fails := fails || coalesce('[B1e ending twice changed something: ' || v_res::text || '] ', '[B1e failure (message had a NULL part)]');
  end if;
  if v_err is distinct from 'session_ended' then
    fails := fails || coalesce('[B1f a ping after the end: ' || coalesce(v_err, 'allowed') || '] ', '[B1f failure (message had a NULL part)]');
  end if;

  -- Never more than the session was open: 20 seconds open, 500 already counted.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_x := public.coordinator_session_start(v_ca, 'notes');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '20 seconds', active_duration_seconds = 500, last_seen_at = now() where id = v_x;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_x);
  perform set_config('role', 'postgres', true); reset role;
  if (v_res ->> 'active_seconds')::int is distinct from 20 or v_res ->> 'billing_entry_id' is not null then
    fails := fails || coalesce('[B1g a session was credited more than it was open, or 20 seconds made an entry: ' || v_res::text || '] ', '[B1g failure (message had a NULL part)]');
  end if;

  -- 35 seconds makes no entry; 36 seconds (0.01 hours) does.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_x := public.coordinator_session_start(v_ca, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 5, last_seen_at = now() - interval '30 seconds' where id = v_x;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_x);
  v_y := public.coordinator_session_start(v_ca, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 6, last_seen_at = now() - interval '30 seconds' where id = v_y;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_e2 := (public.coordinator_session_end(v_y) ->> 'billing_entry_id')::uuid;
  perform set_config('role', 'postgres', true); reset role;
  if v_res ->> 'billing_entry_id' is not null or exists (select 1 from public.coordinator_billing_entries where session_id = v_x)
     or (select count(*) from public.coordinator_billing_entries where id = v_e2 and duration_minutes = 0.6 and total_amount = round(0.01 * v_cap, 2)) is distinct from 1::bigint then
    fails := fails || coalesce('[B1h the 36-second (0.01 hour) threshold] ', '[B1h failure (message had a NULL part)]');
  end if;

  -- A phone call is pinged like any session: a call with no ping for two hours counts at most 30 seconds.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_call := public.coordinator_session_start(v_ca, 'phone_call');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '2 hours', last_seen_at = now() - interval '2 hours' where id = v_call;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_call);
  perform set_config('role', 'postgres', true); reset role;
  if (v_res ->> 'active_seconds')::int is distinct from 30 or v_res ->> 'billing_entry_id' is not null then
    fails := fails || coalesce('[B1i a call without pings was counted from start to end: ' || v_res::text || '] ', '[B1i failure (message had a NULL part)]');
  end if;
  -- A pinged call: two pings (60 + 45 seconds), then the next start closes it (30): 135 seconds, 0.04 hours.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_call := public.coordinator_session_start(v_ca, 'phone_call');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '10 minutes', last_seen_at = now() - interval '90 seconds' where id = v_call;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.coordinator_session_ping(v_call);
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set last_seen_at = now() - interval '45 seconds' where id = v_call;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.coordinator_session_ping(v_call);
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set last_seen_at = now() - interval '40 seconds' where id = v_call;
  -- One open session per person: starting the next one closes the call (and bills it).
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_x := public.coordinator_session_start(v_ca, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  if (select count(*) from public.coordinator_sessions s join public.coordinator_billing_entries e on e.session_id = s.id
       where s.id = v_call and s.ended_at = now() and s.active_duration_seconds = 135 and e.duration_minutes = 2.25
         and e.total_amount = round(0.04 * v_cap, 2)) is distinct from 1::bigint
     or (select count(*) from public.coordinator_sessions where user_id = v_mgr and ended_at is null) is distinct from 1::bigint then
    fails := fails || coalesce('[B1j a pinged call, closed by the next start, is not 135 seconds (0.04 h), or the person has more than one open session] ', '[B1j failure (message had a NULL part)]');
  end if;
  -- The unique index: a second open server-timed session for the same person cannot exist.
  v_err := null;
  begin
    insert into public.coordinator_sessions (tenant_id, user_id, client_id, activity_type, started_at, last_seen_at, idempotency_key)
    values (v_a, v_mgr, v_ca, 'clients', now(), now(), 'coordsrv_' || gen_random_uuid());
  exception when unique_violation then v_err := 'unique';
  end;
  if v_err is distinct from 'unique' then
    fails := fails || coalesce('[B1k two open server-timed sessions for one person] ', '[B1k failure (message had a NULL part)]');
  end if;
  -- A session the old browser code left open (an hour counted by the browser) is closed by the next start, with no draft.
  insert into public.coordinator_sessions (tenant_id, user_id, client_id, activity_type, started_at, active_duration_seconds, idempotency_key)
  values (v_a, v_mgr, v_ca, 'profile_view', now() - interval '2 hours', 3600, 'coord_' || v_mgr || '_' || v_ca || '_old') returning id into v_legacy_open;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_x := public.coordinator_session_start(v_ca, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  if (select ended_at from public.coordinator_sessions where id = v_legacy_open) is distinct from now()
     or exists (select 1 from public.coordinator_billing_entries where session_id = v_legacy_open) then
    fails := fails || coalesce('[B1l a session the old browser code opened was not closed without a draft] ', '[B1l failure (message had a NULL part)]');
  end if;

  -- ---- B3 who may record ---------------------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  for r in
    select * from (values ('an employee', v_emp, 'start', 'not_authorised'), ('an auditor account', v_aud, 'start', 'read_only'),
                          ('a signed-out caller', null::uuid, 'start', 'unauthenticated'),
                          ('a manager, for another organisation''s participant', v_mgr, 'start_other', 'client_not_found'),
                          ('a manager, with an activity that is not one', v_mgr, 'start_bad', 'invalid_activity'),
                          ('another organisation''s manager, on this session', v_mgr_b, 'end', 'session_not_found'),
                          ('a colleague, pinging this session', v_admin, 'ping', 'session_not_found'),
                          ('a colleague, ending this session', v_admin, 'end', 'session_not_found')) as t(what, caller, op, want)
  loop
    perform set_config('request.jwt.claims', case when r.caller is null then '' else json_build_object('sub', r.caller, 'role', 'authenticated')::text end, true);
    v_err := null;
    begin
      case r.op
        when 'start' then perform public.coordinator_session_start(v_ca, 'clients');
        when 'start_other' then perform public.coordinator_session_start(v_cb, 'clients');
        when 'start_bad' then perform public.coordinator_session_start(v_ca, 'Drop Table');
        when 'ping' then perform public.coordinator_session_ping(v_x);
        else perform public.coordinator_session_end(v_x);
      end case;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is distinct from r.want then
      fails := fails || coalesce('[B3 ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[B3 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- B4 no direct writes -----------------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  for r in
    select * from (values
      ('insert a billing entry', format('insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, duration_minutes, unit_price, total_amount) values (%L, %L, %L, 600, 999, 9990)', v_a, v_ca, v_mgr)),
      ('raise an entry''s total', format('update public.coordinator_billing_entries set total_amount = 9990 where id = %L', v_e)),
      ('delete an entry', format('delete from public.coordinator_billing_entries where id = %L', v_e)),
      ('insert a session', format('insert into public.coordinator_sessions (tenant_id, user_id, client_id, active_duration_seconds) values (%L, %L, %L, 36000)', v_a, v_mgr, v_ca)),
      ('raise a session''s seconds', format('update public.coordinator_sessions set active_duration_seconds = 36000 where id = %L', v_s)),
      ('delete a session', format('delete from public.coordinator_sessions where id = %L', v_s))) as t(what, stmt)
  loop
    v_err := null;
    begin execute r.stmt; exception when others then v_err := sqlerrm; end;
    if v_err is null or v_err not like 'permission denied%' then
      fails := fails || coalesce('[B4 a browser login could ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[B4 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ---- B5 approval -------------------------------------------------------------------------------------------------
  -- The drafts list carries the server's quote.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select * into v_q from public.coordination_billing_drafts() d where d.id = v_e2;
  v_err := null;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin perform count(*) from public.coordination_billing_drafts(); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_q.id is null or not v_q.billable or v_q.hours is distinct from 0.01 or v_q.total is distinct from round(0.01 * v_cap, 2)
     or v_q.service_date is distinct from ((now() - interval '5 minutes') at time zone public.tenant_tz(v_a))::date
     or v_q.client_name is distinct from 'CB Participant' then
    fails := fails || coalesce('[B5l the drafts list does not carry the server''s quote: ' || coalesce(v_q::text, '(no row)') || '] ', '[B5l failure (message had a NULL part)]');
  end if;
  if v_err is distinct from 'not_authorised' then
    fails := fails || coalesce('[B5m an employee listed the drafts: ' || coalesce(v_err, 'allowed') || '] ', '[B5m failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  select count(*) into n from public.coordination_billing_drafts() d where d.id = v_e2;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if n is distinct from 0 then
    fails := fails || coalesce('[B5p another organisation''s manager sees this organisation''s drafts] ', '[B5p failure (message had a NULL part)]');
  end if;
  -- A tampered draft (as if an old browser had written it): refused against the total shown, billed at the server's numbers.
  update public.coordinator_billing_entries set duration_minutes = 600, unit_price = 999, total_amount = 9990 where id = v_e;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_err := null;
  begin perform public.approve_coordination_billing(v_e, 9990); exception when others then v_err := sqlerrm; end;
  v_res := public.approve_coordination_billing(v_e, round(0.12 * v_cap, 2));
  perform set_config('role', 'postgres', true); reset role;
  if v_err is distinct from 'total_changed' then
    fails := fails || coalesce('[B5a a total other than the one shown: ' || coalesce(v_err, 'billed') || '] ', '[B5a failure (message had a NULL part)]');
  end if;
  if (v_res ->> 'total')::numeric is distinct from round(0.12 * v_cap, 2) or (v_res ->> 'hours')::numeric is distinct from 0.12
     or (v_res ->> 'unit_price')::numeric is distinct from v_cap or (v_res ->> 'budget_debited') is distinct from 'true'
     or v_res ->> 'claim_route' is distinct from 'ndia_claim' then
    fails := fails || coalesce('[B5b not billed at the server''s numbers: ' || v_res::text || '] ', '[B5b failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.invoices i where i.id = (v_res ->> 'invoice_id')::uuid and i.tenant_id = v_a
         and i.total = round(0.12 * v_cap, 2) and i.subtotal = round(0.12 * v_cap, 2) and i.source_type = 'coordination'
         and i.source_id = v_e and i.created_by = v_admin and i.billing_client_id = v_ca) is distinct from 1::bigint then
    fails := fails || coalesce('[B5c the invoice] ', '[B5c failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.invoice_line_items l where l.invoice_id = (v_res ->> 'invoice_id')::uuid
         and l.quantity = 0.12 and l.unit_price = v_cap and l.service_date = v_date and l.support_item_number = v_item) is distinct from 1::bigint then
    fails := fails || coalesce('[B5d the invoice line] ', '[B5d failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.budget_ledger b where b.funding_bucket_id = v_bucket and b.entry_type = 'debit'
         and b.amount = round(0.12 * v_cap, 2) and b.invoice_id = (v_res ->> 'invoice_id')::uuid
         and b.idempotency_key = 'debit:invoice:' || (v_res ->> 'invoice_id')) is distinct from 1::bigint then
    fails := fails || coalesce('[B5e the Coordination budget debit] ', '[B5e failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.ndis_claims c where c.id = (v_res ->> 'claim_id')::uuid and c.tenant_id = v_a and c.client_id = v_ca
         and c.support_item_number = v_item and c.quantity = 0.12 and c.unit_price = v_cap and c.total = round(0.12 * v_cap, 2)
         and c.claim_date = v_date and c.supports_delivered_from = v_date and c.status = 'draft'
         and c.invoice_id = (v_res ->> 'invoice_id')::uuid) is distinct from 1::bigint then
    fails := fails || coalesce('[B5f the NDIS claim draft] ', '[B5f failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.coordinator_billing_entries where id = v_e and status = 'billed' and invoice_id = (v_res ->> 'invoice_id')::uuid
         and duration_minutes = 7.25 and unit_price = v_cap and total_amount = round(0.12 * v_cap, 2)) is distinct from 1::bigint then
    fails := fails || coalesce('[B5g the entry is not marked billed with the server''s numbers] ', '[B5g failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.audit_logs a where a.action = 'coordination_billed' and a.entity_id = v_e and a.user_id = v_admin and a.tenant_id = v_a
         and (a.old_data ->> 'total_amount')::numeric = 9990 and (a.new_data ->> 'total')::numeric = round(0.12 * v_cap, 2)) is distinct from 1::bigint
     or (select count(*) from public.audit_logs a where a.action = 'coordinator_session_billed' and a.entity_id = v_s and a.user_id = v_mgr) is distinct from 1::bigint then
    fails := fails || coalesce('[B5h the audit rows] ', '[B5h failure (message had a NULL part)]');
  end if;

  -- A case-note entry as add_sc_case_note writes it (30 minutes, keyed to its note); the note later says 600.
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, sc_billable, sc_minutes)
  values (v_a, v_ca, v_mgr::text, 'case_note', 'Called the provider about the plan', true, 30) returning id into v_note;
  insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_ca, v_mgr, 'ndis', v_item, 30, v_cap, round(0.5 * v_cap, 2), 'draft', 'sc_note_' || v_note) returning id into v_e_note;
  update public.client_notes set sc_billing_entry_id = v_e_note, sc_minutes = 600 where id = v_note;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.approve_coordination_billing(v_e_note);
  perform set_config('role', 'postgres', true); reset role;
  if (v_res ->> 'hours')::numeric is distinct from 0.5
     or (v_res ->> 'total')::numeric is distinct from round(0.5 * public.ndis_price_cap(v_item, 'national', (v_res ->> 'service_date')::date), 2) then
    fails := fails || coalesce('[B5i a case-note entry is not billed at the minutes add_sc_case_note wrote: ' || v_res::text || '] ', '[B5i failure (message had a NULL part)]');
  end if;

  -- add_sc_case_note's own total (20 minutes at minutes/60 x price) differs from the quote (0.33 h x price): the
  -- approver is shown the quote, and that is what is billed.
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, sc_billable, sc_minutes)
  values (v_a, v_ca, v_mgr::text, 'case_note', 'Spoke with the support worker', true, 20) returning id into v_note2;
  insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_ca, v_mgr, 'ndis', v_item, 20, v_cap, round(20 / 60.0 * v_cap, 2), 'draft', 'sc_note_' || v_note2) returning id into v_e_old;
  update public.client_notes set sc_billing_entry_id = v_e_old where id = v_note2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select * into v_q from public.coordination_billing_drafts() d where d.id = v_e_old;
  v_res := public.approve_coordination_billing(v_e_old, v_q.total);
  perform set_config('role', 'postgres', true); reset role;
  if (v_res ->> 'total')::numeric is distinct from round(0.33 * v_cap, 2) or v_q.total is distinct from round(0.33 * v_cap, 2) then
    fails := fails || coalesce('[B5n a case-note draft is not billed at the quote it was shown: ' || coalesce(v_res::text, '(none)') || '] ', '[B5n failure (message had a NULL part)]');
  end if;

  -- Three days ago: the claim, the line and the audit carry that date, not today's.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_y := public.coordinator_session_start(v_ca, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '3 days', active_duration_seconds = 270, last_seen_at = now() where id = v_y;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_y);
  v_res := public.approve_coordination_billing((v_res ->> 'billing_entry_id')::uuid);
  perform set_config('role', 'postgres', true); reset role;
  v_d3 := ((now() - interval '3 days') at time zone public.tenant_tz(v_a))::date;
  if (v_res ->> 'service_date')::date is distinct from v_d3
     or (select count(*) from public.ndis_claims c where c.id = (v_res ->> 'claim_id')::uuid and c.claim_date = v_d3 and c.supports_delivered_from = v_d3 and c.supports_delivered_to = v_d3) is distinct from 1::bigint
     or (select count(*) from public.invoice_line_items l where l.invoice_id = (v_res ->> 'invoice_id')::uuid and l.service_date = v_d3) is distinct from 1::bigint
     or (select count(*) from public.audit_logs a where a.action = 'coordinator_session_billed' and a.entity_id = v_y and (a.new_data ->> 'service_date')::date = v_d3) is distinct from 1::bigint then
    fails := fails || coalesce('[B5o a support three days ago is not dated that day: ' || coalesce(v_res::text, '(none)') || '] ', '[B5o failure (message had a NULL part)]');
  end if;

  -- A plan-managed participant: invoiced, no NDIS claim.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_y := public.coordinator_session_start(v_cpm, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 270, last_seen_at = now() where id = v_y;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_e_pm := (public.coordinator_session_end(v_y) ->> 'billing_entry_id')::uuid;
  v_res := public.approve_coordination_billing(v_e_pm);
  perform set_config('role', 'postgres', true); reset role;
  if v_res ->> 'claim_id' is not null or v_res ->> 'claim_route' is distinct from 'not_ndia_managed' or (v_res ->> 'hours')::numeric is distinct from 0.08
     or exists (select 1 from public.ndis_claims where invoice_id = (v_res ->> 'invoice_id')::uuid) then
    fails := fails || coalesce('[B5j a plan-managed participant: ' || v_res::text || '] ', '[B5j failure (message had a NULL part)]');
  end if;

  -- Organisation B is not a verified NDIS provider: invoiced, no claim draft.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  v_xb := public.coordinator_session_start(v_cb, 'phone_call');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '6 minutes', active_duration_seconds = 330, last_seen_at = now() where id = v_xb;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_xb);
  v_res := public.approve_coordination_billing((v_res ->> 'billing_entry_id')::uuid);
  perform set_config('role', 'postgres', true); reset role;
  if v_res ->> 'claim_id' is not null or v_res ->> 'claim_route' is distinct from 'umbrella_provider' or (v_res ->> 'hours')::numeric is distinct from 0.09
     or not exists (select 1 from public.invoices where id = (v_res ->> 'invoice_id')::uuid and tenant_id = v_b)
     or exists (select 1 from public.ndis_claims where invoice_id = (v_res ->> 'invoice_id')::uuid) then
    fails := fails || coalesce('[B5k an organisation under an umbrella provider: ' || v_res::text || '] ', '[B5k failure (message had a NULL part)]');
  end if;

  -- ---- B6 approval refusals ---------------------------------------------------------------------------------------
  -- An entry with no recorded activity (and a note pointing at it without its key); one on another item; one whose
  -- session the old browser code timed; one whose session was deleted (its key still says billing_).
  insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_ca, v_mgr, 'ndis', v_item, 60, v_cap, v_cap, 'draft', 'billing_' || gen_random_uuid()) returning id into v_e_orphan;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, sc_billable, sc_minutes, sc_billing_entry_id)
  values (v_a, v_ca, v_mgr::text, 'case_note', 'Points at the orphan entry', true, 600, v_e_orphan);
  insert into public.coordinator_billing_entries (tenant_id, session_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_y, v_cpm, v_mgr, 'ndis', '07_004_0132_8_3', 0.5, 190, 1.58, 'draft', 'billing_x_' || v_y) returning id into v_e_item;
  insert into public.coordinator_sessions (tenant_id, user_id, client_id, activity_type, started_at, ended_at, active_duration_seconds, billing_processed, idempotency_key)
  values (v_a, v_mgr, v_ca, 'phone_call', now() - interval '3 hours', now(), 36000, true, 'coordcall_' || v_mgr || '_' || v_ca || '_1') returning id into v_x;
  insert into public.coordinator_billing_entries (tenant_id, session_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_x, v_ca, v_mgr, 'ndis', v_item, 600, v_cap, 10 * v_cap, 'draft', 'billing_' || v_x) returning id into v_e_legacy;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_y := public.coordinator_session_start(v_ca, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 270, last_seen_at = now() where id = v_y;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_e_gone := (public.coordinator_session_end(v_y) ->> 'billing_entry_id')::uuid;
  perform set_config('role', 'postgres', true); reset role;
  delete from public.coordinator_sessions where id = v_y;
  -- Keyed to one note while another note points at it; a session for another participant (keyed to it, no entry of its own).
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, sc_billable, sc_minutes)
  values (v_a, v_ca, v_mgr::text, 'case_note', 'Keyed note, pointing nowhere', true, 30) returning id into v_note2;
  insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_ca, v_mgr, 'ndis', v_item, 30, v_cap, round(0.5 * v_cap, 2), 'draft', 'sc_note_' || v_note2) returning id into v_e_twonotes;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, sc_billable, sc_minutes, sc_billing_entry_id)
  values (v_a, v_ca, v_mgr::text, 'case_note', 'Another note pointing at it', true, 30, v_e_twonotes);
  insert into public.coordinator_sessions (tenant_id, user_id, client_id, activity_type, started_at, ended_at, last_seen_at, active_duration_seconds, billing_processed, idempotency_key)
  values (v_a, v_mgr, v_ca, 'clients', now() - interval '20 minutes', now() - interval '10 minutes', now() - interval '10 minutes', 600, true, 'coordsrv_' || gen_random_uuid()) returning id into v_sx;
  insert into public.coordinator_billing_entries (tenant_id, session_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_sx, v_cpm, v_mgr, 'ndis', v_item, 10, v_cap, round(0.17 * v_cap, 2), 'draft', 'billing_' || v_sx) returning id into v_e_otherclient;
  -- No key; an open session; a session another entry was made for; a key naming a note that does not point at it;
  -- a note written by someone else; more than 600 minutes; an entry that already has a coordination invoice.
  insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status)
  values (v_a, v_ca, v_mgr, 'ndis', v_item, 60, v_cap, v_cap, 'draft') returning id into v_e_nokey;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_y := public.coordinator_session_start(v_ca, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 270, last_seen_at = now() where id = v_y;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_e_inv := (public.coordinator_session_end(v_y) ->> 'billing_entry_id')::uuid;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, source_type, source_id)
  values (v_a, 'CB-OLD-TAB-' || substr(md5(random()::text), 1, 6), 7.51, 0, 7.51, 'coordination', v_e_inv);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_open := public.coordinator_session_start(v_ca, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set active_duration_seconds = 600 where id = v_open;
  insert into public.coordinator_billing_entries (tenant_id, session_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_open, v_ca, v_mgr, 'ndis', v_item, 10, v_cap, round(0.17 * v_cap, 2), 'draft', 'billing_' || v_open) returning id into v_e_open;
  insert into public.coordinator_billing_entries (tenant_id, session_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_s, v_ca, v_mgr, 'ndis', v_item, 7.25, v_cap, round(0.12 * v_cap, 2), 'draft', 'billing_' || gen_random_uuid()) returning id into v_e_other;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, sc_billable, sc_minutes)
  values (v_a, v_ca, v_mgr::text, 'case_note', 'Points at no entry', true, 30) returning id into v_note2;
  insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_ca, v_mgr, 'ndis', v_item, 30, v_cap, round(0.5 * v_cap, 2), 'draft', 'sc_note_' || v_note2) returning id into v_e_wrongnote;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, sc_billable, sc_minutes)
  values (v_a, v_ca, v_admin::text, 'case_note', 'Written by someone else', true, 30) returning id into v_note2;
  insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_ca, v_mgr, 'ndis', v_item, 30, v_cap, round(0.5 * v_cap, 2), 'draft', 'sc_note_' || v_note2) returning id into v_e_author;
  update public.client_notes set sc_billing_entry_id = v_e_author where id = v_note2;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, sc_billable, sc_minutes)
  values (v_a, v_ca, v_mgr::text, 'case_note', 'A very long note', true, 600) returning id into v_note2;
  insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_ca, v_mgr, 'ndis', v_item, 601, v_cap, round(601 / 60.0 * v_cap, 2), 'draft', 'sc_note_' || v_note2) returning id into v_e_long;
  update public.client_notes set sc_billing_entry_id = v_e_long where id = v_note2;
  perform set_config('role', 'authenticated', true);
  for r in
    select * from (values ('a billed entry', v_admin, v_e, 'not_draft'), ('another organisation''s manager', v_mgr_b, v_e2, 'not_found'),
                          ('an employee', v_emp, v_e2, 'not_authorised'), ('an auditor account', v_aud, v_e2, 'read_only'),
                          ('a signed-out caller', null::uuid, v_e2, 'unauthenticated'),
                          ('an entry with no recorded activity, and a note pointing at it', v_admin, v_e_orphan, 'activity_not_recorded'),
                          ('an entry whose session was deleted', v_admin, v_e_gone, 'activity_not_recorded'),
                          ('a session the old browser code timed', v_admin, v_e_legacy, 'recorded_before_server_timing'),
                          ('another support item', v_admin, v_e_item, 'unsupported_item'),
                          ('an entry with no key', v_admin, v_e_nokey, 'activity_not_recorded'),
                          ('an open session', v_admin, v_e_open, 'activity_not_recorded'),
                          ('a session another entry was made for', v_admin, v_e_other, 'activity_not_recorded'),
                          ('a key naming a note that does not point at it', v_admin, v_e_wrongnote, 'activity_not_recorded'),
                          ('a note written by someone else', v_admin, v_e_author, 'activity_not_recorded'),
                          ('more than 600 minutes', v_admin, v_e_long, 'activity_not_recorded'),
                          ('an entry an old browser tab already invoiced', v_admin, v_e_inv, 'already_invoiced'),
                          ('keyed to one note while another points at it', v_admin, v_e_twonotes, 'activity_not_recorded'),
                          ('a session for another participant', v_admin, v_e_otherclient, 'activity_not_recorded')) as t(what, caller, entry, want)
  loop
    perform set_config('request.jwt.claims', case when r.caller is null then '' else json_build_object('sub', r.caller, 'role', 'authenticated')::text end, true);
    v_err := null;
    begin perform public.approve_coordination_billing(r.entry); exception when others then v_err := sqlerrm; end;
    if v_err is distinct from r.want then
      fails := fails || coalesce('[B6a ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[B6a failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if exists (select 1 from public.invoices where source_type = 'coordination'
               and source_id in (v_e2, v_e_orphan, v_e_item, v_e_legacy, v_e_gone, v_e_nokey, v_e_open, v_e_other, v_e_wrongnote, v_e_author, v_e_long))
     or (select count(*) from public.invoices where source_type = 'coordination' and source_id = v_e_inv) is distinct from 1::bigint
     or (select count(*) from public.coordinator_billing_entries
          where id in (v_e2, v_e_orphan, v_e_item, v_e_legacy, v_e_gone, v_e_nokey, v_e_open, v_e_other, v_e_wrongnote, v_e_author, v_e_long, v_e_inv)
            and status = 'draft') is distinct from 12::bigint then
    fails := fails || coalesce('[B6b a refused approval wrote something] ', '[B6b failure (message had a NULL part)]');
  end if;

  -- A budget debit that fails fails the whole approval.
  create function public._cb_test_refuse_debit() returns trigger language plpgsql as 'begin raise exception ''cb_test_debit_refused''; end';
  create trigger cb_test_refuse_debit before insert on public.budget_ledger for each row execute function public._cb_test_refuse_debit();
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_err := null;
  begin perform public.approve_coordination_billing(v_e2); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  drop trigger cb_test_refuse_debit on public.budget_ledger;
  drop function public._cb_test_refuse_debit();
  if v_err is distinct from 'cb_test_debit_refused'
     or exists (select 1 from public.invoices where source_type = 'coordination' and source_id = v_e2)
     or (select status from public.coordinator_billing_entries where id = v_e2) is distinct from 'draft' then
    fails := fails || coalesce('[B6c a failed budget debit did not fail the whole approval: ' || coalesce(v_err, 'approved') || '] ', '[B6c failure (message had a NULL part)]');
  end if;

  -- An NDIS claim the claim gates refuse fails the whole approval.
  create function public._cb_test_refuse_claim() returns trigger language plpgsql as 'begin raise exception ''cb_test_claim_refused''; end';
  create trigger cb_test_refuse_claim before insert on public.ndis_claims for each row execute function public._cb_test_refuse_claim();
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_err := null;
  begin perform public.approve_coordination_billing(v_e2); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  drop trigger cb_test_refuse_claim on public.ndis_claims;
  drop function public._cb_test_refuse_claim();
  if v_err is distinct from 'cb_test_claim_refused' or exists (select 1 from public.invoices where source_type = 'coordination' and source_id = v_e2) then
    fails := fails || coalesce('[B6d a refused NDIS claim did not fail the whole approval: ' || coalesce(v_err, 'approved') || '] ', '[B6d failure (message had a NULL part)]');
  end if;

  -- Void: a draft that cannot be billed is set aside with a reason, audited.
  perform set_config('role', 'authenticated', true);
  for r in select * from (values ('a reason too short', v_admin, v_e_legacy, 'no', 'reason_required'), ('an employee', v_emp, v_e_legacy, 'Recorded by the old browser code', 'not_authorised'),
                                 ('another organisation''s manager', v_mgr_b, v_e_legacy, 'Recorded by the old browser code', 'not_found'),
                                 ('a billed entry', v_admin, v_e, 'Recorded by the old browser code', 'not_draft')) as t(what, caller, entry, why, want) loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.caller, 'role', 'authenticated')::text, true);
    v_err := null;
    begin perform public.void_coordination_draft(r.entry, r.why); exception when others then v_err := sqlerrm; end;
    if v_err is distinct from r.want then
      fails := fails || coalesce('[B6e void, ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[B6e failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_res := public.void_coordination_draft(v_e_legacy, 'Recorded by the old browser code');
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if (select status from public.coordinator_billing_entries where id = v_e_legacy) is distinct from 'void'
     or (select count(*) from public.audit_logs a where a.action = 'coordination_draft_voided' and a.entity_id = v_e_legacy and a.user_id = v_admin
            and a.new_data ->> 'reason' = 'Recorded by the old browser code') is distinct from 1::bigint then
    fails := fails || coalesce('[B6f a voided draft is not void with its reason audited] ', '[B6f failure (message had a NULL part)]');
  end if;

  -- ---- B8 only NDIS participants (Q50) ------------------------------------------------------------------------------
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CB Aged Client', 'aged_care', 'active') returning id into v_cag;
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CB Aged Client With NDIS Plan', 'aged_care', 'active') returning id into v_cagp;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status) values (v_a, v_cagp, 'ndis', 'ndis', 'active', 'active');
  -- An aged care client's session: recorded, no draft.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_sag := public.coordinator_session_start(v_cag, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 270, last_seen_at = now() where id = v_sag;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_sag);
  perform set_config('role', 'postgres', true); reset role;
  if v_res ->> 'billing_entry_id' is not null or (v_res ->> 'active_seconds')::int is distinct from 270 or v_res ->> 'not_ndis' is distinct from 'true'
     or (select count(*) from public.coordinator_sessions where id = v_sag and ended_at = now() and active_duration_seconds = 270) is distinct from 1::bigint
     or exists (select 1 from public.coordinator_billing_entries where client_id = v_cag) then
    fails := fails || coalesce('[B8a an aged care client''s session made an NDIS draft: ' || coalesce(v_res::text, '(null)') || '] ', '[B8a failure (message had a NULL part)]');
  end if;
  -- An aged care client with an active, reviewed NDIS plan: billed.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_sag := public.coordinator_session_start(v_cagp, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 270, last_seen_at = now() where id = v_sag;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_e_agp := (public.coordinator_session_end(v_sag) ->> 'billing_entry_id')::uuid;
  perform set_config('role', 'postgres', true); reset role;
  -- A draft for an aged care client made before this (as a server-timed session would have): not billable.
  insert into public.coordinator_sessions (tenant_id, user_id, client_id, activity_type, started_at, ended_at, last_seen_at, active_duration_seconds, billing_processed, idempotency_key)
  values (v_a, v_mgr, v_cag, 'clients', now() - interval '20 minutes', now() - interval '10 minutes', now() - interval '10 minutes', 600, true, 'coordsrv_' || gen_random_uuid()) returning id into v_sag;
  insert into public.coordinator_billing_entries (tenant_id, session_id, client_id, user_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status, idempotency_key)
  values (v_a, v_sag, v_cag, v_mgr, 'ndis', v_item, 10, v_cap, round(0.17 * v_cap, 2), 'draft', 'billing_' || v_sag) returning id into v_e_ag;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select * into v_q from public.coordination_billing_drafts() d where d.id = v_e_ag;
  v_err := null;
  begin perform public.approve_coordination_billing(v_e_ag); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_e_agp is null or (select count(*) from public.coordinator_billing_entries where id = v_e_agp and status = 'draft' and total_amount = round(0.08 * v_cap, 2)) is distinct from 1::bigint then
    fails := fails || coalesce('[B8b an aged care client with an active NDIS plan was not billed] ', '[B8b failure (message had a NULL part)]');
  end if;
  if v_q.id is null or coalesce(v_q.billable, true) or v_q.reason is distinct from 'not_ndis' then
    fails := fails || coalesce('[B8c the drafts list does not say an aged care client''s draft is not NDIS: ' || coalesce(v_q::text, '(no row)') || '] ', '[B8c failure (message had a NULL part)]');
  end if;
  if v_err is distinct from 'not_ndis' or exists (select 1 from public.invoices where source_type = 'coordination' and source_id = v_e_ag) then
    fails := fails || coalesce('[B8d an aged care client''s draft was approved: ' || coalesce(v_err, 'billed') || '] ', '[B8d failure (message had a NULL part)]');
  end if;

  -- The aged care client with an NDIS plan: listed billable, and approved.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select * into v_q from public.coordination_billing_drafts() d where d.id = v_e_agp;
  v_res := public.approve_coordination_billing(v_e_agp, v_q.total);
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if not coalesce(v_q.billable, false) or v_res ->> 'invoice_id' is null then
    fails := fails || coalesce('[B8e an aged care client with an active NDIS plan could not be billed: ' || coalesce(v_res::text, '(null)') || '] ', '[B8e failure (message had a NULL part)]');
  end if;
  -- Judged on the day of the support: a plan that covered a session three days ago and has ended since still bills it;
  -- a plan that starts tomorrow does not cover today.
  v_dx := ((now() - interval '3 days') at time zone public.tenant_tz(v_a))::date;
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CB Aged Client, Plan Ended', 'aged_care', 'active') returning id into v_cagx;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, plan_start_date, plan_end_date)
  values (v_a, v_cagx, 'ndis', 'ndis', 'active', 'active', v_dx - 30, v_dx + 1);
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CB Aged Client, Plan Not Started', 'aged_care', 'active') returning id into v_cagf;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, plan_start_date)
  values (v_a, v_cagf, 'ndis', 'ndis', 'active', 'active', (now() at time zone public.tenant_tz(v_a))::date + 1);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_sag := public.coordinator_session_start(v_cagx, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '3 days', active_duration_seconds = 270, last_seen_at = now() where id = v_sag;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_e_agx := (public.coordinator_session_end(v_sag) ->> 'billing_entry_id')::uuid;
  v_sag := public.coordinator_session_start(v_cagf, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 270, last_seen_at = now() where id = v_sag;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_sag);
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select * into v_q from public.coordination_billing_drafts() d where d.id = v_e_agx;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_e_agx is null or not coalesce(v_q.billable, false) or v_q.service_date is distinct from v_dx then
    fails := fails || coalesce('[B8f a plan that covered the support''s day did not bill it after it ended: ' || coalesce(v_q::text, '(no draft)') || '] ', '[B8f failure (message had a NULL part)]');
  end if;
  if v_res ->> 'billing_entry_id' is not null or v_res ->> 'not_ndis' is distinct from 'true' then
    fails := fails || coalesce('[B8g a plan that starts after the support''s day covered it: ' || coalesce(v_res::text, '(null)') || '] ', '[B8g failure (message had a NULL part)]');
  end if;
  -- An NDIS plan not yet reviewed does not count.
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CB Aged Client, Plan Unreviewed', 'aged_care', 'active') returning id into v_cagr;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status) values (v_a, v_cagr, 'ndis', 'ndis', 'active', 'pending_review');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_sag := public.coordinator_session_start(v_cagr, 'clients');
  perform set_config('role', 'postgres', true); reset role;
  update public.coordinator_sessions set started_at = now() - interval '5 minutes', active_duration_seconds = 270, last_seen_at = now() where id = v_sag;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_res := public.coordinator_session_end(v_sag);
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_res ->> 'billing_entry_id' is not null or v_res ->> 'not_ndis' is distinct from 'true' then
    fails := fails || coalesce('[B8h an unreviewed NDIS plan counted: ' || coalesce(v_res::text, '(null)') || '] ', '[B8h failure (message had a NULL part)]');
  end if;

  -- ---- B7 hygiene --------------------------------------------------------------------------------------------------
  for r in select * from (values ('public.coordinator_session_start(uuid,text)', true), ('public.coordinator_session_ping(uuid)', true),
                                 ('public.coordinator_session_end(uuid)', true), ('public.approve_coordination_billing(uuid,numeric)', true),
                                 ('public.coordination_billing_drafts()', true), ('public.void_coordination_draft(uuid,text)', true),
                                 ('public._coordination_staff_tenant()', false), ('public._coordinator_session_close(uuid,uuid)', false),
                                 ('public._coordination_entry_quote(uuid)', false), ('public._client_has_ndis_on(uuid,date)', false)) as t(fn, browser) loop
    if not exists (select 1 from pg_proc p where p.oid = r.fn::regprocedure and p.prosecdef
                    and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))
       or has_function_privilege('anon', r.fn, 'execute')
       or has_function_privilege('authenticated', r.fn, 'execute') is distinct from r.browser then
      fails := fails || coalesce('[B7a function hygiene: ' || r.fn || '] ', '[B7a failure (message had a NULL part)]');
    end if;
  end loop;
  select count(*) into n from (values ('public.coordinator_sessions'), ('public.coordinator_billing_entries')) t(tbl)
   cross join (values ('insert'), ('update'), ('delete')) p(priv)
   where has_table_privilege('authenticated', t.tbl, p.priv) or has_table_privilege('anon', t.tbl, p.priv)
      or (p.priv <> 'delete' and (has_any_column_privilege('authenticated', t.tbl, p.priv) or has_any_column_privilege('anon', t.tbl, p.priv)));
  if n is distinct from 0 or not has_table_privilege('authenticated', 'public.coordinator_billing_entries', 'select')
     or not has_table_privilege('authenticated', 'public.coordinator_sessions', 'select') then
    fails := fails || coalesce(format('[B7b table grants (%s write grants left)] ', n), '[B7b failure (message had a NULL part)]');
  end if;
  if not (array['coordination_billed', 'coordinator_session_billed', 'coordination_draft_voided'] <@ public.audit_server_only_actions()) then
    fails := fails || coalesce('[B7c the coordination audit actions are not server-only] ', '[B7c failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'coordination_billing_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'coordination_billing_regression PASS';
end $$;

rollback;
