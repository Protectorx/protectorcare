-- 20261224112800_platform_banning_order_checks: register checks against three registers (NDIS Act; aged care Register
-- of banning orders under the Aged Care Act 2024; ACQSC Act 2018 orders), whether a banning order is in force, and a
-- worker with one in force not offered or rostered. Runs in CI against a database built from migrations; everything is
-- rolled back.
--
-- Pins:
--   W   record_register_check takes the register: an aged care register lists banning orders only (no other action
--       type, no infringements); a found banning order is in force unless staff say otherwise; in force is said only
--       with a banning order; a correction is of the same register; unknown registers refused
--   C   the current check is per register: three registers give three current checks; reminders go out per register
--   G   _banning_order_gap: the reason for a worker with an order in force (each Act), none for a clean worker, one
--       whose order is not in force, or one whose later check found nothing; worker_compliance_gap puts it first
--   B   rostering a worker with an order in force is refused; a pending offer to them is refused; a broadcast skips
--       them and says how many; recording an order in force withdraws their pending offers
--   D   worker_banning_order_checks: office staff, the participant, their family and their assigned coordinator see the
--       three results for the worker on a visit (or the one it is being offered to); another participant, another
--       client's coordinator, a worker, another organisation and anon are refused; no worker, no results
--   F   (review round 1) the new columns are append-only; the latest check on or before the day decides, and a check
--       made today counts at once; a worker rostered before the order cannot start the shift or check in, and the
--       office is told how many shifts to reassign; a swap onto them gives the reason; lifting an order is told; a
--       backdated order does not withdraw offers while a later clean check stands; auditors, ended coordinator
--       assignments and revoked family access are refused the display
--   Q   (Q22) a record that is not a banning order in force (a compliance notice, an order no longer in force) only
--       warns: the worker is still rostered
--   K   the new predicate is closed to client roles; record_register_check is closed to anon

\set ON_ERROR_STOP on
begin;

create temp table bo_ids (k text primary key, v uuid not null) on commit drop;
create temp table bo_fail (msg text not null) on commit drop;
create temp table bo_res (probe text not null) on commit drop;

create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from bo_ids where k = p_k $$;

create function pg_temp.bo(p_who text, p_sql text) returns text language plpgsql as $f$
declare v text; n bigint; v_state text; v_msg text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p_who), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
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
  insert into bo_res values (p_label);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into bo_fail values (coalesce('[' || p_label || ' expected ' || p_prefix || ', got ' || p_got || ']',
                                         '[platform_banning_orders_regression.sql:expect failure (message had a NULL part)]'));
  end if;
end $f$;

-- A check of a worker by the admin: register, result, action types, in force (SQL text for pg_temp.bo).
create function pg_temp.chk(p_worker text, p_register text, p_result text, p_types text default '{}',
                            p_in_force text default 'null', p_checked text default 'current_date',
                            p_supersedes text default null, p_infringements boolean default false) returns text language sql as $f$
  select format('select public.record_register_check(''worker'', %L::uuid, %L, %s, %L, %s + 90, %L::text[], %L::boolean, %L, %s, %L, %s)::text',
                pg_temp.id(p_worker), 'Searched ' || p_worker, p_checked, p_result, p_checked, p_types, p_infringements,
                case when p_result = 'record_found' then 'Order found on the register' end,
                coalesce(quote_literal(pg_temp.id(p_supersedes)) || '::uuid', 'null'), p_register, p_in_force);
