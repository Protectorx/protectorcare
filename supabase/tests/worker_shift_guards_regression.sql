-- Worker shift guards (migration 20261028090000). CI, rolled back.
--
-- The invariants: a worker can't hold two overlapping live shifts (group activities billed as group
-- items on both rows excepted), checked at commit so a two-row swap passes, and never re-checked for
-- edits that don't book anything (so an older overlap can't block completing or billing); the
-- screening gate binds on a same-worker date move; pending offers are withdrawn when a shift is
-- filled, moved, cancelled or completed; and the award checks flag a double-booking.
--
-- The overlap guard is DEFERRED, so this suite switches it to IMMEDIATE and every refused write is
-- caught where it happens; W11 switches it back to prove the swap.

\set ON_ERROR_STOP on
begin;

set constraints public.client_shift_worker_no_overlap immediate;

do $$
declare
  v_t uuid; v_t2 uuid; v_staff uuid; v_worker_user uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c_other uuid;
  e1 uuid; e2 uuid; e3 uuid; e_exp uuid; e_other uuid;
  d date := current_date + 14;            -- far enough ahead for every date rule
  s1 uuid; s2 uuid; s3 uuid; s4 uuid; s5 uuid; s_v uuid; s_g1 uuid; s_g2 uuid; s_x uuid;
  o1 uuid; o2 uuid; o3 uuid;
  v_house uuid; v_cov uuid;
  v_json jsonb; v_n int; v_flag record;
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
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'Other Client', 'ndis', 'active') returning id into c_other;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Worker One', true) returning id into e1;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Worker Two', true) returning id into e2;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Worker Three', true) returning id into e3;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Lapsing Worker', true) returning id into e_exp;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t2, 'Other Tenant Worker', true) returning id into e_other;
  -- Lapsing Worker is cleared until d + 2.
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, e_exp, 'worker_screening', 'NDIS Worker Screening', 'valid', d + 2, true);

  -- ---- H: hygiene --------------------------------------------------------
  if not exists (select 1 from pg_trigger where tgrelid = 'public.client_shifts'::regclass
                  and tgname = 'client_shift_worker_no_overlap' and tgdeferrable and tginitdeferred) then
    fails := fails || '[H1 the overlap guard must be a DEFERRABLE INITIALLY DEFERRED constraint trigger] ';
  end if;
  select count(*) into v_n from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('tg_client_shift_worker_no_overlap', 'tg_client_shift_expire_offers', '_worker_shift_clash', 'worker_shift_clash')
     and p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%');
  if v_n <> 4 then fails := fails || format('[H2 expected 4 SECURITY DEFINER functions with a pinned search_path, got %s] ', v_n); end if;
  if has_function_privilege('anon', 'public.worker_shift_clash(uuid, date, time, time, uuid, text, text)', 'execute')
     or has_function_privilege('anon', 'public._worker_shift_clash(uuid, date, time, time, uuid, text, text, tsrange)', 'execute')
     or has_function_privilege('authenticated', 'public._worker_shift_clash(uuid, date, time, time, uuid, text, text, tsrange)', 'execute')
     or has_function_privilege('authenticated', 'public.tg_client_shift_worker_no_overlap()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_client_shift_expire_offers()', 'execute') then
    fails := fails || '[H3 an internal guard function is executable by anon/authenticated] ';
  end if;
  if not has_function_privilege('authenticated', 'public.worker_shift_clash(uuid, date, time, time, uuid, text, text)', 'execute') then
    fails := fails || '[H4 staff must be able to run the worker_shift_clash pre-check] ';
  end if;
  if not public.is_group_support('04_102_0136_6_1', null) or not public.is_group_support('04_600_0104_6_1', null)
     or public.is_group_support('04_450_0136_1_1', null) or public.is_group_support('01_011_0107_1_1', null)
     or not public.is_group_support(null, 'group') or public.is_group_support(null, null) then
    fails := fails || '[H5 is_group_support must match group activities only (0136 alone holds 1:1 items)] ';
  end if;

  -- ---- W: worker double-booking ------------------------------------------
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c1, e1, d, '09:00', '13:00', 'scheduled') returning id into s1;

  -- W1 an overlapping shift for the same worker at another client is refused, with the reason.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c2, e1, d, '12:00', '15:00', 'scheduled');
    fails := fails || '[W1 a worker was double-booked by direct INSERT] ';
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || format('[W1 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- W2 back-to-back is not an overlap.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c2, e1, d, '13:00', '15:00', 'scheduled') returning id into s2;
  exception when others then fails := fails || format('[W2 a back-to-back shift was refused: %s] ', sqlerrm); end;

  -- W3 an overnight shift the day before runs into the morning: refused.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c3, e1, d - 1, '22:00', '10:00', 'scheduled');
    fails := fails || '[W3 an overnight shift overlapping the next morning was accepted] ';
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || format('[W3 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- W4 a cancelled shift doesn't count; bringing it back into the clash does.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c3, e1, d, '10:00', '11:00', 'cancelled') returning id into s3;
  begin
    update public.client_shifts set status = 'scheduled' where id = s3;
    fails := fails || '[W4 a cancelled shift was revived into a double-booking] ';
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || format('[W4 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- W5 a shift marked sick doesn't count (the worker isn't attending).
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c4, e2, d, '09:00', '13:00', 'sick') returning id into s4;
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, c5, e2, d, '10:00', '12:00', 'scheduled') returning id into s5;
  exception when others then fails := fails || format('[W5 a sick shift blocked a booking: %s] ', sqlerrm); end;

  -- W6 a vacant shift never clashes; assigning it into a clash is refused.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c7, null, d, '10:00', '11:00', 'scheduled') returning id into s_v;
  begin
    update public.client_shifts set employee_id = e1 where id = s_v;
    fails := fails || '[W6 assigning a vacant shift double-booked the worker] ';
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || format('[W6 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- W7 reassigning a shift to a busy worker is refused.
  begin
    update public.client_shifts set employee_id = e1 where id = s5;
    fails := fails || '[W7 reassignment double-booked the worker] ';
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || format('[W7 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- W8 moving a shift's hours into another of the worker's shifts is refused.
  begin
    update public.client_shifts set start_time = '12:00' where id = s2;
    fails := fails || '[W8 a time change double-booked the worker] ';
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || format('[W8 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- W9 group activities: both rows group items → allowed; a group row over a 1:1 row → refused.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, unit_price)
    values (v_t, c1, e3, d + 1, '10:00', '13:00', 'scheduled', '04_102_0136_6_1', 25) returning id into s_g1;
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, unit_price)
    values (v_t, c2, e3, d + 1, '10:00', '13:00', 'scheduled', '04_102_0136_6_1', 25) returning id into s_g2;
  exception when others then fails := fails || format('[W9 a group-activity pair was refused: %s] ', sqlerrm); end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, unit_price)
    values (v_t, c3, e3, d + 1, '11:00', '12:00', 'scheduled', '04_450_0136_1_1', 90);
    fails := fails || '[W9 a 1:1 shift overlapping a group session was accepted] ';
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || format('[W9 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- W10 an overlap older than the guard (seeded with triggers off) never blocks unrelated work.
  set local session_replication_role = replica;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, e1, d, '09:30', '12:30', 'scheduled') returning id into s_x;
  set local session_replication_role = origin;
  begin
    update public.client_shifts set notes = 'legacy row' where id = s_x;
    update public.client_shifts set status = 'approved' where id = s_x;
    update public.client_shifts set start_time = '10:00' where id = s_x;   -- shrinks, still overlapping s1 only
    update public.client_shifts set employee_id = e1, shift_date = shift_date where id = s_x;  -- the form always sends both
  exception when others then fails := fails || format('[W10 a pre-existing overlap blocked an unrelated edit: %s] ', sqlerrm); end;
  begin
    update public.client_shifts set start_time = '14:00', end_time = '15:30' where id = s_x;  -- into s2 (13–15), a NEW clash
    fails := fails || '[W10 a move into a new clash was accepted because the row already overlapped another] ';
  exception when others then
    if sqlerrm not like clash_msg then fails := fails || format('[W10 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- W13 the award checks flag the pre-existing double-booking on both shifts (blocking).
  select count(*) into v_n from public._roster_flags(v_t, date_trunc('week', d)::date) f
   where f.code = 'worker_overlap' and f.severity = 'block' and f.shift_id in (s1, s_x);
  if v_n <> 2 then fails := fails || format('[W13 expected worker_overlap:block on both legacy shifts, got %s] ', v_n); end if;
  select count(*) into v_n from public._roster_flags(v_t, date_trunc('week', d + 1)::date) f
   where f.code = 'worker_overlap' and f.shift_id in (s_g1, s_g2);
  if v_n <> 0 then fails := fails || '[W13 a group-activity pair was flagged as double-booked] '; end if;

  -- W12 the app's pre-check: same answer as the guard, staff of the worker's organisation only.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  v_json := public.worker_shift_clash(e1, d, '12:00', '14:00', null, null, null);
  if v_json is null or (v_json->>'shift_id')::uuid not in (s1, s2, s_x) then
    fails := fails || format('[W12 the pre-check missed a clash: %s] ', coalesce(v_json::text, 'null'));
  end if;
  if public.worker_shift_clash(e3, d + 1, '10:00', '13:00', null, '04_103_0136_6_1', null) is not null then
    fails := fails || '[W12 the pre-check refused a group-activity overlap the guard allows] ';
  end if;
  if public.worker_shift_clash(e1, d, '07:00', '09:00', null, null, null) is not null then
    fails := fails || '[W12 the pre-check reported a back-to-back shift as a clash] ';
  end if;
  begin
    perform public.worker_shift_clash(e_other, d, '09:00', '10:00');
    fails := fails || '[W12 the pre-check answered for another organisation''s worker] ';
  exception when others then
    if sqlstate <> '42501' then fails := fails || format('[W12 wrong refusal: %s] ', sqlerrm); end if;
  end;
  perform set_config('request.jwt.claims', null, true);

  -- ---- S: screening gate on a same-worker date move ------------------------
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c5, e_exp, d, '14:00', '16:00', 'scheduled') returning id into s4;
  -- S1 moving it past the worker's clearance is refused.
  begin
    update public.client_shifts set shift_date = d + 5 where id = s4;
    fails := fails || '[S1 a same-worker date move past the clearance expiry was accepted] ';
  exception when others then
    if sqlerrm not like 'Cannot roster this worker:%' then fails := fails || format('[S1 wrong refusal: %s] ', sqlerrm); end if;
  end;
  -- S2 listing the columns with unchanged values (as the shift form does) is not an assignment.
  begin
    update public.client_shifts set employee_id = e_exp, shift_date = shift_date, notes = 'n' where id = s4;
  exception when others then fails := fails || format('[S2 an unchanged worker/date edit was refused: %s] ', sqlerrm); end;
  -- S3 a move to a day still inside the clearance is allowed.
  begin
    update public.client_shifts set shift_date = d + 1 where id = s4;
  exception when others then fails := fails || format('[S3 a move inside the clearance was refused: %s] ', sqlerrm); end;
  -- S4 an in-progress visit can be re-dated (it was screened at check-in).
  begin
    update public.client_shifts set status = 'in_progress' where id = s4;
    update public.client_shifts set shift_date = d + 6 where id = s4;
  exception when others then fails := fails || format('[S4 re-dating an in-progress visit was refused: %s] ', sqlerrm); end;
  -- S5 the same move on a scheduled shift of a cleared worker is fine.
  begin
    update public.client_shifts set shift_date = d + 8 where id = s2;
  exception when others then fails := fails || format('[S5 a cleared worker''s date move was refused: %s] ', sqlerrm); end;
  -- S6 SIL coverage shifts: the same rule.
  insert into public.sil_houses (tenant_id, name, capacity) values (v_t, 'WG House', 2) returning id into v_house;
  insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time)
  values (v_t, v_house, e_exp, d, '07:00', '15:00') returning id into v_cov;
  begin
    update public.sil_coverage_shifts set shift_date = d + 5 where id = v_cov;
    fails := fails || '[S6 a SIL coverage date move past the clearance expiry was accepted] ';
  exception when others then
    if sqlerrm not like 'Cannot roster this worker on the house:%' then fails := fails || format('[S6 wrong refusal: %s] ', sqlerrm); end if;
  end;

  -- ---- O: pending offers are withdrawn -----------------------------------
  -- O1 assigning a vacant shift directly withdraws every pending offer for it.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, null, d + 3, '09:00', '11:00', 'scheduled') returning id into s5;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e2, 'pending') returning id into o1;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e3, 'pending') returning id into o2;
  update public.client_shifts set employee_id = e2 where id = s5;
  select count(*) into v_n from public.shift_offers where shift_id = s5 and status = 'pending';
  if v_n <> 0 then fails := fails || format('[O1 %s offer(s) still pending on a filled shift] ', v_n); end if;
  if exists (select 1 from public.shift_offers where shift_id = s5 and responded_at is null) then
    fails := fails || '[O1 a withdrawn offer has no responded_at (the stale-offer sweep keys on it)] ';
  end if;

  -- O2 the worker accept path still ends accepted (the accepted offer) + expired (the others).
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, null, d + 4, '09:00', '11:00', 'scheduled') returning id into s5;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e2, 'pending') returning id into o1;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e3, 'pending') returning id into o2;
  begin
    perform public._respond_shift_offer_as(e2, v_staff, o1, true);
  exception when others then fails := fails || format('[O2 accept failed: %s] ', sqlerrm); end;
  if (select status from public.shift_offers where id = o1) <> 'accepted' then
    fails := fails || format('[O2 the accepted offer ended %s] ', (select status from public.shift_offers where id = o1));
  end if;
  if (select status from public.shift_offers where id = o2) <> 'expired' then
    fails := fails || '[O2 the other offer was not expired] ';
  end if;
  if (select employee_id from public.client_shifts where id = s5) is distinct from e2 then
    fails := fails || '[O2 the accept did not assign the shift] ';
  end if;

  -- O3 moving a vacant shift's time withdraws its offers; O4 cancelling does too.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c6, null, d + 5, '09:00', '11:00', 'scheduled') returning id into s5;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e2, 'pending') returning id into o3;
  update public.client_shifts set start_time = '10:00', end_time = '12:00' where id = s5;
  if (select status from public.shift_offers where id = o3) <> 'expired' then fails := fails || '[O3 an offer survived a time change] '; end if;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, s5, e3, 'pending') returning id into o3;
  update public.client_shifts set notes = 'still vacant' where id = s5;
  if (select status from public.shift_offers where id = o3) <> 'pending' then fails := fails || '[O3 a notes edit withdrew an offer] '; end if;
  update public.client_shifts set status = 'cancelled' where id = s5;
  if (select status from public.shift_offers where id = o3) <> 'expired' then fails := fails || '[O4 an offer survived cancellation] '; end if;

  if fails <> '' then raise exception 'worker shift guards FAIL: %', fails; end if;
  raise notice 'worker shift guards: H1-H5, W1-W10, W12-W13, S1-S6, O1-O4 PASS';
end $$;

-- ---- W11: a two-row swap passes at commit (the guard is deferred) ----------
set constraints public.client_shift_worker_no_overlap deferred;
do $$
declare v_t uuid; ca uuid; cb uuid; ea uuid; eb uuid; sa uuid; sb uuid; d date := current_date + 30;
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
  -- Mid-swap, eb holds both 9–5 shifts; by commit each worker holds one.
  update public.client_shifts set employee_id = eb where id = sa;
  update public.client_shifts set employee_id = ea where id = sb;
  begin
    set constraints public.client_shift_worker_no_overlap immediate;   -- runs the queued checks now
  exception when others then
    raise exception 'worker shift guards FAIL: [W11 a two-row swap was refused at commit: %]', sqlerrm;
  end;
  raise notice 'worker shift guards: W11 PASS';
end $$;

rollback;
