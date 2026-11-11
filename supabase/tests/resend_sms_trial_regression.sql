-- Manual email re-sends, per-tenant SMS opt-out, demo captcha surface, trial → paid (20260929070000).
-- CI, rolled back.
--
-- Invariants:
--   * email_delivery_status(): latest request per record + that message's latest row; own tenant only;
--     staff only; 'duplicate' is a legal email_send_log status.
--   * SMS STOP is attributed to the most recent sender's tenant only (from the inbound number when
--     known); other recent senders make it ambiguous and are logged as candidates; a replayed Twilio
--     MessageSid applies once; START lifts only the latest keyword opt-out's tenant; a manual
--     suppression is never lifted by START; the #37 two-argument wrapper follows the same rule.
--   * demo_requests has no anonymous write path.
--   * A past_due subscription that has never paid gets the same 10-day grace as a renewal
--     (20260929090400; tenant_trial_status says paid + in_grace + first_payment_failed + pay_invoice);
--     one that paid before keeps the 10-day grace; a Stripe trial reports days left + first charge date.
--   * New functions: SECURITY DEFINER pins search_path; writers VOLATILE; service-role-only RPCs.

\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v_a uuid; v_b uuid; v_c uuid;
  v_admin uuid := gen_random_uuid(); v_emp uuid := gen_random_uuid(); v_admin_b uuid := gen_random_uuid();
  v_ref1 uuid := gen_random_uuid(); v_ref2 uuid := gen_random_uuid(); v_ref3 uuid := gen_random_uuid();
  v_row record; v_n int; v_j jsonb; v_raised boolean; v_s text;
  v_never uuid; v_paid uuid; v_strial uuid;