$f$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare k text; t uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into bo_ids values ('t', t);
  insert into public.tenants (id, name, slug) values (t, 'BO Provider', 'bo-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['admin', 'mgr']
  loop
    insert into bo_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.id(k), 'authenticated', 'authenticated', k || '-' || pg_temp.id(k) || '@bo.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id(k), t, k)
    on conflict (id) do update set tenant_id = t;
  end loop;
  insert into public.user_roles (user_id, role) values (pg_temp.id('admin'), 'company_admin'), (pg_temp.id('mgr'), 'manager');
  foreach k in array array['w_clean', 'w_ndis', 'w_aged', 'w_old', 'w_lapsed', 'w_lifted', 'w_offer', 'w_due',
                            'w_recheck', 'w_today', 'w_upcoming', 'w_backdated', 'w_corrected', 'w_notice']
  loop
    insert into bo_ids values (k, gen_random_uuid());
  end loop;
  insert into public.employees (id, tenant_id, full_name, is_active) values
    (pg_temp.id('w_clean'), t, 'Cara Clean', true),
    (pg_temp.id('w_ndis'), t, 'Ned NdisBan', true),
    (pg_temp.id('w_aged'), t, 'Ada AgedBan', true),
    (pg_temp.id('w_old'), t, 'Otto OldActBan', true),
    (pg_temp.id('w_lapsed'), t, 'Lee LapsedBan', true),
    (pg_temp.id('w_lifted'), t, 'Liv Lifted', true),
    (pg_temp.id('w_offer'), t, 'Oz OfferedThenBanned', true),
    (pg_temp.id('w_due'), t, 'Dee DueAgain', true),
    (pg_temp.id('w_recheck'), t, 'Rex Rechecked', true),
    (pg_temp.id('w_today'), t, 'Tom Today', true),
    (pg_temp.id('w_upcoming'), t, 'Uma Upcoming', true),
    (pg_temp.id('w_backdated'), t, 'Bea Backdated', true),
    (pg_temp.id('w_corrected'), t, 'Cy Corrected', true),
    (pg_temp.id('w_notice'), t, 'Nan Noticed', true);
  insert into bo_ids values ('c', gen_random_uuid()), ('s_open', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, segment, status) values (pg_temp.id('c'), t, 'Pat Participant', 'ndis', 'active');
  insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('s_open'), t, pg_temp.id('c'), current_date + 10, '09:00', '11:00', 'scheduled');
  insert into bo_ids values ('s_uma', gen_random_uuid()), ('s_bea_open', gen_random_uuid());
  -- Uma is already rostered (before any order); Bea has a pending offer
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s_uma'), t, pg_temp.id('c'), pg_temp.id('w_upcoming'), current_date + 5, '13:00', '14:00', 'scheduled'),
    (pg_temp.id('s_bea_open'), t, pg_temp.id('c'), null, current_date + 6, '13:00', '14:00', 'scheduled');
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at)
  values (t, pg_temp.id('s_bea_open'), pg_temp.id('w_backdated'), 'pending', now());
  set local session_replication_role = origin;
end $$;

-- ---- W: writing checks against each register ---------------------------------------------------------------------
do $$
declare v text;
begin
  perform pg_temp.expect('W1 a clean NDIS Act check', pg_temp.bo('admin', pg_temp.chk('w_clean', 'ndis_act', 'no_record')), 'ok:');
  perform pg_temp.expect('W1b a clean Aged Care Act 2024 check', pg_temp.bo('admin', pg_temp.chk('w_clean', 'aged_care_act_2024', 'no_record')), 'ok:');
  perform pg_temp.expect('W1c a clean ACQSC Act 2018 check', pg_temp.bo('admin', pg_temp.chk('w_clean', 'acqsc_act_2018', 'no_record')), 'ok:');
  perform pg_temp.expect('W2 an unknown register refused', pg_temp.bo('admin', pg_temp.chk('w_clean', 'state_register', 'no_record')), 'err:22023');
  perform pg_temp.expect('W3 an aged care register lists banning orders only',
    pg_temp.bo('admin', pg_temp.chk('w_aged', 'aged_care_act_2024', 'record_found', '{compliance_notice}')), 'err:22023');
  perform pg_temp.expect('W3b and no infringement notices',
    pg_temp.bo('admin', pg_temp.chk('w_aged', 'aged_care_act_2024', 'no_record', '{}', 'null', 'current_date', null, true)), 'err:22023');
  perform pg_temp.expect('W4 in force said without a banning order refused',
    pg_temp.bo('admin', pg_temp.chk('w_ndis', 'ndis_act', 'record_found', '{compliance_notice}', 'true')), 'err:22023');
  -- the orders
  perform pg_temp.expect('W5 an NDIS banning order (in force by default)',
    pg_temp.bo('admin', pg_temp.chk('w_ndis', 'ndis_act', 'record_found', '{banning_order}')), 'ok:');
  insert into bo_res values ('W5b');
  if (select banning_order_in_force from public.register_checks where employee_id = pg_temp.id('w_ndis') order by recorded_at desc limit 1) is not true then
    insert into bo_fail values ('[W5b a found banning order was not taken as in force]');
  end if;
  perform pg_temp.expect('W6 an Aged Care Act 2024 banning order',
    pg_temp.bo('admin', pg_temp.chk('w_aged', 'aged_care_act_2024', 'record_found', '{banning_order}', 'true')), 'ok:');
  perform pg_temp.expect('W7 an ACQSC Act 2018 banning order',
    pg_temp.bo('mgr', pg_temp.chk('w_old', 'acqsc_act_2018', 'record_found', '{banning_order}', 'true')), 'ok:');
  perform pg_temp.expect('W8 a banning order no longer in force',
    pg_temp.bo('admin', pg_temp.chk('w_lapsed', 'aged_care_act_2024', 'record_found', '{banning_order}', 'false')), 'ok:');
  -- a correction is of the same register
  v := pg_temp.bo('admin', pg_temp.chk('w_lifted', 'ndis_act', 'record_found', '{banning_order}', 'true', 'current_date - 30'));
  insert into bo_ids values ('chk_lifted', substr(v, 4)::uuid);
  perform pg_temp.expect('W9 a correction against another register refused',
    pg_temp.bo('admin', pg_temp.chk('w_lifted', 'aged_care_act_2024', 'no_record', '{}', 'null', 'current_date', 'chk_lifted')), 'err:22023');
