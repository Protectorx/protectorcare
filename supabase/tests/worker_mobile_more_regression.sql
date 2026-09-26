-- Worker mobile app part 2 (20260926150000): super, bank change requests, leave, board, messages.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_nolog uuid; v_uw uuid; v_mgr uuid; v_tok text; v_tok2 text; v_sh uuid; v_th uuid;
  v_n int; v_s text; v_j jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('WM2 Co', 'wm2-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  v_uw := gen_random_uuid(); v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'wm2-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_uw, v_mgr]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_uw, v_t, 'WM2 Worker'), (v_mgr, v_t, 'WM2 Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_uw, 'employee') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WM2 Client', 'ndis', 'active') returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active, user_id) values (v_t, 'WM2 Worker', true, v_uw) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'WM2 No Login', true) returning id into v_nolog;
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);
  select session_token into v_tok2 from public.worker_mobile_issue_session(v_nolog, '{}'::jsonb);

  -- S1: extra super — only the offered steps; audit-logged
  begin
    perform public.worker_mobile_set_voluntary_super(v_tok, 7);
    fails := fails || '[S1a odd percentage accepted] ';
  exception when others then if sqlerrm <> 'invalid_super_pct' then fails := fails || '[S1a unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.worker_mobile_set_voluntary_super(v_tok, 10);
  select voluntary_super_pct::text into v_s from public.employees where id = v_emp;
  if v_s <> '10' then fails := fails || '[S1b pct ' || v_s || '] '; end if;
  select count(*) into v_n from public.audit_logs where entity_id = v_emp and action = 'voluntary_super_changed';
  if v_n <> 1 then fails := fails || '[S1c not audited] '; end if;
  if (public.worker_mobile_get_pay_settings(v_tok)->>'voluntary_super_pct')::int <> 10 then fails := fails || '[S1d settings] '; end if;

  -- B1: bank change request validated and pending; foreign fields refused; no login → no_account
  begin
    perform public.worker_mobile_request_profile_change(v_tok, 'bank', '{"bank_bsb":"12","bank_account_number":"12345678"}'::jsonb);
    fails := fails || '[B1a bad BSB accepted] ';
  exception when others then if sqlerrm <> 'invalid_bsb' then fails := fails || '[B1a unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.worker_mobile_request_profile_change(v_tok, 'bank', '{"hourly_rate":"99"}'::jsonb);
    fails := fails || '[B1b foreign field accepted] ';
  exception when others then if sqlerrm not like 'invalid_field:%' then fails := fails || '[B1b unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.worker_mobile_request_profile_change(v_tok, 'bank', '{"bank_bsb":"062-000","bank_account_number":"12345678","bank_account_name":"WM2 Worker"}'::jsonb);
  select count(*) into v_n from public.profile_change_requests where employee_id = v_emp and field_section = 'bank' and status = 'pending';
  if v_n <> 1 then fails := fails || '[B1c request missing] '; end if;
  -- Phone-only workers (no web login) can send changes too since 20260927180000; managers still approve.
  perform public.worker_mobile_request_profile_change(v_tok2, 'super', '{"super_fund_name":"Hostplus"}'::jsonb);
  if not exists (select 1 from public.profile_change_requests where field_section = 'super' and requested_by is null and status = 'pending') then
    fails := fails || '[B1d phone-only request missing] ';
  end if;

  -- L1: leave request; overlap refused; manager told without the leave type
  perform public.worker_mobile_request_leave(v_tok, 'fdv', current_date + 10, current_date + 11, null);
  begin
    perform public.worker_mobile_request_leave(v_tok, 'annual', current_date + 11, current_date + 12, null);
    fails := fails || '[L1a overlap accepted] ';
  exception when others then if sqlerrm <> 'overlapping_leave' then fails := fails || '[L1a unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.worker_mobile_get_leave(v_tok);
  if v_n <> 1 then fails := fails || '[L1b leave list ' || v_n || '] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Leave request' and message not ilike '%fdv%' and message not ilike '%violence%';
  if v_n <> 1 then fails := fails || '[L1c manager notification ' || v_n || '] '; end if;

  -- W1: board stages
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, current_date + 3, '09:00', '11:00', 'scheduled') returning id into v_sh;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, completed_at)
  values (v_t, v_c, v_emp, current_date - 20, '09:00', '11:00', 'completed', now() - interval '20 days');
  insert into public.payslips (tenant_id, employee_id, period_start, period_end, gross_salary, deductions, net_salary, status, paid_at)
  values (v_t, v_emp, current_date - 27, current_date - 14, 100, 0, 100, 'paid', now());
  select string_agg(stage, ',' order by shift_date) into v_s from public.worker_mobile_get_board(v_tok);
  if v_s is distinct from 'paid,accepted' then fails := fails || '[W1 board ' || coalesce(v_s, 'null') || '] '; end if;

  -- M1: message the managers; web encoding round-trips; the manager is a participant
  if public._msg_decode(public._msg_encode('Running 10 min late — bus delay ✓')) <> 'Running 10 min late — bus delay ✓' then fails := fails || '[M1a encoding round-trip] '; end if;
  -- matches the browser's XOR+base64 of "hi" with the shared key
  if public._msg_encode('hi') <> 'GBs=' then fails := fails || '[M1b encoding differs from web: ' || public._msg_encode('hi') || '] '; end if;
  v_th := public.worker_mobile_send_message(v_tok, null, 'Running 10 min late — bus delay');
  select count(*) into v_n from public.thread_participants where thread_id = v_th and user_id = v_mgr;
  if v_n <> 1 then fails := fails || '[M1c manager not in thread] '; end if;
  select body into v_s from public.worker_mobile_get_messages(v_tok, v_th) limit 1;
  if v_s is distinct from 'Running 10 min late — bus delay' then fails := fails || '[M1d body ' || coalesce(v_s, 'null') || '] '; end if;
  select count(*) into v_n from public.worker_mobile_get_threads(v_tok) where id = v_th;
  if v_n <> 1 then fails := fails || '[M1e thread list] '; end if;
  begin
    perform public.worker_mobile_get_threads(v_tok2);
    fails := fails || '[M1f no-login worker read threads] ';
  exception when others then if sqlerrm <> 'no_account' then fails := fails || '[M1f unexpected: ' || sqlerrm || '] '; end if; end;

  if fails <> '' then
    raise exception 'WORKER MOBILE PART 2 REGRESSION FAILED: %', fails;
  end if;
  raise notice 'worker mobile part 2 regression: all checks passed';
end $$;

rollback;
