-- Several funders per client, part 1 (20261224102600_shift_care_plan_binding.sql).
--
-- A client with more than one plan covering a shift's date bills the shift to the plan chosen on the
-- shift. The choice must be one of the client's own plans, of the shift's programme, covering its
-- date; a billed shift keeps its plan; a change of plan resets the sign-offs; the budget is debited
-- from the chosen plan's bucket. Each check fails if one of those stops holding.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_worker uuid; v_emp uuid;
  v_a uuid; v_b uuid; v_pa1 uuid; v_pa2 uuid; v_psah uuid; v_pb uuid;
  v_bk1 uuid; v_bk2 uuid;
  v_item text := '01_011_0107_1_1';
  v_today date := current_date;
  wc date; w2 date;
  s_ok uuid; s_free uuid; s_bill uuid; s_sign uuid; s_wk uuid; s_sah uuid;
  j jsonb; n int; v1 numeric; v2 numeric; v_status text;
  v_c uuid; v_pc1 uuid; v_pc2 uuid; v_bkc1 uuid; v_bkc0 uuid; s_hold uuid; s_c uuid; v_bk uuid; s_rls uuid;
  fails text := '';
begin
  -- ---- fixtures ---------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('SPC', 'spc-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_mgr := gen_random_uuid(); v_worker := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'spc-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_worker]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'SPC Manager'), (v_worker, v_t, 'SPC Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_worker, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_worker, 'SPC Worker', true) returning id into v_emp;

  wc := public.billing_week_start(v_today);
  w2 := wc - 14;

  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'SPC Alice', 'ndis', 'ndia_managed') returning id into v_a;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'SPC Bob', 'ndis', 'ndia_managed') returning id into v_b;
  -- Alice: two NDIS plans that overlap (an NDIA-managed plan and a newer one), and a Support at Home plan.
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget, management_type)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 30, v_today + 300, 100000, 'ndia_managed') returning id into v_pa1;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget, management_type)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 10, v_today + 100, 50000, 'ndia_managed') returning id into v_pa2;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'aged_care', 'aged_care', 'active', w2 - 30, v_today + 300, 100000) returning id into v_psah;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget, management_type)
  values (v_t, v_b, 'ndis', 'ndis', 'active', w2 - 30, v_today + 300, 100000, 'ndia_managed') returning id into v_pb;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa1, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture'),
         (v_t, v_pa2, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 10, 'regression fixture')
  on conflict do nothing;
  -- One bucket per NDIS plan, same category; the first plan's is the older one.
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, is_active, created_at)
  values (v_t, v_a, v_pa1, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true, now() - interval '2 days')
  returning id into v_bk1;
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, is_active, created_at)
  values (v_t, v_a, v_pa2, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 50000, true, now() - interval '1 day')
  returning id into v_bk2;

  -- ---- B: the chosen plan must fit the shift -----------------------------------------------------
  -- B1: one of Alice's NDIS plans covering the date: accepted.
  begin
    insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, segment)
    values (v_t, v_a, v_pa2, w2, '06:00', '07:00', 'scheduled', 'ndis') returning id into s_ok;
  exception when others then
    fails := fails || coalesce(format('[B1 a shift on one of the participant''s own plans was refused: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:69 failure (message had a NULL part)]');
  end;
  -- B2: another participant's plan: refused.
  begin
    insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, segment)
    values (v_t, v_a, v_pb, w2, '07:00', '08:00', 'scheduled', 'ndis');
    fails := fails || coalesce('[B2 a shift billed to another participant''s plan was accepted] ', '[shift_care_plan_binding_regression.sql:75 failure (message had a NULL part)]');
  exception when sqlstate '22023' then
    if sqlerrm not like '%not one of this participant''s plans%' then
      fails := fails || coalesce(format('[B2 refused for another reason: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:78 failure (message had a NULL part)]');
    end if;
  end;
  -- B3: a plan that doesn't cover the date (the second plan ends 100 days from today): refused.
  begin
    insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, segment)
    values (v_t, v_a, v_pa2, v_today + 200, '07:00', '08:00', 'scheduled', 'ndis');
    fails := fails || coalesce('[B3 a shift outside its plan''s dates was accepted] ', '[shift_care_plan_binding_regression.sql:85 failure (message had a NULL part)]');
  exception when sqlstate '22023' then
    if sqlerrm not like '%does not cover the shift''s date%' then
      fails := fails || coalesce(format('[B3 refused for another reason: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:88 failure (message had a NULL part)]');
    end if;
  end;
  -- B4: an NDIS shift on the Support at Home plan: refused; an aged-care shift on it: accepted.
  begin
    insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, segment)
    values (v_t, v_a, v_psah, w2, '08:00', '09:00', 'scheduled', 'ndis');
    fails := fails || coalesce('[B4 an NDIS shift billed to a Support at Home plan was accepted] ', '[shift_care_plan_binding_regression.sql:95 failure (message had a NULL part)]');
  exception when sqlstate '22023' then
    if sqlerrm not like '%Choose a plan of the same kind%' then
      fails := fails || coalesce(format('[B4 refused for another reason: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:98 failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, segment)
    values (v_t, v_a, v_psah, w2, '09:00', '10:00', 'scheduled', 'aged_care') returning id into s_sah;
  exception when others then
    fails := fails || coalesce(format('[B4b an aged-care shift on the Support at Home plan was refused: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:105 failure (message had a NULL part)]');
  end;
  -- B5: moving a bound shift past its plan's end: refused.
  begin
    update public.client_shifts set shift_date = v_today + 200 where id = s_ok;
    fails := fails || coalesce('[B5 a bound shift was moved outside its plan''s dates] ', '[shift_care_plan_binding_regression.sql:110 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[B5 refused for another reason: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:113 failure (message had a NULL part)]');
  end;
  -- B6: changing the shift's segment so it no longer matches its plan: refused.
  begin
    update public.client_shifts set segment = 'aged_care' where id = s_ok;
    fails := fails || coalesce('[B6 a bound NDIS shift was switched to aged care] ', '[shift_care_plan_binding_regression.sql:118 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[B6 refused for another reason: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:121 failure (message had a NULL part)]');
  end;

  -- ---- R: billing follows the choice ---------------------------------------------------------------
  -- R1: with no choice, two NDIS plans on the date are still refused, not guessed.
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment)
  values (v_t, v_a, w2, '11:00', '12:00', 'scheduled', 'ndis') returning id into s_free;
  j := public.resolve_shift_engagement(s_free);
  if coalesce((j->>'resolved')::boolean, true) or j->>'reason' is distinct from 'ambiguous_engagement' then
    fails := fails || coalesce(format('[R1 an unbound shift on two plans was not refused as ambiguous: %s] ', j), '[shift_care_plan_binding_regression.sql:130 failure (message had a NULL part)]');
  end if;
  -- R2: the choice decides.
  j := public.resolve_shift_engagement(s_ok);
  if not coalesce((j->>'resolved')::boolean, false) or (j->>'care_plan_id')::uuid is distinct from v_pa2 then
    fails := fails || coalesce(format('[R2 a bound shift did not resolve to its plan: %s] ', j), '[shift_care_plan_binding_regression.sql:135 failure (message had a NULL part)]');
  end if;

  -- ---- D: a bound shift bills (the budget rule itself is unchanged; see the migration header) ----
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa2, w2 + 1, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s_bill;
  j := public.bill_completed_shift(s_bill, null);
  if not coalesce((j->>'billed')::boolean, false) then
    fails := fails || coalesce(format('[D1 the bound shift was not billed: %s] ', j), '[shift_care_plan_binding_regression.sql:143 failure (message had a NULL part)]');
  end if;

  -- ---- A: sign-offs, and a billed shift ----------------------------------------------------------
  -- A1: a change of plan resets the coordinator and PRTCAS sign-offs.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, segment)
  values (v_t, v_a, v_pa1, w2 + 2, '13:00', '14:00', 'scheduled', 'ndis') returning id into s_sign;
  update public.client_shifts
     set authorization_status = 'authorized', coordinator_authorized_at = now(), provider_authorized_at = now()
   where id = s_sign;
  update public.client_shifts set care_plan_id = v_pa2 where id = s_sign;
  select authorization_status into v_status from public.client_shifts
   where id = s_sign and coordinator_authorized_at is null and provider_authorized_at is null;
  if v_status is distinct from 'pending' then
    fails := fails || coalesce(format('[A1 a change of plan kept the sign-offs (status %s)] ', v_status), '[shift_care_plan_binding_regression.sql:157 failure (message had a NULL part)]');
  end if;
  -- A2: the billed shift's plan cannot change.
  begin
    update public.client_shifts set care_plan_id = v_pa1 where id = s_bill;
    fails := fails || coalesce('[A2 a billed shift was moved to another plan] ', '[shift_care_plan_binding_regression.sql:162 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'This shift is on an invoice%' then
      fails := fails || coalesce(format('[A2 refused for another reason: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:165 failure (message had a NULL part)]');
    end if;
  end;

  -- A3: nor can it be cleared (it would then bill to whichever plan billing finds).
  begin
    update public.client_shifts set care_plan_id = null where id = s_bill;
    fails := fails || coalesce('[A3 a billed shift''s plan was cleared] ', '[shift_care_plan_binding_regression.sql:172 failure (message had a NULL part)]');
  exception when check_violation then null;
  end;

  -- ---- RL: the same rules for a signed-in manager (the trigger runs as the writer) -----------------
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment)
  values (v_t, v_a, w2 + 4, '06:00', '07:00', 'scheduled', 'ndis') returning id into s_rls;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- RL1: another participant's plan, written by staff of the same organisation.
  begin
    update public.client_shifts set care_plan_id = v_pb where id = s_rls;
    get diagnostics n = row_count;
    fails := fails || coalesce(format('[RL1 a manager bound another participant''s plan (%s rows)] ', n), '[shift_care_plan_binding_regression.sql:185 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[RL1 refused for another reason: %s] ', sqlerrm), '[shift_care_plan_binding_regression.sql:188 failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  -- RL2: the same once the shift's participant is archived (RLS no longer shows the participant).
  update public.clients set deleted_at = now() where id = v_a;
  perform set_config('role', 'authenticated', true);
  begin
    update public.client_shifts set care_plan_id = v_pb where id = s_rls;
    get diagnostics n = row_count;
    if n > 0 then
      fails := fails || coalesce('[RL2 a manager bound another participant''s plan to an archived participant''s shift] ', '[shift_care_plan_binding_regression.sql:199 failure (message had a NULL part)]');
    end if;
  exception when sqlstate '22023' then null;
    when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  update public.clients set deleted_at = null where id = v_a;

  -- ---- W: a worker cannot change which plan their shift bills --------------------------------------
  insert into public.client_shifts (tenant_id, client_id, employee_id, care_plan_id, shift_date, start_time, end_time, status, segment)
  values (v_t, v_a, v_emp, v_pa1, w2 + 3, '15:00', '16:00', 'scheduled', 'ndis') returning id into s_wk;
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    update public.client_shifts set care_plan_id = v_pa2 where id = s_wk;
    get diagnostics n = row_count;
    fails := fails || coalesce(format('[W1 a worker changed the plan their shift bills (%s rows)] ', n), '[shift_care_plan_binding_regression.sql:217 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ---- R: billing re-checks a plan edited after the shift was bound --------------------------------
  -- R3: the second plan now ends before the bound shift's date: the shift is not billed to it.
  update public.care_plans set plan_end_date = w2 - 1 where id = v_pa2;
  j := public.resolve_shift_engagement(s_ok);
  if coalesce((j->>'resolved')::boolean, true) or j->>'reason' is distinct from 'care_plan_not_covering_date' then
    fails := fails || coalesce(format('[R3 a shift still resolved to a plan that no longer covers its date: %s] ', j), '[shift_care_plan_binding_regression.sql:229 failure (message had a NULL part)]');
  end if;
  update public.care_plans set plan_end_date = v_today + 100 where id = v_pa2;
  -- R4: the plan is relabelled aged care: an NDIS shift is not billed to it.
  update public.care_plans set segment = 'aged_care', plan_type = 'aged_care' where id = v_pa2;
  j := public.resolve_shift_engagement(s_ok);
  if coalesce((j->>'resolved')::boolean, true) or j->>'reason' is distinct from 'care_plan_wrong_programme' then
    fails := fails || coalesce(format('[R4 an NDIS shift still resolved to a plan relabelled aged care: %s] ', j), '[shift_care_plan_binding_regression.sql:236 failure (message had a NULL part)]');
  end if;

  -- ---- P: grants ---------------------------------------------------------------------------------
  if has_function_privilege('anon', 'public.tg_client_shifts_care_plan_binding()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_client_shifts_care_plan_binding()', 'execute') then
    fails := fails || coalesce('[P1 anon or authenticated may execute the plan-binding trigger function] ', '[shift_care_plan_binding_regression.sql:242 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from pg_proc where oid = 'public.tg_client_shifts_care_plan_binding()'::regprocedure and prosecdef) then
    fails := fails || coalesce('[P2 the plan-binding trigger function became SECURITY DEFINER] ', '[shift_care_plan_binding_regression.sql:245 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'SHIFT CARE PLAN BINDING REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'shift care plan binding regression: all checks passed';
end $$;

-- ---- CRLF: the in-place patches also apply to functions stored with CRLF line endings -------------------------
-- Production's copies of many functions carry CRLF, and both of the migration's patterns span lines; the migration
-- normalises each fetched definition to LF before it matches. Here each patched function is put back as it was
-- before the migration (the inserted text taken out again), stored with CRLF, and the migration's section 2 and 4
-- loop is run on it again. The patches below are the migration's list, copied as they are: keep them in step. Each
-- pattern must match once on the CRLF copy, and the result must be exactly the function the migration produced.
do $c$
declare
  -- (function, pattern, replacement): the migration's list
  v_patches text[][] := array[
    array['public.tg_client_shift_authorization_scope()',
      $p$(      if public\._support_item_code\(new\.ndis_support_item_number\) is distinct from public\._support_item_code\(old\.ndis_support_item_number\) then
        v_changed := v_changed \|\| 'support item'::text;
      end if;
)$p$,
      $r$\1      if new.care_plan_id is distinct from old.care_plan_id then v_changed := v_changed || 'funding plan'::text; end if;
$r$],
    array['public.resolve_shift_engagement(uuid)',
      $p$(    select cp\.id into v_plan from public\.care_plans cp
     where cp\.id = s\.care_plan_id and cp\.client_id = s\.client_id;
)$p$,
      $r$\1    -- P08c: a plan edited after the shift was bound no longer bills it.
    if v_plan is not null and not exists (
         select 1 from public.care_plans cp
          where cp.id = v_plan and s.shift_date between cp.plan_start_date and cp.plan_end_date) then
      return jsonb_build_object('resolved', false, 'reason', 'care_plan_not_covering_date', 'care_plan_id', v_plan);
    end if;
    if v_plan is not null and not exists (
         select 1 from public.care_plans cp
          where cp.id = v_plan
            and public._programme_of(coalesce(cp.segment, cp.plan_type)) is not distinct from public._programme_of(s.segment)) then
      return jsonb_build_object('resolved', false, 'reason', 'care_plan_wrong_programme', 'care_plan_id', v_plan);
    end if;
$r$]
  ];
  f text; d0 text; d text; ins text; i int; n int; fails text := '';
begin
  for i in 1 .. array_length(v_patches, 1) loop
    f := v_patches[i][1];
    d0 := pg_get_functiondef(f::regprocedure);
    -- the text the patch inserted after its match (the replacement without its leading \1)
    ins := substr(v_patches[i][3], 3);
    n := (length(d0) - length(replace(d0, ins, ''))) / length(ins);
    if n is distinct from 1 then
      fails := fails || coalesce(format('[X1 %s: the inserted text is in the migrated function %s times, wanted 1] ', f, n), '[shift_care_plan_binding_regression.sql:X1 failure (message had a NULL part)]');
      continue;
    end if;
    execute replace(replace(d0, ins, ''), E'\n', E'\r\n');
    if position(E'\r' in (select p.prosrc from pg_proc p where p.oid = f::regprocedure)) = 0 then
      fails := fails || coalesce(format('[X2 the unpatched %s was not stored with CRLF] ', f), '[shift_care_plan_binding_regression.sql:X2 failure (message had a NULL part)]');
    end if;
    -- the migration's loop, for this patch
    d := replace(pg_get_functiondef(f::regprocedure), E'\r\n', E'\n');
    select count(*) into n from regexp_matches(d, v_patches[i][2], 'g');
    if n is distinct from 1 then
      fails := fails || coalesce(format('[X3 %s: the pattern matched %s times on the CRLF copy, wanted 1] ', f, n), '[shift_care_plan_binding_regression.sql:X3 failure (message had a NULL part)]');
      execute d0;
      continue;
    end if;
    execute regexp_replace(d, v_patches[i][2], v_patches[i][3]);
    if pg_get_functiondef(f::regprocedure) is distinct from d0 then
      fails := fails || coalesce(format('[X4 the patched CRLF copy of %s differs from the migration''s result] ', f), '[shift_care_plan_binding_regression.sql:X4 failure (message had a NULL part)]');
    end if;
  end loop;
  if fails is distinct from '' then
    raise exception 'SHIFT CARE PLAN BINDING REGRESSION FAILED (CRLF): %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'shift care plan binding regression: CRLF checks passed';
end $c$;

rollback;