end $$;

-- ---- W10: the new columns are append-only too ---------------------------------------------------------------------
do $$
begin
  insert into bo_res values ('W10');
  begin
    update public.register_checks set banning_order_in_force = false where employee_id = pg_temp.id('w_ndis');
    insert into bo_fail values ('[W10 a banning order was set to not in force by an update]');
  exception when others then
    if sqlerrm not like 'register_checks is append-only%' then
      insert into bo_fail values (coalesce('[W10 refused for another reason: ' || sqlerrm || ']', '[W10]'));
    end if;
  end;
end $$;

-- ---- C: current checks and reminders, per register ---------------------------------------------------------------
do $$
declare n int; reg text;
begin
  insert into bo_res values ('C1');
  select count(*) into n from public._register_checks_current() c where c.employee_id = pg_temp.id('w_clean');
  if n <> 3 then insert into bo_fail values (coalesce('[C1 the clean worker has ' || n || ' current checks, wanted 3]', '[C1]')); end if;
  -- Dee's three checks were made 95 days ago and fell due 5 days ago: one reminder each
  foreach reg in array array['ndis_act', 'aged_care_act_2024', 'acqsc_act_2018'] loop
    perform pg_temp.expect('C2 an overdue check (' || reg || ')', pg_temp.bo('admin', pg_temp.chk('w_due', reg, 'no_record', '{}', 'null', 'current_date - 95')), 'ok:');
  end loop;
  perform public.remind_register_rechecks();
  insert into bo_res values ('C2b');
  select count(*) into n from public.register_check_reminders m join public.register_checks r on r.id = m.check_id
   where r.employee_id = pg_temp.id('w_due');
  if n <> 3 then insert into bo_fail values (coalesce('[C2b ' || n || ' reminders for the three overdue registers, wanted 3]', '[C2b]')); end if;
  insert into bo_res values ('C2c');
  if not exists (select 1 from public.notifications where title like 'Aged care Register of banning orders (Aged Care Act 2024) recheck due: Dee DueAgain%') then
    insert into bo_fail values ('[C2c the reminder does not name the aged care register]');
  end if;
end $$;

