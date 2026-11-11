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
  if not coalesce(public.is_prtcas_operator(v_pa), false) then fails := fails || coalesce('[P1 umbrella admin not PRTCAS] ', '[admin_prtcas_design_regression.sql:38 failure (message had a NULL part)]'); end if;
  if public.is_prtcas_operator(v_ta) then fails := fails || coalesce('[P2 tenant admin treated as PRTCAS] ', '[admin_prtcas_design_regression.sql:39 failure (message had a NULL part)]'); end if;
  if public.is_prtcas_operator(v_mgr) then fails := fails || coalesce('[P3 manager treated as PRTCAS] ', '[admin_prtcas_design_regression.sql:40 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);

  -- tenant admin is refused every PRTCAS-only function and sees no platform notices
  perform set_config('request.jwt.claims', json_build_object('sub', v_ta, 'role', 'authenticated')::text, true);
  begin perform public.prtcas_ai_register(); fails := fails || coalesce('[P4 ai register open to tenant] ', '[admin_prtcas_design_regression.sql:46 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P4 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:47 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_audit_log(v_t, 10); fails := fails || coalesce('[P5 audit log open to tenant] ', '[admin_prtcas_design_regression.sql:48 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P5 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:49 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_roi_telemetry(); fails := fails || coalesce('[P6 roi open to tenant] ', '[admin_prtcas_design_regression.sql:50 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P6 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:51 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_access_overview(); fails := fails || coalesce('[P7 access open to tenant] ', '[admin_prtcas_design_regression.sql:52 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P7 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:53 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_add_regulatory_notice('NDIA', current_date, 'x', null); fails := fails || coalesce('[P8 notices open to tenant] ', '[admin_prtcas_design_regression.sql:54 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P8 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:55 failure (message had a NULL part)]'); end if; end;
  if (public.admin_nav_badges() ? 'prtcas_approvals') then fails := fails || coalesce('[P9 tenant badge has PRTCAS count] ', '[admin_prtcas_design_regression.sql:56 failure (message had a NULL part)]'); end if;

  -- ── PRTCAS: notices, register rules ───────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  v_r := public.prtcas_add_regulatory_notice('NDIA', current_date, 'Pricing Arrangements update', 'Re-import price caps');
  select count(*) into v_cnt from public.platform_regulatory_notices where id = v_r;
  if v_cnt <> 1 then fails := fails || coalesce('[N1 notice not visible to PRTCAS] ', '[admin_prtcas_design_regression.sql:62 failure (message had a NULL part)]'); end if;
  v_s := public.prtcas_set_regulatory_notice_status(v_r, 'acknowledged');
  if (select status from public.platform_regulatory_notices where id = v_r) is distinct from 'acknowledged' then fails := fails || coalesce('[N2 not acknowledged] ', '[admin_prtcas_design_regression.sql:64 failure (message had a NULL part)]'); end if;
  begin perform public.prtcas_set_regulatory_notice_status(v_r, 'acknowledged'); fails := fails || coalesce('[N3 double ack] ', '[admin_prtcas_design_regression.sql:65 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'already_acknowledged' then fails := fails || coalesce('[N3 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:66 failure (message had a NULL part)]'); end if; end;

  select count(*) into v_cnt from public.prtcas_ai_register() x where x.tier = 'train';
  if v_cnt <> 17 then fails := fails || coalesce('[A1 train rows ' || v_cnt || '] ', '[admin_prtcas_design_regression.sql:69 failure (message had a NULL part)]'); end if;
  select count(*) into v_cnt from public.prtcas_ai_register() x where x.tier = 'excluded';
  if v_cnt <> 9 then fails := fails || coalesce('[A2 excluded rows ' || v_cnt || '] ', '[admin_prtcas_design_regression.sql:71 failure (message had a NULL part)]'); end if;
  begin perform public.prtcas_ai_log_supervised_hours('audit_log', 10, null); fails := fails || coalesce('[A3 excluded trained] ', '[admin_prtcas_design_regression.sql:72 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'excluded_from_training' then fails := fails || coalesce('[A3 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:73 failure (message had a NULL part)]'); end if; end;
  v_n := public.prtcas_ai_log_supervised_hours('shift_matching', 800, 'week 1');
  if v_n is distinct from 800.0 then fails := fails || coalesce('[A4 hours ' || coalesce(v_n::text, 'null') || '] ', '[admin_prtcas_design_regression.sql:75 failure (message had a NULL part)]'); end if;
  select x.auto_act_eligible into v_b from public.prtcas_ai_register() x where x.key = 'shift_matching';
  if v_b then fails := fails || coalesce('[A5 eligible below 5,000 h] ', '[admin_prtcas_design_regression.sql:77 failure (message had a NULL part)]'); end if;
  -- a mistake: required = supervised + 10,000
  v_n := public.prtcas_ai_record_mistake('shift_matching', 'matched a worker on leave');
  if v_n is distinct from 10800.0 then fails := fails || coalesce('[A6 penalty ' || coalesce(v_n::text, 'null') || '] ', '[admin_prtcas_design_regression.sql:80 failure (message had a NULL part)]'); end if;
  -- 100% confidence + enough hours → eligible (care-plan intake measured from feedback)
  perform set_config('role', 'postgres', true);
  insert into public.ai_extraction_feedback (tenant_id, flow, action) values (v_plat, 'care_plan_extraction', 'approved');
  perform set_config('role', 'authenticated', true);
  perform public.prtcas_ai_log_supervised_hours('care_plan_intake', 1000, null);
  select x.auto_act_eligible into v_b from public.prtcas_ai_register() x where x.key = 'care_plan_intake';
  if v_b then fails := fails || coalesce('[A7 eligible at 1,000 h] ', '[admin_prtcas_design_regression.sql:87 failure (message had a NULL part)]'); end if;
  for i in 1..4 loop perform public.prtcas_ai_log_supervised_hours('care_plan_intake', 1000, null); end loop;
  select x.auto_act_eligible into v_b from public.prtcas_ai_register() x where x.key = 'care_plan_intake';
  if not coalesce(v_b, false) then fails := fails || coalesce('[A8 not eligible at 5,000 h + 100%] ', '[admin_prtcas_design_regression.sql:90 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  insert into public.ai_extraction_feedback (tenant_id, flow, action) values (v_plat, 'care_plan_extraction', 'rejected');
  perform set_config('role', 'authenticated', true);
  select x.auto_act_eligible into v_b from public.prtcas_ai_register() x where x.key = 'care_plan_intake';
  if v_b then fails := fails || coalesce('[A9 eligible below 100%] ', '[admin_prtcas_design_regression.sql:95 failure (message had a NULL part)]'); end if;

  -- dual-factor off needs MFA
  begin perform public.prtcas_set_dual_factor(false); fails := fails || coalesce('[D1 disabled without MFA] ', '[admin_prtcas_design_regression.sql:98 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || coalesce('[D1 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:99 failure (message had a NULL part)]'); end if; end;
  v_j := public.prtcas_access_overview();
  if (v_j->>'dual_factor')::boolean is distinct from true then fails := fails || coalesce('[D2 policy ' || coalesce(v_j::text, 'null') || '] ', '[admin_prtcas_design_regression.sql:101 failure (message had a NULL part)]'); end if;

  -- ── restricted payments (tenant) ──────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_r := public.restrict_payee('BrightPath Therapy', '51 824 753 556', 'risk review');
  perform set_config('role', 'postgres', true);  -- payee_is_restricted is internal (trigger helper)
  if not coalesce(public.payee_is_restricted(v_t, '51824753556'), false) then fails := fails || coalesce('[R1 not restricted] ', '[admin_prtcas_design_regression.sql:107 failure (message had a NULL part)]'); end if;
  if public.payee_is_restricted(v_other, '51824753556') then fails := fails || coalesce('[R2 leaked to other tenant] ', '[admin_prtcas_design_regression.sql:108 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  begin perform public.restrict_payee('Dup', '51824753556', 'again'); fails := fails || coalesce('[R3 duplicate] ', '[admin_prtcas_design_regression.sql:110 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'already_restricted' then fails := fails || coalesce('[R3 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:111 failure (message had a NULL part)]'); end if; end;
  begin perform public.request_payment_release(v_r, 'cleared'); fails := fails || coalesce('[R4 release without MFA] ', '[admin_prtcas_design_regression.sql:112 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || coalesce('[R4 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:113 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_s := public.request_payment_release(v_r, 'evidence received');
  if v_s is distinct from 'release_requested' then fails := fails || coalesce('[R5 ' || coalesce(v_s, 'null') || '] ', '[admin_prtcas_design_regression.sql:116 failure (message had a NULL part)]'); end if;
  begin perform public.approve_payment_release(v_r); fails := fails || coalesce('[R6 self-approved] ', '[admin_prtcas_design_regression.sql:117 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'second_approver_required' then fails := fails || coalesce('[R6 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:118 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_oth, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.approve_payment_release(v_r); fails := fails || coalesce('[R7 cross-tenant approve] ', '[admin_prtcas_design_regression.sql:120 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[R7 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:121 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_cnt from public.list_payment_restrictions();
  if v_cnt <> 0 then fails := fails || coalesce('[R8 other tenant sees restriction] ', '[admin_prtcas_design_regression.sql:123 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr2, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_s := public.approve_payment_release(v_r);
  perform set_config('role', 'postgres', true);
  if v_s is distinct from 'cleared' or public.payee_is_restricted(v_t, '51824753556') then fails := fails || coalesce('[R9 not cleared] ', '[admin_prtcas_design_regression.sql:127 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);

  -- ── reportable incident ───────────────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.create_reportable_incident(v_other_client, 'death', 'x'); fails := fails || coalesce('[I1 other tenant client] ', '[admin_prtcas_design_regression.sql:132 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'client_not_found' then fails := fails || coalesce('[I1 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:133 failure (message had a NULL part)]'); end if; end;
  begin perform public.create_reportable_incident(v_client, 'not_a_category', 'x'); fails := fails || coalesce('[I2 bad category] ', '[admin_prtcas_design_regression.sql:134 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'unknown_category' then fails := fails || coalesce('[I2 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:135 failure (message had a NULL part)]'); end if; end;
  v_j := public.create_reportable_incident(v_client, 'serious_injury', 'Fall in bathroom', 'First aid, GP called', now() - interval '1 hour');
  if (v_j->>'incident_id') is null then fails := fails || coalesce('[I3 no incident] ', '[admin_prtcas_design_regression.sql:137 failure (message had a NULL part)]'); end if;
  if (v_j->>'notification_due_at') is null then fails := fails || coalesce('[I4 no notice clock ' || coalesce(v_j::text, 'null') || '] ', '[admin_prtcas_design_regression.sql:138 failure (message had a NULL part)]'); end if;
  if (v_j->>'priority')::int is distinct from 1 then fails := fails || coalesce('[I5 priority ' || coalesce(v_j::text, 'null') || '] ', '[admin_prtcas_design_regression.sql:139 failure (message had a NULL part)]'); end if;
  select count(*) into v_cnt from public.list_reportable_incidents(10);
  if v_cnt <> 1 then fails := fails || coalesce('[I6 list ' || v_cnt || '] ', '[admin_prtcas_design_regression.sql:141 failure (message had a NULL part)]'); end if;

  -- ── branding ──────────────────────────────────────────────────────────────────────────────────
  begin perform public.set_tenant_branding('Nope', null); fails := fails || coalesce('[W1 manager rebranded] ', '[admin_prtcas_design_regression.sql:144 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[W1 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:145 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ta, 'role', 'authenticated')::text, true);
  v_j := public.set_tenant_branding('Harbour Care', 'https://example.test/logo.png');
  if v_j->>'name' is distinct from 'Harbour Care' or v_j->>'logo_url' is distinct from 'https://example.test/logo.png' then
    fails := fails || coalesce('[W2 ' || coalesce(v_j::text, 'null') || '] ', '[admin_prtcas_design_regression.sql:149 failure (message had a NULL part)]');
  end if;
  if (v_j->>'verified')::boolean then fails := fails || coalesce('[W3 unverified tenant shown verified] ', '[admin_prtcas_design_regression.sql:151 failure (message had a NULL part)]'); end if;
  begin perform public.set_tenant_branding('Harbour Care', 'javascript:alert(1)'); fails := fails || coalesce('[W4 bad logo url] ', '[admin_prtcas_design_regression.sql:152 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_logo_url' then fails := fails || coalesce('[W4 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:153 failure (message had a NULL part)]'); end if; end;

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
  begin perform public.prtcas_approval_queue(); fails := fails || coalesce('[Q1 queue open to tenant] ', '[admin_prtcas_design_regression.sql:166 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[Q1 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:167 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_screening_audit(v_t); fails := fails || coalesce('[Q2 screening open to tenant] ', '[admin_prtcas_design_regression.sql:168 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[Q2 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:169 failure (message had a NULL part)]'); end if; end;
  begin perform public.verify_audit_chain(v_other, 10); fails := fails || coalesce('[Q3 tenant verified another chain] ', '[admin_prtcas_design_regression.sql:170 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not your audit chain' then fails := fails || coalesce('[Q3 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:171 failure (message had a NULL part)]'); end if; end;
  if not coalesce(public.admin_nav_badges() ? 'portal_requests', false) then fails := fails || coalesce('[Q4 no portal_requests badge] ', '[admin_prtcas_design_regression.sql:172 failure (message had a NULL part)]'); end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.prtcas_approval_queue() q
   where q.id = v_inst and q.step_no = 1 and q.step_total = 2 and q.raised_by = 'PRTCAS Admin' and q.awaiting_me = false;
  if v_cnt <> 1 then fails := fails || coalesce('[Q5 queue row wrong] ', '[admin_prtcas_design_regression.sql:177 failure (message had a NULL part)]'); end if;
  v_j := public.verify_audit_chain(v_t, 10);
  if (v_j ? 'ok') is not true then fails := fails || coalesce('[Q6 PRTCAS chain verify ' || coalesce(v_j::text, 'null') || '] ', '[admin_prtcas_design_regression.sql:179 failure (message had a NULL part)]'); end if;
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
  if v_cnt <> 0 then fails := fails || coalesce('[Q7 screening rows ' || v_cnt || '] ', '[admin_prtcas_design_regression.sql:190 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.platform_policies set value = 'true'::jsonb where key = 'dual_factor_override';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  v_j := public.prtcas_audit_pack(v_t, current_date - 90, current_date);
  if not coalesce(v_j ? 'workers_current', false) then fails := fails || coalesce('[Q8 pack ' || coalesce(v_j::text, 'null') || '] ', '[admin_prtcas_design_regression.sql:196 failure (message had a NULL part)]'); end if;

  -- held invoices: tenant-isolated
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_restr := public.restrict_payee('Held Co', '53 004 085 616', 'probation');
  select count(*) into v_cnt from public.list_restricted_held_invoices(v_restr);
  if v_cnt <> 0 then fails := fails || coalesce('[Q9 held rows ' || v_cnt || '] ', '[admin_prtcas_design_regression.sql:202 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_oth, 'role', 'authenticated')::text, true);
  begin perform public.list_restricted_held_invoices(v_restr); fails := fails || coalesce('[Q10 held invoices cross-tenant] ', '[admin_prtcas_design_regression.sql:204 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[Q10 ' || sqlerrm || '] ', '[admin_prtcas_design_regression.sql:205 failure (message had a NULL part)]'); end if; end;

  if fails is distinct from '' then raise exception 'admin_prtcas_design regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'admin_prtcas_design regression PASS';
end $$;

rollback;
