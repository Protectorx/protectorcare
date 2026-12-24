-- 20261224093200_shift_completion_rpc: a shift is completed only through complete_shift, which needs evidence of the
-- visit and bills from it. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   G  the guard: a worker's login (and any non-staff login) cannot write a shift as completed, move it back out of
--      completed, set compliance_status to completed, or write completed_at or completion_evidence, on insert or
--      update; other edits a worker may make still pass (compliance_status 'error', notes); staff still complete
--      directly, and the server records what that rested on (attendance, else a signed form, else none), never the
--      value a staff login gives (Q33: not on completing, not on inserting a completed shift, not later; a form counts
--      only when it is the shift's worker's and signed; it is read for the shift as written, and again when a later write
--      moves the shift to another worker or time), and clears it on un-completing; a server function writing as its owner
--      passes
--   C  complete_shift: the shift's worker or staff of its organisation only; refuses a shift with no evidence, an
--      open attendance, another worker's shift, another organisation's, a cancelled or unassigned one, a future one,
--      a completion form that is not this shift's or not this worker's; accepts a closed attendance on the shift, the
--      worker's unlinked attendance inside the shift's window (and links it), or the worker's completed form; an
--      already completed shift is returned as it is; closed to anon
--   E  what counts as attendance: only closed records of the shift's own worker at its client, checked in inside its
--      window, with a real span (not a record at another client, a week-old record re-linked, a zero-length one); an
--      unlinked record is linked only to the shift whose start it is nearest (back-to-back visits keep their own), and
--      through the roster guard, so hours over the roster are held at the roster; a form counts only when signed
--   L  a worker's login cannot add, move, change or delete attendance on a completed shift, but can close a record left
--      open (clocking out after the office completed it); staff can change it
--   B  complete_shift bills: an attended shift is invoiced at the hours worked, not the roster (a real invoice line); a
--      form alone bills the rostered time and alerts the office; a worker is not passed as billing's actor (so a line
--      staff removed is not billed again by the worker's completion). Billing's own hours rule is unchanged.
--   A  each completion through complete_shift is audited as server-only

\set ON_ERROR_STOP on
begin;

create temp table sc_ids (k text primary key, v uuid) on commit drop;
create function pg_temp.sc(k text) returns uuid language sql stable as $f$ select v from sc_ids where sc_ids.k = $1 $f$;

-- runs p_sql as a signed-in user (as anon when p_uid is null): 'ok:<first column>' or 'err:<message>'
create function pg_temp.sc_as(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text;
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql into v;
    v := 'ok:' || coalesce(v, '');
  exception when others then
    v := 'err:' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.sc_eq(p_label text, p_got text, p_expected text) returns text
language sql immutable as $f$
  select case when p_got is not distinct from p_expected then ''
              else format('[%s: got %s, expected %s] ', p_label, coalesce(p_got, '<null>'), coalesce(p_expected, '<null>')) end
$f$;

create function pg_temp.sc_re(p_label text, p_got text, p_re text) returns text
language sql immutable as $f$
  select case when coalesce(p_got, '') ~ p_re then ''
              else format('[%s: got %s, expected to match %s] ', p_label, coalesce(p_got, '<null>'), p_re) end
$f$;

-- a shift of p_minutes starting p_offset from now (organisation time), on its own client unless one is given
create function pg_temp.sc_shift(p_key text, p_tenant uuid, p_emp uuid, p_offset interval, p_minutes int,
                                 p_status text default 'scheduled', p_client uuid default null) returns uuid
language plpgsql as $f$
declare v_c uuid := p_client; v_s uuid; v_start timestamp := (now() at time zone public.tenant_tz(p_tenant)) + p_offset;
begin
  if v_c is null then
    insert into public.clients (tenant_id, name, segment) values (p_tenant, 'Client ' || p_key, 'ndis') returning id into v_c;
  end if;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, created_at)
  values (p_tenant, v_c, p_emp, v_start::date, v_start::time, (v_start + make_interval(mins => p_minutes))::time,
          p_status, now() - interval '3 days')
  returning id into v_s;
  insert into sc_ids values (p_key, v_s), ('c_' || p_key, v_c);
  return v_s;
end $f$;