-- ---- G: the predicate ---------------------------------------------------------------------------------------------
do $$
declare v text;
begin
  insert into bo_res values ('G1');
  if public._banning_order_gap(pg_temp.id('w_clean'), current_date) is not null then insert into bo_fail values ('[G1 a clean worker has a banning order gap]'); end if;
  insert into bo_res values ('G2');
  v := public._banning_order_gap(pg_temp.id('w_ndis'), current_date);
  if v is null or v not like 'a banning order is in force against the worker (NDIS Commission register%' then
    insert into bo_fail values (coalesce('[G2 NDIS ban: ' || coalesce(v, 'none') || ']', '[G2]'));
  end if;
  insert into bo_res values ('G3');
  v := public._banning_order_gap(pg_temp.id('w_aged'), current_date);
  if v is null or v not like 'a banning order is in force against the worker (Aged care Register of banning orders (Aged Care Act 2024)%' then
    insert into bo_fail values (coalesce('[G3 Aged Care Act 2024 ban: ' || coalesce(v, 'none') || ']', '[G3]'));
  end if;
  insert into bo_res values ('G4');
  if public._banning_order_gap(pg_temp.id('w_old'), current_date) is null then insert into bo_fail values ('[G4 an ACQSC Act 2018 ban has no gap]'); end if;
  insert into bo_res values ('G5');
  if public._banning_order_gap(pg_temp.id('w_lapsed'), current_date) is not null then insert into bo_fail values ('[G5 an order no longer in force blocks]'); end if;
  -- a day before the check that found the order is not refused by it
  insert into bo_res values ('G6');
  if public._banning_order_gap(pg_temp.id('w_lifted'), current_date - 31) is not null then insert into bo_fail values ('[G6 the order blocks a day before it was found]'); end if;
  insert into bo_res values ('G7');
  if public._banning_order_gap(pg_temp.id('w_lifted'), current_date) is null then insert into bo_fail values ('[G7 Liv''s order found 30 days ago does not block]'); end if;
  -- a later check that finds nothing lifts it
  perform pg_temp.expect('G8 a later NDIS check finds nothing', pg_temp.bo('admin', pg_temp.chk('w_lifted', 'ndis_act', 'no_record')), 'ok:');
  insert into bo_res values ('G8b');
  if public._banning_order_gap(pg_temp.id('w_lifted'), current_date) is not null then insert into bo_fail values ('[G8b a later clean check did not lift the order]'); end if;
  -- G10 the latest check on or before the day decides: Rex's order found 20 days ago, rechecked 5 days ago, blocks a
  -- day 10 days ago
  perform pg_temp.expect('G10 an order found 20 days ago', pg_temp.bo('admin', pg_temp.chk('w_recheck', 'ndis_act', 'record_found', '{banning_order}', 'true', 'current_date - 20')), 'ok:');
  perform pg_temp.expect('G10b and rechecked 5 days ago', pg_temp.bo('admin', pg_temp.chk('w_recheck', 'ndis_act', 'record_found', '{banning_order}', 'true', 'current_date - 5')), 'ok:');
  insert into bo_res values ('G10c');
  if public._banning_order_gap(pg_temp.id('w_recheck'), current_date - 10) is null then
    insert into bo_fail values ('[G10c a day between the two checks is not blocked]');
  end if;
  -- G11 a check made today (the organisation's day) counts for "today", which callers now ask for with no day (Q35:
  -- current_date is the UTC date, still yesterday in Australia until 10 or 11 am); it does not count for yesterday
  perform pg_temp.expect('G11 an order found today', pg_temp.bo('admin', format(
    'select public.record_register_check(''worker'', %L::uuid, ''Tom Today'', (now() at time zone public.tenant_tz(%L::uuid))::date, ''record_found'', (now() at time zone public.tenant_tz(%L::uuid))::date + 90, ''{banning_order}''::text[], false, ''Found today'', null, ''ndis_act'', true)::text',
    pg_temp.id('w_today'), pg_temp.id('t'), pg_temp.id('t'))), 'ok:');
  insert into bo_res values ('G11b');
  if public._banning_order_gap(pg_temp.id('w_today')) is null then
    insert into bo_fail values ('[G11b an order found today does not block today]');
  end if;
  insert into bo_res values ('G11c');
  if public._banning_order_gap(pg_temp.id('w_today'), (now() at time zone public.tenant_tz(pg_temp.id('t')))::date - 1) is not null then
    insert into bo_fail values ('[G11c an order found today blocks yesterday]');
  end if;
  -- G12 a correction (same register, same day) that finds nothing replaces the order
  v := pg_temp.bo('admin', pg_temp.chk('w_corrected', 'aged_care_act_2024', 'record_found', '{banning_order}'));
  insert into bo_ids values ('chk_cy', substr(v, 4)::uuid);
  perform pg_temp.expect('G12 the order is corrected to nothing found',
    pg_temp.bo('admin', pg_temp.chk('w_corrected', 'aged_care_act_2024', 'no_record', '{}', 'null', 'current_date', 'chk_cy')), 'ok:');
  insert into bo_res values ('G12b');
  if public._banning_order_gap(pg_temp.id('w_corrected'), current_date) is not null then
    insert into bo_fail values ('[G12b a corrected order still blocks]');
  end if;
  -- worker_compliance_gap puts it first
  insert into bo_res values ('G9');
  v := public.worker_compliance_gap(pg_temp.id('w_ndis'), current_date);
  if v is null or v not like 'a banning order is in force%' then insert into bo_fail values (coalesce('[G9 worker_compliance_gap: ' || coalesce(v, 'none') || ']', '[G9]')); end if;
  insert into bo_res values ('G9b');
  if public.worker_compliance_gap(pg_temp.id('w_clean'), current_date) is not null then insert into bo_fail values ('[G9b a clean worker has a compliance gap]'); end if;