begin
  -- ─── fixtures ───
  insert into public.tenants (name, slug, plan) values ('RST A', 'rst-a-' || substr(md5(random()::text),1,8), 'starter') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('RST B', 'rst-b-' || substr(md5(random()::text),1,8), 'starter') returning id into v_b;
  insert into public.tenants (name, slug, plan) values ('RST C', 'rst-c-' || substr(md5(random()::text),1,8), 'starter') returning id into v_c;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'rst-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_emp, v_admin_b]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin, v_a, 'RST Admin'), (v_emp, v_a, 'RST Worker'), (v_admin_b, v_b, 'RST Admin B')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin, 'company_admin'), (v_emp, 'employee'), (v_admin_b, 'company_admin')
  on conflict do nothing;

  -- ─── 1. email delivery status ───
  -- ref1: automatic send, later sent. ref2: automatic send dead-lettered, then a re-send still queued.
  -- ref3: tenant B's email (must not be visible to tenant A).
  insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key, metadata, created_at) values
    ('m1', 'payslip', 'w1@example.test', 'pending', 'payslip-' || v_ref1,
       jsonb_build_object('ref_type','payroll_entry','ref_id',v_ref1,'tenant_id',v_a,'resend',false), now() - interval '10 minutes'),
    ('m2', 'payslip', 'w2@example.test', 'pending', 'payslip-' || v_ref2,
       jsonb_build_object('ref_type','payroll_entry','ref_id',v_ref2,'tenant_id',v_a,'resend',false), now() - interval '10 minutes'),
    ('m3', 'payslip', 'w2@example.test', 'pending', 'payslip-' || v_ref2 || ':resend:n1',
       jsonb_build_object('ref_type','payroll_entry','ref_id',v_ref2,'tenant_id',v_a,'resend',true), now() - interval '1 minute'),
    ('m4', 'payslip', 'b@example.test', 'pending', 'payslip-' || v_ref3,
       jsonb_build_object('ref_type','payroll_entry','ref_id',v_ref3,'tenant_id',v_b,'resend',false), now() - interval '5 minutes');
  insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key, created_at) values
    ('m1', 'payslip', 'w1@example.test', 'sent', 'payslip-' || v_ref1, now() - interval '9 minutes'),
    ('m2', 'payslip', 'w2@example.test', 'dlq', null, now() - interval '8 minutes');
  -- 'duplicate' is a legal status now.
  begin
    insert into public.email_send_log (message_id, template_name, recipient_email, status) values ('mdup', 'payslip', 'x@example.test', 'duplicate');
  exception when check_violation then fails := fails || coalesce('[E0 duplicate status rejected] ', '[resend_sms_trial_regression.sql:61 failure (message had a NULL part)]');
  end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.email_delivery_status('payroll_entry', array[v_ref1, v_ref2, v_ref3]);
  if v_n <> 2 then fails := fails || coalesce(format('[E1 expected 2 rows for own tenant (ref3 is tenant B), got %s] ', v_n), '[resend_sms_trial_regression.sql:66 failure (message had a NULL part)]'); end if;
  select * into v_row from public.email_delivery_status('payroll_entry', array[v_ref1]);
  if v_row.status is distinct from 'sent' or v_row.message_id is distinct from 'm1' or v_row.resend then
    fails := fails || coalesce(format('[E2 ref1 should be sent via m1, got %s/%s] ', v_row.status, v_row.message_id), '[resend_sms_trial_regression.sql:69 failure (message had a NULL part)]');
  end if;
  select * into v_row from public.email_delivery_status('payroll_entry', array[v_ref2]);
  if v_row.status is distinct from 'pending' or v_row.message_id is distinct from 'm3' or not coalesce(v_row.resend, false) then
    fails := fails || coalesce(format('[E3 ref2 should show the queued re-send m3, got %s/%s] ', v_row.status, v_row.message_id), '[resend_sms_trial_regression.sql:73 failure (message had a NULL part)]');
  end if;
  v_raised := false;
  begin perform public.email_delivery_status('bogus', array[v_ref1]); exception when others then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E4 unknown ref_type accepted] ', '[resend_sms_trial_regression.sql:77 failure (message had a NULL part)]'); end if;
  -- Non-staff cannot read delivery status.
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.email_delivery_status('payroll_entry', array[v_ref1]); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E5 an employee read email delivery status] ', '[resend_sms_trial_regression.sql:82 failure (message had a NULL part)]'); end if;
  -- Tenant B's admin sees only B's.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.email_delivery_status('payroll_entry', array[v_ref1, v_ref2, v_ref3]);
  if v_n <> 1 then fails := fails || coalesce(format('[E6 tenant B should see exactly its own row, got %s] ', v_n), '[resend_sms_trial_regression.sql:86 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);

  -- ─── 2. per-tenant SMS opt-out ───
  -- Phone P: C messaged 60 days ago, A 3 days ago, B 1 hour ago (from the shared number). B is the
  -- most recent sender; A is a recent other sender (ambiguous); C is outside the 30-day window.
  insert into public.sms_logs (tenant_id, phone_number, message, status, direction, from_number, created_at, provider_sid) values
    (v_c, '+61400000001', 'old', 'delivered', 'outbound', '+61480000000', now() - interval '60 days', 'SMo1'),
    (v_a, '0400 000 001', 'hi', 'delivered', 'outbound', '+61480000000', now() - interval '3 days', 'SMo2'),
    (v_b, '+61400000001', 'hi', 'delivered', 'outbound', '+61480000000', now() - interval '1 hour', 'SMo3'),
    -- a message from ANOTHER number, newer still: must not count for STOPs sent to the shared number
    (v_c, '+61400000001', 'other number', 'delivered', 'outbound', '+61490000000', now() - interval '5 minutes', 'SMo4');
  -- Sends that never reached the phone must not capture a STOP: C's newer failed send (e.g. Twilio
  -- 21610), an undelivered one, one Twilio never accepted (no SID), and a future-dated row.
  insert into public.sms_logs (tenant_id, phone_number, message, status, direction, from_number, created_at, provider_sid) values
    (v_c, '+61400000001', 'blocked', 'failed', 'outbound', '+61480000000', now() - interval '2 minutes', null),
    (v_c, '+61400000001', 'lost', 'undelivered', 'outbound', '+61480000000', now() - interval '3 minutes', 'SMo5'),
    (v_c, '+61400000001', 'crashed', 'sending', 'outbound', '+61480000000', now() - interval '4 minutes', null),
    (v_c, '+61400000001', 'future', 'delivered', 'outbound', '+61480000000', now() + interval '1 day', 'SMo6');

  v_j := public.sms_record_opt_keyword_v2('+61400000001', 'Stop', '+61480000000', 'SMin1');
  if (v_j->>'tenant_id')::uuid is distinct from v_b or (v_j->>'applied')::boolean is not true then
    fails := fails || coalesce(format('[T1 STOP should apply to the most recent sender B, got %s] ', v_j), '[resend_sms_trial_regression.sql:108 failure (message had a NULL part)]');
  end if;
  if (v_j->>'ambiguous')::boolean is not true or v_j->>'rule' is distinct from 'most_recent_sender_ambiguous' then
    fails := fails || coalesce(format('[T2 a recent second sender should flag ambiguity, got %s] ', v_j), '[resend_sms_trial_regression.sql:111 failure (message had a NULL part)]');
  end if;
  if not coalesce(v_j->'candidates' ? v_a::text, false) or (v_j->'candidates' ? v_c::text) then
    fails := fails || coalesce(format('[T3 candidates should list A (recent) and not C (other number / too old), got %s] ', v_j->'candidates'), '[resend_sms_trial_regression.sql:114 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.sms_suppression where phone_number = '+61400000001';
  if v_n <> 1 or not exists (select 1 from public.sms_suppression where phone_number = '+61400000001' and tenant_id = v_b and source = 'keyword') then
    fails := fails || coalesce(format('[T4 only tenant B should be suppressed, rows=%s] ', v_n), '[resend_sms_trial_regression.sql:118 failure (message had a NULL part)]');
  end if;
  -- Twilio retry of the same message: applied once.
  v_j := public.sms_record_opt_keyword_v2('+61400000001', 'STOP', '+61480000000', 'SMin1');
  if (v_j->>'replayed')::boolean is not true
     or (select count(*) from public.sms_opt_events where provider_sid = 'SMin1') <> 1 then
    fails := fails || coalesce('[T5 a replayed MessageSid was applied twice] ', '[resend_sms_trial_regression.sql:124 failure (message had a NULL part)]');
  end if;
  -- A keeps sending (B is opted out); a second STOP now lands on A.
  insert into public.sms_logs (tenant_id, phone_number, message, status, direction, from_number, created_at, provider_sid)
  values (v_a, '+61400000001', 'reminder', 'delivered', 'outbound', '+61480000000', now() - interval '1 minute', 'SMo7');
  v_j := public.sms_record_opt_keyword_v2('+61400000001', 'STOP', '+61480000000', 'SMin2');
  if (v_j->>'tenant_id')::uuid is distinct from v_a then fails := fails || coalesce(format('[T6 second STOP should hit A, got %s] ', v_j), '[resend_sms_trial_regression.sql:130 failure (message had a NULL part)]'); end if;
  -- START re-subscribes only the tenant of the LATEST keyword opt-out (A), B stays opted out.
  update public.sms_suppression set created_at = now() - interval '30 minutes' where tenant_id = v_b and phone_number = '+61400000001';
  v_j := public.sms_record_opt_keyword_v2('+61400000001', 'START', '+61480000000', 'SMin3');
  if (v_j->>'tenant_id')::uuid is distinct from v_a or v_j->>'rule' is distinct from 'latest_keyword_opt_out_ambiguous' then
    fails := fails || coalesce(format('[T7 START should lift A''s opt-out (ambiguous: B also opted out), got %s] ', v_j), '[resend_sms_trial_regression.sql:135 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.sms_suppression where tenant_id = v_a and phone_number = '+61400000001')
     or not exists (select 1 from public.sms_suppression where tenant_id = v_b and phone_number = '+61400000001') then
    fails := fails || coalesce('[T8 START lifted the wrong tenant''s opt-out] ', '[resend_sms_trial_regression.sql:139 failure (message had a NULL part)]');
  end if;
  -- A manual suppression is never lifted by START.
  insert into public.sms_suppression (tenant_id, phone_number, reason) values (v_c, '+61400000002', 'tenant: wrong number');
  v_j := public.sms_record_opt_keyword_v2('+61400000002', 'START', '+61480000000', 'SMin4');
  if (v_j->>'applied')::boolean or not exists (select 1 from public.sms_suppression where tenant_id = v_c and phone_number = '+61400000002') then
    fails := fails || coalesce('[T9 START removed a manual suppression] ', '[resend_sms_trial_regression.sql:145 failure (message had a NULL part)]');
  end if;
  if (select source from public.sms_suppression where tenant_id = v_c and phone_number = '+61400000002') is distinct from 'manual' then
    fails := fails || coalesce('[T9b manual suppression not recorded as source=manual] ', '[resend_sms_trial_regression.sql:148 failure (message had a NULL part)]');
  end if;
  -- STOP from a phone nobody messaged: logged, nothing applied.
  v_j := public.sms_record_opt_keyword_v2('+61400000003', 'STOP', '+61480000000', 'SMin5');
  if (v_j->>'applied')::boolean or v_j->>'rule' is distinct from 'no_prior_sender'
     or not exists (select 1 from public.sms_opt_events where provider_sid = 'SMin5' and not applied) then
    fails := fails || coalesce(format('[T10 STOP with no prior sender should be logged unapplied, got %s] ', v_j), '[resend_sms_trial_regression.sql:154 failure (message had a NULL part)]');
  end if;
  -- Not a keyword: nothing recorded.
  v_j := public.sms_record_opt_keyword_v2('+61400000001', 'thanks!', '+61480000000', 'SMin6');
  if v_j->>'reason' is distinct from 'not_a_keyword' or exists (select 1 from public.sms_opt_events where provider_sid = 'SMin6') then
    fails := fails || coalesce('[T11 ordinary text treated as a keyword] ', '[resend_sms_trial_regression.sql:159 failure (message had a NULL part)]');
  end if;
  -- The #37 wrapper follows the per-tenant rule.
  insert into public.sms_logs (tenant_id, phone_number, message, status, direction, created_at, provider_sid)
  values (v_a, '+61400000004', 'x', 'delivered', 'outbound', now() - interval '2 hours', 'SMo8'),
         (v_b, '+61400000004', 'x', 'delivered', 'outbound', now() - interval '1 hour', 'SMo9');
  v_n := public.sms_record_opt_keyword('0400000004', 'STOP');
  if v_n <> 1 or (select count(*) from public.sms_suppression where phone_number = '+61400000004') <> 1
     or not exists (select 1 from public.sms_suppression where phone_number = '+61400000004' and tenant_id = v_b) then
    fails := fails || coalesce('[T12 legacy wrapper did not follow the per-tenant rule] ', '[resend_sms_trial_regression.sql:168 failure (message had a NULL part)]');
  end if;

  -- ─── 3. demo requests: no anonymous write path ───
  if has_table_privilege('anon', 'public.demo_requests', 'INSERT') then fails := fails || coalesce('[D1 anon can still insert demo_requests] ', '[resend_sms_trial_regression.sql:172 failure (message had a NULL part)]'); end if;
  if has_table_privilege('authenticated', 'public.demo_requests', 'INSERT') then fails := fails || coalesce('[D2 authenticated can still insert demo_requests] ', '[resend_sms_trial_regression.sql:173 failure (message had a NULL part)]'); end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'demo_requests' and cmd = 'INSERT' and permissive = 'PERMISSIVE') then
    fails := fails || coalesce('[D3 a permissive INSERT policy remains on demo_requests] ', '[resend_sms_trial_regression.sql:175 failure (message had a NULL part)]');
  end if;

  -- ─── 4. trial → paid ───
  insert into public.tenants (name, slug, plan, trial_ends_at)
  values ('RST never paid', 'rst-np-' || substr(md5(random()::text),1,8), 'business', now() - interval '1 day') returning id into v_never;
  insert into public.tenants (name, slug, plan, trial_ends_at)
  values ('RST paid before', 'rst-pb-' || substr(md5(random()::text),1,8), 'business', now() - interval '60 days') returning id into v_paid;
  insert into public.tenants (name, slug, plan, trial_ends_at)
  values ('RST stripe trial', 'rst-st-' || substr(md5(random()::text),1,8), 'starter', now() + interval '12 days') returning id into v_strial;
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id, stripe_customer_id, past_due_since, first_paid_at)
  values (v_never, 'business', 'past_due', 'sub_rst_np_' || substr(md5(random()::text),1,8), 'cus_np', now() - interval '1 day', null),
         (v_paid, 'business', 'past_due', 'sub_rst_pb_' || substr(md5(random()::text),1,8), 'cus_pb', now() - interval '1 day', now() - interval '30 days');
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id, stripe_customer_id, trial_ends_at)
  values (v_strial, 'starter', 'trialing', 'sub_rst_st_' || substr(md5(random()::text),1,8), 'cus_st', now() + interval '12 days');

  -- A failed FIRST charge now gets the same 10-day grace as a renewal (owner decision G,
  -- 20260929090400; the full grace/notice/lock cycle is in billing_grace_regression.sql).
  v_j := public.tenant_trial_status(v_never);
  if v_j->>'state' is distinct from 'paid' or (v_j->>'in_grace')::boolean is not true or v_j->>'grace_ends_at' is null then
    fails := fails || coalesce(format('[P1 never-paid past_due should be in the grace period, got %s] ', v_j), '[resend_sms_trial_regression.sql:195 failure (message had a NULL part)]');
  end if;
  if (v_j->>'first_payment_failed')::boolean is not true or v_j->>'activation' is distinct from 'pay_invoice' then
    fails := fails || coalesce(format('[P2 grace should say first payment failed + pay_invoice, got %s] ', v_j), '[resend_sms_trial_regression.sql:198 failure (message had a NULL part)]');
  end if;
  v_j := public.tenant_trial_status(v_paid);
  if v_j->>'state' is distinct from 'paid' or v_j->>'grace_ends_at' is null then
    fails := fails || coalesce(format('[P3 previously-paid past_due keeps the grace, got %s] ', v_j), '[resend_sms_trial_regression.sql:202 failure (message had a NULL part)]');
  end if;
  perform public.expire_past_due();
  select plan::text into v_s from public.tenants where id = v_never;
  if v_s is distinct from 'business' then fails := fails || coalesce(format('[P4 never-paid past_due inside the grace lost its plan (%s)] ', v_s), '[resend_sms_trial_regression.sql:206 failure (message had a NULL part)]'); end if;
  select plan::text into v_s from public.tenants where id = v_paid;
  if v_s is distinct from 'business' then fails := fails || coalesce(format('[P5 in-grace renewal downgraded to %s] ', v_s), '[resend_sms_trial_regression.sql:208 failure (message had a NULL part)]'); end if;
  perform public.expire_trials();
  if (select trial_expired_at from public.tenants where id = v_never) is not null then
    fails := fails || coalesce('[P6 an in-grace tenant was stamped trial_expired] ', '[resend_sms_trial_regression.sql:211 failure (message had a NULL part)]');
  end if;
  v_j := public.tenant_trial_status(v_strial);
  if v_j->>'state' is distinct from 'paid' or (v_j->>'stripe_trialing')::boolean is not true
     or coalesce((v_j->>'days_left')::int not between 12 and 13, true) or v_j->>'first_charge_at' is null then
    fails := fails || coalesce(format('[P7 Stripe trial should report days left + first charge, got %s] ', v_j), '[resend_sms_trial_regression.sql:216 failure (message had a NULL part)]');
  end if;

  -- ─── 5. function hygiene ───
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('email_delivery_status', 'sms_record_opt_keyword_v2', 'sms_record_opt_keyword')
       and p.prosecdef
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')) then
    fails := fails || coalesce('[H1 a SECURITY DEFINER function does not pin search_path] ', '[resend_sms_trial_regression.sql:226 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname in ('sms_record_opt_keyword_v2', 'sms_record_opt_keyword') and p.provolatile <> 'v') then
    fails := fails || coalesce('[H2 an opt-keyword writer is not VOLATILE] ', '[resend_sms_trial_regression.sql:230 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public.sms_record_opt_keyword_v2(text, text, text, text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.sms_record_opt_keyword_v2(text, text, text, text)', 'EXECUTE') then
    fails := fails || coalesce('[H3 sms_record_opt_keyword_v2 is callable by clients] ', '[resend_sms_trial_regression.sql:234 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.email_delivery_status(text, uuid[])', 'EXECUTE') then
    fails := fails || coalesce('[H4 anon can call email_delivery_status] ', '[resend_sms_trial_regression.sql:237 failure (message had a NULL part)]');
  end if;
  -- sms_logs decides STOP attribution: clients must not be able to write it.
  if has_table_privilege('authenticated', 'public.sms_logs', 'INSERT') or has_table_privilege('authenticated', 'public.sms_logs', 'UPDATE')
     or has_table_privilege('anon', 'public.sms_logs', 'INSERT') then
    fails := fails || coalesce('[H6 clients can write sms_logs (could capture another tenant''s STOP)] ', '[resend_sms_trial_regression.sql:242 failure (message had a NULL part)]');
  end if;
  if has_table_privilege('authenticated', 'public.sms_opt_events', 'INSERT') then
    fails := fails || coalesce('[H5 clients can write sms_opt_events] ', '[resend_sms_trial_regression.sql:245 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'RESEND/SMS/TRIAL REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'resend/sms/trial regression: all checks passed';
end $$;

rollback;
