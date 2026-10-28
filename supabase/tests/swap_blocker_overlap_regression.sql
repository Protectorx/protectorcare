-- Shift swaps use the worker double-booking guard's rule (20261028110000_swap_blocker_matches_worker_guard,
-- moved to the reviewed rule by 20261028120000_worker_shift_guards_review_fixes). _swap_blocker compared
-- same-day clock times only, so a colleague on an overnight shift looked free and the swap failed only at
-- the manager's approval, on the guard. Runs in CI against a database built from migrations; everything is
-- rolled back.
--
-- Pins (B is the colleague taking A's shift):
--   O1 B's overnight shift (Mon 22:00–06:00) clashes with A's Tue 05:00–08:00 — the case the old check missed
--   O2 A's overnight shift (23:00–02:00) clashes with B's next-day 01:00–03:00
--   O3 back-to-back (B until 22:00, A from 22:00) is not a clash
--   O4 the shift B gives up in return is ignored; the same shift without the return is a clash
--   O5 two group-support shifts may overlap
--   O6 cancelled and sick shifts are ignored
--   O7 _swap_blocker and the guard's _worker_shift_clash agree on every case above
--   O8 a plain same-day overlap is still a clash
--   O9 service_type 'group' on a 1:1 item is not a group activity (it is the umbrella fee tier) — a clash
--   O10 a shift with no hours (start = end) can't be taken
--   G1 the guard itself refuses the overnight assignment, with the message swapError() passes through

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_ca uuid; v_cb uuid; v_a uuid; v_b uuid; d date := current_date + 14;
  a1 uuid; a2 uuid; a3 uuid; a4 uuid; a5 uuid; a6 uuid; a6b uuid; a7 uuid; a8 uuid; a9 uuid;
  b1 uuid; b2 uuid; b3 uuid; b4 uuid; b5 uuid; b6 uuid; b6b uuid; b7 uuid; b8 uuid;
  r record; v_txt text; v_block text; v_guard boolean;
  fails text := '';
begin
  -- ---- fixtures: one client per worker, so the client-overlap constraint never interferes --------
  insert into public.tenants (name, slug) values ('SWP', 'swp-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SWP Client A', 'ndis', 'active') returning id into v_ca;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SWP Client B', 'ndis', 'active') returning id into v_cb;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Alice Swap', true) returning id into v_a;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Ben Swap', true) returning id into v_b;

  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_ca, v_a, d + 1,  '05:00', '08:00', 'scheduled') returning id into a1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_cb, v_b, d,      '22:00', '06:00', 'scheduled') returning id into b1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_ca, v_a, d + 13, '23:00', '02:00', 'scheduled') returning id into a2;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_cb, v_b, d + 14, '01:00', '03:00', 'scheduled') returning id into b2;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_ca, v_a, d + 3,  '22:00', '23:00', 'scheduled') returning id into a3;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_cb, v_b, d + 3,  '18:00', '22:00', 'scheduled') returning id into b3;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_ca, v_a, d + 5,  '10:00', '12:00', 'scheduled') returning id into a4;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_cb, v_b, d + 5,  '11:00', '13:00', 'scheduled') returning id into b4;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number) values
    (v_t, v_ca, v_a, d + 7,  '10:00', '12:00', 'scheduled', '04_102_0136_6_1') returning id into a5;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number) values
    (v_t, v_cb, v_b, d + 7,  '11:00', '13:00', 'scheduled', '04_102_0136_6_1') returning id into b5;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_ca, v_a, d + 9,  '10:00', '12:00', 'scheduled') returning id into a6;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_cb, v_b, d + 9,  '11:00', '13:00', 'cancelled') returning id into b6;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_ca, v_a, d + 10, '10:00', '12:00', 'scheduled') returning id into a6b;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_cb, v_b, d + 10, '11:00', '13:00', 'sick') returning id into b6b;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_ca, v_a, d + 11, '10:00', '12:00', 'scheduled') returning id into a7;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_cb, v_b, d + 11, '11:00', '13:00', 'scheduled') returning id into b7;
  -- O9: A's 1:1 item carries the umbrella fee tier 'group' (as care-plan uploads set it); B's is a real group item.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, service_type) values
    (v_t, v_ca, v_a, d + 16, '10:00', '12:00', 'scheduled', '04_450_0136_1_1', 'group') returning id into a8;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number) values
    (v_t, v_cb, v_b, d + 16, '11:00', '13:00', 'scheduled', '04_102_0136_6_1') returning id into b8;
  -- O10: a shift with no hours, left unassigned (the guard refuses booking one).
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status) values
    (v_t, v_ca, d + 18, '09:00', '09:00', 'scheduled') returning id into a9;

  -- ---- O1–O6, O8, O9: can B take A's shift? ----------------------------------------------------------
  for r in select * from (values
      ('O1 overnight colleague shift', a1, null::uuid, true),
      ('O2 overnight shift being swapped', a2, null::uuid, true),
      ('O3 back-to-back', a3, null::uuid, false),
      ('O4 clash with the shift given up in return', a4, b4, false),
      ('O4b same clash without the return', a4, null::uuid, true),
      ('O5 two group-support shifts', a5, null::uuid, false),
      ('O6 cancelled colleague shift', a6, null::uuid, false),
      ('O6b sick colleague shift', a6b, null::uuid, false),
      ('O8 plain same-day overlap', a7, null::uuid, true),
      ('O9 service_type group on a 1:1 item', a8, null::uuid, true)
    ) as t(label, shift_id, giving_up, want_clash)
  loop
    v_block := public._swap_blocker(v_b, r.shift_id, r.giving_up);
    if (coalesce(v_block, '') like '%already has a shift at that time%') <> r.want_clash then
      fails := fails || '[' || r.label || ': _swap_blocker = ' || coalesce(v_block, 'null')
                     || ', want ' || case when r.want_clash then 'a clash' else 'no clash' end || '] ';
    end if;
    -- O7: the guard's rule says the same (it ignores the given-up shift only once it changes hands,
    -- so compare the cases without a return shift).
    if r.giving_up is null then
      select exists (select 1 from public.client_shifts s,
                       lateral public._worker_shift_clash(s.tenant_id, v_b, s.shift_date, s.start_time, s.end_time, s.id,
                                                          s.ndis_support_item_number, s.service_type) c
                      where s.id = r.shift_id) into v_guard;
      if v_guard <> r.want_clash then
        fails := fails || '[O7 ' || r.label || ': _worker_shift_clash disagrees (' || v_guard || ')] ';
      end if;
    end if;
  end loop;

  -- ---- O10: no hours, no taker --------------------------------------------------------------------
  v_block := public._swap_blocker(v_b, a9, null);
  if coalesce(v_block, '') not like '%no hours set%' then
    fails := fails || '[O10 a shift with no hours: _swap_blocker = ' || coalesce(v_block, 'null') || '] ';
  end if;

  -- ---- G1: the guard refuses the overnight assignment itself ---------------------------------------
  begin
    set constraints public.client_shift_worker_no_overlap immediate;
    update public.client_shifts set employee_id = v_b where id = a1;
    fails := fails || '[G1 the guard allowed B onto A''s Tue 05:00 shift during B''s overnight shift] ';
  exception when others then
    v_txt := sqlerrm;
    if v_txt not like '%already has a shift at that time%' then
      fails := fails || '[G1 unexpected refusal: ' || v_txt || '] ';
    end if;
  end;
  set constraints public.client_shift_worker_no_overlap deferred;

  if fails <> '' then raise exception 'swap_blocker overlap regression FAILED: %', fails; end if;
  raise notice 'swap_blocker overlap regression: PASS (O1-O10, G1)';
end $$;

rollback;