end $$;

-- ---- B: rostering and offers --------------------------------------------------------------------------------------
do $$
declare v text; v_j jsonb;
begin
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ndis'), current_date + 3, '09:00', '11:00', 'scheduled');
    insert into bo_fail values ('[B1 a worker with a banning order in force was rostered]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%a banning order is in force against the worker%' then
      insert into bo_fail values (coalesce('[B1 refused for another reason: ' || sqlerrm || ']', '[B1]'));
    end if;
  end;
  insert into bo_res values ('B1');
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_clean'), current_date + 3, '09:00', '11:00', 'scheduled');
  exception when others then
    insert into bo_fail values (coalesce('[B2 a clean worker could not be rostered: ' || sqlerrm || ']', '[B2]'));
  end;
  insert into bo_res values ('B2');
  begin
    insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status)
    values (pg_temp.id('t'), pg_temp.id('s_open'), pg_temp.id('w_aged'), 'pending');
    insert into bo_fail values ('[B3 a pending offer was written for a worker with a banning order in force]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot offer this shift: a banning order is in force%' then
      insert into bo_fail values (coalesce('[B3 refused for another reason: ' || sqlerrm || ']', '[B3]'));
    end if;
  end;
  insert into bo_res values ('B3');
  v := pg_temp.bo('mgr', format('select public.broadcast_shift_offer(%L, array[%L, %L, %L]::uuid[])::text',
                                pg_temp.id('s_open'), pg_temp.id('w_clean'), pg_temp.id('w_old'), pg_temp.id('w_offer')));
  insert into bo_res values ('B4');
  if v not like 'ok:%' then
    insert into bo_fail values (coalesce('[B4 the broadcast failed: ' || v || ']', '[B4]'));
  else
    v_j := substr(v, 4)::jsonb;
    if v_j->>'offered' is distinct from '2' or v_j->>'held_back_banned' is distinct from '1'
       or exists (select 1 from public.shift_offers where shift_id = pg_temp.id('s_open') and offered_to_employee_id = pg_temp.id('w_old')) then
      insert into bo_fail values (coalesce('[B4 the broadcast did not hold back the banned worker: ' || v || ']', '[B4b]'));
    end if;
  end if;
  -- B5 recording an order in force withdraws the worker's pending offers
  perform pg_temp.expect('B5 an order found for a worker with a pending offer',
    pg_temp.bo('admin', pg_temp.chk('w_offer', 'aged_care_act_2024', 'record_found', '{banning_order}')), 'ok:');
  insert into bo_res values ('B5b');
  if exists (select 1 from public.shift_offers where offered_to_employee_id = pg_temp.id('w_offer') and status = 'pending') then
    insert into bo_fail values ('[B5b the banned worker''s pending offer was left open]');
  end if;
  insert into bo_res values ('B5c');
  if not exists (select 1 from public.shift_offers where offered_to_employee_id = pg_temp.id('w_clean') and status = 'pending') then
    insert into bo_fail values ('[B5c a clean worker''s offer was withdrawn]');
  end if;
end $$;

-- ---- D: display, to the people who see the worker on a visit -----------------------------------------------------
do $$
declare k text; t uuid := pg_temp.id('t'); o uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into bo_ids values ('o', o), ('c2', c2);
  insert into public.tenants (id, name, slug) values (o, 'BO Elsewhere', 'bo-o-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['part', 'fam', 'coord', 'coord_other', 'other_part', 'worker', 'admin_o', 'auditor', 'coord_ended', 'fam_revoked']
  loop
    insert into bo_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.id(k), 'authenticated', 'authenticated', k || '-' || pg_temp.id(k) || '@bo.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id(k), case when k = 'admin_o' then o else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.id('coord'), 'employee'), (pg_temp.id('coord_other'), 'employee'), (pg_temp.id('worker'), 'employee'),
    (pg_temp.id('admin_o'), 'company_admin'), (pg_temp.id('part'), 'client'), (pg_temp.id('other_part'), 'client'),
    (pg_temp.id('auditor'), 'auditor'), (pg_temp.id('coord_ended'), 'employee');
  update public.clients set user_id = pg_temp.id('part') where id = pg_temp.id('c');
  insert into public.clients (id, tenant_id, name, segment, status, user_id) values (c2, t, 'Quinn Other', 'ndis', 'active', pg_temp.id('other_part'));
  insert into public.family_portal_users (tenant_id, client_id, email, name, user_id, is_active, approval_status, revoked_at) values
    (t, pg_temp.id('c'), 'fam@bo.test', 'Fay Family', pg_temp.id('fam'), true, 'approved', null),
    (t, pg_temp.id('c'), 'gone@bo.test', 'Gil Gone', pg_temp.id('fam_revoked'), true, 'approved', now() - interval '1 day');
  insert into public.coordinator_designations (tenant_id, user_id) values
    (t, pg_temp.id('coord')), (t, pg_temp.id('coord_other')), (t, pg_temp.id('coord_ended'));
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date) values
    (t, pg_temp.id('coord'), pg_temp.id('c'), true, current_date - 30), (t, pg_temp.id('coord_other'), c2, true, current_date - 30),
    (t, pg_temp.id('coord_ended'), pg_temp.id('c'), false, current_date - 60),
    (t, pg_temp.id('coord_ended'), c2, true, current_date - 60);   -- still a coordinator, of another client
  insert into bo_ids values ('s_cara', gen_random_uuid()), ('s_ned', gen_random_uuid()), ('s_offer', gen_random_uuid()), ('s_empty', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s_cara'), t, pg_temp.id('c'), pg_temp.id('w_clean'), current_date + 20, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_ned'), t, pg_temp.id('c'), pg_temp.id('w_ndis'), current_date - 20, '09:00', '10:00', 'completed'),
    (pg_temp.id('s_offer'), t, pg_temp.id('c'), null, current_date + 21, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_empty'), t, pg_temp.id('c'), null, current_date + 22, '09:00', '10:00', 'scheduled');
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at)
  values (t, pg_temp.id('s_offer'), pg_temp.id('w_clean'), 'pending', now());
  set local session_replication_role = origin;
