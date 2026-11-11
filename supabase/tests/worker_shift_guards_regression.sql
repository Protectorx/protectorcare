-- Worker shift guards (migration 20261028100000). CI, rolled back.
--
-- The invariants:
--   * a shift's worker belongs to the shift's organisation;
--   * a worker can't hold two overlapping live shifts — group activities billed as group items on both
--     rows excepted — checked against the rows as they will commit (so a two-row swap passes, and two
--     rows moved together can't excuse each other), on every new booking (insert, worker/day/hours/
--     billing change, revival), never on edits that book nothing (so an older overlap can't block
--     completing or approving);
--   * the screening gate binds on a same-worker date move and on a revival;
--   * pending offers are withdrawn when a shift is filled, moved, cancelled or completed;
--   * the award checks, the offer-accept path and the shift import use the same rule.
--
-- The overlap guard is DEFERRED, so this suite switches it to IMMEDIATE and every refused write is
-- caught where it happens; the last block switches it back to prove the swap and the cross-move.

\set ON_ERROR_STOP on
begin;

set constraints public.client_shift_worker_no_overlap immediate;

do $$
declare
  v_t uuid; v_t2 uuid; v_staff uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid; c9 uuid; c_other uuid;
  e1 uuid; e2 uuid; e3 uuid; e4 uuid; e_exp uuid; e_other uuid;
  d date := current_date + 14;            -- far enough ahead for every date rule
  s1 uuid; s2 uuid; s3 uuid; s4 uuid; s5 uuid; s_v uuid; s_g1 uuid; s_g2 uuid; s_x uuid; s_a uuid; s_b uuid;
  o1 uuid; o2 uuid; o3 uuid;
  v_house uuid; v_cov uuid;
  v_json jsonb; v_n int;
  fails text := '';
  clash_msg constant text := 'This worker already has a shift at that time%';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('Guard Co', 'wg-'||substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('Other Co', 'wo-'||substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_staff := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_staff, 'wg-'||substr(md5(random()::text),1,8)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_staff, v_t, 'Guard Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_staff, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 1', 'ndis', 'active') returning id into c1;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 2', 'ndis', 'active') returning id into c2;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 3', 'ndis', 'active') returning id into c3;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 4', 'ndis', 'active') returning id into c4;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 5', 'ndis', 'active') returning id into c5;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 6', 'ndis', 'active') returning id into c6;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 7', 'ndis', 'active') returning id into c7;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 8', 'aged_care', 'active') returning id into c8;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WG Client 9', 'aged_care', 'active') returning id into c9;
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'Other Client', 'ndis', 'active') returning id into c_other;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Worker One', true) returning id into e1;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Worker Two', true) returning id into e2;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Worker Three', true) returning id into e3;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Worker Four', true) returning id into e4;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Lapsing Worker', true) returning id into e_exp;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t2, 'Other Tenant Worker', true) returning id into e_other;
  -- Lapsing Worker is cleared until d + 2.
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, e_exp, 'worker_screening', 'NDIS Worker Screening', 'valid', d + 2, true);
  -- An aged-care group service in this organisation's own price guide (and a decoy in the other's).
  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, price_cap, effective_from, is_active)
  values (v_t, 'WG-SSG', 'Social support - group', 'Social support', 30, d - 30, true),
         (v_t, 'WG-SSI', 'Social support - individual', 'Social support', 60, d - 30, true),
         (v_t2, 'WG-SSI', 'Group decoy', 'Social support', 60, d - 30, true);

  -- ---- H: hygiene --------------------------------------------------------
  if not exists (select 1 from pg_trigger where tgrelid = 'public.client_shifts'::regclass
                  and tgname = 'client_shift_worker_no_overlap' and tgdeferrable and tginitdeferred) then
    fails := fails || coalesce('[H1 the overlap guard must be a DEFERRABLE INITIALLY DEFERRED constraint trigger] ', '[worker_shift_guards_regression.sql:73 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('tg_client_shift_worker_no_overlap', 'tg_client_shift_expire_offers', 'tg_client_shift_employee_tenant',
                       '_worker_shift_clash', 'worker_shift_clash')
     and p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%');
  if v_n <> 5 then fails := fails || coalesce(format('[H2 expected 5 SECURITY DEFINER functions with a pinned search_path, got %s] ', v_n), '[worker_shift_guards_regression.sql:80 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.worker_shift_clash(uuid, date, time, time, uuid, text, text)', 'execute')
     or has_function_privilege('anon', 'public._worker_shift_clash(uuid, uuid, date, time, time, uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public._worker_shift_clash(uuid, uuid, date, time, time, uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.tg_client_shift_worker_no_overlap()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_client_shift_expire_offers()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_client_shift_employee_tenant()', 'execute') then
    fails := fails || coalesce('[H3 an internal guard function is executable by anon/authenticated] ', '[worker_shift_guards_regression.sql:87 failure (message had a NULL part)]');
  end if;
  if not has_function_privilege('authenticated', 'public.worker_shift_clash(uuid, date, time, time, uuid, text, text)', 'execute') then
    fails := fails || coalesce('[H4 staff must be able to run the worker_shift_clash pre-check] ', '[worker_shift_guards_regression.sql:90 failure (message had a NULL part)]');
  end if;
  -- H5 group activity = the billing item; registration group 0136 alone, or the umbrella fee tier
  -- 'group' that care-plan uploads write into service_type, is not.
  if not coalesce(public.is_group_support(v_t, d, '04_102_0136_6_1', null), false) or not coalesce(public.is_group_support(v_t, d, '04_600_0104_6_1', null), false)
     or public.is_group_support(v_t, d, '04_450_0136_1_1', null)
     or public.is_group_support(v_t, d, '04_450_0136_1_1', 'group')
     or public.is_group_support(v_t, d, null, 'group')
     or public.is_group_support(v_t, d, '01_011_0107_1_1', null) or public.is_group_support(v_t, d, null, null) then
    fails := fails || coalesce('[H5 is_group_support must decide NDIS lines by the group-activity items only] ', '[worker_shift_guards_regression.sql:99 failure (message had a NULL part)]');
  end if;
  -- H6 aged care: the organisation's own price guide decides; another organisation's rows don't. A
  -- back-dated session (before the cap's effective_from) or a retired cap is still a group activity.
  if not coalesce(public.is_group_support(v_t, d, null, 'WG-SSG'), false) or public.is_group_support(v_t, d, null, 'WG-SSI')
     or public.is_group_support(v_t2, d, null, 'WG-SSG') or not coalesce(public.is_group_support(v_t, d - 60, null, 'WG-SSG'), false) then
    fails := fails || coalesce('[H6 the aged-care group lookup must be the organisation''s own, on any date] ', '[worker_shift_guards_regression.sql:105 failure (message had a NULL part)]');
  end if;

  -- ---- T: a shift's worker belongs to the organisation ---------------------
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c1, e_other, d + 20, '09:00', '10:00', 'scheduled');
    fails := fails || coalesce('[T1 another organisation''s worker was rostered] ', '[worker_shift_guards_regression.sql:112 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'That worker isn''t part of this organisation%' then fails := fails || coalesce(format('[T1 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:114 failure (message had a NULL part)]'); end if;
  end;

  -- T2 the same rule on SIL house coverage shifts — refused before the foreign worker is screened.
  insert into public.sil_houses (tenant_id, name, capacity) values (v_t, 'WG House T', 2) returning id into v_house;
  begin
    insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time)
    values (v_t, v_house, e_other, d + 20, '07:00', '15:00');
    fails := fails || coalesce('[T2 another organisation''s worker was rostered on a house] ', '[worker_shift_guards_regression.sql:122 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'That worker isn''t part of this organisation%' then fails := fails || coalesce(format('[T2 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:124 failure (message had a NULL part)]'); end if;
  end;

  -- ---- W: worker double-booking ------------------------------------------
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c1, e1, d, '09:00', '13:00', 'scheduled') returning id into s1;

  -- W1 an overlapping shift for the same worker at another client is refused, with the reason.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c2, e1, d, '12:00', '15:00', 'scheduled');
    fails := fails || coalesce('[W1 a worker was double-booked by direct INSERT] ', '[worker_shift_guards_regression.sql:135 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W1 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:137 failure (message had a NULL part)]'); end if;
  end;

  -- W2 back-to-back is not an overlap.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c2, e1, d, '13:00', '15:00', 'scheduled') returning id into s2;
  exception when others then fails := fails || coalesce(format('[W2 a back-to-back shift was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:144 failure (message had a NULL part)]'); end;

  -- W3 an overnight shift the day before runs into the morning: refused.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c3, e1, d - 1, '22:00', '10:00', 'scheduled');
    fails := fails || coalesce('[W3 an overnight shift overlapping the next morning was accepted] ', '[worker_shift_guards_regression.sql:150 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W3 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:152 failure (message had a NULL part)]'); end if;
  end;

  -- W4 a cancelled shift doesn't count; bringing it back into the clash does.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c3, e1, d, '10:00', '11:00', 'cancelled') returning id into s3;
  begin
    update public.client_shifts set status = 'scheduled' where id = s3;
    fails := fails || coalesce('[W4 a cancelled shift was revived into a double-booking] ', '[worker_shift_guards_regression.sql:160 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W4 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:162 failure (message had a NULL part)]'); end if;
  end;

  -- W5 a shift marked sick doesn't count (the worker isn't attending).
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c4, e2, d, '09:00', '13:00', 'sick') returning id into s4;
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c5, e2, d, '10:00', '12:00', 'scheduled') returning id into s5;
  exception when others then fails := fails || coalesce(format('[W5 a sick shift blocked a booking: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:171 failure (message had a NULL part)]'); end;

  -- W6 a vacant shift never clashes; assigning it into a clash is refused.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c7, null, d, '10:00', '11:00', 'scheduled') returning id into s_v;
  begin
    update public.client_shifts set employee_id = e1 where id = s_v;
    fails := fails || coalesce('[W6 assigning a vacant shift double-booked the worker] ', '[worker_shift_guards_regression.sql:178 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W6 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:180 failure (message had a NULL part)]'); end if;
  end;

  -- W7 reassigning a shift to a busy worker is refused.
  begin
    update public.client_shifts set employee_id = e1 where id = s5;
    fails := fails || coalesce('[W7 reassignment double-booked the worker] ', '[worker_shift_guards_regression.sql:186 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W7 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:188 failure (message had a NULL part)]'); end if;
  end;

  -- W8 moving a shift's hours into another of the worker's shifts is refused.
  begin
    update public.client_shifts set start_time = '12:00' where id = s2;
    fails := fails || coalesce('[W8 a time change double-booked the worker] ', '[worker_shift_guards_regression.sql:194 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W8 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:196 failure (message had a NULL part)]'); end if;
  end;

  -- W9 group activities: both rows group items → allowed; a group row over a 1:1 row → refused.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, unit_price)
    values (v_t, c1, e3, d + 1, '10:00', '13:00', 'scheduled', '04_102_0136_6_1', 25) returning id into s_g1;
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, unit_price)
    values (v_t, c2, e3, d + 1, '10:00', '13:00', 'scheduled', '04_102_0136_6_1', 25) returning id into s_g2;
  exception when others then fails := fails || coalesce(format('[W9 a group-activity pair was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:205 failure (message had a NULL part)]'); end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, unit_price)
    values (v_t, c3, e3, d + 1, '11:00', '12:00', 'scheduled', '04_450_0136_1_1', 90);
    fails := fails || coalesce('[W9 a 1:1 shift overlapping a group session was accepted] ', '[worker_shift_guards_regression.sql:209 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W9 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:211 failure (message had a NULL part)]'); end if;
  end;

  -- W16 re-billing one of a group pair as 1:1 is a new booking, and refused.
  begin
    update public.client_shifts set ndis_support_item_number = '04_450_0136_1_1' where id = s_g2;
    fails := fails || coalesce('[W16 a group pair was re-billed as 1:1 and stayed double-booked] ', '[worker_shift_guards_regression.sql:217 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W16 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:219 failure (message had a NULL part)]'); end if;
  end;

  -- W17 two 1:1 rows as care-plan uploads write them (0136 item, fee tier 'group'): refused.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, service_type, unit_price)
  values (v_t, c4, e4, d + 2, '09:00', '11:00', 'scheduled', '04_450_0136_1_1', 'group', 90);
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, service_type, unit_price)
    values (v_t, c5, e4, d + 2, '10:00', '12:00', 'scheduled', '04_450_0136_1_1', 'group', 90);
    fails := fails || coalesce('[W17 the umbrella fee tier ''group'' exempted two 1:1 shifts] ', '[worker_shift_guards_regression.sql:228 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W17 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:230 failure (message had a NULL part)]'); end if;
  end;

  -- W20 aged care: two group-service rows may overlap — still so after the cap is retired; a group row
  -- over an individual one may not.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type, unit_price)
    values (v_t, c8, e4, d + 3, '10:00', '12:00', 'scheduled', 'aged_care', 'WG-SSG', 30),
           (v_t, c9, e4, d + 3, '10:00', '12:00', 'scheduled', 'aged_care', 'WG-SSG', 30);
  exception when others then fails := fails || coalesce(format('[W20 an aged-care group pair was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:239 failure (message had a NULL part)]'); end;
  update public.sah_price_guide set is_active = false, effective_to = d - 1 where tenant_id = v_t and service_code = 'WG-SSG';
  if exists (select 1 from public._roster_flags(v_t, date_trunc('week', d + 3)::date) f
              where f.code = 'worker_overlap' and f.employee_id = e4 and f.shift_date = d + 3) then
    fails := fails || coalesce('[W20 retiring the price cap turned an aged-care group pair into a double-booking] ', '[worker_shift_guards_regression.sql:243 failure (message had a NULL part)]');
  end if;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type, unit_price)
    values (v_t, c6, e4, d + 3, '11:00', '12:00', 'scheduled', 'aged_care', 'WG-SSI', 60);
    fails := fails || coalesce('[W20 an individual aged-care shift overlapping a group session was accepted] ', '[worker_shift_guards_regression.sql:248 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W20 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:250 failure (message had a NULL part)]'); end if;
  end;

  -- W18 a shift whose end equals its start can't be booked (its span is empty, so it could never clash).
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c6, e2, d + 5, '08:00', '08:00', 'scheduled');
    fails := fails || coalesce('[W18 an equal-times shift was booked] ', '[worker_shift_guards_regression.sql:257 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'A shift can''t start and end at the same time%' then fails := fails || coalesce(format('[W18 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:259 failure (message had a NULL part)]'); end if;
  end;

  -- W14 two of a worker's back-to-back shifts moved into each other in ONE statement: refused
  -- (neither may excuse the other).
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, e2, d + 6, '09:00', '10:00', 'scheduled') returning id into s_a;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c7, e2, d + 6, '10:00', '11:00', 'scheduled') returning id into s_b;
  begin
    update public.client_shifts set start_time = '09:00', end_time = '11:00' where id in (s_a, s_b);
    fails := fails || coalesce('[W14 a multi-row UPDATE double-booked the worker] ', '[worker_shift_guards_regression.sql:270 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W14 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:272 failure (message had a NULL part)]'); end if;
  end;

  -- W10 an overlap older than the guard (seeded with triggers off) never blocks work that books
  -- nothing — but any new booking of it is checked in full.
  set local session_replication_role = replica;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, e1, d, '09:30', '12:30', 'scheduled') returning id into s_x;
  set local session_replication_role = origin;
  begin
    update public.client_shifts set notes = 'legacy row' where id = s_x;
    update public.client_shifts set status = 'approved' where id = s_x;
    update public.client_shifts set employee_id = e1, shift_date = shift_date where id = s_x;  -- the form always sends both
  exception when others then fails := fails || coalesce(format('[W10 a pre-existing overlap blocked an edit that books nothing: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:285 failure (message had a NULL part)]'); end;
  begin
    update public.client_shifts set start_time = '10:00' where id = s_x;   -- still overlaps s1
    fails := fails || coalesce('[W10 a time change that still double-books was accepted] ', '[worker_shift_guards_regression.sql:288 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || coalesce(format('[W10 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:290 failure (message had a NULL part)]'); end if;
  end;

  -- W13 the award checks flag the pre-existing double-booking on both shifts (blocking).
  select count(*) into v_n from public._roster_flags(v_t, date_trunc('week', d)::date) f
   where f.code = 'worker_overlap' and f.severity = 'block' and f.shift_id in (s1, s_x);
  if v_n <> 2 then fails := fails || coalesce(format('[W13 expected worker_overlap:block on both legacy shifts, got %s] ', v_n), '[worker_shift_guards_regression.sql:296 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public._roster_flags(v_t, date_trunc('week', d + 1)::date) f
   where f.code = 'worker_overlap' and f.shift_id in (s_g1, s_g2);
  if v_n <> 0 then fails := fails || coalesce('[W13 a group-activity pair was flagged as double-booked] ', '[worker_shift_guards_regression.sql:299 failure (message had a NULL part)]'); end if;

  -- W12 the app's pre-check: same answer as the guard, staff of the worker's organisation only.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  v_json := public.worker_shift_clash(e1, d, '12:00', '14:00', null, null, null);
  if v_json is null or not coalesce((v_json->>'shift_id')::uuid in (s1, s2, s_x), false) then
    fails := fails || coalesce(format('[W12 the pre-check missed a clash: %s] ', coalesce(v_json::text, 'null')), '[worker_shift_guards_regression.sql:305 failure (message had a NULL part)]');
  end if;
  if public.worker_shift_clash(e3, d + 1, '10:00', '13:00', null, '04_103_0136_6_1', null) is not null then
    fails := fails || coalesce('[W12 the pre-check refused a group-activity overlap the guard allows] ', '[worker_shift_guards_regression.sql:308 failure (message had a NULL part)]');
  end if;
  if public.worker_shift_clash(e1, d, '07:00', '09:00', null, null, null) is not null then
    fails := fails || coalesce('[W12 the pre-check reported a back-to-back shift as a clash] ', '[worker_shift_guards_regression.sql:311 failure (message had a NULL part)]');
  end if;
  begin
    perform public.worker_shift_clash(e_other, d, '09:00', '10:00');
    fails := fails || coalesce('[W12 the pre-check answered for another organisation''s worker] ', '[worker_shift_guards_regression.sql:315 failure (message had a NULL part)]');
  exception when others then
    if sqlstate <> '42501' then fails := fails || coalesce(format('[W12 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:317 failure (message had a NULL part)]'); end if;
  end;

  -- I1 the shift import's dry run names a clash with the worker's existing shift — an overnight one,
  -- by the guard's own rule.
  v_json := public.migration_import_shifts(jsonb_build_array(
    jsonb_build_object('row', 2, 'client', 'WG Client 9', 'worker', 'Worker One', 'shift_date', (d - 1)::text, 'start_time', '23:00', 'end_time', '09:30')), false);
  if coalesce((v_json->>'valid')::int, -1) <> 0
     or position('already has a shift then' in coalesce((v_json->'rows')::text, '')) = 0 then
    fails := fails || coalesce(format('[I1 the import dry run missed an overnight clash: %s] ', v_json::text), '[worker_shift_guards_regression.sql:326 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', null, true);

  -- ---- S: screening gate on date moves and revivals -------------------------
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c5, e_exp, d, '14:00', '16:00', 'scheduled') returning id into s4;
  -- S1 moving it past the worker's clearance is refused.
  begin
    update public.client_shifts set shift_date = d + 5 where id = s4;
    fails := fails || coalesce('[S1 a same-worker date move past the clearance expiry was accepted] ', '[worker_shift_guards_regression.sql:336 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Cannot roster this worker:%' then fails := fails || coalesce(format('[S1 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:338 failure (message had a NULL part)]'); end if;
  end;
  -- S2 listing the columns with unchanged values (as the shift form does) is not an assignment.
  begin
    update public.client_shifts set employee_id = e_exp, shift_date = shift_date, notes = 'n' where id = s4;
  exception when others then fails := fails || coalesce(format('[S2 an unchanged worker/date edit was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:343 failure (message had a NULL part)]'); end;
  -- S3 a move to a day still inside the clearance is allowed.
  begin
    update public.client_shifts set shift_date = d + 1 where id = s4;
  exception when others then fails := fails || coalesce(format('[S3 a move inside the clearance was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:347 failure (message had a NULL part)]'); end;
  -- S7 cancel → move past the clearance → reinstate: the reinstatement is a booking, refused.
  begin
    update public.client_shifts set status = 'cancelled' where id = s4;
    update public.client_shifts set shift_date = d + 7 where id = s4;
  exception when others then fails := fails || coalesce(format('[S7 editing a cancelled shift was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:352 failure (message had a NULL part)]'); end;
  begin
    update public.client_shifts set status = 'scheduled' where id = s4;
    fails := fails || coalesce('[S7 cancel → move → reinstate rostered an unscreened worker] ', '[worker_shift_guards_regression.sql:355 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Cannot roster this worker:%' then fails := fails || coalesce(format('[S7 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:357 failure (message had a NULL part)]'); end if;
  end;
  -- S8 inserted as cancelled, then reinstated: refused the same way.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c5, e_exp, d + 8, '14:00', '16:00', 'cancelled') returning id into s5;
  begin
    update public.client_shifts set status = 'scheduled' where id = s5;
    fails := fails || coalesce('[S8 a shift inserted as cancelled was reinstated for an unscreened worker] ', '[worker_shift_guards_regression.sql:364 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Cannot roster this worker:%' then fails := fails || coalesce(format('[S8 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:366 failure (message had a NULL part)]'); end if;
  end;
  -- S4 an in-progress visit can be re-dated (it was screened at check-in)…
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, e_exp, d + 1, '16:00', '17:00', 'scheduled') returning id into s5;
  begin
    update public.client_shifts set status = 'in_progress' where id = s5;
    update public.client_shifts set shift_date = d + 6 where id = s5;
  exception when others then fails := fails || coalesce(format('[S4 re-dating an in-progress visit was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:374 failure (message had a NULL part)]'); end;
  -- S9 …but turning it back into a booking on that date is screened.
  begin
    update public.client_shifts set status = 'scheduled' where id = s5;
    fails := fails || coalesce('[S9 in_progress → move → scheduled rostered an unscreened worker] ', '[worker_shift_guards_regression.sql:378 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Cannot roster this worker:%' then fails := fails || coalesce(format('[S9 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:380 failure (message had a NULL part)]'); end if;
  end;
  -- S5 the same move on a scheduled shift of a cleared worker is fine.
  begin
    update public.client_shifts set shift_date = d + 8 where id = s2;
  exception when others then fails := fails || coalesce(format('[S5 a cleared worker''s date move was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:385 failure (message had a NULL part)]'); end;
  -- S6 SIL coverage shifts: a date move past the clearance is refused; S10 so is a revival.
  insert into public.sil_houses (tenant_id, name, capacity) values (v_t, 'WG House', 2) returning id into v_house;
  insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time)
  values (v_t, v_house, e_exp, d, '07:00', '15:00') returning id into v_cov;
  begin
    update public.sil_coverage_shifts set shift_date = d + 5 where id = v_cov;
    fails := fails || coalesce('[S6 a SIL coverage date move past the clearance expiry was accepted] ', '[worker_shift_guards_regression.sql:392 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Cannot roster this worker on the house:%' then fails := fails || coalesce(format('[S6 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:394 failure (message had a NULL part)]'); end if;
  end;
  begin
    update public.sil_coverage_shifts set status = 'cancelled' where id = v_cov;
    update public.sil_coverage_shifts set shift_date = d + 5 where id = v_cov;
  exception when others then fails := fails || coalesce(format('[S10 editing a cancelled SIL coverage shift was refused: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:399 failure (message had a NULL part)]'); end;
  begin
    update public.sil_coverage_shifts set status = 'scheduled' where id = v_cov;
    fails := fails || coalesce('[S10 a SIL coverage shift was reinstated for an unscreened worker] ', '[worker_shift_guards_regression.sql:402 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Cannot roster this worker on the house:%' then fails := fails || coalesce(format('[S10 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:404 failure (message had a NULL part)]'); end if;
  end;

  -- ---- O: pending offers are withdrawn -----------------------------------
  -- O1 assigning a vacant shift directly withdraws every pending offer for it.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, null, d + 10, '09:00', '11:00', 'scheduled') returning id into s5;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e2, 'pending') returning id into o1;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e3, 'pending') returning id into o2;
  update public.client_shifts set employee_id = e2 where id = s5;
  select count(*) into v_n from public.shift_offers where shift_id = s5 and status = 'pending';
  if v_n <> 0 then fails := fails || coalesce(format('[O1 %s offer(s) still pending on a filled shift] ', v_n), '[worker_shift_guards_regression.sql:415 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.shift_offers where shift_id = s5 and responded_at is null) then
    fails := fails || coalesce('[O1 a withdrawn offer has no responded_at (the stale-offer sweep keys on it)] ', '[worker_shift_guards_regression.sql:417 failure (message had a NULL part)]');
  end if;

  -- O2 the worker accept path still ends accepted (the accepted offer) + expired (the others).
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, null, d + 11, '09:00', '11:00', 'scheduled') returning id into s5;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e2, 'pending') returning id into o1;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e3, 'pending') returning id into o2;
  begin
    perform public._respond_shift_offer_as(e2, v_staff, o1, true);
  exception when others then fails := fails || coalesce(format('[O2 accept failed: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:427 failure (message had a NULL part)]'); end;
  if (select status from public.shift_offers where id = o1) is distinct from 'accepted' then
    fails := fails || coalesce(format('[O2 the accepted offer ended %s] ', (select status from public.shift_offers where id = o1)), '[worker_shift_guards_regression.sql:429 failure (message had a NULL part)]');
  end if;
  if (select status from public.shift_offers where id = o2) is distinct from 'expired' then
    fails := fails || coalesce('[O2 the other offer was not expired] ', '[worker_shift_guards_regression.sql:432 failure (message had a NULL part)]');
  end if;
  if (select employee_id from public.client_shifts where id = s5) is distinct from e2 then
    fails := fails || coalesce('[O2 the accept did not assign the shift] ', '[worker_shift_guards_regression.sql:435 failure (message had a NULL part)]');
  end if;

  -- O5 accepting an offer that an overnight shift the day before overlaps: the friendly refusal.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c7, e3, d + 11, '22:00', '08:00', 'scheduled');
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c8, null, d + 12, '07:00', '09:00', 'scheduled') returning id into s5;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e3, 'pending') returning id into o3;
  begin
    perform public._respond_shift_offer_as(e3, v_staff, o3, true);
    fails := fails || coalesce('[O5 an offer overlapping the worker''s overnight shift was accepted] ', '[worker_shift_guards_regression.sql:446 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm <> 'you already have a shift booked at that time' then fails := fails || coalesce(format('[O5 wrong refusal: %s] ', sqlerrm), '[worker_shift_guards_regression.sql:448 failure (message had a NULL part)]'); end if;
  end;

  -- O3 moving a vacant shift's time withdraws its offers; a notes edit doesn't; O4 cancelling does.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, null, d + 13, '09:00', '11:00', 'scheduled') returning id into s5;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e2, 'pending') returning id into o3;
  update public.client_shifts set start_time = '10:00', end_time = '12:00' where id = s5;
  if (select status from public.shift_offers where id = o3) is distinct from 'expired' then fails := fails || coalesce('[O3 an offer survived a time change] ', '[worker_shift_guards_regression.sql:456 failure (message had a NULL part)]'); end if;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e3, 'pending') returning id into o3;
  update public.client_shifts set notes = 'still vacant' where id = s5;
  if (select status from public.shift_offers where id = o3) is distinct from 'pending' then fails := fails || coalesce('[O3 a notes edit withdrew an offer] ', '[worker_shift_guards_regression.sql:459 failure (message had a NULL part)]'); end if;
  update public.client_shifts set status = 'cancelled' where id = s5;
  if (select status from public.shift_offers where id = o3) is distinct from 'expired' then fails := fails || coalesce('[O4 an offer survived cancellation] ', '[worker_shift_guards_regression.sql:461 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'worker shift guards FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'worker shift guards: H1-H6, T1-T2, W1-W10, W12-W14, W16-W18, W20, I1, S1-S10, O1-O5 PASS';
end $$;

-- ---- W11 / W15: deferred to commit — a swap passes, a cross-move doesn't ----
set constraints public.client_shift_worker_no_overlap deferred;
do $$
declare v_t uuid; ca uuid; cb uuid; ea uuid; eb uuid; sa uuid; sb uuid; sc uuid; sd uuid; d date := current_date + 30;
begin
  insert into public.tenants (name, slug, plan) values ('Swap Co', 'ws-'||substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Swap A', 'ndis', 'active') returning id into ca;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Swap B', 'ndis', 'active') returning id into cb;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Swapper A', true) returning id into ea;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Swapper B', true) returning id into eb;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, ca, ea, d, '09:00', '17:00', 'scheduled') returning id into sa;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, cb, eb, d, '09:00', '17:00', 'scheduled') returning id into sb;
  -- W11 mid-swap, eb holds both 9–5 shifts; by commit each worker holds one.
  update public.client_shifts set employee_id = eb where id = sa;
  update public.client_shifts set employee_id = ea where id = sb;
  begin
    set constraints public.client_shift_worker_no_overlap immediate;   -- runs the queued checks now
  exception when others then
    raise exception 'worker shift guards FAIL: [W11 a two-row swap was refused at commit: %]', sqlerrm;
  end;
  set constraints public.client_shift_worker_no_overlap deferred;

  -- W15 two separate updates in one transaction that cross-move a worker's shifts into each other.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, ca, ea, d + 1, '09:00', '10:00', 'scheduled') returning id into sc;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, cb, ea, d + 1, '10:00', '11:00', 'scheduled') returning id into sd;
  begin
    update public.client_shifts set start_time = '10:30', end_time = '11:30' where id = sc;
    update public.client_shifts set start_time = '09:30', end_time = '10:45' where id = sd;
    set constraints public.client_shift_worker_no_overlap immediate;
    raise exception 'worker shift guards FAIL: [W15 a cross-move in one transaction double-booked the worker]';
  exception when others then
    if sqlerrm not like 'This worker already has a shift at that time%' then raise; end if;
  end;
  raise notice 'worker shift guards: W11, W15 PASS';
end $$;

rollback;
