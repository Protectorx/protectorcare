-- E2E #8 (20261019120300): a service agreement drafted from support lines that state hours and a
-- rate but no amount (care_plan_supports.allocated_amount = its default 0) showed every line as
-- "$0.00" and the plan budget as "Total agreed value". Line amounts are now hours × rate and the
-- total is the sum of the lines — in the stored agreement and in every view of it (participant and
-- family phone portal, staff register, approval preview, intake chain). Unsigned agreements are
-- repaired; signed ones are left as evidence and corrected through a variation.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_mgr uuid; v_part uuid; v_full uuid; v_other_mgr uuid;
  v_c uuid; f_full uuid; v_p uuid; v_p_pending uuid; v_p_none uuid; v_p_stated uuid;
  v_sa uuid; v_sent_bad uuid; v_signed_bad uuid; v_var uuid; v_draft_ok uuid;
  v_j jsonb; v_n int; v_v numeric; v_s text; fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Line Co', 'sla-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('Other Co', 'slb-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_mgr := gen_random_uuid(); v_part := gen_random_uuid(); v_full := gen_random_uuid(); v_other_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'sla-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_part, v_full, v_other_mgr]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'Line Manager'), (v_other_mgr, v_t2, 'Other Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_other_mgr, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, email, plan_management_type, user_id)
  values (v_t, 'Alex Rivera', 'ndis', 'active', (select email from auth.users where id = v_part), 'self_managed', v_part) returning id into v_c;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_t, v_c, 'sla-full@x.test', 'Jo Rivera', 'Parent', true, v_full) returning id into f_full;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  perform public.mportal_set_family_access(f_full, 'full');
  perform set_config('request.jwt.claims', '', true);

  -- The E2E plan: budget $45,800; 120 h + 80 h at $67.56/h, no amounts stated (the column's default 0).
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c, 'ndis', 'ndis', current_date, current_date + 365, 45800, 'active') returning id into v_p;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, item_code, description, allocated_hours, unit_price, review_status)
  values (v_t, v_p, 'Capacity', '15_056_0128_1_3', 'Community participation', 80, 67.56, 'active'),
         (v_t, v_p, 'Core', '01_011_0107_1_1', 'Assistance with self-care', 120, 67.56, 'active');
  if (select count(*) from public.care_plan_supports where care_plan_id = v_p and allocated_amount = 0) <> 2 then
    fails := fails || coalesce('[F0 fixture: amounts should default to 0] ', '[service_agreement_line_amounts_regression.sql:43 failure (message had a NULL part)]');
  end if;

  -- L1: the drafted agreement prices each line as hours × rate and totals the lines.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_sa := public.draft_service_agreement_for_plan(v_p);
  perform set_config('role', 'postgres', true); reset role;
  select total_value into v_v from public.service_agreements where id = v_sa;
  if v_v is distinct from 13512.00 then fails := fails || coalesce('[L1 total ' || coalesce(v_v::text, 'null') || ' (budget 45800 must not stand in)] ', '[service_agreement_line_amounts_regression.sql:52 failure (message had a NULL part)]'); end if;
  select string_agg((l->>'item_code') || '=' || (l->>'amount'), ',' order by l->>'item_code') into v_s
    from public.service_agreements a, jsonb_array_elements(a.lines) l where a.id = v_sa;
  if v_s is distinct from '01_011_0107_1_1=8107.20,15_056_0128_1_3=5404.80' then fails := fails || coalesce('[L1 lines ' || coalesce(v_s, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:55 failure (message had a NULL part)]'); end if;

  -- L2: a stated amount wins over hours × rate.
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c, 'ndis', 'ndis', current_date, current_date + 365, 9999, 'active') returning id into v_p_stated;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, description, allocated_hours, unit_price, allocated_amount, review_status)
  values (v_t, v_p_stated, 'Core', 'Stated', 10, 70, 5000, 'active');
  v_v := public._care_plan_agreement_value(v_p_stated, array['active']);
  if v_v is distinct from 5000 then fails := fails || coalesce('[L2 stated amount ' || coalesce(v_v::text, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:63 failure (message had a NULL part)]'); end if;
  if public._support_line_amount(0, null, 67.56) <> 0 or public._support_line_amount(null, 3, 10) <> 30 then fails := fails || coalesce('[L2 helper] ', '[service_agreement_line_amounts_regression.sql:64 failure (message had a NULL part)]'); end if;

  -- L3: a plan with no support lines at all is an un-itemised agreement: the plan budget.
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c, 'ndis', 'ndis', current_date, current_date + 365, 7000, 'active') returning id into v_p_none;
  v_v := public._care_plan_agreement_value(v_p_none, array['active']);
  if v_v is distinct from 7000 then fails := fails || coalesce('[L3 un-itemised ' || coalesce(v_v::text, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:70 failure (message had a NULL part)]'); end if;

  -- P1: the staff previews agree with the stored agreement.
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c, 'ndis', 'ndis', current_date, current_date + 365, 45800, 'pending_review') returning id into v_p_pending;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, item_code, description, allocated_hours, unit_price, review_status)
  values (v_t, v_p_pending, 'Core', '01_011_0107_1_1', 'Self-care', 120, 67.56, 'pending_review'),
         (v_t, v_p_pending, 'Capacity', '15_056_0128_1_3', 'Community', 80, 67.56, 'pending_review');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select agreement_value into v_v from public.care_plan_approval_preview(array[v_p_pending]);
  if v_v is distinct from 13512.00 then fails := fails || coalesce('[P1 approval preview ' || coalesce(v_v::text, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:81 failure (message had a NULL part)]'); end if;
  v_j := public.care_plan_intake_chain(v_p_pending);
  if (v_j->>'agreement_value')::numeric is distinct from 13512.00 then fails := fails || coalesce('[P1 intake chain value ' || coalesce(v_j->>'agreement_value', 'null') || '] ', '[service_agreement_line_amounts_regression.sql:83 failure (message had a NULL part)]'); end if;
  select string_agg(s->>'amount', ',' order by s->>'amount') into v_s from jsonb_array_elements(v_j->'supports') s;
  if v_s is distinct from '5404.80,8107.20' then fails := fails || coalesce('[P1 intake chain lines ' || coalesce(v_s, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:85 failure (message had a NULL part)]'); end if;
  -- the other tenant's manager sees nothing of it
  perform set_config('request.jwt.claims', json_build_object('sub', v_other_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.care_plan_approval_preview(array[v_p_pending]);
  if v_n <> 0 or public.care_plan_intake_chain(v_p_pending) is not null then fails := fails || coalesce('[P1 cross-tenant preview] ', '[service_agreement_line_amounts_regression.sql:89 failure (message had a NULL part)]'); end if;

  -- V1: the staff register, then the participant and the full-access family contact see the same figures.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select total_value into v_v from public.service_agreement_register() where id = v_sa;
  if v_v is distinct from 13512.00 then fails := fails || coalesce('[V1 register ' || coalesce(v_v::text, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:94 failure (message had a NULL part)]'); end if;
  perform public.send_service_agreement(v_sa);
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if v_j->'agreement'->>'id' is distinct from v_sa::text or (v_j->'agreement'->>'value')::numeric is distinct from 13512.00 then
    fails := fails || coalesce('[V1 participant ' || coalesce(v_j::text, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:99 failure (message had a NULL part)]');
  end if;
  select string_agg(l->>'amount', ',' order by l->>'amount') into v_s from jsonb_array_elements(v_j->'agreement'->'lines') l;
  if v_s is distinct from '5404.80,8107.20' then fails := fails || coalesce('[V1 participant lines ' || coalesce(v_s, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:102 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if (v_j->'agreement'->>'value')::numeric is distinct from 13512.00 then fails := fails || coalesce('[V1 family ' || coalesce(v_j::text, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:105 failure (message had a NULL part)]'); end if;
  select string_agg(l->>'amount', ',' order by l->>'amount') into v_s from jsonb_array_elements(v_j->'agreement'->'lines') l;
  if v_s is distinct from '5404.80,8107.20' then fails := fails || coalesce('[V1 family lines ' || coalesce(v_s, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:107 failure (message had a NULL part)]'); end if;
  -- what the participant signs is what they were shown
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  perform public.mportal_accept_agreement(v_sa, 'Alex Rivera', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true); reset role;
  -- (read back as the test owner: the acceptance table is not the participant's to read directly)
  select count(*) into v_n from public.service_agreement_acceptances
   where agreement_id = v_sa and (snapshot->>'value')::numeric = 13512.00
     and (select string_agg(l->>'amount', ',' order by l->>'amount') from jsonb_array_elements(snapshot->'lines') l) = '5404.80,8107.20';
  if v_n <> 1 then
    fails := fails || coalesce('[V1 signed snapshot ' || coalesce((select snapshot::text from public.service_agreement_acceptances where agreement_id = v_sa), 'none') || '] ', '[service_agreement_line_amounts_regression.sql:118 failure (message had a NULL part)]');
  end if;

  -- R1: agreements drafted before the fix — unsigned ones are repaired, signed ones are not.
  insert into public.service_agreements (tenant_id, client_id, version, status, start_date, end_date, total_value, lines, sent_at)
  values (v_t, v_c, 1, 'sent', current_date, current_date + 365, 45800,
          '[{"description":"Self-care","item_code":"01_011_0107_1_1","hours":120,"unit_price":67.56,"amount":0},
            {"description":"Community","item_code":"15_056_0128_1_3","hours":80,"unit_price":67.56,"amount":0},
            {"description":"Plan review","amount":250}]', now())
  returning id into v_sent_bad;
  insert into public.service_agreements (tenant_id, client_id, version, status, start_date, end_date, total_value, lines, sent_at, signed_at)
  values (v_t, v_c, 1, 'signed', current_date - 30, current_date + 335, 45800,
          '[{"description":"Self-care","hours":120,"unit_price":67.56,"amount":0}]', now() - interval '30 days', now() - interval '29 days')
  returning id into v_signed_bad;
  insert into public.service_agreements (tenant_id, client_id, version, status, start_date, end_date, total_value, lines)
  values (v_t, v_c, 1, 'draft', current_date, current_date + 365, 700, '[{"description":"Self-care","hours":10,"unit_price":70,"amount":700}]')
  returning id into v_draft_ok;

  -- (counted across the whole database, so only "at least ours" is asserted; ours are checked below)
  v_n := public._repair_service_agreement_amounts();
  if v_n < 1 then fails := fails || coalesce('[R1 repaired ' || v_n || '] ', '[service_agreement_line_amounts_regression.sql:138 failure (message had a NULL part)]'); end if;
  select total_value into v_v from public.service_agreements where id = v_sent_bad;
  if v_v is distinct from 13762.00 then fails := fails || coalesce('[R1 repaired total ' || coalesce(v_v::text, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:140 failure (message had a NULL part)]'); end if;
  select string_agg(coalesce(l->>'amount', 'null'), ',' order by t.ord) into v_s
    from public.service_agreements a, jsonb_array_elements(a.lines) with ordinality t(l, ord) where a.id = v_sent_bad;
  if v_s is distinct from '8107.20,5404.80,250' then fails := fails || coalesce('[R1 repaired lines ' || coalesce(v_s, 'null') || '] ', '[service_agreement_line_amounts_regression.sql:143 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_sent_bad and action = 'service_agreement_amounts_repaired'
                    and tenant_id = v_t and (old_data->>'total_value')::numeric = 45800 and (new_data->>'total_value')::numeric = 13762) then
    fails := fails || coalesce('[R1 repair not audited] ', '[service_agreement_line_amounts_regression.sql:146 failure (message had a NULL part)]');
  end if;
  if (select total_value from public.service_agreements where id = v_signed_bad) is distinct from 45800
     or (select lines->0->>'amount' from public.service_agreements where id = v_signed_bad) is distinct from '0' then
    fails := fails || coalesce('[R2 signed agreement changed] ', '[service_agreement_line_amounts_regression.sql:150 failure (message had a NULL part)]');
  end if;
  if (select total_value from public.service_agreements where id = v_draft_ok) is distinct from 700 then fails := fails || coalesce('[R3 good draft changed] ', '[service_agreement_line_amounts_regression.sql:152 failure (message had a NULL part)]'); end if;
  if public._repair_service_agreement_amounts() <> 0 then fails := fails || coalesce('[R4 repair not idempotent] ', '[service_agreement_line_amounts_regression.sql:153 failure (message had a NULL part)]'); end if;

  -- R5: a signed $0-line agreement is corrected through a variation, which starts priced.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_var := public.create_service_agreement_variation(v_signed_bad, 'Line amounts were missing');
  perform set_config('role', 'postgres', true); reset role;
  select total_value, lines->0->>'amount', version into v_v, v_s, v_n from public.service_agreements where id = v_var;
  if v_v is distinct from 8107.20 or v_s is distinct from '8107.20' or v_n is distinct from 2 then
    fails := fails || coalesce('[R5 variation ' || coalesce(v_v::text, 'null') || '/' || coalesce(v_s, 'null') || '/' || coalesce(v_n, -1) || '] ', '[service_agreement_line_amounts_regression.sql:162 failure (message had a NULL part)]');
  end if;
  -- a variation of a correctly priced agreement copies it unchanged (total included)
  if public._agreement_lines_fill_amounts('[{"description":"x","hours":2,"unit_price":5,"amount":7}]'::jsonb)
     is distinct from '[{"description":"x","hours":2,"unit_price":5,"amount":7}]'::jsonb then fails := fails || coalesce('[R5 stated amount changed] ', '[service_agreement_line_amounts_regression.sql:166 failure (message had a NULL part)]'); end if;
  if public._agreement_lines_fill_amounts('[]'::jsonb) is distinct from '[]'::jsonb
     or public._agreement_lines_fill_amounts('{}'::jsonb) is distinct from '{}'::jsonb then fails := fails || coalesce('[R5 non-lines] ', '[service_agreement_line_amounts_regression.sql:168 failure (message had a NULL part)]'); end if;

  -- G1: the internal helpers and the repair are not callable by signed-in users or anon.
  if has_function_privilege('authenticated', 'public._repair_service_agreement_amounts()', 'execute')
     or has_function_privilege('anon', 'public._repair_service_agreement_amounts()', 'execute')
     or has_function_privilege('authenticated', 'public._care_plan_agreement_value(uuid, text[])', 'execute')
     or has_function_privilege('authenticated', 'public._agreement_lines_fill_amounts(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public._draft_service_agreement(uuid, uuid)', 'execute')
     or has_function_privilege('anon', 'public.create_service_agreement_variation(uuid, text)', 'execute') then
    fails := fails || coalesce('[G1 grants] ', '[service_agreement_line_amounts_regression.sql:177 failure (message had a NULL part)]');
  end if;
  if (select provolatile from pg_proc where oid = 'public.create_service_agreement_variation(uuid, text)'::regprocedure) <> 'v'
     or (select provolatile from pg_proc where oid = 'public._repair_service_agreement_amounts()'::regprocedure) <> 'v' then
    fails := fails || coalesce('[G2 writers must be volatile] ', '[service_agreement_line_amounts_regression.sql:181 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'SERVICE AGREEMENT LINE AMOUNTS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'service agreement line amounts regression: all checks passed';
end $$;

rollback;