end $$;

create function pg_temp.seen(p_who text, p_shift text) returns text language sql as $f$
  select pg_temp.bo(p_who, format('select string_agg(register || ''='' || status, '','') from public.worker_banning_order_checks(%L::uuid)', pg_temp.id(p_shift)));
$f$;

do $$
declare clean constant text := 'ok:ndis_act=no_order_in_force,aged_care_act_2024=no_order_in_force,acqsc_act_2018=no_order_in_force';
        v text; v_state text;
begin
  perform pg_temp.expect('D1 office staff see the worker''s three results', pg_temp.seen('admin', 's_cara'), clean);
  perform pg_temp.expect('D2 the participant sees an order in force', pg_temp.seen('part', 's_ned'),
                         'ok:ndis_act=in_force,aged_care_act_2024=not_checked,acqsc_act_2018=not_checked');
  perform pg_temp.expect('D3 their family see it', pg_temp.seen('fam', 's_cara'), clean);
  perform pg_temp.expect('D4 their assigned coordinator sees it', pg_temp.seen('coord', 's_cara'), clean);
  perform pg_temp.expect('D5 another participant is refused', pg_temp.seen('other_part', 's_cara'), 'err:42501');
  perform pg_temp.expect('D6 a coordinator of another client is refused', pg_temp.seen('coord_other', 's_cara'), 'err:42501');
  perform pg_temp.expect('D7 a worker is refused', pg_temp.seen('worker', 's_cara'), 'err:42501');
  perform pg_temp.expect('D8 another organisation''s staff are refused', pg_temp.seen('admin_o', 's_cara'), 'err:42501');
  perform pg_temp.expect('D9 while being offered, the worker it is offered to', pg_temp.seen('part', 's_offer'), clean);
  perform pg_temp.expect('D10 no worker, no results', pg_temp.seen('part', 's_empty'), 'ok:');
  -- D11 anon cannot run it
  insert into bo_res values ('D11');
  perform set_config('role', 'anon', true);
  begin
    perform 1 from public.worker_banning_order_checks(pg_temp.id('s_cara'));
    insert into bo_fail values ('[D11 anon ran worker_banning_order_checks]');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state <> '42501' then insert into bo_fail values (coalesce('[D11 anon refused with ' || v_state || ']', '[D11]')); end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
