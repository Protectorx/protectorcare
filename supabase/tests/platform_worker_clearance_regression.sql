-- 20261223235300_platform_worker_clearance: from 1 January 2027 a worker providing NDIS supports through the Protector &
-- Care platform needs a current NDIS worker screening clearance (NDIS Commission, group 0137 conditions). Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- Organisations: the platform (Protector & Care; the database's own platform organisation if it has one), a
-- subcontractor that still runs its own organisation under the platform (L), one that has exited (X), an organisation
-- unregistered for NDIS under the platform's umbrella (U), and an ordinary provider (O).
--
-- Pins:
--   G   _platform_clearance_gap by the day of the support: a platform worker (a subcontractor space worker, a worker
--       of subcontractor L, a worker of umbrella organisation U, a worker platform staff marked) with an application in
--       process, or no record, passes on 31 December 2026 and is refused from 1 January 2027; a current clearance
--       passes and one that lapses is refused once it lapses; an unmarked worker of the platform, a worker of the
--       exited subcontractor and a worker of O are not affected; a provider-linked worker of the platform counts
--       unless that provider's subcontractor exited; worker_compliance_gap itself is unchanged
--   T   the roster trigger refuses a January NDIS shift for a marked worker in process, with the reason, and allows
--       the December one; moving a December shift into January is refused; a cleared worker is rostered in January;
--       an aged care shift is not covered; a January shift rostered before the condition cannot be started
--       (in_progress), and a web check-in (client_attendance) for it is refused, while an aged care one is not; the
--       roster flags say why; a SIL house shift (an NDIS support) is held to the same rule; a support recorded as
--       delivered without being started is refused; aged care (any spelling, on the client or the shift) is not
--       covered; a check-in without a shift uses its local day; a lapsed clearance stops check-in; moving a check-in
--       row to such a worker is refused
--   M   the mark: platform staff (company_admin, manager, platform_admin) set and clear it, the service role too; a
--       worker, an auditor, subcontractor L's admin and O's admin cannot; nobody can mark a worker outside the
--       platform organisation, nor add one already marked
--   O   offers: a staff broadcast holds back a worker the rule refuses and says so; a pending offer to them is refused
--       whoever writes it, an aged care one is not; the hourly sweep expires a pending offer the rule now holds back
--       and keeps a good one; a swap onto them gives the reason; the client portal's re-offer passes over them; roster
--       fill suggestions apply the rule
--   B   (C17B) a support recorded after the fact is judged by the clearance in force on its day (the screening
--       history by the end of that day, local time): completed while cleared despite a later "in process" record,
--       refused after it, refused once the recorded clearance expired, refused before a later clearance when
--       something contrary was on record by then, allowed before a late-entered one with nothing on record;
--       a check-in row does not stand in for it; an approved timesheet follows the day, a live check-in today's
--       record; an umbrella organisation counts unless its registration is verified; aged care only when the shift and
--       the client both say so (C17C, 20261225094400: a shift marked aged care for an NDIS participant is screened,
--       T15b; an aged care client's shift a writer left as NDIS is aged care, T15c), and a booking moved to an NDIS
--       client, or an NDIS participant's booking marked aged care given a worker, is screened (T20-T21)
--   R   platform_worker_clearance: each organisation's staff see their platform workers and who is not ready; O sees
--       none; workers and anon are refused
--   P   the migration's in-place patches apply to functions stored with CRLF line endings (as in production)
--   K   the predicates stay closed to client roles

\set ON_ERROR_STOP on
begin;

create temp table pw_ids (k text primary key, v uuid not null) on commit drop;
create temp table pw_fail (msg text not null) on commit drop;
create temp table pw_res (probe text not null) on commit drop;

create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from pw_ids where k = p_k $$;

create function pg_temp.pw(p_who text, p_sql text) returns text language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text;
begin
  if p_who = 'anon' then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p_who), 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    if lower(ltrim(p_sql)) like 'select%' then
      execute p_sql into v;
      v := 'ok:' || coalesce(v, '');
    else
      execute p_sql;
      get diagnostics n = row_count;
      v := 'rows:' || n;
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    v := 'err:' || v_state || ':' || v_msg;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.expect(p_label text, p_got text, p_prefix text) returns void language plpgsql as $f$
begin
  insert into pw_res values (p_label);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into pw_fail values (coalesce('[' || p_label || ' expected ' || p_prefix || ', got ' || p_got || ']',
                                         '[platform_worker_clearance_regression.sql:72 failure (message had a NULL part)]'));
  end if;
end $f$;

-- The platform gap of a worker on a day, after the worker-level gap: '' when clear, else the reason.
create function pg_temp.gap(p_emp text, p_on date) returns text language sql stable as $f$
  select coalesce(public.worker_compliance_gap(pg_temp.id(p_emp), p_on), public._platform_clearance_gap(pg_temp.id(p_emp), p_on), '');
$f$;

create function pg_temp.check_gap(p_label text, p_emp text, p_on date, p_want text) returns void language plpgsql as $f$
declare g text := pg_temp.gap(p_emp, p_on);
begin
  insert into pw_res values (p_label);
  if (p_want = '' and g <> '') or (p_want <> '' and g not like p_want || '%') then
    insert into pw_fail values (coalesce('[' || p_label || ': gap on ' || p_on || ' is "' || g || '", wanted "' || p_want || '"]',
                                         '[platform_worker_clearance_regression.sql:86 failure (message had a NULL part)]'));
  end if;
end $f$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare k text; tp uuid; tl uuid := gen_random_uuid(); tx uuid := gen_random_uuid(); tor uuid := gen_random_uuid(); tu uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  select t.id into tp from public.tenants t where t.is_platform is true limit 1;
  if tp is null then
    tp := gen_random_uuid();
    insert into public.tenants (id, name, slug, is_platform) values (tp, 'PW Platform', 'pw-p-' || substr(md5(random()::text), 1, 10), true);
  end if;
  insert into pw_ids values ('tp', tp), ('tl', tl), ('tx', tx), ('to', tor), ('tu', tu);
  insert into public.tenants (id, name, slug) values
    (tu, 'PW Umbrella', 'pw-u-' || substr(md5(random()::text), 1, 10)),
    (tl, 'PW Legacy Sub', 'pw-l-' || substr(md5(random()::text), 1, 10)),
    (tx, 'PW Exited Sub', 'pw-x-' || substr(md5(random()::text), 1, 10)),
    (tor, 'PW Ordinary', 'pw-o-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['p_admin', 'p_mgr', 'p_worker', 'p_auditor', 'plat', 'l_admin', 'o_admin']
  loop
    insert into pw_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.id(k), 'authenticated', 'authenticated', k || '-' || pg_temp.id(k) || '@pw.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id(k), null, k)
    on conflict (id) do update set tenant_id = null;
  end loop;
  update public.profiles set tenant_id = tp where id in (pg_temp.id('p_admin'), pg_temp.id('p_mgr'), pg_temp.id('p_worker'), pg_temp.id('p_auditor'), pg_temp.id('plat'));
  update public.profiles set tenant_id = tl where id = pg_temp.id('l_admin');
  update public.profiles set tenant_id = tor where id = pg_temp.id('o_admin');
  insert into public.user_roles (user_id, role) values
    (pg_temp.id('p_admin'), 'company_admin'), (pg_temp.id('p_mgr'), 'manager'), (pg_temp.id('p_worker'), 'employee'),
    (pg_temp.id('p_auditor'), 'auditor'), (pg_temp.id('plat'), 'platform_admin'),
    (pg_temp.id('l_admin'), 'company_admin'), (pg_temp.id('o_admin'), 'company_admin');

  insert into pw_ids values ('be_space', gen_random_uuid()), ('be_legacy', gen_random_uuid()), ('be_exited', gen_random_uuid());
  insert into public.business_entities (id, tenant_id, entity_type, legal_name, status, space_activated_at, own_tenant_id, exited_at) values
    (pg_temp.id('be_space'), tp, 'provider', 'Space Sub Pty Ltd', 'active', now(), null, null),
    (pg_temp.id('be_legacy'), tp, 'provider', 'Legacy Sub Pty Ltd', 'active', null, tl, null),
    (pg_temp.id('be_exited'), tp, 'provider', 'Exited Sub Pty Ltd', 'exited', null, tx, now() - interval '10 days');
  insert into pw_ids values ('pv_sub', gen_random_uuid()), ('pv_exited', gen_random_uuid());
  update public.business_entities set provider_id = pg_temp.id('pv_exited') where id = pg_temp.id('be_exited');

  foreach k in array array['e_space_ip', 'e_space_none', 'e_space_ok', 'e_space_lapse', 'e_space_barred', 'e_legacy_ip',
                            'e_exited_ip', 'e_own_ip', 'e_marked_ip', 'e_marked_ok', 'e_ord_ip', 'e_self', 'e_umb_ip',
                            'e_prov_ip', 'e_prov_exited_ip']
  loop insert into pw_ids values (k, gen_random_uuid()); end loop;
  insert into public.employees (id, tenant_id, full_name, is_active, subcontractor_entity_id, platform_worker, user_id) values
    (pg_temp.id('e_space_ip'), tp, 'Sam Space InProcess', true, pg_temp.id('be_space'), false, null),
    (pg_temp.id('e_space_none'), tp, 'Nia Space NoRecord', true, pg_temp.id('be_space'), false, null),
    (pg_temp.id('e_space_ok'), tp, 'Cleo Space Cleared', true, pg_temp.id('be_space'), false, null),
    (pg_temp.id('e_space_lapse'), tp, 'Lou Space Lapsing', true, pg_temp.id('be_space'), false, null),
    (pg_temp.id('e_space_barred'), tp, 'Bo Space Barred', true, pg_temp.id('be_space'), false, null),
    (pg_temp.id('e_own_ip'), tp, 'Oli Own InProcess', true, null, false, null),
    (pg_temp.id('e_marked_ip'), tp, 'Mia Marked InProcess', true, null, true, null),
    (pg_temp.id('e_marked_ok'), tp, 'Max Marked Cleared', true, null, true, null),
    (pg_temp.id('e_self'), tp, 'Pat Platform Worker', true, null, false, pg_temp.id('p_worker')),
    (pg_temp.id('e_legacy_ip'), tl, 'Lena Legacy InProcess', true, null, false, null),
    (pg_temp.id('e_exited_ip'), tx, 'Xavi Exited InProcess', true, null, false, null),
    (pg_temp.id('e_ord_ip'), tor, 'Ora Ordinary InProcess', true, null, false, null),
    (pg_temp.id('e_umb_ip'), tu, 'Uma Umbrella InProcess', true, null, false, null);
  -- the older model: a subcontractor's worker held in the platform organisation, linked by provider_id
  insert into public.employees (id, tenant_id, full_name, is_active, provider_id) values
    (pg_temp.id('e_prov_ip'), tp, 'Pia Provider InProcess', true, pg_temp.id('pv_sub')),
    (pg_temp.id('e_prov_exited_ip'), tp, 'Ezra ExitedProvider InProcess', true, pg_temp.id('pv_exited'));
  insert into public.tenant_registrations (tenant_id, program, status, umbrella_tenant_id) values (tu, 'ndis', 'unregistered', tp)
  on conflict (tenant_id, program) do update set status = 'unregistered', umbrella_tenant_id = excluded.umbrella_tenant_id;
  insert into public.screening_records (tenant_id, employee_id, state, check_number, expiry_date) values
    (tp, pg_temp.id('e_space_ip'), 'in_process_s14', null, null),
    (tp, pg_temp.id('e_space_ok'), 'cleared', 'C-1', date '2099-06-30'),   -- far ahead: R1 judges by today
    (tp, pg_temp.id('e_space_lapse'), 'cleared', 'C-2', date '2027-01-15'),
    (tp, pg_temp.id('e_space_barred'), 'interim_bar', null, null),
    (tp, pg_temp.id('e_own_ip'), 'in_process_s14', null, null),
    (tp, pg_temp.id('e_marked_ip'), 'in_process_s14', null, null),
    (tp, pg_temp.id('e_marked_ok'), 'cleared', 'C-3', date '2099-01-01'),
    (tl, pg_temp.id('e_legacy_ip'), 'in_process_s14', null, null),
    (tx, pg_temp.id('e_exited_ip'), 'in_process_s14', null, null),
    (tor, pg_temp.id('e_ord_ip'), 'in_process_s14', null, null),
    (tu, pg_temp.id('e_umb_ip'), 'in_process_s14', null, null),
    (tp, pg_temp.id('e_prov_ip'), 'in_process_s14', null, null),
    (tp, pg_temp.id('e_prov_exited_ip'), 'in_process_s14', null, null);

  insert into pw_ids values ('c_p', gen_random_uuid()), ('c_aged', gen_random_uuid()), ('c_hcp', gen_random_uuid()), ('c_p2', gen_random_uuid()), ('s_pre', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, segment, status) values
    (pg_temp.id('c_p'), tp, 'Paula Participant', 'ndis', 'active'),
    (pg_temp.id('c_aged'), tp, 'Alma Aged', 'aged_care', 'active'),
    (pg_temp.id('c_hcp'), tp, 'Hal HomeCare', 'hcp', 'active'),   -- an older aged care spelling
    (pg_temp.id('c_p2'), tp, 'Pete Participant', 'ndis', 'active');
  -- A January shift rostered before the condition existed (written with triggers off, as history).
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('s_pre'), tp, pg_temp.id('c_p'), pg_temp.id('e_marked_ip'), date '2027-01-08', '09:00', '11:00', 'scheduled');
  set local session_replication_role = origin;
end $$;

-- ---- G: the predicate by the day of the support -------------------------------------------------------------------
do $$
declare msg text := 'from 1 January 2027 a worker providing NDIS supports through the Protector & Care platform';
begin
  perform pg_temp.check_gap('G1 space worker in process, 31 Dec 2026', 'e_space_ip', date '2026-12-31', '');
  perform pg_temp.check_gap('G1b space worker in process, 1 Jan 2027', 'e_space_ip', date '2027-01-01', msg);
  perform pg_temp.check_gap('G2 space worker with no record, 31 Dec 2026', 'e_space_none', date '2026-12-31', '');
  perform pg_temp.check_gap('G2b space worker with no record, 1 Jan 2027', 'e_space_none', date '2027-01-01', msg);
  perform pg_temp.check_gap('G3 space worker cleared', 'e_space_ok', date '2027-01-01', '');
  perform pg_temp.check_gap('G4 cleared until 15 Jan: fine on 15 Jan', 'e_space_lapse', date '2027-01-15', '');
  perform pg_temp.check_gap('G4b and refused after it lapses', 'e_space_lapse', date '2027-01-16', 'the worker''s NDIS screening clearance is barred, suspended, excluded or expired');
  perform pg_temp.check_gap('G5 a barred worker keeps the barred reason', 'e_space_barred', date '2027-01-05', 'the worker''s NDIS screening clearance is barred');
  perform pg_temp.check_gap('G6 own-organisation subcontractor worker in process', 'e_legacy_ip', date '2027-01-01', msg);
  perform pg_temp.check_gap('G7 exited subcontractor worker is not a platform worker', 'e_exited_ip', date '2027-01-01', '');
  perform pg_temp.check_gap('G8 unmarked platform employee in process is not affected', 'e_own_ip', date '2027-01-01', '');
  perform pg_temp.check_gap('G9 marked platform worker in process', 'e_marked_ip', date '2027-01-01', msg);
  perform pg_temp.check_gap('G9b marked platform worker cleared', 'e_marked_ok', date '2027-01-01', '');
  perform pg_temp.check_gap('G10 an ordinary provider''s worker in process is not affected', 'e_ord_ip', date '2027-03-01', '');
  perform pg_temp.check_gap('G11 a worker of an organisation under the platform''s umbrella', 'e_umb_ip', date '2027-01-01', msg);
  perform pg_temp.check_gap('G14 a provider-linked subcontractor worker in process', 'e_prov_ip', date '2027-01-01', msg);
  perform pg_temp.check_gap('G15 a worker linked to an exited subcontractor''s provider is not affected', 'e_prov_exited_ip', date '2027-01-01', '');
  insert into pw_res values ('G12');
  if public.worker_compliance_gap(pg_temp.id('e_space_ip'), date '2027-01-05') is not null then
    insert into pw_fail values ('[G12 worker_compliance_gap itself changed for an in-process worker]');
  end if;
  insert into pw_res values ('G13');   -- a NULL day means today (written so it holds on any date)
  if public._platform_clearance_gap(pg_temp.id('e_space_ip'), null) is distinct from public._platform_clearance_gap(pg_temp.id('e_space_ip'), current_date) then
    insert into pw_fail values ('[G13 a NULL day is not judged as today]');
  end if;
end $$;

-- ---- T: the roster trigger ----------------------------------------------------------------------------------------
do $$
declare v text; v_shift uuid;
begin
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ip'), date '2027-01-05', '09:00', '11:00', 'scheduled');
    insert into pw_fail values ('[T1 a January shift was rostered for a marked worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%needs a current NDIS worker screening clearance%' then
      insert into pw_fail values (coalesce('[T1 refused for another reason: ' || sqlstate || ' ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:186 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T1');
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ip'), date '2026-12-30', '09:00', '11:00', 'scheduled')
    returning id into v_shift;
    insert into pw_ids values ('s_dec', v_shift);
  exception when others then
    insert into pw_fail values (coalesce('[T2 the December shift was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:196 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T2');
  begin
    update public.client_shifts set shift_date = date '2027-01-06' where id = pg_temp.id('s_dec');
    insert into pw_fail values ('[T3 a December shift was moved into January for a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%needs a current NDIS worker screening clearance%' then
      insert into pw_fail values (coalesce('[T3 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:203 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T3');
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ok'), date '2027-01-05', '13:00', '15:00', 'scheduled');
  exception when others then
    insert into pw_fail values (coalesce('[T4 a cleared worker was refused in January: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:210 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T4');
  -- Aged care supports are outside the condition (an aged care client, and the shift says so).
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment)
    values (pg_temp.id('tp'), pg_temp.id('c_aged'), pg_temp.id('e_marked_ip'), date '2027-01-05', '13:00', '15:00', 'scheduled', 'aged_care')
    returning id into v_shift;
    insert into pw_ids values ('s_aged', v_shift);
  exception when others then
    insert into pw_fail values (coalesce('[T5 an aged care shift was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:230 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T5');
  -- The January shift rostered before the condition cannot be started.
  begin
    update public.client_shifts set status = 'in_progress' where id = pg_temp.id('s_pre');
    insert into pw_fail values ('[T6 a January shift rostered earlier was started by a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot start this shift: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[T6 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:239 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T6');
  -- A support recorded as delivered without being started is held to the rule: inserted as completed, or a booking
  -- marked completed directly. Today these January dates are in the future, which trg_client_shifts_completion_date
  -- refuses on its own, so it is off for T12-T14 to reach the rule it will meet once the day has passed.
  -- (the deferred overlap check is run first: a table with pending trigger events cannot be altered)
  execute 'set constraints public.client_shift_worker_no_overlap immediate';
  alter table public.client_shifts disable trigger trg_client_shifts_completion_date;
  execute 'set constraints public.client_shift_worker_no_overlap deferred';
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ip'), date '2027-01-09', '09:00', '11:00', 'completed');
    insert into pw_fail values ('[T12 a January NDIS shift was recorded as completed for a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot record this shift as delivered: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[T12 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T12 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T12');
  begin
    update public.client_shifts set status = 'completed' where id = pg_temp.id('s_pre');
    insert into pw_fail values ('[T13 a booked January shift was marked completed by a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot record this shift as delivered: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[T13 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T13 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T13');
  -- Aged care: started and completed as before; an older aged care spelling counts too.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment)
    values (pg_temp.id('tp'), pg_temp.id('c_aged'), pg_temp.id('e_marked_ip'), date '2027-01-06', '13:00', '15:00', 'scheduled', 'aged_care')
    returning id into v_shift;
    update public.client_shifts set status = 'in_progress' where id = v_shift;
    update public.client_shifts set status = 'completed' where id = v_shift;
  exception when others then
    insert into pw_fail values (coalesce('[T14 an aged care shift could not be started or completed: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T14 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T14');
  execute 'set constraints public.client_shift_worker_no_overlap immediate';
  alter table public.client_shifts enable trigger trg_client_shifts_completion_date;
  execute 'set constraints public.client_shift_worker_no_overlap deferred';
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment)
    values (pg_temp.id('tp'), pg_temp.id('c_hcp'), pg_temp.id('e_marked_ip'), date '2027-01-07', '09:00', '10:00', 'scheduled', 'hcp');
  exception when others then
    insert into pw_fail values (coalesce('[T15 an aged care client under another spelling was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T15 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T15');
  -- Aged care only when the shift and the client both say so (C17C, 20261225094400): a shift marked aged care for an
  -- NDIS participant is screened (T15b); an aged care client's shift a writer left as the default 'ndis' is aged care
  -- and not refused (T15c). The marked shift is kept open (no worker) for T21.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ip'), date '2027-01-07', '13:00', '14:00', 'scheduled', 'aged_care');
    insert into pw_fail values ('[T15b a shift marked aged care for an NDIS participant was rostered for a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%needs a current NDIS worker screening clearance%' then
      insert into pw_fail values (coalesce('[T15b refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T15b failure (message had a NULL part)]'));
    end if;
  end;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment)
  values (pg_temp.id('tp'), pg_temp.id('c_p'), null, date '2027-01-07', '13:00', '14:00', 'scheduled', 'aged_care')
  returning id into v_shift;
  insert into pw_ids values ('s_ndis_marked_aged', v_shift);
  insert into pw_res values ('T15b');
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment)
    values (pg_temp.id('tp'), pg_temp.id('c_aged'), pg_temp.id('e_marked_ip'), date '2027-01-07', '15:00', '16:00', 'scheduled', 'ndis')
    returning id into v_shift;
    insert into pw_ids values ('s_aged_default_ndis', v_shift);
  exception when others then
    insert into pw_fail values (coalesce('[T15c an aged care client''s shift with the default segment was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T15c failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T15c');
  -- C17B: a live booking moved to an NDIS participant (T20), an NDIS participant's booking marked aged care given a
  -- worker (T21), or an aged care client's booking re-marked NDIS (T21b), is screened.
  begin
    update public.client_shifts set client_id = pg_temp.id('c_p2') where id = pg_temp.id('s_aged_default_ndis');
    insert into pw_fail values ('[T20 a booking was moved to an NDIS participant for a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%needs a current NDIS worker screening clearance%' then
      insert into pw_fail values (coalesce('[T20 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T20 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T20');
  begin
    update public.client_shifts set employee_id = pg_temp.id('e_marked_ip') where id = pg_temp.id('s_ndis_marked_aged');
    insert into pw_fail values ('[T21 an NDIS participant''s booking marked aged care was given a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%needs a current NDIS worker screening clearance%' then
      insert into pw_fail values (coalesce('[T21 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T21 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T21');
  -- T21b (C17B's re-screen on a segment change): an aged care client's live booking re-marked NDIS is screened again.
  begin
    update public.client_shifts set segment = 'ndis' where id = pg_temp.id('s_aged_default_ndis');
    insert into pw_fail values ('[T21b an aged care client''s booking was re-marked NDIS for a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%needs a current NDIS worker screening clearance%' then
      insert into pw_fail values (coalesce('[T21b refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T21b failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T21b');
  -- The roster flags say why.
  -- SIL house coverage is an NDIS support.
  begin
    insert into public.sil_houses (id, tenant_id, name, capacity) values (gen_random_uuid(), pg_temp.id('tp'), 'PW House', 2)
    returning id into v_shift;
    insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time)
    values (pg_temp.id('tp'), v_shift, pg_temp.id('e_marked_ip'), date '2027-01-05', '07:00', '15:00');
    insert into pw_fail values ('[T11 a SIL house shift in January was rostered for a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%needs a current NDIS worker screening clearance%' then
      insert into pw_fail values (coalesce('[T11 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:246 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T11');
  insert into pw_res values ('T7');
  if not exists (select 1 from public._roster_flags(pg_temp.id('tp'), date '2027-01-04') f
                  where f::text like '%Protector & Care platform needs a current NDIS worker screening clearance%') then
    insert into pw_fail values ('[T7 the roster flags do not show the platform rule on the January shift]');
  end if;
end $$;

-- ---- T: web check-in (client_attendance), with the table's other triggers off so only this rule decides -----------
do $$
begin
  alter table public.client_attendance disable trigger user;
  alter table public.client_attendance enable trigger attendance_platform_clearance;
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ip'), pg_temp.id('s_pre'), timestamptz '2027-01-08 09:00+11');
    insert into pw_fail values ('[T8 a web check-in to the January shift was accepted]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot check in: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[T8 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:256 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T8');
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
    values (pg_temp.id('tp'), pg_temp.id('c_aged'), pg_temp.id('e_marked_ip'), timestamptz '2027-01-08 13:00+11');
  exception when others then
    insert into pw_fail values (coalesce('[T9 an aged care check-in was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:263 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T9');
  -- T9's check-in is closed again: since 20261225014700 a worker has one open record at a time, and T17 below checks
  -- the same worker in
  update public.client_attendance set check_out = check_in + interval '1 hour'
   where employee_id = pg_temp.id('e_marked_ip') and check_out is null;
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ok'), timestamptz '2027-01-08 13:00+11');
  exception when others then
    insert into pw_fail values (coalesce('[T10 a cleared worker''s check-in was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:270 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T10');
  -- No shift: the day is the check-in's in the organisation's time zone (01:30 on 1 January there is still 31 December
  -- in UTC), and a clearance that lapsed on 15 January no longer counts on the 20th.
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ip'),
            (date '2027-01-01' + time '01:30') at time zone public.tenant_tz(pg_temp.id('tp')));
    insert into pw_fail values ('[T16 a check-in at 01:30 on 1 January (local) was accepted]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot check in: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[T16 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T16 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T16');
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ip'),
            (date '2026-12-31' + time '23:00') at time zone public.tenant_tz(pg_temp.id('tp')));
  exception when others then
    insert into pw_fail values (coalesce('[T17 a check-in at 23:00 on 31 December (local) was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T17 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('T17');
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_space_lapse'),
            (date '2027-01-20' + time '09:00') at time zone public.tenant_tz(pg_temp.id('tp')));
    insert into pw_fail values ('[T18 a check-in after the clearance lapsed was accepted]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot check in: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[T18 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T18 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T18');
  -- Giving a check-in row to another worker is held to the rule too.
  begin
    update public.client_attendance set employee_id = pg_temp.id('e_marked_ip')
     where employee_id = pg_temp.id('e_marked_ok') and client_id = pg_temp.id('c_p');
    insert into pw_fail values ('[T19 a check-in row was moved to a worker in process]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot check in: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[T19 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:T19 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('T19');
  alter table public.client_attendance enable trigger user;
end $$;

-- ---- O: offers --------------------------------------------------------------------------------------------------
do $$
declare v text; v_j jsonb; v_s1 uuid; v_s2 uuid; v_s3 uuid; v_sa uuid; v_o uuid := gen_random_uuid(); v_pick uuid;
begin
  -- Open January shifts (no worker yet): s1 for the client portal's re-offer, s2 for offers, s3 for the sweep, sa aged care.
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('tp'), pg_temp.id('c_p'), date '2027-01-12', '09:00', '11:00', 'scheduled') returning id into v_s1;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('tp'), pg_temp.id('c_p'), date '2027-01-13', '09:00', '11:00', 'scheduled') returning id into v_s2;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('tp'), pg_temp.id('c_p'), date '2027-01-20', '09:00', '11:00', 'scheduled') returning id into v_s3;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('tp'), pg_temp.id('c_aged'), date '2027-01-13', '13:00', '15:00', 'scheduled') returning id into v_sa;
  update public.client_shifts set segment = 'aged_care' where id = v_sa;   -- an aged care shift

  -- O1 a staff broadcast offers the cleared worker and holds back the one in process, saying so
  v := pg_temp.pw('p_mgr', format('select public.broadcast_shift_offer(%L, array[%L, %L]::uuid[])::text',
                                  v_s2, pg_temp.id('e_marked_ip'), pg_temp.id('e_marked_ok')));
  insert into pw_res values ('O1');
  if v not like 'ok:%' then
    insert into pw_fail values (coalesce('[O1 the broadcast failed: ' || v || ']', '[platform_worker_clearance_regression.sql:O1 failure (message had a NULL part)]'));
  else
    v_j := substr(v, 4)::jsonb;
    if v_j->>'offered' is distinct from '1' or v_j->>'held_back' is distinct from '1'
       or exists (select 1 from public.shift_offers where shift_id = v_s2 and offered_to_employee_id = pg_temp.id('e_marked_ip'))
       or not exists (select 1 from public.shift_offers where shift_id = v_s2 and offered_to_employee_id = pg_temp.id('e_marked_ok')
                                                           and status = 'pending') then
      insert into pw_fail values (coalesce('[O1 the broadcast did not hold back the worker in process: ' || v || ']', '[platform_worker_clearance_regression.sql:O1b failure (message had a NULL part)]'));
    end if;
  end if;

  -- O2 a pending offer to the worker in process is refused with the reason, whoever writes it
  begin
    insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status)
    values (pg_temp.id('tp'), v_s2, pg_temp.id('e_marked_ip'), 'pending');
    insert into pw_fail values ('[O2 a pending offer was written for a worker the rule holds back]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot offer this shift: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[O2 refused for another reason: ' || sqlstate || ' ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:O2 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('O2');

  -- O3 an aged care offer to the same worker is not covered
  begin
    insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status)
    values (pg_temp.id('tp'), v_sa, pg_temp.id('e_marked_ip'), 'pending');
  exception when others then
    insert into pw_fail values (coalesce('[O3 an aged care offer was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:O3 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('O3');

  -- O4 the hourly sweep expires a pending offer the rule now holds back and keeps a good one: Lou's clearance runs to
  -- 15 January, and an offer for 20 January was made earlier (written as history, triggers off).
  set local session_replication_role = replica;
  insert into public.shift_offers (id, tenant_id, shift_id, offered_to_employee_id, status, offered_at, expires_at)
  values (v_o, pg_temp.id('tp'), v_s3, pg_temp.id('e_space_lapse'), 'pending', now(), now() + interval '2 days');
  set local session_replication_role = origin;
  begin
    perform public.expire_stale_shift_offers();
  exception when others then
    insert into pw_fail values (coalesce('[O4 the sweep failed: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:O4 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('O4');
  if not exists (select 1 from public.shift_offers where id = v_o and status = 'expired') then
    insert into pw_fail values ('[O4 the sweep left a pending offer the rule holds back]');
  end if;
  if not exists (select 1 from public.shift_offers where shift_id = v_s2 and offered_to_employee_id = pg_temp.id('e_marked_ok')
                                                     and status = 'pending') then
    insert into pw_fail values ('[O4b the sweep expired the cleared worker''s offer]');
  end if;

  -- O5 a swap onto the worker in process gives the reason; onto the cleared worker, none
  insert into pw_res values ('O5');
  v := public._swap_blocker(pg_temp.id('e_marked_ip'), v_s2, null);
  if v is null or v not like 'Mia Marked InProcess: from 1 January 2027%' then
    insert into pw_fail values (coalesce('[O5 swap onto the worker in process: ' || coalesce(v, 'no blocker') || ']', '[platform_worker_clearance_regression.sql:O5 failure (message had a NULL part)]'));
  end if;
  if public._swap_blocker(pg_temp.id('e_marked_ok'), v_s2, null) is not null then
    insert into pw_fail values ('[O5b a swap onto the cleared worker was blocked]');
  end if;

  -- O6 the client portal's re-offer passes over the worker in process even though they know the client best (a
  -- completed visit with Paula in December, written as history)
  set local session_replication_role = replica;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_marked_ip'), date '2026-12-20', '09:00', '11:00', 'completed');
  update public.employees set onboarding_status = 'approved'   -- the re-offer considers onboarded workers only
   where id in (pg_temp.id('e_marked_ip'), pg_temp.id('e_marked_ok'), pg_temp.id('e_space_ok'));
  set local session_replication_role = origin;
  begin
    v_pick := public._mportal_offer_next(v_s1, pg_temp.id('p_mgr'));
    if v_pick is null or public._platform_offer_gap(v_pick, v_s1) is not null then
      insert into pw_fail values (coalesce('[O6 the client portal re-offer picked ' || coalesce(v_pick::text, 'nobody') || ']', '[platform_worker_clearance_regression.sql:O6 failure (message had a NULL part)]'));
    end if;
  exception when others then
    insert into pw_fail values (coalesce('[O6 the client portal re-offer failed: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:O6b failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('O6');

  -- O7 roster fill suggestions use the rule (they look only 14 days ahead of today, so this pins the text)
  insert into pw_res values ('O7');
  if pg_get_functiondef('public.suggest_roster_fills()'::regprocedure) not like '%public._platform_offer_gap(e.id, rec.id)%' then
    insert into pw_fail values ('[O7 suggest_roster_fills does not apply the platform rule]');
  end if;
end $$;

-- ---- B (C17B): supports recorded after the fact, umbrella registration -------------------------------------------
-- Record a support on p_day as delivered (a shift inserted as completed, 09:00-10:00) and check it is allowed or
-- refused by the platform rule.
create function pg_temp.b_complete(p_label text, p_emp text, p_day date, p_allowed boolean) returns void language plpgsql as $f$
begin
  insert into pw_res values (p_label);
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id(p_emp), p_day, '09:00', '10:00', 'completed');
    if not p_allowed then
      insert into pw_fail values ('[' || p_label || ': recorded as delivered, wanted refused]');
    end if;
  exception when others then
    if p_allowed or sqlstate <> '23514' or sqlerrm not like 'Cannot record this shift as delivered: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[' || p_label || ': ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:b_complete failure (message had a NULL part)]'));
    end if;
  end;
end $f$;

-- Rae was cleared on 2 January (history) and her record now reads "in process" for a renewal recorded on 25 January;
-- Hal was cleared on 2 January until 10 January. U2 declared itself registered under the platform's umbrella without
-- verification; U3's registration is verified.
do $$
declare v_s uuid; v_tz text;
begin
  set local session_replication_role = replica;
  insert into pw_ids values ('e_renew', gen_random_uuid()), ('e_hist', gen_random_uuid()), ('tu2', gen_random_uuid()),
                            ('tu3', gen_random_uuid()), ('e_u2', gen_random_uuid()), ('e_u3', gen_random_uuid()),
                            ('e_late', gen_random_uuid()), ('e_tz', gen_random_uuid()), ('e_new', gen_random_uuid());
  v_tz := public.tenant_tz(pg_temp.id('tp'));
  insert into public.tenants (id, name, slug) values
    (pg_temp.id('tu2'), 'PW Umbrella Unverified', 'pw-u2-' || substr(md5(random()::text), 1, 10)),
    (pg_temp.id('tu3'), 'PW Umbrella Verified', 'pw-u3-' || substr(md5(random()::text), 1, 10));
  insert into public.employees (id, tenant_id, full_name, is_active, platform_worker) values
    (pg_temp.id('e_renew'), pg_temp.id('tp'), 'Rae Renewing', true, true),
    (pg_temp.id('e_hist'), pg_temp.id('tp'), 'Hal History', true, true),
    (pg_temp.id('e_u2'), pg_temp.id('tu2'), 'Ursa Unverified', true, false),
    (pg_temp.id('e_u3'), pg_temp.id('tu3'), 'Vera Verified', true, false),
    (pg_temp.id('e_late'), pg_temp.id('tp'), 'Gus Granted', true, true),
    (pg_temp.id('e_tz'), pg_temp.id('tp'), 'Tia Timezone', true, true),
    (pg_temp.id('e_new'), pg_temp.id('tp'), 'Noa NewRecord', true, true);
  insert into public.screening_records (tenant_id, employee_id, state) values
    (pg_temp.id('tp'), pg_temp.id('e_renew'), 'in_process_s14'), (pg_temp.id('tp'), pg_temp.id('e_hist'), 'in_process_s14'),
    (pg_temp.id('tu2'), pg_temp.id('e_u2'), 'in_process_s14'), (pg_temp.id('tu3'), pg_temp.id('e_u3'), 'in_process_s14');
  -- Gus: in process from 2 January, cleared on 20 January (today's record cleared). Tia: cleared at 23:30 on 10 January,
  -- in process at 00:30 on 11 January (local time). Noa: a clearance first entered on 20 January, with no history.
  insert into public.screening_records (tenant_id, employee_id, state, check_number, expiry_date, created_at) values
    (pg_temp.id('tp'), pg_temp.id('e_late'), 'cleared', 'C-G', date '2099-12-31', now()),
    (pg_temp.id('tp'), pg_temp.id('e_tz'), 'in_process_s14', null, null, now()),
    (pg_temp.id('tp'), pg_temp.id('e_new'), 'cleared', 'C-N', date '2099-12-31', (date '2027-01-20' + time '10:00') at time zone v_tz);
  insert into public.screening_record_events (tenant_id, employee_id, screening_record_id, from_state, to_state, check_number, expiry_date, recorded_at)
  select r.tenant_id, r.employee_id, r.id, x.from_state, x.to_state, x.check_number, x.expiry_date, x.recorded_at
    from public.screening_records r
    join (values ('e_renew', null, 'cleared', 'C-R', date '2099-12-31', timestamptz '2027-01-02 10:00+11'),
                 ('e_renew', 'cleared', 'in_process_s14', null, null::date, timestamptz '2027-01-25 10:00+11'),
                 ('e_hist', null, 'cleared', 'C-H', date '2027-01-10', timestamptz '2027-01-02 10:00+11'),
                 ('e_late', null, 'in_process_s14', null, null, timestamptz '2027-01-02 10:00+11'),
                 ('e_late', 'in_process_s14', 'cleared', 'C-G', date '2099-12-31', timestamptz '2027-01-20 10:00+11'),
                 ('e_tz', null, 'cleared', 'C-T', date '2099-12-31', (date '2027-01-10' + time '23:30') at time zone v_tz),
                 ('e_tz', 'cleared', 'in_process_s14', null, null, (date '2027-01-11' + time '00:30') at time zone v_tz))
         as x(k, from_state, to_state, check_number, expiry_date, recorded_at) on r.employee_id = pg_temp.id(x.k);
  insert into public.tenant_registrations (tenant_id, program, status, umbrella_tenant_id, registration_number, verified_at) values
    (pg_temp.id('tu2'), 'ndis', 'registered', pg_temp.id('tp'), '4-PW-UNVERIFIED', null),
    (pg_temp.id('tu3'), 'ndis', 'registered', pg_temp.id('tp'), '4-PW-VERIFIED', now());
  set local session_replication_role = origin;

  -- B1-B3, B6-B7 complete January shifts, which are in the future today: trg_client_shifts_completion_date is off
  -- (see T12) so they reach the rule they will meet once the day has passed.
  execute 'set constraints public.client_shift_worker_no_overlap immediate';
  alter table public.client_shifts disable trigger trg_client_shifts_completion_date;
  execute 'set constraints public.client_shift_worker_no_overlap deferred';

  -- B1 a support delivered while cleared is completed though today's record reads "in process"
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_renew'), date '2027-01-21', '09:00', '11:00', 'completed');
  exception when others then
    insert into pw_fail values (coalesce('[B1 a support delivered while cleared could not be completed: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:B1 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('B1');
  -- B2 one after the renewal was recorded as in process is refused
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_renew'), date '2027-01-27', '09:00', '11:00', 'completed');
    insert into pw_fail values ('[B2 a support after the clearance ended was recorded as delivered]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot record this shift as delivered: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[B2 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:B2 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('B2');
  -- B3 the history's clearance must still be in force on the day (Hal's ran to 10 January)
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_hist'), date '2027-01-21', '17:00', '19:00', 'completed');
    insert into pw_fail values ('[B3 a support after the recorded clearance expired was recorded as delivered]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot record this shift as delivered: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[B3 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:B3 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('B3');
  -- B6 a check-in row does not stand in for the day's clearance: it can be written ahead of the visit (here, as
  -- history, for a day after Rae's renewal was recorded as in process)
  set local session_replication_role = replica;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_renew'), date '2027-01-28', '09:00', '11:00', 'scheduled')
  returning id into v_s;
  insert into pw_ids values ('s_b6', v_s);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_renew'), v_s, timestamptz '2027-01-28 09:00+11');
  set local session_replication_role = origin;
  begin
    update public.client_shifts set status = 'completed' where id = pg_temp.id('s_b6');
    insert into pw_fail values ('[B6 a check-in row let a shift be recorded as delivered on a day the worker was not cleared]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot record this shift as delivered: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[B6 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:B6 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('B6');
  -- B9 a clearance recorded on 20 January does not cover a support on 10 January (Gus was in process then); B9b it
  -- covers one on 22 January
  perform pg_temp.b_complete('B9 a support before the clearance was recorded', 'e_late', date '2027-01-10', false);
  perform pg_temp.b_complete('B9b a support after it', 'e_late', date '2027-01-22', true);
  -- B10 the day ends at midnight in the organisation's time zone: Tia was cleared until 00:30 on 11 January (local)
  perform pg_temp.b_complete('B10 a support on the last day of the clearance', 'e_tz', date '2027-01-10', true);
  perform pg_temp.b_complete('B10b a support on the next day', 'e_tz', date '2027-01-11', false);
  -- B11 a clearance entered on 20 January with nothing on record before it covers an earlier day (late data entry;
  -- B9 is the case with something contrary on record by then)
  perform pg_temp.b_complete('B11 a support before a late-entered clearance', 'e_new', date '2027-01-14', true);
  execute 'set constraints public.client_shift_worker_no_overlap immediate';
  alter table public.client_shifts enable trigger trg_client_shifts_completion_date;
  execute 'set constraints public.client_shift_worker_no_overlap deferred';

  -- B4 a check-in row written already checked out (manual timesheet approval) is judged by the day's clearance;
  -- B5 a live check-in on the same day by today's record. Only this rule's trigger runs (see T8).
  v_tz := public.tenant_tz(pg_temp.id('tp'));
  alter table public.client_attendance disable trigger user;
  alter table public.client_attendance enable trigger attendance_platform_clearance;
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_renew'),
            (date '2027-01-21' + time '13:00') at time zone v_tz, (date '2027-01-21' + time '15:00') at time zone v_tz);
  exception when others then
    insert into pw_fail values (coalesce('[B4 an approved timesheet for a day the worker was cleared was refused: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:B4 failure (message had a NULL part)]'));
  end;
  insert into pw_res values ('B4');
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_renew'),
            (date '2027-01-27' + time '13:00') at time zone v_tz, (date '2027-01-27' + time '15:00') at time zone v_tz);
    insert into pw_fail values ('[B4b an approved timesheet after the clearance ended was accepted]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot check in: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[B4b refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:B4b failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('B4b');
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
    values (pg_temp.id('tp'), pg_temp.id('c_p'), pg_temp.id('e_renew'), (date '2027-01-21' + time '16:00') at time zone v_tz);
    insert into pw_fail values ('[B5 a live check-in was judged by the history, not today''s record]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot check in: from 1 January 2027%' then
      insert into pw_fail values (coalesce('[B5 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:B5 failure (message had a NULL part)]'));
    end if;
  end;
  insert into pw_res values ('B5');
  alter table public.client_attendance enable trigger user;
end $$;

do $$
begin
  -- B8 an umbrella organisation that declared itself registered, unverified, still counts; a verified one does not
  perform pg_temp.check_gap('B8 an unverified registered umbrella organisation''s worker in process', 'e_u2', date '2027-01-01',
                            'from 1 January 2027 a worker providing NDIS supports through the Protector & Care platform');
  perform pg_temp.check_gap('B8b a verified registered organisation''s worker is not affected', 'e_u3', date '2027-01-01', '');
end $$;

-- ---- M: who sets the mark -----------------------------------------------------------------------------------------
do $$
declare upd text := 'update public.employees set platform_worker = %s where id = %L';
begin
  perform pg_temp.expect('M1 platform company_admin marks a worker', pg_temp.pw('p_admin', format(upd, 'true', pg_temp.id('e_own_ip'))), 'rows:1');
  perform pg_temp.check_gap('M1b which then needs a clearance in January', 'e_own_ip', date '2027-01-01', 'from 1 January 2027');
  perform pg_temp.expect('M2 platform manager clears it', pg_temp.pw('p_mgr', format(upd, 'false', pg_temp.id('e_own_ip'))), 'rows:1');
  perform pg_temp.expect('M3 platform_admin marks it', pg_temp.pw('plat', format(upd, 'true', pg_temp.id('e_own_ip'))), 'rows:1');
  perform pg_temp.expect('M4 a worker cannot unmark themselves', pg_temp.pw('p_worker', format(upd, 'true', pg_temp.id('e_self'))), 'err:');
  perform pg_temp.expect('M5 an auditor cannot', pg_temp.pw('p_auditor', format(upd, 'false', pg_temp.id('e_marked_ip'))), 'err:');
  perform pg_temp.expect('M6 subcontractor L''s admin cannot mark their worker', pg_temp.pw('l_admin', format(upd, 'true', pg_temp.id('e_legacy_ip'))), 'err:22023');
  perform pg_temp.expect('M7 O''s admin cannot mark their worker', pg_temp.pw('o_admin', format(upd, 'true', pg_temp.id('e_ord_ip'))), 'err:22023');
  perform pg_temp.expect('M8 a platform admin cannot mark a worker outside the platform', pg_temp.pw('plat', format(upd, 'true', pg_temp.id('e_ord_ip'))), 'rows:0');
  -- The service role (no session) can.
  update public.employees set platform_worker = false where id = pg_temp.id('e_own_ip');
  insert into pw_res values ('M9');
  if (select platform_worker from public.employees where id = pg_temp.id('e_own_ip')) then
    insert into pw_fail values ('[M9 the service role could not clear the mark]');
  end if;
  -- Nobody, not even the owner, marks a worker of another organisation.
  begin
    update public.employees set platform_worker = true where id = pg_temp.id('e_ord_ip');
    insert into pw_fail values ('[M10 a worker outside the platform organisation was marked]');
  exception when others then
    if sqlstate <> '22023' then insert into pw_fail values (coalesce('[M10 refused for another reason: ' || sqlerrm || ']', '[platform_worker_clearance_regression.sql:239 failure (message had a NULL part)]')); end if;
  end;
  insert into pw_res values ('M10');
  if (select platform_worker from public.employees where id = pg_temp.id('e_marked_ip')) is not true then
    insert into pw_fail values ('[M11 a refused attempt cleared Mia''s mark]');
  end if;
  -- Adding a worker already marked: the same guard.
  perform pg_temp.expect('M12 O''s admin cannot add a marked worker',
    pg_temp.pw('o_admin', format('insert into public.employees (tenant_id, full_name, platform_worker) values (%L, %L, true)', pg_temp.id('to'), 'Ola Added')), 'err:22023');
  perform pg_temp.expect('M13 platform staff add a marked worker',
    pg_temp.pw('p_admin', format('insert into public.employees (tenant_id, full_name, platform_worker) values (%L, %L, true)', pg_temp.id('tp'), 'Ivy Added')), 'rows:1');
end $$;

-- ---- R: the staff view --------------------------------------------------------------------------------------------
do $$
declare v text;
begin
  v := pg_temp.pw('p_admin', 'select string_agg(full_name || ''='' || ready::text, '','' order by full_name) from public.platform_worker_clearance()');
  perform pg_temp.expect('R1 platform staff see their platform workers', v, 'ok:');
  if v not like '%Sam Space InProcess=false%' or v not like '%Mia Marked InProcess=false%' or v not like '%Cleo Space Cleared=true%'
     or v not like '%Max Marked Cleared=true%' or v not like '%Pia Provider InProcess=false%'
     or v like '%Oli Own%' or v like '%Lena%' or v like '%Ora%' or v like '%Ezra%' then
    insert into pw_fail values (coalesce('[R1b wrong list for the platform: ' || v || ']', '[platform_worker_clearance_regression.sql:253 failure (message had a NULL part)]'));
  end if;
  v := pg_temp.pw('l_admin', 'select string_agg(full_name || ''='' || ready::text, '','') from public.platform_worker_clearance()');
  perform pg_temp.expect('R2 subcontractor L sees its worker is not ready', v, 'ok:Lena Legacy InProcess=false');
  perform pg_temp.expect('R3 an ordinary provider has none', pg_temp.pw('o_admin', 'select count(*)::text from public.platform_worker_clearance()'), 'ok:0');
  perform pg_temp.expect('R4 a worker is refused', pg_temp.pw('p_worker', 'select count(*)::text from public.platform_worker_clearance()'), 'err:42501');
  perform pg_temp.expect('R5 an auditor is refused', pg_temp.pw('p_auditor', 'select count(*)::text from public.platform_worker_clearance()'), 'err:42501');
  perform pg_temp.expect('R6 anon is refused', pg_temp.pw('anon', 'select count(*)::text from public.platform_worker_clearance()'), 'err:42501');
  v := pg_temp.pw('p_admin', 'select string_agg(full_name, '','') from public.platform_worker_clearance(date ''2026-12-31'') where not ready');
  insert into pw_res values ('R7');
  if v is null or v not like '%Bo Space Barred%' or v like '%Sam Space%' or v like '%Nia Space%' or v like '%Mia Marked%' or v like '%Lou Space%' then
    insert into pw_fail values (coalesce('[R7 on 31 December only the barred worker is held back, got: ' || v || ']', '[platform_worker_clearance_regression.sql:262 failure (message had a NULL part)]'));
  end if;
end $$;

-- ---- P: the in-place patches also apply to functions stored with CRLF line endings --------------------------------
-- Production's copies of many functions carry CRLF; the migration normalises each fetched definition to LF before it
-- counts and applies its patches. Here broadcast_shift_offer and _roster_flags are put back as they were before the
-- migration, stored with CRLF, and the migration's patch steps are run on them again (the same statements as its two
-- DO blocks; keep them in step): each must apply, and give back exactly the function the migration produced.
do $$
declare
  r record; d text; n int; d0 text; later boolean;
  b constant text := 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)';
  rf constant text := 'public._roster_flags(uuid,date)';
  p2 constant text := E'    -- the platform clearance rule (20261223235300): a worker it holds back is not offered the shift\n'
                   || E'    if public._platform_offer_gap(e, p_shift_id) is not null then v_held := v_held + 1; continue; end if;\n';
  g_old constant text := 'public.worker_compliance_gap(w.employee_id, w.shift_date)';
  g_new constant text := 'coalesce(public.worker_compliance_gap(w.employee_id, w.shift_date), public._platform_shift_gap(w.id))';
begin
  -- broadcast_shift_offer, unpatched, stored with CRLF. A later migration's in-place patch of this function
  -- (20261224112800, banning orders, with its skip line as 20261226045400 left it) is undone first, so the body is the one
  -- this migration patched, and redone after.
  d0 := pg_get_functiondef(b::regprocedure);
  later := position('v_banned int := 0;' in d0) > 0;
  d := replace(d0, E'    -- a banning order in force (20261224112800): not offered\n'
                   || E'    if coalesce(public._banning_order_gap(e, s.shift_date), public._banning_order_gap(e, (now() at time zone public.tenant_tz(v_tenant))::date)) is not null then v_banned := v_banned + 1; continue; end if;\n', '');
  d := replace(d, 'v_expires timestamptz; v_banned int := 0;', 'v_expires timestamptz;');
  d := replace(d, 'jsonb_build_object(''held_back_banned'', v_banned, ''offered'', v_n, ', 'jsonb_build_object(''offered'', v_n, ');
  d := replace(d, 'v_expires timestamptz; v_held int := 0;', 'v_expires timestamptz;');
  d := replace(d, p2, '');
  d := replace(d, 'jsonb_build_object(''offered'', v_n, ''expires_at'', v_expires, ''held_back'', v_held)',
                  'jsonb_build_object(''offered'', v_n, ''expires_at'', v_expires)');
  execute replace(d, E'\n', E'\r\n');
  insert into pw_res values ('P1');
  if position(E'\r' in (select p.prosrc from pg_proc p where p.oid = b::regprocedure)) = 0 then
    insert into pw_fail values ('[P1 the unpatched broadcast_shift_offer was not stored with CRLF]');
  end if;
  -- the migration's section 3b loop, for this function's three patches
  for r in
    select * from (values
      (1, b, 'v_expires timestamptz;', 'v_expires timestamptz; v_held int := 0;', 1),
      (2, b, E'and o.offered_to_employee_id = e and o.status = ''pending'');\n',
             E'and o.offered_to_employee_id = e and o.status = ''pending'');\n' || p2, 1),
      (3, b, 'jsonb_build_object(''offered'', v_n, ''expires_at'', v_expires)',
             'jsonb_build_object(''offered'', v_n, ''expires_at'', v_expires, ''held_back'', v_held)', 2)
    ) as t(ord, sig, old, new, want)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    if n <> r.want then
      insert into pw_fail values (coalesce('[P2 patch ' || r.ord || ' matched ' || n || ' time(s) on the CRLF copy, wanted ' || r.want || ']',
                                           '[platform_worker_clearance_regression.sql:P2 failure (message had a NULL part)]'));
      exit;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
  if later then   -- 20261224112800's patch again, with its skip line as 20261226045400 leaves it
    d := replace(pg_get_functiondef(b::regprocedure), E'\r\n', E'\n');
    d := replace(d, 'v_expires timestamptz;', 'v_expires timestamptz; v_banned int := 0;');
    d := replace(d, E'    continue when not exists (select 1 from public.employees emp where emp.id = e and emp.tenant_id = v_tenant);\n',
                    E'    continue when not exists (select 1 from public.employees emp where emp.id = e and emp.tenant_id = v_tenant);\n'
                    || E'    -- a banning order in force (20261224112800): not offered\n'
                    || E'    if coalesce(public._banning_order_gap(e, s.shift_date), public._banning_order_gap(e, (now() at time zone public.tenant_tz(v_tenant))::date)) is not null then v_banned := v_banned + 1; continue; end if;\n');
    d := replace(d, 'jsonb_build_object(''offered'', v_n, ', 'jsonb_build_object(''held_back_banned'', v_banned, ''offered'', v_n, ');
    execute d;
  end if;
  insert into pw_res values ('P2');
  if pg_get_functiondef(b::regprocedure) is distinct from d0 then
    insert into pw_fail values ('[P2 the patched CRLF copy of broadcast_shift_offer differs from the migration''s result]');
  end if;

  -- _roster_flags, unpatched, stored with CRLF; then the migration's _roster_flags block
  d0 := pg_get_functiondef(rf::regprocedure);
  execute replace(replace(d0, g_new, g_old), E'\n', E'\r\n');
  insert into pw_res values ('P3');
  if position(E'\r' in (select p.prosrc from pg_proc p where p.oid = rf::regprocedure)) = 0 then
    insert into pw_fail values ('[P3 the unpatched _roster_flags was not stored with CRLF]');
  end if;
  d := replace(pg_get_functiondef(rf::regprocedure), E'\r\n', E'\n');
  select count(*) into n from regexp_matches(d, 'public\.worker_compliance_gap\(w\.employee_id, w\.shift_date\)', 'g');
  insert into pw_res values ('P4');
  if n <> 2 then
    insert into pw_fail values (coalesce('[P4 the _roster_flags patch matched ' || n || ' time(s) on the CRLF copy, wanted 2]',
                                         '[platform_worker_clearance_regression.sql:P4 failure (message had a NULL part)]'));
  else
    execute replace(d, g_old, g_new);
    if pg_get_functiondef(rf::regprocedure) is distinct from d0 then
      insert into pw_fail values ('[P4 the patched CRLF copy of _roster_flags differs from the migration''s result]');
    end if;
  end if;
end $$;

-- ---- K: closed predicates -----------------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['public._works_through_platform(uuid)', 'public.worker_compliance_gap(uuid,date)',
                           'public._platform_clearance_gap(uuid,date)', 'public._platform_shift_gap(uuid)', 'public._support_is_ndis(uuid,text)',
                           'public._platform_offer_gap(uuid,uuid)', 'public.tg_shift_offers_platform_clearance()',
                           'public._platform_clearance_gap_on_day(uuid,date)']
  loop
    if has_function_privilege('authenticated', f, 'EXECUTE') or has_function_privilege('anon', f, 'EXECUTE') then
      insert into pw_fail values (coalesce('[K1 a client role can run ' || f || ']', '[platform_worker_clearance_regression.sql:272 failure (message had a NULL part)]'));
    end if;
  end loop;
  if has_function_privilege('anon', 'public.platform_worker_clearance(date)', 'EXECUTE') then
    insert into pw_fail values ('[K2 anon can run platform_worker_clearance]');
  end if;
  insert into pw_res values ('K1'), ('K2');
end $$;

do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from pw_fail loop
    fails := fails || coalesce(r.msg || ' ', '[platform_worker_clearance_regression.sql:284 failure (message had a NULL part)]');
  end loop;
  select count(*) into n from pw_res;
  if n < 90 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[platform_worker_clearance_regression.sql:288 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'platform worker clearance regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'platform worker clearance regression PASS (% probes)', n;
end $$;

rollback;
