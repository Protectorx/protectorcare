-- Tenant Admin / PRTCAS design (20260928130000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_plat uuid; v_t uuid; v_other uuid;
  v_pa uuid; v_ta uuid; v_mgr uuid; v_mgr2 uuid; v_oth uuid;
  v_client uuid; v_other_client uuid; v_r uuid; v_j jsonb; v_s text; v_n numeric; v_cnt int; v_b boolean;
  v_wf uuid; v_inst uuid; v_restr uuid;
  fails text := '';
begin
  -- the PRTCAS umbrella tenant may already exist (seeded); reuse it, else create one
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-' || substr(md5(random()::text),1,8), 'enterprise', true) returning id into v_plat;
  end if;
  insert into public.tenants (name, slug, plan) values ('Harbour Test', 'hc-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('Other Test', 'ot-' || substr(md5(random()::text),1,8), 'starter') returning id into v_other;

  v_pa := gen_random_uuid(); v_ta := gen_random_uuid(); v_mgr := gen_random_uuid(); v_mgr2 := gen_random_uuid(); v_oth := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'adm-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_pa, v_ta, v_mgr, v_mgr2, v_oth]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_pa, v_plat, 'PRTCAS Admin'), (v_ta, v_t, 'Tenant Admin'), (v_mgr, v_t, 'Manager One'),
    (v_mgr2, v_t, 'Manager Two'), (v_oth, v_other, 'Other Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_pa, 'company_admin'), (v_ta, 'company_admin'), (v_mgr, 'manager'), (v_mgr2, 'manager'), (v_oth, 'manager')
    on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'RI Client', 'ndis', 'active') returning id into v_client;
  insert into public.clients (tenant_id, name, segment, status) values (v_other, 'Other Client', 'ndis', 'active') returning id into v_other_client;

  -- ── who is PRTCAS ─────────────────────────────────────────────────────────────────────────────
  if not public.is_prtcas_operator(v_pa) then fails := fails || '[P1 umbrella admin not PRTCAS] '; end if;
  if public.is_prtcas_operator(v_ta) then fails := fails || '[P2 tenant admin treated as PRTCAS] '; end if;
  if public.is_prtcas_operator(v_mgr) then fails := fails || '[P3 manager treated as PRTCAS] '; end if;

  perform set_config('role', 'authenticated', true);

  -- tenant admin is refused every PRTCAS-only function and sees no platform notices
  perform set_config('request.jwt.claims', json_build_object('sub', v_ta, 'role', 'authenticated')::text, true);
  begin perform public.prtcas_ai_register(); fails := fails || '[P4 ai register open to tenant] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[P4 ' || sqlerrm || '] '; end if; end;
  begin perform public.prtcas_audit_log(v_t, 10); fails := fails || '[P5 audit log open to tenant] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[P5 ' || sqlerrm || '] '; end if; end;
  begin perform public.prtcas_roi_telemetry(); fails := fails || '[P6 roi open to tenant] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[P6 ' || sqlerrm || '] '; end if; end;
  begin perform public.prtcas_access_overview(); fails := fails || '[P7 access open to tenant] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[P7 ' || sqlerrm || '] '; end if; end;
  begin perform public.prtcas_add_regulatory_notice('NDIA', current_date, 'x', null); fails := fails || '[P8 notices open to tenant] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[P8 ' || sqlerrm || '] '; end if; end;
  if (public.admin_nav_badges() ? 'prtcas_approvals') then fails := fails || '[P9 tenant badge has PRTCAS count] '; end if;

  -- ── PRTCAS: notices, register rules ───────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  v_r := public.prtcas_add_regulatory_notice('NDIA', current_date, 'Pricing Arrangements update', 'Re-import price caps');
  select count(*) into v_cnt from public.platform_regulatory_notices where id = v_r;
  if v_cnt <> 1 then fails := fails || '[N1 notice not visible to PRTCAS] '; end if;
  v_s := public.prtcas_set_regulatory_notice_status(v_r, 'acknowledged');
  if (select status from public.platform_regulatory_notices where id = v_r) is distinct from 'acknowledged' then fails := fails || '[N2 not acknowledged] '; end if;
  begin perform public.prtcas_set_regulatory_notice_status(v_r, 'acknowledged'); fails := fails || '[N3 double ack] ';
  exception when others then if sqlerrm <> 'already_acknowledged' then fails := fails || '[N3 ' || sqlerrm || '] '; end if; end;

  select count(*) into v_cnt from public.prtcas_ai_register() x where x.tier = 'train';
  if v_cnt <> 17 then fails := fails || '[A1 train rows ' || v_cnt || '] '; end if;
  select count(*) into v_cnt from public.prtcas_ai_register() x where x.tier = 'excluded';
  if v_cnt <> 9 then fails := fails || '[A2 excluded rows ' || v_cnt || '] '; end if;
  begin perform public.prtcas_ai_log_supervised_hours('audit_log', 10, null); fails := fails || '[A3 excluded trained] ';
  exception when others then if sqlerrm <> 'excluded_from_training' then fails := fails || '[A3 ' || sqlerrm || '] '; end if; end;
  v_n := public.prtcas_ai_log_supervised_hours('shift_matching', 800, 'week 1');
  if v_n is distinct from 800.0 then fails := fails || '[A4 hours ' || coalesce(v_n::text, 'null') || '] '; end if;
  select x.auto_act_eligible into v_b from public.prtcas_ai_register() x where x.key = 'shift_matching';
  if v_b then fails := fails || '[A5 eligible below 5,000 h] '; end if;
  -- a mistake: required = supervised + 10,000
  v_n := public.prtcas_ai_record_mistake('shift_matching', 'matched a worker on leave');
  if v_n is distinct from 10800.0 then fails := fails || '[A6 penalty ' || coalesce(v_n::text, 'null') || '] '; end if;
  -- 100% confidence + enough hours → eligible (care-plan intake measured from feedback)
  perform set_config('role', 'postgres', true);
  insert into public.ai_extraction_feedback (tenant_id, flow, action) values (v_plat, 'care_plan_extraction', 'approved');
  perform set_config('role', 'authenticated', true);
  perform public.prtcas_ai_log_supervised_hours('care_plan_intake', 1000, null);
  select x.auto_act_eligible into v_b from public.prtcas_ai_register() x where x.key = 'care_plan_intake';
  if v_b then fails := fails || '[A7 eligible at 1,000 h] '; end if;
  for i in 1..4 loop perform public.prtcas_ai_log_supervised_hours('care_plan_intake', 1000, null); end loop;
  select x.auto_act_eligible into v_b from public.prtcas_ai_register() x where x.key = 'care_plan_intake';
  if not coalesce(v_b, false) then fails := fails || '[A8 not eligible at 5,000 h + 100%] '; end if;
  perform set_config('role', 'postgres', true);
  insert into public.ai_extraction_feedback (tenant_id, flow, action) values (v_plat, 'care_plan_extraction', 'rejected');
  perform set_config('role', 'authenticated', true);
  select x.auto_act_eligible into v_b from public.prtcas_ai_register() x where x.key = 'care_plan_intake';
  if v_b then fails := fails || '[A9 eligible below 100%] '; end if;

  -- dual-factor off needs MFA
  begin perform public.prtcas_set_dual_factor(false); fails := fails || '[D1 disabled without MFA] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[D1 ' || sqlerrm || '] '; end if; end;
  v_j := public.prtcas_access_overview();
  if (v_j->>'dual_factor')::boolean is distinct from true then fails := fails || '[D2 policy ' || coalesce(v_j::text, 'null') || '] '; end if;

  -- ── restricted payments (tenant) ──────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_r := public.restrict_payee('BrightPath Therapy', '51 824 753 556', 'risk review');
  perform set_config('role', 'postgres', true);  -- payee_is_restricted is internal (trigger helper)
  if not public.payee_is_restricted(v_t, '51824753556') then fails := fails || '[R1 not restricted] '; end if;
  if public.payee_is_restricted(v_other, '51824753556') then fails := fails || '[R2 leaked to other tenant] '; end if;
  perform set_config('role', 'authenticated', true);
  begin perform public.restrict_payee('Dup', '51824753556', 'again'); fails := fails || '[R3 duplicate] ';
  exception when others then if sqlerrm <> 'already_restricted' then fails := fails || '[R3 ' || sqlerrm || '] '; end if; end;
  begin perform public.request_payment_release(v_r, 'cleared'); fails := fails || '[R4 release without MFA] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[R4 ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_s := public.request_payment_release(v_r, 'evidence received');
  if v_s is distinct from 'release_requested' then fails := fails || '[R5 ' || coalesce(v_s, 'null') || '] '; end if;
  begin perform public.approve_payment_release(v_r); fails := fails || '[R6 self-approved] ';
  exception when others then if sqlerrm <> 'second_approver_required' then fails := fails || '[R6 ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_oth, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.approve_payment_release(v_r); fails := fails || '[R7 cross-tenant approve] ';
  exception when others then if sqlerrm <> 'not_found' then fails := fails || '[R7 ' || sqlerrm || '] '; end if; end;
  select count(*) into v_cnt from public.list_payment_restrictions();
  if v_cnt <> 0 then fails := fails || '[R8 other tenant sees restriction] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr2, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_s := public.approve_payment_release(v_r);
  perform set_config('role', 'postgres', true);
  if v_s is distinct from 'cleared' or public.payee_is_restricted(v_t, '51824753556') then fails := fails || '[R9 not cleared] '; end if;
  perform set_config('role', 'authenticated', true);

  -- ── reportable incident ───────────────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.create_reportable_incident(v_other_client, 'death', 'x'); fails := fails || '[I1 other tenant client] ';
  exception when others then if sqlerrm <> 'client_not_found' then fails := fails || '[I1 ' || sqlerrm || '] '; end if; end;
  begin perform public.create_reportable_incident(v_client, 'not_a_category', 'x'); fails := fails || '[I2 bad category] ';
  exception when others then if sqlerrm <> 'unknown_category' then fails := fails || '[I2 ' || sqlerrm || '] '; end if; end;
  v_j := public.create_reportable_incident(v_client, 'serious_injury', 'Fall in bathroom', 'First aid, GP called', now() - interval '1 hour');
  if (v_j->>'incident_id') is null then fails := fails || '[I3 no incident] '; end if;
  if (v_j->>'notification_due_at') is null then fails := fails || '[I4 no notice clock ' || coalesce(v_j::text, 'null') || '] '; end if;
  if (v_j->>'priority')::int is distinct from 1 then fails := fails || '[I5 priority ' || coalesce(v_j::text, 'null') || '] '; end if;
  select count(*) into v_cnt from public.list_reportable_incidents(10);
  if v_cnt <> 1 then fails := fails || '[I6 list ' || v_cnt || '] '; end if;

  -- ── branding ──────────────────────────────────────────────────────────────────────────────────
  begin perform public.set_tenant_branding('Nope', null); fails := fails || '[W1 manager rebranded] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[W1 ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ta, 'role', 'authenticated')::text, true);
  v_j := public.set_tenant_branding('Harbour Care', 'https://example.test/logo.png');
  if v_j->>'name' is distinct from 'Harbour Care' or v_j->>'logo_url' is distinct from 'https://example.test/logo.png' then
    fails := fails || '[W2 ' || coalesce(v_j::text, 'null') || '] ';
  end if;
  if (v_j->>'verified')::boolean then fails := fails || '[W3 unverified tenant shown verified] '; end if;
  begin perform public.set_tenant_branding('Harbour Care', 'javascript:alert(1)'); fails := fails || '[W4 bad logo url] ';
  exception when others then if sqlerrm <> 'invalid_logo_url' then fails := fails || '[W4 ' || sqlerrm || '] '; end if; end;

  -- ── review follow-ups ─────────────────────────────────────────────────────────────────────────
  -- PRTCAS approval queue: all pending instances in the umbrella tenant, n of m, awaiting-me flag
  perform set_config('role', 'postgres', true);
  insert into public.approval_workflows (tenant_id, entity_type, name, steps)
  values (v_plat, 'expense', 'Purchases', '[{"key":"m","label":"Manager","approver_role":"manager"},{"key":"a","label":"Compliance","approver_role":"company_admin"}]'::jsonb)
  returning id into v_wf;
  insert into public.approval_instances (tenant_id, workflow_id, entity_type, subject, current_step, status, created_by)
  values (v_plat, v_wf, 'expense', 'Hoist sling replacement', 0, 'pending', v_pa) returning id into v_inst;
  perform set_config('role', 'authenticated', true);

  perform set_config('request.jwt.claims', json_build_object('sub', v_ta, 'role', 'authenticated')::text, true);
  begin perform public.prtcas_approval_queue(); fails := fails || '[Q1 queue open to tenant] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[Q1 ' || sqlerrm || '] '; end if; end;
  begin perform public.prtcas_screening_audit(v_t); fails := fails || '[Q2 screening open to tenant] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[Q2 ' || sqlerrm || '] '; end if; end;
  begin perform public.verify_audit_chain(v_other, 10); fails := fails || '[Q3 tenant verified another chain] ';
  exception when others then if sqlerrm <> 'not your audit chain' then fails := fails || '[Q3 ' || sqlerrm || '] '; end if; end;
  if not (public.admin_nav_badges() ? 'portal_requests') then fails := fails || '[Q4 no portal_requests badge] '; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.prtcas_approval_queue() q
   where q.id = v_inst and q.step_no = 1 and q.step_total = 2 and q.raised_by = 'PRTCAS Admin' and q.awaiting_me = false;
  if v_cnt <> 1 then fails := fails || '[Q5 queue row wrong] '; end if;
  v_j := public.verify_audit_chain(v_t, 10);
  if (v_j ? 'ok') is not true then fails := fails || '[Q6 PRTCAS chain verify ' || coalesce(v_j::text, 'null') || '] '; end if;
  -- Audit exports are approval-gated since 20260930040100 (see auditor_admin_gaps_regression): run
  -- this one with the dual-factor policy off, where a request is approved on creation. Exports need
  -- an MFA (aal2) session in both modes (20261002050300).
  perform set_config('role', 'postgres', true); reset role;
  insert into public.platform_policies (key, value, updated_at) values ('dual_factor_override', 'false'::jsonb, now())
  on conflict (key) do update set value = excluded.value;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.prtcas_request_audit_export(v_t, 'screening_audit', null, null, 'regression check');
  select count(*) into v_cnt from public.prtcas_screening_audit(v_t);
  if v_cnt <> 0 then fails := fails || '[Q7 screening rows ' || v_cnt || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.platform_policies set value = 'true'::jsonb where key = 'dual_factor_override';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  v_j := public.prtcas_audit_pack(v_t, current_date - 90, current_date);
  if not (v_j ? 'workers_current') then fails := fails || '[Q8 pack ' || coalesce(v_j::text, 'null') || '] '; end if;

  -- held invoices: tenant-isolated
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_restr := public.restrict_payee('Held Co', '53 004 085 616', 'probation');
  select count(*) into v_cnt from public.list_restricted_held_invoices(v_restr);
  if v_cnt <> 0 then fails := fails || '[Q9 held rows ' || v_cnt || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_oth, 'role', 'authenticated')::text, true);
  begin perform public.list_restricted_held_invoices(v_restr); fails := fails || '[Q10 held invoices cross-tenant] ';
  exception when others then if sqlerrm <> 'not_found' then fails := fails || '[Q10 ' || sqlerrm || '] '; end if; end;

  if fails <> '' then raise exception 'admin_prtcas_design regression FAILED: %', fails; end if;
  raise notice 'admin_prtcas_design regression PASS';
end $$;

rollback;