end $$;

-- ---- B6-B11: shifts already rostered, swaps, notices, backdated checks ---------------------------------------------
do $$
declare v text; v_s uuid;
begin
  -- Uma's order is found after she was rostered: the office is told, and she cannot start or check in
  perform pg_temp.expect('B6 an order found for a rostered worker', pg_temp.bo('admin', pg_temp.chk('w_upcoming', 'ndis_act', 'record_found', '{banning_order}')), 'ok:');
  insert into bo_res values ('B6b');
  if not exists (select 1 from public.notifications where title like '%banning order is in force against Uma Upcoming%'
                  and message like '%1 upcoming shift is rostered to them: reassign it.%') then
    insert into bo_fail values ('[B6b the office was not told of the rostered shift to reassign]');
  end if;
  begin
    update public.client_shifts set status = 'in_progress' where id = pg_temp.id('s_uma');
    insert into bo_fail values ('[B7 a banned worker started a shift rostered earlier]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like 'Cannot start this shift: a banning order is in force%' then
      insert into bo_fail values (coalesce('[B7 refused for another reason: ' || sqlerrm || ']', '[B7]'));
    end if;
  end;
  insert into bo_res values ('B7');
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
    values (pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_upcoming'), pg_temp.id('s_uma'), now());
    insert into bo_fail values ('[B8 a banned worker checked in to a shift rostered earlier]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%a banning order is in force%' then
      insert into bo_fail values (coalesce('[B8 refused for another reason: ' || sqlerrm || ']', '[B8]'));
    end if;
  end;
  insert into bo_res values ('B8');
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
    values (pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_upcoming'), now());
    insert into bo_fail values ('[B8b a banned worker checked in without a shift]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%a banning order is in force%' then
      insert into bo_fail values (coalesce('[B8b refused for another reason: ' || sqlerrm || ']', '[B8b]'));
    end if;
  end;
  insert into bo_res values ('B8b');
  -- B12 a shift cannot be written as delivered for a banned worker, nor handed to them once delivered (past dates are
  -- judged by checks made by then, so these use Ned, whose order was found today, on today's date)
  execute 'set constraints public.client_shift_worker_no_overlap immediate';
  alter table public.client_shifts disable trigger trg_client_shifts_completion_date;
  execute 'set constraints public.client_shift_worker_no_overlap deferred';
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ndis'), current_date + 1, '15:00', '16:00', 'completed');
    insert into bo_fail values ('[B12 a shift was written as delivered for a banned worker]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%a banning order is in force%' then
      insert into bo_fail values (coalesce('[B12 refused for another reason: ' || sqlerrm || ']', '[B12]'));
    end if;
  end;
  insert into bo_res values ('B12');
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_clean'), current_date + 1, '17:00', '18:00', 'completed')
  returning id into v_s;
  begin
    update public.client_shifts set employee_id = pg_temp.id('w_ndis') where id = v_s;
    insert into bo_fail values ('[B13 a delivered shift was handed to a banned worker]');
  exception when others then
    if sqlstate <> '23514' or sqlerrm not like '%a banning order is in force%' then
      insert into bo_fail values (coalesce('[B13 refused for another reason: ' || sqlerrm || ']', '[B13]'));
    end if;
  end;
  insert into bo_res values ('B13');
  execute 'set constraints public.client_shift_worker_no_overlap immediate';
  alter table public.client_shifts enable trigger trg_client_shifts_completion_date;
  execute 'set constraints public.client_shift_worker_no_overlap deferred';
  -- B14 (Q22) a record that is not a banning order in force only warns: a worker with a compliance notice, or with a
  -- banning order no longer in force, is still rostered (owner, 24 December 2026)
  perform pg_temp.expect('B14 a compliance notice found', pg_temp.bo('admin', pg_temp.chk('w_notice', 'ndis_act', 'record_found', '{compliance_notice}')), 'ok:');
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_notice'), current_date + 4, '09:00', '10:00', 'scheduled');
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_lapsed'), current_date + 4, '11:00', '12:00', 'scheduled');
  exception when others then
    insert into bo_fail values (coalesce('[B14b a worker whose record does not block was refused: ' || sqlerrm || ']', '[B14b]'));
  end;
  insert into bo_res values ('B14b');
  -- B9 a swap onto a banned worker gives the reason
  insert into bo_res values ('B9');
  v := public._swap_blocker(pg_temp.id('w_ndis'), pg_temp.id('s_open'), null);
  if v is null or v not like '%a banning order is in force%' then
    insert into bo_fail values (coalesce('[B9 swap onto a banned worker: ' || coalesce(v, 'no blocker') || ']', '[B9]'));
  end if;
  -- B10 lifting an order is told (Liv's later clean check, G8)
  insert into bo_res values ('B10');
  if not exists (select 1 from public.notifications where title like '%no banning order now recorded as in force for Liv Lifted%') then
    insert into bo_fail values ('[B10 lifting an order was not told]');
  end if;
  -- B11 a backdated order does not withdraw offers while a later clean check stands
  perform pg_temp.expect('B11 Bea is checked clean today', pg_temp.bo('admin', pg_temp.chk('w_backdated', 'ndis_act', 'no_record')), 'ok:');
  perform pg_temp.expect('B11b and an order is recorded as found 30 days ago', pg_temp.bo('mgr', pg_temp.chk('w_backdated', 'ndis_act', 'record_found', '{banning_order}', 'true', 'current_date - 30')), 'ok:');
  insert into bo_res values ('B11c');
  if not exists (select 1 from public.shift_offers where offered_to_employee_id = pg_temp.id('w_backdated') and status = 'pending') then
    insert into bo_fail values ('[B11c a backdated order withdrew an offer though a later clean check stands]');
  end if;
end $$;

do $$
begin
  perform pg_temp.expect('D12 an auditor is refused', pg_temp.seen('auditor', 's_cara'), 'err:42501');
  perform pg_temp.expect('D13 a coordinator whose assignment ended is refused', pg_temp.seen('coord_ended', 's_cara'), 'err:42501');
  perform pg_temp.expect('D14 family whose access was revoked are refused', pg_temp.seen('fam_revoked', 's_cara'), 'err:42501');
end $$;

-- ---- K: closed predicates -----------------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['public._banning_order_gap(uuid,date)', 'public.tg_shift_offers_banning_order()']
  loop
    if has_function_privilege('authenticated', f, 'EXECUTE') or has_function_privilege('anon', f, 'EXECUTE') then
      insert into bo_fail values (coalesce('[K1 a client role can run ' || f || ']', '[K1]'));
    end if;
  end loop;
  if has_function_privilege('anon', 'public.record_register_check(text,uuid,text,date,text,date,text[],boolean,text,uuid,text,boolean)', 'EXECUTE') then
    insert into bo_fail values ('[K2 anon can record a register check]');
  end if;
  insert into bo_res values ('K1'), ('K2');
end $$;

do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from bo_fail loop
    fails := fails || coalesce(r.msg || ' ', '[platform_banning_orders_regression.sql: failure (message had a NULL part)]');
  end loop;
  select count(*) into n from bo_res;
  if n < 76 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[platform_banning_orders_regression.sql: probe count (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'platform banning orders regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'platform banning orders regression PASS (% probes)', n;
end $$;

rollback;