-- a closed (or open, when p_minutes is null) attendance for the shift's worker and client
create function pg_temp.sc_att(p_shift uuid, p_linked boolean, p_from_start interval, p_minutes int) returns uuid
language plpgsql as $f$
declare s record; v_id uuid; v_in timestamptz;
begin
  select cs.tenant_id, cs.client_id, cs.employee_id, b.starts_at into s
    from public.client_shifts cs, public._shift_bounds(cs.id) b where cs.id = p_shift;
  v_in := s.starts_at + p_from_start;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (s.tenant_id, s.client_id, s.employee_id, case when p_linked then p_shift end, v_in,
          case when p_minutes is not null then v_in + make_interval(mins => p_minutes) end,
          case when p_minutes is not null then round(p_minutes / 60.0, 2) end)
  returning id into v_id;
  return v_id;
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare tA uuid := gen_random_uuid(); tB uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into sc_ids values ('tA', tA), ('tB', tB);
  insert into public.tenants (id, name, slug, timezone) values
    (tA, 'SC Care', 'sc-a-' || substr(md5(random()::text), 1, 10), 'Australia/Sydney'),
    (tB, 'SC West', 'sc-b-' || substr(md5(random()::text), 1, 10), 'Australia/Perth');
  foreach k in array array['mgrA', 'viewA', 'mgrB', 'w1', 'w2'] loop
    insert into sc_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.sc(k), 'authenticated', 'authenticated', k || '-' || pg_temp.sc(k) || '@sc.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.sc(k), case when k = 'mgrB' then tB else tA end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.sc('mgrA'), 'manager'), (pg_temp.sc('viewA'), 'viewer'), (pg_temp.sc('mgrB'), 'manager'),
    (pg_temp.sc('w1'), 'employee'), (pg_temp.sc('w2'), 'employee');
  foreach k in array array['e1', 'e2', 'eB'] loop
    insert into sc_ids values (k, gen_random_uuid());
    insert into public.employees (id, tenant_id, full_name, is_active, user_id)
    values (pg_temp.sc(k), case when k = 'eB' then tB else tA end, 'Worker ' || k, true,
            case k when 'e1' then pg_temp.sc('w1') when 'e2' then pg_temp.sc('w2') end);
    insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
    values (case when k = 'eB' then tB else tA end, pg_temp.sc(k), 'worker_screening', 'NDIS Worker Screening', 'valid',
            current_date + 365, true);
  end loop;

  -- w1's shifts: three hours, started four hours ago and ended an hour ago, each on its own client
  perform pg_temp.sc_shift('none', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('att', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('unlinked', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('form', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('open', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('cancelled', tA, pg_temp.sc('e1'), interval '-4 hours', 180, 'cancelled');
  perform pg_temp.sc_shift('future', tA, pg_temp.sc('e1'), interval '3 hours', 180);
  perform pg_temp.sc_shift('otherform', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('old', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('direct', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('guard', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('done', tA, pg_temp.sc('e1'), interval '-4 hours', 180, 'completed');
  perform pg_temp.sc_shift('steal', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('fakeclient', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('relink', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('two', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('long', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('zero', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('unsigned', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('removed', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('bbA', tA, pg_temp.sc('e1'), interval '-7 hours', 180);
  perform pg_temp.sc_shift('bbB', tA, pg_temp.sc('e1'), interval '-4 hours', 180, 'scheduled', pg_temp.sc('c_bbA'));
  perform pg_temp.sc_shift('strand', tA, pg_temp.sc('e1'), interval '-4 hours', 180, 'completed');
  perform pg_temp.sc_shift('steal2', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('otheratt', tA, pg_temp.sc('e1'), interval '-4 hours', 180);
  -- a shift that bills for real: a registered NDIS provider, a priced support item on an active plan
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (tA, 'ndis', 'registered', now());
  insert into sc_ids values ('c_billed', gen_random_uuid()), ('plan_billed', gen_random_uuid()), ('billed', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, segment, plan_management_type)
  values (pg_temp.sc('c_billed'), tA, 'Client billed', 'ndis', 'ndia_managed');
  insert into public.care_plans (id, tenant_id, client_id, plan_type, segment, status, review_status, plan_start_date, plan_end_date, total_budget)
  values (pg_temp.sc('plan_billed'), tA, pg_temp.sc('c_billed'), 'ndis', 'ndis', 'active', 'active', current_date - 60, current_date + 300, 100000);
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (tA, pg_temp.sc('plan_billed'), pg_temp.sc('c_billed'), 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', current_date - 60, 'regression fixture');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (tA, pg_temp.sc('c_billed'), 'ndis', 'Core', public.ndis_item_bucket_code('01_011_0107_1_1'), 100000, true);
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, care_plan_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number, created_at)
  select pg_temp.sc('billed'), tA, pg_temp.sc('c_billed'), pg_temp.sc('e1'), pg_temp.sc('plan_billed'), st::date, st::time,
         (st + interval '3 hours')::time, 'scheduled', 100, 'ndis', '01_011_0107_1_1', now() - interval '3 days'
    from (select (now() at time zone 'Australia/Sydney') - interval '4 hours' as st) x;
  -- w2's shift, an unassigned one, the office's, and another organisation's
  perform pg_temp.sc_shift('w2s', tA, pg_temp.sc('e2'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('unassigned', tA, null, interval '-4 hours', 180);
  perform pg_temp.sc_shift('office', tA, pg_temp.sc('e2'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('officeatt', tA, pg_temp.sc('e2'), interval '-4 hours', 180);
  perform pg_temp.sc_shift('b', tB, pg_temp.sc('eB'), interval '-4 hours', 180);

  -- attendance: 90 minutes linked; 100 minutes unlinked inside the window; an open one; one a day early (outside)
  perform pg_temp.sc_att(pg_temp.sc('att'), true, interval '10 minutes', 90);
  perform pg_temp.sc_att(pg_temp.sc('unlinked'), false, interval '5 minutes', 100);
  perform pg_temp.sc_att(pg_temp.sc('open'), true, interval '10 minutes', null);
  perform pg_temp.sc_att(pg_temp.sc('old'), false, interval '-1 day', 60);
  perform pg_temp.sc_att(pg_temp.sc('officeatt'), true, interval '0 minutes', 120);
  -- two 3-hour records on one 3-hour shift; a 20-hour record left unlinked (a forgotten clock-out); a zero-length one
  perform pg_temp.sc_att(pg_temp.sc('two'), true, interval '0 minutes', 180);
  perform pg_temp.sc_att(pg_temp.sc('two'), true, interval '5 minutes', 180);
  perform pg_temp.sc_att(pg_temp.sc('long'), false, interval '0 minutes', 1200);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  select tA, pg_temp.sc('c_zero'), pg_temp.sc('e1'), pg_temp.sc('zero'), b.starts_at, b.starts_at, 0
    from public._shift_bounds(pg_temp.sc('zero')) b;
  perform pg_temp.sc_att(pg_temp.sc('removed'), true, interval '0 minutes', 120);
  perform pg_temp.sc_att(pg_temp.sc('billed'), true, interval '0 minutes', 90);
  -- back-to-back visits to one client: bbA ends as bbB starts; bbB's check-in is 10 minutes early (inside bbA's window)
  perform pg_temp.sc_att(pg_temp.sc('bbA'), false, interval '5 minutes', 170);
  perform pg_temp.sc_att(pg_temp.sc('bbB'), false, interval '-10 minutes', 180);
  -- staff removed 'removed' from an invoice (a dispute correction)
  insert into sc_ids values ('inv', gen_random_uuid());
  insert into public.invoices (id, tenant_id, invoice_number, status) values (pg_temp.sc('inv'), tA, 'SC-1', 'draft');
  insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id, created_at, released_at, released_reason)
  values (tA, pg_temp.sc('removed'), pg_temp.sc('inv'), now() - interval '1 hour', now() - interval '1 hour', 'removed_by_staff');
  -- w1's 'steal2' has a signed form, and w2 also visited its client inside its window, unlinked: w1's completion must
  -- not take w2's record. 'otheratt' carries a record of w2's linked to w1's shift (by the office): not w1's evidence.
  insert into sc_ids values ('att_w2b', gen_random_uuid());
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  select pg_temp.sc('att_w2b'), tA, pg_temp.sc('c_steal2'), pg_temp.sc('e2'), null, b.starts_at + interval '5 minutes',
         b.starts_at + interval '95 minutes', 1.5
    from public._shift_bounds(pg_temp.sc('steal2')) b;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  select tA, pg_temp.sc('c_otheratt'), pg_temp.sc('e2'), pg_temp.sc('otheratt'), b.starts_at + interval '5 minutes',
         b.starts_at + interval '95 minutes', 1.5
    from public._shift_bounds(pg_temp.sc('otheratt')) b;
  -- w2 visited the client of w1's 'steal' shift inside its window, unlinked: that is not w1's evidence
  insert into sc_ids values ('att_w2', gen_random_uuid());
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  select pg_temp.sc('att_w2'), tA, pg_temp.sc('c_steal'), pg_temp.sc('e2'), null, b.starts_at + interval '5 minutes',
         b.starts_at + interval '95 minutes', 1.5
    from public._shift_bounds(pg_temp.sc('steal')) b;

  -- completion forms: w1's own on 'form' and on 'future'; w2's on w1's 'otherform'
  insert into sc_ids values ('rec_form', gen_random_uuid()), ('rec_future', gen_random_uuid()), ('rec_other', gen_random_uuid());
  insert into public.shift_compliance_records (id, tenant_id, shift_id, employee_id, client_id, status, started_at, completed_at, worker_signature)
  values (pg_temp.sc('rec_form'), tA, pg_temp.sc('form'), pg_temp.sc('e1'), pg_temp.sc('c_form'), 'completed', now(), now(), 'W. One'),
         (pg_temp.sc('rec_future'), tA, pg_temp.sc('future'), pg_temp.sc('e1'), pg_temp.sc('c_future'), 'completed', now(), now(), 'W. One'),
         (pg_temp.sc('rec_other'), tA, pg_temp.sc('otherform'), pg_temp.sc('e2'), pg_temp.sc('c_otherform'), 'completed', now(), now(), 'W. Two'),
         (gen_random_uuid(), tA, pg_temp.sc('unsigned'), pg_temp.sc('e1'), pg_temp.sc('c_unsigned'), 'completed', now(), now(), '  '),
         (gen_random_uuid(), tA, pg_temp.sc('steal2'), pg_temp.sc('e1'), pg_temp.sc('c_steal2'), 'completed', now(), now(), 'W. One');
  -- Q33: shifts staff complete directly while saying what they rested on
  perform pg_temp.sc_shift('q_none', tA, pg_temp.sc('e1'), interval '-4 hours', 120);
  perform pg_temp.sc_shift('q_att', tA, pg_temp.sc('e1'), interval '-4 hours', 120);
  perform pg_temp.sc_shift('q_form', tA, pg_temp.sc('e1'), interval '-4 hours', 120);
  perform pg_temp.sc_att(pg_temp.sc('q_att'), true, interval '5 minutes', 100);
  insert into public.shift_compliance_records (id, tenant_id, shift_id, employee_id, client_id, status, started_at, completed_at, worker_signature)
  values (gen_random_uuid(), tA, pg_temp.sc('q_form'), pg_temp.sc('e1'), pg_temp.sc('c_q_form'), 'completed', now(), now(), 'W. One');
  -- (review round 1) another worker's form, an unsigned one, attendance a completing write moves off, attendance a later
  -- write moves off, and a form only, completed by a server write
  perform pg_temp.sc_shift('q_otherform', tA, pg_temp.sc('e1'), interval '-4 hours', 120);
  perform pg_temp.sc_shift('q_unsigned', tA, pg_temp.sc('e1'), interval '-4 hours', 120);
  perform pg_temp.sc_shift('q_move', tA, pg_temp.sc('e1'), interval '-4 hours', 120);
  perform pg_temp.sc_shift('q_after', tA, pg_temp.sc('e1'), interval '-4 hours', 120);
  perform pg_temp.sc_shift('q_server', tA, pg_temp.sc('e1'), interval '-4 hours', 120);
  perform pg_temp.sc_att(pg_temp.sc('q_move'), true, interval '5 minutes', 100);
  perform pg_temp.sc_att(pg_temp.sc('q_after'), true, interval '5 minutes', 100);
  insert into public.shift_compliance_records (id, tenant_id, shift_id, employee_id, client_id, status, started_at, completed_at, worker_signature)
  values (gen_random_uuid(), tA, pg_temp.sc('q_otherform'), pg_temp.sc('e2'), pg_temp.sc('c_q_otherform'), 'completed', now(), now(), 'W. Two'),
         (gen_random_uuid(), tA, pg_temp.sc('q_unsigned'), pg_temp.sc('e1'), pg_temp.sc('c_q_unsigned'), 'completed', now(), now(), '  '),
         (gen_random_uuid(), tA, pg_temp.sc('q_server'), pg_temp.sc('e1'), pg_temp.sc('c_q_server'), 'completed', now(), now(), 'W. One');
  -- (review round 2) a completed shift moved to another client or time; attendance at another client; a draft form;
  -- an upsert
  perform pg_temp.sc_shift('q_times', tA, pg_temp.sc('e1'), interval '-60 hours', 120);
  perform pg_temp.sc_shift('q_client', tA, pg_temp.sc('e1'), interval '-66 hours', 120);
  perform pg_temp.sc_shift('q_otherclient', tA, pg_temp.sc('e1'), interval '-6 hours', 120);
  perform pg_temp.sc_shift('q_draftform', tA, pg_temp.sc('e1'), interval '-6 hours', 120);
  perform pg_temp.sc_shift('q_upsert', tA, pg_temp.sc('e1'), interval '-6 hours', 120);
  perform pg_temp.sc_att(pg_temp.sc('q_times'), true, interval '5 minutes', 100);
  perform pg_temp.sc_att(pg_temp.sc('q_client'), true, interval '5 minutes', 100);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  select tA, pg_temp.sc('c_q_none'), pg_temp.sc('e1'), pg_temp.sc('q_otherclient'), b.starts_at + interval '5 minutes',
         b.starts_at + interval '95 minutes', 1.5
    from public._shift_bounds(pg_temp.sc('q_otherclient')) b;
  insert into public.shift_compliance_records (id, tenant_id, shift_id, employee_id, client_id, status, started_at, completed_at, worker_signature)
  values (gen_random_uuid(), tA, pg_temp.sc('q_draftform'), pg_temp.sc('e1'), pg_temp.sc('c_q_draftform'), 'draft', now(), null, 'W. One');
  set local session_replication_role = origin;
end $$;

do $$
declare
  fails text := '';
  v text; v_n int; v_j jsonb; v_t timestamptz;
  tA uuid := pg_temp.sc('tA');
  mgrA uuid := pg_temp.sc('mgrA'); viewA uuid := pg_temp.sc('viewA'); mgrB uuid := pg_temp.sc('mgrB');
  w1 uuid := pg_temp.sc('w1'); w2 uuid := pg_temp.sc('w2');
begin
  -- ===================================================================== G: the guard on direct writes
  v := pg_temp.sc_as(w1, format('update public.client_shifts set status = %L where id = %L returning id', 'completed', pg_temp.sc('guard')));
  fails := fails || coalesce(pg_temp.sc_re('G1 a worker cannot write their shift as completed', v, '^err:shift_completion_rpc_only'), '[shift_completion_rpc_regression.sql G1 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('update public.client_shifts set compliance_status = %L where id = %L returning id', 'completed', pg_temp.sc('guard')));
  fails := fails || coalesce(pg_temp.sc_re('G2 nor its compliance status', v, '^err:shift_completion_rpc_only'), '[shift_completion_rpc_regression.sql G2 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('update public.client_shifts set completed_at = now() where id = %L returning id', pg_temp.sc('guard')));
  fails := fails || coalesce(pg_temp.sc_re('G3 nor completed_at', v, '^err:shift_completion_rpc_only'), '[shift_completion_rpc_regression.sql G3 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('update public.client_shifts set completion_evidence = %L where id = %L returning id', 'attendance', pg_temp.sc('guard')));
  fails := fails || coalesce(pg_temp.sc_re('G4 nor the evidence', v, '^err:shift_completion_rpc_only'), '[shift_completion_rpc_regression.sql G4 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('update public.client_shifts set status = %L where id = %L returning id', 'scheduled', pg_temp.sc('done')));
  fails := fails || coalesce(pg_temp.sc_re('G5 nor move a completed shift back', v, '^err:shift_completion_rpc_only'), '[shift_completion_rpc_regression.sql G5 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, compliance_status) values (%L, %L, %L, current_date - 1, %L, %L, %L, %L) returning id',
                                tA, pg_temp.sc('c_guard'), pg_temp.sc('e1'), '09:00', '10:00', 'scheduled', 'completed'));
  fails := fails || coalesce(pg_temp.sc_re('G6 nor insert a shift with its compliance completed', v, '^err:shift_completion_rpc_only'), '[shift_completion_rpc_regression.sql G6 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values (%L, %L, %L, current_date - 1, %L, %L, %L) returning id',
                                tA, pg_temp.sc('c_guard'), pg_temp.sc('e1'), '09:00', '10:00', 'completed'));
  fails := fails || coalesce(pg_temp.sc_re('G6b nor insert one already completed', v, '^err:shift_completion_rpc_only'), '[shift_completion_rpc_regression.sql G6b failure (message had a NULL part)]');
  v := pg_temp.sc_as(viewA, format('update public.client_shifts set status = %L where id = %L returning id', 'completed', pg_temp.sc('guard')));
  fails := fails || coalesce(pg_temp.sc_re('G7 nor can a viewer', v, '^(err:|ok:$)'), '[shift_completion_rpc_regression.sql G7 failure (message had a NULL part)]');
  select status || '/' || coalesce(compliance_status, '-') || '/' || coalesce(completed_at::text, '-') || '/' || coalesce(completion_evidence, '-')
    into v from public.client_shifts where id = pg_temp.sc('guard');
  fails := fails || coalesce(pg_temp.sc_re('G7b the shift is untouched', v, '^scheduled/[^/]*/-/-$'), '[shift_completion_rpc_regression.sql G7b failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('update public.client_shifts set compliance_status = %L, notes = %L where id = %L returning id', 'error', 'sync failed', pg_temp.sc('guard')));
  fails := fails || coalesce(pg_temp.sc_re('G8 other edits a worker makes still pass', v, '^ok:[0-9a-f-]{36}$'), '[shift_completion_rpc_regression.sql G8 failure (message had a NULL part)]');

  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L where id = %L returning completion_evidence', 'completed', pg_temp.sc('office')));
  fails := fails || coalesce(pg_temp.sc_eq('G9 staff still complete directly; no attendance is recorded as none', v, 'ok:none'), '[shift_completion_rpc_regression.sql G9 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L where id = %L returning completion_evidence', 'completed', pg_temp.sc('officeatt')));
  fails := fails || coalesce(pg_temp.sc_eq('G10 and with attendance as attendance', v, 'ok:attendance'), '[shift_completion_rpc_regression.sql G10 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L where id = %L returning coalesce(completion_evidence, %L)', 'scheduled', pg_temp.sc('office'), '-'));
  fails := fails || coalesce(pg_temp.sc_eq('G11 moving it back clears the evidence', v, 'ok:-'), '[shift_completion_rpc_regression.sql G11 failure (message had a NULL part)]');
  update public.client_shifts set status = 'completed' where id = pg_temp.sc('office');
  select completion_evidence into v from public.client_shifts where id = pg_temp.sc('office');
  fails := fails || coalesce(pg_temp.sc_eq('G12 a server write (as the owner) passes and is recorded', v, 'none'), '[shift_completion_rpc_regression.sql G12 failure (message had a NULL part)]');
  -- Q33: what staff say a completion rested on is not taken: the server reads it from the records
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L, completion_evidence = %L where id = %L returning completion_evidence', 'completed', 'attendance', pg_temp.sc('q_none')));
  fails := fails || coalesce(pg_temp.sc_eq('G13 staff saying attendance on a shift without any: recorded as none', v, 'ok:none'), '[shift_completion_rpc_regression.sql G13 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L, completion_evidence = %L where id = %L returning completion_evidence', 'completed', 'none', pg_temp.sc('q_att')));
  fails := fails || coalesce(pg_temp.sc_eq('G14 saying none on a shift with attendance: recorded as attendance', v, 'ok:attendance'), '[shift_completion_rpc_regression.sql G14 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L, completion_evidence = %L where id = %L returning completion_evidence', 'completed', 'attendance', pg_temp.sc('q_form')));
  fails := fails || coalesce(pg_temp.sc_eq('G15 a signed form and no attendance: recorded as the form', v, 'ok:compliance_record'), '[shift_completion_rpc_regression.sql G15 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set completion_evidence = %L where id = %L returning completion_evidence', 'attendance', pg_temp.sc('q_none')));
  fails := fails || coalesce(pg_temp.sc_eq('G16 nor changed later on a completed shift', v, 'ok:none'), '[shift_completion_rpc_regression.sql G16 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, completion_evidence) values (%L, %L, %L, current_date - 1, %L, %L, %L, %L) returning completion_evidence',
                                  tA, pg_temp.sc('c_q_none'), pg_temp.sc('e1'), '09:00', '10:00', 'completed', 'attendance'));
  fails := fails || coalesce(pg_temp.sc_eq('G17 nor on a shift inserted as completed', v, 'ok:none'), '[shift_completion_rpc_regression.sql G17 failure (message had a NULL part)]');
  -- (review round 1) the form must be the shift's worker's and signed; the reading is of the shift as written
  select string_agg(pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L, completion_evidence = %L where id = %L returning completion_evidence', 'completed', 'compliance_record', pg_temp.sc(k))), ',' order by k) into v
    from unnest(array['q_otherform', 'q_unsigned']) k;
  fails := fails || coalesce(pg_temp.sc_eq('G18 another worker''s form, or an unsigned one, is not the form', v, 'ok:none,ok:none'), '[shift_completion_rpc_regression.sql G18 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L, shift_date = shift_date - 2 where id = %L returning completion_evidence', 'completed', pg_temp.sc('q_move')));
  fails := fails || coalesce(pg_temp.sc_eq('G19 completing while moving the shift off its attendance: read for the shift as written', v, 'ok:none'), '[shift_completion_rpc_regression.sql G19 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L where id = %L returning completion_evidence', 'completed', pg_temp.sc('q_after')));
  v := v || '/' || pg_temp.sc_as(mgrA, format('update public.client_shifts set employee_id = %L where id = %L returning completion_evidence', pg_temp.sc('e2'), pg_temp.sc('q_after')));
  v := v || '/' || pg_temp.sc_as(mgrA, format('update public.client_shifts set employee_id = %L, shift_date = shift_date where id = %L returning completion_evidence', pg_temp.sc('e1'), pg_temp.sc('q_after')));
  v := v || '/' || pg_temp.sc_as(mgrA, format('update public.client_shifts set shift_date = shift_date - 3 where id = %L returning completion_evidence', pg_temp.sc('q_after')));
  fails := fails || coalesce(pg_temp.sc_eq('G20 moving a completed shift to another worker or day reads it again',
    v, 'ok:attendance/ok:none/ok:attendance/ok:none'), '[shift_completion_rpc_regression.sql G20 failure (message had a NULL part)]');
  update public.client_shifts set status = 'completed' where id = pg_temp.sc('q_server');
  select completion_evidence into v from public.client_shifts where id = pg_temp.sc('q_server');
  fails := fails || coalesce(pg_temp.sc_eq('G21 a server write that says nothing, on a shift with only a signed form: the form', v, 'compliance_record'), '[shift_completion_rpc_regression.sql G21 failure (message had a NULL part)]');
  -- (review round 2)
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L where id = %L returning completion_evidence', 'completed', pg_temp.sc('q_times')));
  v := v || '/' || pg_temp.sc_as(mgrA, format('update public.client_shifts set start_time = start_time - interval %L, end_time = end_time - interval %L where id = %L returning completion_evidence', '4 hours', '4 hours', pg_temp.sc('q_times')));
  v := v || '/' || pg_temp.sc_as(mgrA, format('update public.client_shifts set start_time = start_time + interval %L, end_time = end_time + interval %L where id = %L returning completion_evidence', '4 hours', '4 hours', pg_temp.sc('q_times')));
  v := v || '/' || pg_temp.sc_as(mgrA, format('update public.client_shifts set end_time = end_time where id = %L returning completion_evidence', pg_temp.sc('q_times')));
  fails := fails || coalesce(pg_temp.sc_eq('G22 moving a completed shift''s times reads it again', v, 'ok:attendance/ok:none/ok:attendance/ok:attendance'), '[shift_completion_rpc_regression.sql G22 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L where id = %L returning completion_evidence', 'completed', pg_temp.sc('q_client')));
  v := v || '/' || pg_temp.sc_as(mgrA, format('update public.client_shifts set client_id = %L where id = %L returning completion_evidence', pg_temp.sc('c_q_none'), pg_temp.sc('q_client')));
  fails := fails || coalesce(pg_temp.sc_eq('G23 and moving it to another client', v, 'ok:attendance/ok:none'), '[shift_completion_rpc_regression.sql G23 failure (message had a NULL part)]');
  select string_agg(pg_temp.sc_as(mgrA, format('update public.client_shifts set status = %L where id = %L returning completion_evidence', 'completed', pg_temp.sc(k))), ',' order by k) into v
    from unnest(array['q_draftform', 'q_otherclient']) k;
  fails := fails || coalesce(pg_temp.sc_eq('G24 attendance at another client, or a draft form, is not evidence', v, 'ok:none,ok:none'), '[shift_completion_rpc_regression.sql G24 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) select id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status from public.client_shifts where id = %L on conflict (id) do update set status = %L, completion_evidence = %L returning completion_evidence',
                                  pg_temp.sc('q_upsert'), 'completed', 'attendance'));
  fails := fails || coalesce(pg_temp.sc_eq('G25 nor through an upsert', v, 'ok:none'), '[shift_completion_rpc_regression.sql G25 failure (message had a NULL part)]');

  -- ===================================================================== C: complete_shift
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('none')));
  fails := fails || coalesce(pg_temp.sc_re('C1 no attendance and no form is refused', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql C1 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('open')));
  fails := fails || coalesce(pg_temp.sc_re('C2 an open attendance is refused', v, '^err:attendance_open'), '[shift_completion_rpc_regression.sql C2 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('w2s')));
  fails := fails || coalesce(pg_temp.sc_re('C3 another worker''s shift is refused', v, '^err:shift_not_yours'), '[shift_completion_rpc_regression.sql C3 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrB, format('select public.complete_shift(%L)::text', pg_temp.sc('att')));
  fails := fails || coalesce(pg_temp.sc_re('C4 another organisation cannot reach it', v, '^err:shift_not_found'), '[shift_completion_rpc_regression.sql C4 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('cancelled')));
  fails := fails || coalesce(pg_temp.sc_re('C5 a cancelled shift is refused', v, '^err:shift_not_open'), '[shift_completion_rpc_regression.sql C5 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('select public.complete_shift(%L)::text', pg_temp.sc('unassigned')));
  fails := fails || coalesce(pg_temp.sc_re('C6 an unassigned shift is refused', v, '^err:shift_unassigned'), '[shift_completion_rpc_regression.sql C6 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('future')));
  fails := fails || coalesce(pg_temp.sc_re('C7 a shift that has not started is refused, form or not', v, '^err:.*future-dated'), '[shift_completion_rpc_regression.sql C7 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('otherform')));
  fails := fails || coalesce(pg_temp.sc_re('C8 another worker''s form on my shift is not evidence', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql C8 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L, %L)::text', pg_temp.sc('form'), pg_temp.sc('rec_future')));
  fails := fails || coalesce(pg_temp.sc_re('C9 a form from another shift is refused', v, '^err:compliance_record_not_found'), '[shift_completion_rpc_regression.sql C9 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('old')));
  fails := fails || coalesce(pg_temp.sc_re('C10 an attendance outside the shift''s window is not evidence', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql C10 failure (message had a NULL part)]');
  select count(*) into v_n from public.client_attendance where shift_id = pg_temp.sc('old');
  fails := fails || coalesce(pg_temp.sc_eq('C10b and it is not linked', v_n::text, '0'), '[shift_completion_rpc_regression.sql C10b failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('steal')));
  select v || '/' || coalesce(shift_id::text, '-') into v from public.client_attendance where id = pg_temp.sc('att_w2');
  fails := fails || coalesce(pg_temp.sc_re('C10c another worker''s attendance at the client is not my evidence, and is not linked to my shift', v, '^err:completion_needs_evidence.*/-$'), '[shift_completion_rpc_regression.sql C10c failure (message had a NULL part)]');
  v := pg_temp.sc_as(null, format('select public.complete_shift(%L)::text', pg_temp.sc('att')));
  fails := fails || coalesce(pg_temp.sc_re('C11 anon cannot call it', v, '^err:permission denied'), '[shift_completion_rpc_regression.sql C11 failure (message had a NULL part)]');
  select count(*) into v_n from public.client_shifts
   where id in (pg_temp.sc('none'), pg_temp.sc('open'), pg_temp.sc('w2s'), pg_temp.sc('cancelled'), pg_temp.sc('future'),
                pg_temp.sc('otherform'), pg_temp.sc('old'), pg_temp.sc('unassigned'), pg_temp.sc('steal')) and status = 'completed';
  fails := fails || coalesce(pg_temp.sc_eq('C12 none of the refused shifts is completed', v_n::text, '0'), '[shift_completion_rpc_regression.sql C12 failure (message had a NULL part)]');

  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('att')));
  v_j := case when v like 'ok:%' then substr(v, 4)::jsonb end;
  fails := fails || coalesce(pg_temp.sc_eq('C13 a closed attendance completes it',
    concat_ws('/', v_j->>'completed', v_j->>'already', v_j->>'evidence', jsonb_typeof(v_j->'bill'), (v_j->'bill' ? 'billed')::text),
    'true/false/attendance/object/true'), '[shift_completion_rpc_regression.sql C13 failure (message had a NULL part)]');
  select status || '/' || completion_evidence || '/' || (completed_at is not null)::text into v from public.client_shifts where id = pg_temp.sc('att');
  fails := fails || coalesce(pg_temp.sc_eq('C13b the shift is completed, with its evidence', v, 'completed/attendance/true'), '[shift_completion_rpc_regression.sql C13b failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('unlinked')));
  v_j := case when v like 'ok:%' then substr(v, 4)::jsonb end;
  fails := fails || coalesce(pg_temp.sc_eq('C14 the worker''s unlinked attendance in the window counts, and is linked',
    concat_ws('/', v_j->>'evidence', v_j->>'attendance_linked'), 'attendance/1'), '[shift_completion_rpc_regression.sql C14 failure (message had a NULL part)]');
  select count(*) into v_n from public.client_attendance where shift_id = pg_temp.sc('unlinked');
  fails := fails || coalesce(pg_temp.sc_eq('C14b linked to the shift', v_n::text, '1'), '[shift_completion_rpc_regression.sql C14b failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L, %L)::text', pg_temp.sc('form'), pg_temp.sc('rec_form')));
  v_j := case when v like 'ok:%' then substr(v, 4)::jsonb end;
  fails := fails || coalesce(pg_temp.sc_eq('C15 the worker''s own completion form counts',
    concat_ws('/', v_j->>'evidence', v_j->>'compliance_record_id'), 'compliance_record/' || pg_temp.sc('rec_form')::text), '[shift_completion_rpc_regression.sql C15 failure (message had a NULL part)]');
  select status || '/' || compliance_status || '/' || completion_evidence into v from public.client_shifts where id = pg_temp.sc('form');
  fails := fails || coalesce(pg_temp.sc_eq('C15b compliance completed, evidence the form', v, 'completed/completed/compliance_record'), '[shift_completion_rpc_regression.sql C15b failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('att')));
  fails := fails || coalesce(pg_temp.sc_re('C16 an already completed shift is returned as it is', v, '^ok:.*"already": true'), '[shift_completion_rpc_regression.sql C16 failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('select public.complete_shift(%L)::text', pg_temp.sc('direct')));
  fails := fails || coalesce(pg_temp.sc_re('C17 staff need the same evidence through the function', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql C17 failure (message had a NULL part)]');

  v := pg_temp.sc_as(w1, format('select (public.complete_shift(%L)->>%L)', pg_temp.sc('steal2'), 'evidence'));
  select v || '/' || coalesce(shift_id::text, '-') into v from public.client_attendance where id = pg_temp.sc('att_w2b');
  fails := fails || coalesce(pg_temp.sc_eq('C10d a completion that succeeds does not take another worker''s record', v, 'ok:compliance_record/-'), '[shift_completion_rpc_regression.sql C10d failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('otheratt')));
  fails := fails || coalesce(pg_temp.sc_re('C10e another worker''s record linked to my shift is not my evidence', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql C10e failure (message had a NULL part)]');

  -- ===================================================================== E: what counts as attendance
  select b.starts_at into v_t from public._shift_bounds(pg_temp.sc('fakeclient')) b;
  v := pg_temp.sc_as(w1, format('insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours) values (%L, %L, %L, %L, %L, %L, 3) returning id',
                                tA, pg_temp.sc('c_none'), pg_temp.sc('e1'), pg_temp.sc('fakeclient'), v_t, v_t + interval '3 hours'));
  -- HAND EDIT (20261224151000_attendance_server_clock, SEC7a): a worker can no longer write a closed record (they check
  -- in, then out, at the server's times), so E1a pins that refusal and the record is written as the owner, for E1.
  fails := fails || coalesce(pg_temp.sc_re('E1a a worker cannot write a closed record', v, '^err:check_out_separately'), '[shift_completion_rpc_regression.sql E1a failure (message had a NULL part)]');
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (tA, pg_temp.sc('c_none'), pg_temp.sc('e1'), pg_temp.sc('fakeclient'), v_t, v_t + interval '3 hours', 3);
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('fakeclient')));
  fails := fails || coalesce(pg_temp.sc_re('E1 a record at another client linked to my shift is not evidence', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql E1 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours) values (%L, %L, %L, now() - interval %L, now() - interval %L, 9) returning id',
                                tA, pg_temp.sc('c_relink'), pg_temp.sc('e1'), '7 days', '7 days -9 hours'));
  -- HAND EDIT (20261224151000, SEC7a): nor a record with no shift, nor move their own record to another shift, so E2a pins
  -- the refusal and the owner writes the week-old record and re-links it, for E2.
  fails := fails || coalesce(pg_temp.sc_re('E2a a worker cannot write a closed record with no shift', v, '^err:shift_required'), '[shift_completion_rpc_regression.sql E2a failure (message had a NULL part)]');
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (tA, pg_temp.sc('c_relink'), pg_temp.sc('e1'), now() - interval '7 days', now() - interval '7 days -9 hours', 9);
  update public.client_attendance set shift_id = pg_temp.sc('relink')
   where employee_id = pg_temp.sc('e1') and client_id = pg_temp.sc('c_relink') and shift_id is null;
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('relink')));
  fails := fails || coalesce(pg_temp.sc_re('E2 a week-old record re-linked to the shift is not evidence', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql E2 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('zero')));
  fails := fails || coalesce(pg_temp.sc_re('E3 a zero-length record is not evidence', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql E3 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('unsigned')));
  fails := fails || coalesce(pg_temp.sc_re('E4 an unsigned form is not evidence', v, '^err:completion_needs_evidence'), '[shift_completion_rpc_regression.sql E4 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select (public.complete_shift(%L)->>%L)', pg_temp.sc('bbA'), 'attendance_linked'));
  fails := fails || coalesce(pg_temp.sc_eq('E5 back-to-back: the first visit links only its own record', v, 'ok:1'), '[shift_completion_rpc_regression.sql E5 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select (public.complete_shift(%L)->>%L)', pg_temp.sc('bbB'), 'evidence'));
  fails := fails || coalesce(pg_temp.sc_eq('E5b and the second keeps its own', v, 'ok:attendance'), '[shift_completion_rpc_regression.sql E5b failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select (public.complete_shift(%L)->>%L)', pg_temp.sc('long'), 'attended_hours'));
  select v || '/' || string_agg(coalesce(recorded_hours::text, '-') || ':' || worked_hours::text, ',') into v from public.client_attendance where shift_id = pg_temp.sc('long');
  fails := fails || coalesce(pg_temp.sc_eq('E6 a 20-hour record is linked through the roster guard and held at the roster', v, 'ok:3.00/20.00:3.00'), '[shift_completion_rpc_regression.sql E6 failure (message had a NULL part)]');

  v := pg_temp.sc_as(w1, format('select (public.complete_shift(%L)->>%L)', pg_temp.sc('two'), 'attended_hours'));
  fails := fails || coalesce(pg_temp.sc_eq('E7 two full records on one shift count as the roster, not double (as pay)', v, 'ok:3.00'), '[shift_completion_rpc_regression.sql E7 failure (message had a NULL part)]');

  -- ===================================================================== L: attendance on a completed shift is frozen for workers
  v := pg_temp.sc_as(w1, format('update public.client_attendance set check_out = check_out + interval %L where shift_id = %L returning id', '2 hours', pg_temp.sc('att')));
  -- HAND EDIT (20261224151000, SEC7a): a worker's change to their own record's times or shift is now kept (the
  -- server's values put back) rather than refused, so L1, L2 and L8 accept either answer, and L1b and L8b pin that
  -- nothing landed.
  fails := fails || coalesce(pg_temp.sc_re('L1 a worker cannot stretch the attendance of a completed shift', v, '^(err:attendance_shift_completed|ok:[0-9a-f-]{36})$'), '[shift_completion_rpc_regression.sql L1 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('update public.client_attendance set shift_id = %L where shift_id = %L returning id', pg_temp.sc('none'), pg_temp.sc('att')));
  fails := fails || coalesce(pg_temp.sc_re('L2 nor move it to another shift', v, '^(err:attendance_shift_completed|ok:[0-9a-f-]{36})$'), '[shift_completion_rpc_regression.sql L2 failure (message had a NULL part)]');
  select b.starts_at into v_t from public._shift_bounds(pg_temp.sc('att')) b;
  v := pg_temp.sc_as(w1, format('insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours) values (%L, %L, %L, %L, %L, %L, 1) returning id',
                                tA, pg_temp.sc('c_att'), pg_temp.sc('e1'), pg_temp.sc('att'), v_t, v_t + interval '1 hour'));
  fails := fails || coalesce(pg_temp.sc_re('L3 nor add a record to it', v, '^err:(attendance_shift_completed|check_out_separately)'), '[shift_completion_rpc_regression.sql L3 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('delete from public.client_attendance where shift_id = %L returning id', pg_temp.sc('att')));
  fails := fails || coalesce(pg_temp.sc_re('L4 nor delete it', v, '^(err:|ok:$)'), '[shift_completion_rpc_regression.sql L4 failure (message had a NULL part)]');
  select count(*)::text || '/' || sum(worked_hours)::text into v from public.client_attendance where shift_id = pg_temp.sc('att');
  fails := fails || coalesce(pg_temp.sc_eq('L5 the attendance is unchanged', v, '1/1.50'), '[shift_completion_rpc_regression.sql L5 failure (message had a NULL part)]');
  select count(*) into v_n from public.client_attendance a, public._shift_bounds(pg_temp.sc('att')) b
   where a.shift_id = pg_temp.sc('att') and a.check_out = b.starts_at + interval '100 minutes';
  fails := fails || coalesce(pg_temp.sc_eq('L1b the worker''s stretch and move did not land', v_n::text, '1'), '[shift_completion_rpc_regression.sql L1b failure (message had a NULL part)]');
  v := pg_temp.sc_as(mgrA, format('update public.client_attendance set check_out = check_out - interval %L where shift_id = %L returning id', '1 minute', pg_temp.sc('att')));
  fails := fails || coalesce(pg_temp.sc_re('L6 staff still can', v, '^ok:[0-9a-f-]{36}$'), '[shift_completion_rpc_regression.sql L6 failure (message had a NULL part)]');
  -- (Since 20261225014700 a worker has one open record at a time: the record on 'open', which C2 needed open, is closed,
  -- and the record left open on 'strand' is written only now, as the owner like the rest of the fixture.)
  set local session_replication_role = replica;
  update public.client_attendance set check_out = check_in + interval '1 hour' where shift_id = pg_temp.sc('open') and check_out is null;
  perform pg_temp.sc_att(pg_temp.sc('strand'), true, interval '0 minutes', null);
  set local session_replication_role = origin;
  v := pg_temp.sc_as(w1, format('update public.client_attendance set check_out = check_in + interval %L, worked_hours = 2 where shift_id = %L and check_out is null returning id', '2 hours', pg_temp.sc('strand')));
  fails := fails || coalesce(pg_temp.sc_re('L7 a worker can still clock out of a record left open on a completed shift', v, '^ok:[0-9a-f-]{36}$'), '[shift_completion_rpc_regression.sql L7 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('update public.client_attendance set check_out = check_out + interval %L where shift_id = %L returning id', '1 hour', pg_temp.sc('strand')));
  fails := fails || coalesce(pg_temp.sc_re('L8 but not then stretch it', v, '^(err:attendance_shift_completed|ok:[0-9a-f-]{36})$'), '[shift_completion_rpc_regression.sql L8 failure (message had a NULL part)]');
  select count(*) into v_n from public.client_attendance where shift_id = pg_temp.sc('strand') and check_out = now();
  fails := fails || coalesce(pg_temp.sc_eq('L8b the stretch did not land (the check-out is the server''s, at the clock-out)', v_n::text, '1'), '[shift_completion_rpc_regression.sql L8b failure (message had a NULL part)]');

  -- ===================================================================== B: billing follows the evidence
  select b.hours::text into v from public._shift_billable_amount(pg_temp.sc('att')) b;
  fails := fails || coalesce(pg_temp.sc_eq('B1 an attended shift bills the hours worked, not the roster', v, '1.50'), '[shift_completion_rpc_regression.sql B1 failure (message had a NULL part)]');
  select b.hours::text into v from public._shift_billable_amount(pg_temp.sc('unlinked')) b;
  fails := fails || coalesce(pg_temp.sc_eq('B2 the linked attendance''s hours', v, '1.67'), '[shift_completion_rpc_regression.sql B2 failure (message had a NULL part)]');
  select b.hours::text into v from public._shift_billable_amount(pg_temp.sc('form')) b;
  fails := fails || coalesce(pg_temp.sc_eq('B3 a form alone bills the rostered time', v, '3.00'), '[shift_completion_rpc_regression.sql B3 failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.sc('form') and alert_type = 'completed_without_attendance';
  fails := fails || coalesce(pg_temp.sc_eq('B4 and the office is alerted', v_n::text, '1'), '[shift_completion_rpc_regression.sql B4 failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.sc('att') and alert_type = 'completed_without_attendance';
  fails := fails || coalesce(pg_temp.sc_eq('B4b not for an attended shift', v_n::text, '0'), '[shift_completion_rpc_regression.sql B4b failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select public.complete_shift(%L)::text', pg_temp.sc('billed')));
  v_j := case when v like 'ok:%' then substr(v, 4)::jsonb end;
  fails := fails || coalesce(pg_temp.sc_eq('B5 the worker''s completion bills the shift', concat_ws('/', v_j->'bill'->>'billed', v_j->'bill'->>'hours'), 'true/1.50'), '[shift_completion_rpc_regression.sql B5 failure (message had a NULL part)]');
  select string_agg(li.quantity::text || ' x ' || li.unit_price::text, ',') into v
    from public.invoice_shift_links l join public.invoice_line_items li on li.id = l.line_item_id
   where l.shift_id = pg_temp.sc('billed') and l.released_at is null;
  fails := fails || coalesce(pg_temp.sc_eq('B6 on an invoice line at the hours worked, not the roster', v, '1.50 x 100'), '[shift_completion_rpc_regression.sql B6 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('select (public.complete_shift(%L)->%L->>%L)', pg_temp.sc('removed'), 'bill', 'reason'));
  fails := fails || coalesce(pg_temp.sc_eq('B7 a worker''s completion does not re-bill a line staff removed', v, 'ok:removed_by_staff'), '[shift_completion_rpc_regression.sql B7 failure (message had a NULL part)]');

  -- ===================================================================== A: audit
  select count(*) into v_n from public.audit_logs where tenant_id = tA and user_id = w1 and action = 'shift_completion_recorded';
  fails := fails || coalesce(pg_temp.sc_eq('A1 each completion is audited (att, unlinked, form, steal2, bbA, bbB, long, two, removed, billed)', v_n::text, '10'), '[shift_completion_rpc_regression.sql A1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.sc_eq('A2 as a server-only action',
    ('shift_completion_recorded' = any (public.audit_server_only_actions()))::text, 'true'), '[shift_completion_rpc_regression.sql A2 failure (message had a NULL part)]');
  v := pg_temp.sc_as(w1, format('insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id) values (%L, %L, %L, %L, %L) returning id',
                                tA, w1, 'shift_completion_recorded', 'client_shift', pg_temp.sc('none')));
  fails := fails || coalesce(pg_temp.sc_re('A3 a signed-in user cannot write a look-alike', v, '^err:'), '[shift_completion_rpc_regression.sql A3 failure (message had a NULL part)]');

  if fails is distinct from '' then
    raise exception 'shift completion regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'shift completion regression: all checks passed';
end $$;

rollback;
