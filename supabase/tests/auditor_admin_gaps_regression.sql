-- Auditor / Tenant Admin / PRTCAS gaps (20260930040000..040200). Runs in CI against a database built
-- from migrations.
--
-- Pins: auditor dashboard counts the whole tenant (not a filtered page), auditor evidence pack /
-- sample / screening / incident register are tenant-isolated and module-gated; audit exports need a
-- second PRTCAS approver at aal2 while dual-factor is on (and not when it is off; MFA is needed in
-- both modes), exports are single-scope and logged; monitoring, integration-status edits and tenant billing are PRTCAS-only.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_plat uuid; v_a uuid; v_b uuid;
  v_pa uuid; v_pb uuid; v_ta uuid; v_aud uuid;
  v_client_a uuid; v_client_b uuid; v_emp_a uuid; v_req uuid; v_req2 uuid;
  v_j jsonb; v_n int; v_s text; v_r record;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-' || substr(md5(random()::text),1,8), 'enterprise', true) returning id into v_plat;
  end if;
  insert into public.tenants (name, slug, plan) values ('Gap A', 'gap-a-' || substr(md5(random()::text),1,8), 'enterprise') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('Gap B', 'gap-b-' || substr(md5(random()::text),1,8), 'enterprise') returning id into v_b;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  values (v_a, 'auditor-portal', true), (v_a, 'compliance-docs', true)
  on conflict (tenant_id, module_id) do update set is_enabled = excluded.is_enabled;

  v_pa := gen_random_uuid(); v_pb := gen_random_uuid(); v_ta := gen_random_uuid(); v_aud := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'gap-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_pa, v_pb, v_ta, v_aud]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_pa, v_plat, 'Ops One'), (v_pb, v_plat, 'Ops Two'), (v_ta, v_a, 'Gap Tenant Admin'), (v_aud, null, 'Gap Auditor')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_pa, 'company_admin'), (v_pb, 'company_admin'), (v_ta, 'company_admin'), (v_aud, 'auditor') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'Gap Participant A', 'ndis', 'active') returning id into v_client_a;
  insert into public.clients (tenant_id, name, segment, status) values (v_b, 'Gap Participant B', 'ndis', 'active') returning id into v_client_b;
  -- 230 shifts in A (more than the portal's old 200-row page), 3 in B.
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, compliance_status)
  select v_a, v_client_a, current_date - 1 - (g / 10), make_time(6 + (g % 10), 0, 0), make_time(6 + (g % 10), 50, 0), 'completed',
         case when g % 10 = 0 then 'draft' else 'completed' end
    from generate_series(1, 230) g;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  select v_b, v_client_b, current_date - 1, make_time(8 + g, 0, 0), make_time(8 + g, 50, 0), 'completed' from generate_series(1, 3) g;
  insert into public.employees (tenant_id, full_name, is_active) values (v_a, 'Gap Worker A', true) returning id into v_emp_a;
  insert into public.employees (tenant_id, full_name, is_active) values (v_b, 'Gap Worker B', true);
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, status)
  values (v_a, v_client_a, 'injury', 'high', 'Gap incident A', 'open'),
         (v_b, v_client_b, 'injury', 'low', 'Gap incident B', 'open');
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_aud, v_a, v_ta, 'active', v_ta, now());
  insert into public.integration_status (integration_key, display_name, state, status_message, display_order)
  values ('gap_test_key', 'Gap test', 'planned', 'Not built yet in this test fixture', 99)
  on conflict (integration_key) do nothing;
  -- dual-factor policy ON for the approval tests (the default)
  insert into public.platform_policies (key, value, updated_at) values ('dual_factor_override', 'true'::jsonb, now())
  on conflict (key) do update set value = excluded.value;

  -- ---- A: auditor reads ----------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  perform public.auditor_begin_session();
  v_j := public.auditor_dashboard_summary();
  if (v_j->>'total_shifts')::int is distinct from 230 then fails := fails || coalesce('[A1 dashboard total ' || coalesce(v_j->>'total_shifts', 'null') || ' <> 230] ', '[auditor_admin_gaps_regression.sql:69 failure (message had a NULL part)]'); end if;
  if (v_j->>'non_compliant_completed')::int is distinct from 23 then fails := fails || coalesce('[A2 non-compliant ' || coalesce(v_j->>'non_compliant_completed', 'null') || '] ', '[auditor_admin_gaps_regression.sql:70 failure (message had a NULL part)]'); end if;
  if (v_j->'incidents'->>'open')::int is distinct from 1 then fails := fails || coalesce('[A3 incidents open ' || coalesce(v_j->'incidents'->>'open', 'null') || ' (cross-tenant?)] ', '[auditor_admin_gaps_regression.sql:71 failure (message had a NULL part)]'); end if;
  v_j := public.auditor_evidence_pack(current_date - 90, current_date);
  if (v_j->>'shifts')::int is distinct from 230 or (v_j->>'active_workers')::int is distinct from 1 then fails := fails || coalesce('[A4 pack ' || v_j::text || '] ', '[auditor_admin_gaps_regression.sql:73 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_shift_sample(current_date - 90, current_date, 50);
  if v_n <> 50 then fails := fails || coalesce('[A5 sample size ' || v_n || '] ', '[auditor_admin_gaps_regression.sql:75 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_shift_sample(current_date - 90, current_date, 50) s
   join public.client_shifts cs on cs.id = s.shift_id where cs.tenant_id <> v_a;
  if v_n <> 0 then fails := fails || coalesce('[A6 sample leaked other tenant] ', '[auditor_admin_gaps_regression.sql:78 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_screening_audit() x where x.worker_name = 'Gap Worker B';
  if v_n <> 0 then fails := fails || coalesce('[A7 screening leaked other tenant] ', '[auditor_admin_gaps_regression.sql:80 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_list_incidents(100);
  if v_n <> 1 then fails := fails || coalesce('[A8 incident register rows ' || v_n || '] ', '[auditor_admin_gaps_regression.sql:82 failure (message had a NULL part)]'); end if;
  select * into v_r from public.auditor_record_export('evidence_pack', 1, 'pack.csv');
  if v_r.export_ref is null then fails := fails || coalesce('[A9 evidence export not stamped] ', '[auditor_admin_gaps_regression.sql:84 failure (message had a NULL part)]'); end if;
  begin
    perform public.auditor_record_export('not_a_kind', 1, null);
    fails := fails || coalesce('[A10 unknown export kind accepted] ', '[auditor_admin_gaps_regression.sql:87 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid export kind' then fails := fails || coalesce('[A10 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:88 failure (message had a NULL part)]'); end if; end;

  -- auditor functions refuse non-auditors; module off ends access
  perform set_config('request.jwt.claims', json_build_object('sub', v_ta, 'role', 'authenticated')::text, true);
  begin perform public.auditor_evidence_pack(current_date - 30, current_date); fails := fails || coalesce('[A11 pack open to a non-auditor] ', '[auditor_admin_gaps_regression.sql:92 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  update public.tenant_modules set is_enabled = false where tenant_id = v_a and module_id = 'auditor-portal';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin perform public.auditor_list_incidents(10); fails := fails || coalesce('[A12 incident register readable with module off] ', '[auditor_admin_gaps_regression.sql:98 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'auditor_portal_not_enabled' then fails := fails || coalesce('[A12 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:99 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  update public.tenant_modules set is_enabled = true where tenant_id = v_a and module_id = 'auditor-portal';

  -- ---- E: audit exports need a second approver at aal2 while dual-factor is on --------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ta, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.prtcas_request_audit_export(v_a, 'evidence_pack', current_date - 30, current_date, 'tenant tries'); fails := fails || coalesce('[E1 tenant admin requested an export] ', '[auditor_admin_gaps_regression.sql:107 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[E1 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:108 failure (message had a NULL part)]'); end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.prtcas_request_audit_export(v_a, 'evidence_pack', current_date - 30, current_date, 'quarterly pack'); fails := fails || coalesce('[E2 request without MFA] ', '[auditor_admin_gaps_regression.sql:111 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || coalesce('[E2 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:112 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_export_audit_pack(v_a, current_date - 30, current_date); fails := fails || coalesce('[E3 pack exported without approval] ', '[auditor_admin_gaps_regression.sql:113 failure (message had a NULL part)]');
  exception when others then if sqlerrm not in ('export_needs_approval', 'mfa_required') then fails := fails || coalesce('[E3 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:114 failure (message had a NULL part)]'); end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_req := public.prtcas_request_audit_export(v_a, 'evidence_pack', current_date - 30, current_date, 'quarterly pack');
  begin perform public.prtcas_export_audit_pack(v_a, current_date - 30, current_date); fails := fails || coalesce('[E4 pending request exported] ', '[auditor_admin_gaps_regression.sql:118 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'export_needs_approval' then fails := fails || coalesce('[E4 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:119 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_decide_audit_export(v_req, true, null); fails := fails || coalesce('[E5 requester approved own export] ', '[auditor_admin_gaps_regression.sql:120 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'second_approver_required' then fails := fails || coalesce('[E5 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:121 failure (message had a NULL part)]'); end if; end;
  -- the other operator was notified
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_pb and title = 'Audit export awaiting second approval';
  if v_n <> 1 then fails := fails || coalesce('[E6 second approver notifications ' || v_n || '] ', '[auditor_admin_gaps_regression.sql:125 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);

  perform set_config('request.jwt.claims', json_build_object('sub', v_pb, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.prtcas_decide_audit_export(v_req, true, null); fails := fails || coalesce('[E7 approval without MFA] ', '[auditor_admin_gaps_regression.sql:129 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || coalesce('[E7 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:130 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pb, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_s := public.prtcas_decide_audit_export(v_req, true, null);
  if v_s is distinct from 'approved' then fails := fails || coalesce('[E8 decide returned ' || coalesce(v_s, 'null') || '] ', '[auditor_admin_gaps_regression.sql:133 failure (message had a NULL part)]'); end if;
  -- the approver can't use someone else's approval
  begin perform public.prtcas_export_audit_pack(v_a, current_date - 30, current_date); fails := fails || coalesce('[E9 approver exported on requester''s approval] ', '[auditor_admin_gaps_regression.sql:135 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'export_needs_approval' then fails := fails || coalesce('[E9 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:136 failure (message had a NULL part)]'); end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  -- a different period or kind is not covered
  begin perform public.prtcas_export_audit_pack(v_a, current_date - 90, current_date); fails := fails || coalesce('[E10 other period exported] ', '[auditor_admin_gaps_regression.sql:140 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'export_needs_approval' then fails := fails || coalesce('[E10 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:141 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_screening_audit(v_a); fails := fails || coalesce('[E11 other kind exported] ', '[auditor_admin_gaps_regression.sql:142 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'export_needs_approval' then fails := fails || coalesce('[E11 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:143 failure (message had a NULL part)]'); end if; end;
  v_j := public.prtcas_export_audit_pack(v_a, current_date - 30, current_date);
  if (v_j->>'tenant_name') is distinct from 'Gap A' then fails := fails || coalesce('[E12 pack export ' || coalesce(v_j::text, 'null') || '] ', '[auditor_admin_gaps_regression.sql:145 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.prtcas_audit_exports(20) x where x.id = v_req and x.export_count = 1 and x.usable;
  if v_n <> 1 then fails := fails || coalesce('[E13 export not counted] ', '[auditor_admin_gaps_regression.sql:147 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.audit_logs where tenant_id = v_a and action = 'audit_export' and entity_id = v_req;
  if v_n <> 1 then fails := fails || coalesce('[E14 export not in audit log (' || v_n || ')] ', '[auditor_admin_gaps_regression.sql:150 failure (message had a NULL part)]'); end if;
  -- expired approval no longer works
  update public.audit_export_requests set expires_at = now() - interval '1 minute' where id = v_req;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.prtcas_export_audit_pack(v_a, current_date - 30, current_date); fails := fails || coalesce('[E15 expired approval exported] ', '[auditor_admin_gaps_regression.sql:155 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'export_needs_approval' then fails := fails || coalesce('[E15 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:156 failure (message had a NULL part)]'); end if; end;
  -- decline needs a reason
  v_req2 := public.prtcas_request_audit_export(v_a, 'audit_log', current_date - 7, current_date, 'incident review');
  perform set_config('request.jwt.claims', json_build_object('sub', v_pb, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.prtcas_decide_audit_export(v_req2, false, null); fails := fails || coalesce('[E16 decline without reason] ', '[auditor_admin_gaps_regression.sql:160 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'reason_required' then fails := fails || coalesce('[E16 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:161 failure (message had a NULL part)]'); end if; end;
  v_s := public.prtcas_decide_audit_export(v_req2, false, 'not justified');
  if v_s is distinct from 'declined' then fails := fails || coalesce('[E17 decline ' || coalesce(v_s, 'null') || '] ', '[auditor_admin_gaps_regression.sql:163 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.prtcas_export_audit_log(v_a, current_date - 7, current_date); fails := fails || coalesce('[E18 declined export ran] ', '[auditor_admin_gaps_regression.sql:165 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'export_needs_approval' then fails := fails || coalesce('[E18 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:166 failure (message had a NULL part)]'); end if; end;
  -- a request left undecided for 7 days lapses: the decision returns 'expired' and the status sticks
  v_req2 := public.prtcas_request_audit_export(v_a, 'audit_log', current_date - 3, current_date, 'stale request');
  perform set_config('role', 'postgres', true); reset role;
  update public.audit_export_requests set requested_at = now() - interval '8 days' where id = v_req2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pb, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_s := public.prtcas_decide_audit_export(v_req2, true, null);
  if v_s is distinct from 'expired' then fails := fails || coalesce('[E18b stale request decided as ' || coalesce(v_s, 'null') || '] ', '[auditor_admin_gaps_regression.sql:174 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  if (select status from public.audit_export_requests where id = v_req2) is distinct from 'expired' then fails := fails || coalesce('[E18c expiry not kept] ', '[auditor_admin_gaps_regression.sql:176 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  -- direct table writes are refused
  begin
    insert into public.audit_export_requests (tenant_id, kind, reason, requested_by, status, expires_at)
    values (v_a, 'screening_audit', 'forged', v_pa, 'approved', now() + interval '1 day');
    fails := fails || coalesce('[E19 direct insert of an approved request] ', '[auditor_admin_gaps_regression.sql:183 failure (message had a NULL part)]');
  exception when others then null; end;

  -- dual-factor OFF: approved on request, no second approver, still logged — but MFA (aal2) is still
  -- required to request and to export (20261002050300)
  perform set_config('role', 'postgres', true); reset role;
  update public.platform_policies set value = 'false'::jsonb where key = 'dual_factor_override';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.prtcas_request_audit_export(v_a, 'screening_audit', null, null, 'rolling screening'); fails := fails || coalesce('[E20a dual-factor off: request at aal1] ', '[auditor_admin_gaps_regression.sql:192 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || coalesce('[E20a ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:193 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_req := public.prtcas_request_audit_export(v_a, 'screening_audit', null, null, 'rolling screening');
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.prtcas_screening_audit(v_a); fails := fails || coalesce('[E20b dual-factor off: export at aal1] ', '[auditor_admin_gaps_regression.sql:197 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || coalesce('[E20b ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:198 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  select count(*) into v_n from public.prtcas_screening_audit(v_a) x where x.worker_name = 'Gap Worker A';
  if v_n <> 1 then fails := fails || coalesce('[E20 screening export with dual-factor off: ' || v_n || '] ', '[auditor_admin_gaps_regression.sql:201 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.prtcas_audit_exports(20) x where x.id = v_req and x.auto_approved and x.export_count = 1;
  if v_n <> 1 then fails := fails || coalesce('[E21 auto-approval not recorded] ', '[auditor_admin_gaps_regression.sql:203 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.platform_policies set value = 'true'::jsonb where key = 'dual_factor_override';

  -- ---- P: platform operations are PRTCAS-only --------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ta, 'role', 'authenticated')::text, true);
  begin perform public.prtcas_platform_monitoring(); fails := fails || coalesce('[P1 monitoring open to tenant] ', '[auditor_admin_gaps_regression.sql:210 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P1 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:211 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_tenant_billing(); fails := fails || coalesce('[P2 tenant billing open to tenant] ', '[auditor_admin_gaps_regression.sql:212 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P2 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:213 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_set_integration_status('gap_test_key', 'live', 'Tenant says it is live now', null); fails := fails || coalesce('[P3 tenant edited integration status] ', '[auditor_admin_gaps_regression.sql:214 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P3 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:215 failure (message had a NULL part)]'); end if; end;
  begin perform public.prtcas_recent_errors(5); fails := fails || coalesce('[P4 error log open to tenant] ', '[auditor_admin_gaps_regression.sql:216 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[P4 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:217 failure (message had a NULL part)]'); end if; end;
  v_j := public.tenant_security_posture();
  if coalesce((v_j->>'admins')::int, 0) < 1 or not coalesce(v_j ? 'admins_with_mfa', false) or coalesce((v_j->>'rls_tables')::int <> (v_j->>'total_tables')::int, true) then
    fails := fails || coalesce('[P11 posture ' || coalesce(v_j::text, 'null') || '] ', '[auditor_admin_gaps_regression.sql:220 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin perform public.tenant_security_posture(); fails := fails || coalesce('[P12 posture open to auditor] ', '[auditor_admin_gaps_regression.sql:223 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[P12 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:224 failure (message had a NULL part)]'); end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  v_j := public.prtcas_platform_monitoring();
  if jsonb_typeof(v_j->'jobs') is distinct from 'array' or jsonb_array_length(v_j->'jobs') = 0 then fails := fails || coalesce('[P5 monitoring jobs ' || coalesce(v_j->>'jobs', 'null') || '] ', '[auditor_admin_gaps_regression.sql:228 failure (message had a NULL part)]'); end if;
  if not coalesce(v_j->'queues' ? 'dead_letters_unresolved', false) then fails := fails || coalesce('[P6 monitoring queues] ', '[auditor_admin_gaps_regression.sql:229 failure (message had a NULL part)]'); end if;
  perform public.prtcas_set_integration_status('gap_test_key', 'beta', 'Working end to end in the fixture', 'Nothing to do');
  begin perform public.prtcas_set_integration_status('gap_test_key', 'fine', 'Working end to end in the fixture', null); fails := fails || coalesce('[P7 invalid state accepted] ', '[auditor_admin_gaps_regression.sql:231 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_state' then fails := fails || coalesce('[P7 ' || sqlerrm || '] ', '[auditor_admin_gaps_regression.sql:232 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.prtcas_tenant_billing() b where b.tenant_id in (v_a, v_b) and b.billing ? 'state';
  if v_n <> 2 then fails := fails || coalesce('[P8 tenant billing rows ' || v_n || '] ', '[auditor_admin_gaps_regression.sql:234 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.integration_status where integration_key = 'gap_test_key' and state = 'beta' and updated_by = v_pa;
  if v_n <> 1 then fails := fails || coalesce('[P9 integration status not saved] ', '[auditor_admin_gaps_regression.sql:237 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where action = 'integration_status_updated' and user_id = v_pa;
  if v_n <> 1 then fails := fails || coalesce('[P10 integration edit not audit-logged] ', '[auditor_admin_gaps_regression.sql:239 failure (message had a NULL part)]'); end if;

  -- ---- H: hygiene ----------------------------------------------------------------------------------
  select string_agg(p.proname, ', ') into v_s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and p.proname in ('_audit_pack_data', '_audit_shift_sample', '_audit_screening_rows', 'auditor_dashboard_summary',
                       'auditor_evidence_pack', 'auditor_shift_sample', 'auditor_screening_audit', 'auditor_list_incidents',
                       'prtcas_request_audit_export', 'prtcas_decide_audit_export', 'prtcas_audit_exports', '_consume_audit_export',
                       'prtcas_shift_sample', 'prtcas_screening_audit', 'prtcas_export_audit_pack', 'prtcas_export_audit_log',
                       'prtcas_platform_monitoring', 'prtcas_recent_errors', 'prtcas_set_integration_status', 'prtcas_tenant_billing',
                       'tenant_security_posture')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_s is not null then fails := fails || coalesce('[H1 definer without search_path: ' || v_s || '] ', '[auditor_admin_gaps_regression.sql:251 failure (message had a NULL part)]'); end if;
  select string_agg(p.proname, ', ') into v_s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('prtcas_request_audit_export', 'prtcas_decide_audit_export', '_consume_audit_export', 'prtcas_shift_sample',
                       'prtcas_screening_audit', 'prtcas_export_audit_pack', 'prtcas_export_audit_log', 'prtcas_set_integration_status',
                       'auditor_record_export', 'auditor_shift_sample');
  if v_s is not null then fails := fails || coalesce('[H2 writing/random function not VOLATILE: ' || v_s || '] ', '[auditor_admin_gaps_regression.sql:257 failure (message had a NULL part)]'); end if;
  if has_function_privilege('authenticated', 'public._consume_audit_export(text, uuid, date, date, integer)', 'execute')
     or has_function_privilege('authenticated', 'public._audit_pack_data(uuid, date, date)', 'execute') then
    fails := fails || coalesce('[H3 internal helper callable by clients] ', '[auditor_admin_gaps_regression.sql:260 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'auditor_admin_gaps regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'auditor_admin_gaps regression PASS';
end $$;

rollback;
