-- 10-day grace for every failed subscription payment, notices, then a lock (20260929090400).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   G1  a failed FIRST charge after the trial keeps access for 10 days (paid + in_grace), same as a renewal
--   G2  notices at the start of the grace: in-app to every company admin, email queued, SMS pending
--       (or no_contact when the admin has no mobile number)
--   G3  notices are idempotent: running again sends nothing new
--   G4  day 7 reminder and day 9 final notice, once each
--   G5  a missed run sends only the latest due stage, never a burst of stale ones
--   G6  after 10 days: locked (expired, payment_locked, lock_reason payment_failed), plan dropped, a
--       'locked' notice once
--   G7  a successful payment unlocks at once
--   G8  a tenant with no trial clock is still locked after a failed payment (was 'exempt')
--   G9  a subscription Stripe cancelled after a failed payment is locked, activation via checkout
--   G10 a card-less trial that ends without activation locks at trial end (lock_reason trial_ended)
--   G11 the SMS hand-off: pending rows are claimed once, outcomes recorded, 3 attempts max
--   G12 hardening: service-role-only functions, cron job, notices readable by admins only

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t1 uuid; v_t2 uuid; v_t3 uuid; v_t4 uuid; v_t5 uuid;
  v_a1 uuid; v_a2 uuid; v_emp uuid; v_a5 uuid;
  v_s1 uuid; v_s2 uuid; v_s4 uuid; v_s5 uuid;
  v_since timestamptz;
  j jsonb; n int; n2 int; v_txt text; r record;
  fails text := '';
begin
  -- ---- fixtures -----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan, trial_ends_at) values ('BG first charge', 'bg1-' || substr(md5(random()::text),1,8), 'business', now() - interval '1 hour') returning id into v_t1;
  insert into public.tenants (name, slug, plan, trial_ends_at) values ('BG renewal', 'bg2-' || substr(md5(random()::text),1,8), 'business', now() - interval '90 days') returning id into v_t2;
  insert into public.tenants (name, slug, plan, trial_ends_at) values ('BG cardless', 'bg3-' || substr(md5(random()::text),1,8), 'starter', now() - interval '1 hour') returning id into v_t3;
  insert into public.tenants (name, slug, plan, trial_ends_at) values ('BG no clock', 'bg4-' || substr(md5(random()::text),1,8), 'business', null) returning id into v_t4;
  insert into public.tenants (name, slug, plan, trial_ends_at) values ('BG cancelled', 'bg5-' || substr(md5(random()::text),1,8), 'business', now() - interval '40 days') returning id into v_t5;

  v_a1 := gen_random_uuid(); v_a2 := gen_random_uuid(); v_emp := gen_random_uuid(); v_a5 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'bg-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_a1, v_a2, v_emp, v_a5]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_a1, v_t1, 'BG Admin One'), (v_a2, v_t1, 'BG Admin Two'), (v_emp, v_t1, 'BG Worker'), (v_a5, v_t2, 'BG Admin Renewal')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_a1, 'company_admin'), (v_a2, 'company_admin'), (v_emp, 'employee'), (v_a5, 'company_admin')
    on conflict do nothing;
  -- admin one has a mobile on their employee record; admin two has none
  insert into public.employees (tenant_id, user_id, full_name, phone, is_active) values (v_t1, v_a1, 'BG Admin One', '+61400000001', true);

  v_since := now() - interval '1 hour';
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id, stripe_customer_id, is_platform_billing,
                                    past_due_since, first_paid_at, last_payment_failed_at)
  values (v_t1, 'business', 'past_due', 'sub_bg1_' || substr(md5(random()::text),1,8), 'cus_bg1', true, v_since, null, v_since)
  returning id into v_s1;

  -- ---- G1 -----------------------------------------------------------------------------------------
  j := public.tenant_trial_status(v_t1);
  if j->>'state' <> 'paid' or not (j->>'in_grace')::boolean or not (j->>'first_payment_failed')::boolean
     or (j->>'grace_days_left')::int <> 10 or j->>'lock_reason' is not null or (j->>'payment_locked')::boolean then
    fails := fails || '[G1a failed first charge not in grace: ' || j::text || '] ';
  end if;
  perform public.expire_past_due();
  perform public.expire_trials();
  if (select plan::text from public.tenants where id = v_t1) <> 'business' or (select trial_expired_at from public.tenants where id = v_t1) is not null then
    fails := fails || '[G1b in-grace tenant was downgraded or stamped expired] ';
  end if;

  -- ---- G2 -----------------------------------------------------------------------------------------
  j := public.run_billing_grace_notices();
  select count(*) into n from public.notifications where tenant_id = v_t1 and user_id in (v_a1, v_a2)
     and title = 'Your first subscription payment didn''t go through' and link = '/settings/subscription';
  if n <> 2 then fails := fails || '[G2a in-app notices to admins: ' || n || '] '; end if;
  if exists (select 1 from public.notifications where tenant_id = v_t1 and user_id = v_emp and title like '%payment%') then
    fails := fails || '[G2b a non-admin was notified] ';
  end if;
  select count(*) into n from public.billing_grace_notices where subscription_id = v_s1 and stage = 'start' and channel = 'email' and status = 'queued' and message_id is not null;
  if n <> 2 then fails := fails || '[G2c emails queued: ' || n || '] '; end if;
  if not exists (select 1 from public.billing_grace_notices where subscription_id = v_s1 and stage = 'start' and channel = 'sms'
                  and recipient_user_id = v_a1 and status = 'pending' and recipient = '+61400000001') then
    fails := fails || '[G2d admin one SMS not pending] ';
  end if;
  if not exists (select 1 from public.billing_grace_notices where subscription_id = v_s1 and stage = 'start' and channel = 'sms'
                  and recipient_user_id = v_a2 and status = 'no_contact') then
    fails := fails || '[G2e admin without a mobile not recorded as no_contact] ';
  end if;
  if exists (select 1 from public.billing_grace_notices where subscription_id = v_s1 and status = 'sent' and channel <> 'in_app') then
    fails := fails || '[G2f an email/SMS was reported sent before it was] ';
  end if;

  -- ---- G3 -----------------------------------------------------------------------------------------
  select count(*) into n from public.billing_grace_notices where subscription_id = v_s1;
  select count(*) into n2 from public.notifications where tenant_id = v_t1;
  perform public.run_billing_grace_notices();
  perform public.run_billing_grace_notices();
  if (select count(*) from public.billing_grace_notices where subscription_id = v_s1) <> n
     or (select count(*) from public.notifications where tenant_id = v_t1) <> n2 then
    fails := fails || '[G3 notices repeated] ';
  end if;

  -- ---- G4 time passes: day 7, then day 9 --------------------------------------------------------------
  v_since := now() - interval '7 days 1 hour';
  update public.subscriptions set past_due_since = v_since where id = v_s1;
  update public.billing_grace_notices set past_due_since = v_since where subscription_id = v_s1;
  perform public.run_billing_grace_notices();
  perform public.run_billing_grace_notices();
  select count(*) into n from public.billing_grace_notices where subscription_id = v_s1 and stage = 'reminder' and channel = 'in_app' and status = 'sent';
  if n <> 2 then fails := fails || '[G4a day-7 reminders: ' || n || '] '; end if;
  v_since := now() - interval '9 days 2 hours';
  update public.subscriptions set past_due_since = v_since where id = v_s1;
  update public.billing_grace_notices set past_due_since = v_since where subscription_id = v_s1;
  perform public.run_billing_grace_notices();
  select count(*) into n from public.notifications where tenant_id = v_t1 and user_id = v_a1 and title = 'Last day: your account locks tomorrow';
  if n <> 1 then fails := fails || '[G4b final notice: ' || n || '] '; end if;
  j := public.tenant_trial_status(v_t1);
  if j->>'state' <> 'paid' or (j->>'grace_days_left')::int <> 1 then fails := fails || '[G4c day 9 still in grace, 1 day left: ' || j::text || '] '; end if;

  -- ---- G5 a missed run: renewal at day 8 with nothing sent yet -----------------------------------------
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id, stripe_customer_id, is_platform_billing,
                                    past_due_since, first_paid_at, last_payment_failed_at)
  values (v_t2, 'business', 'past_due', 'sub_bg2_' || substr(md5(random()::text),1,8), 'cus_bg2', true,
          now() - interval '8 days', now() - interval '60 days', now() - interval '8 days')
  returning id into v_s2;
  perform public.run_billing_grace_notices();
  if exists (select 1 from public.billing_grace_notices where subscription_id = v_s2 and stage = 'start')
     or not exists (select 1 from public.billing_grace_notices where subscription_id = v_s2 and stage = 'reminder' and recipient_user_id = v_a5) then
    fails := fails || '[G5 missed run did not send only the latest stage] ';
  end if;
  if not exists (select 1 from public.notifications where tenant_id = v_t2 and user_id = v_a5 and title = 'Payment still outstanding: 3 days left') then
    fails := fails || '[G5b renewal reminder text] ';
  end if;

  -- ---- G6 grace over -----------------------------------------------------------------------------------
  v_since := now() - interval '10 days 1 hour';
  update public.subscriptions set past_due_since = v_since where id = v_s1;
  update public.billing_grace_notices set past_due_since = v_since where subscription_id = v_s1;
  j := public.tenant_trial_status(v_t1);
  if j->>'state' <> 'expired' or not (j->>'payment_locked')::boolean or j->>'lock_reason' <> 'payment_failed'
     or j->>'activation' <> 'pay_invoice' or (j->>'in_grace')::boolean then
    fails := fails || '[G6a not locked after the grace: ' || j::text || '] ';
  end if;
  perform public.expire_past_due();
  if (select plan::text from public.tenants where id = v_t1) <> 'free' then fails := fails || '[G6b plan not dropped after the grace] '; end if;
  perform public.run_billing_grace_notices();
  perform public.run_billing_grace_notices();
  select count(*) into n from public.notifications where tenant_id = v_t1 and user_id = v_a1 and title = 'Your account is locked until payment is made';
  if n <> 1 then fails := fails || '[G6c locked notice: ' || n || '] '; end if;

  -- ---- G7 payment succeeds -------------------------------------------------------------------------------
  update public.subscriptions set status = 'active', past_due_since = null, first_paid_at = now() where id = v_s1;
  j := public.tenant_trial_status(v_t1);
  if j->>'state' <> 'paid' or (j->>'payment_locked')::boolean or (j->>'in_grace')::boolean then
    fails := fails || '[G7 payment did not unlock: ' || j::text || '] ';
  end if;

  -- ---- G8 no trial clock, lapsed failure -------------------------------------------------------------------
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id, stripe_customer_id, is_platform_billing,
                                    past_due_since, first_paid_at, last_payment_failed_at)
  values (v_t4, 'business', 'past_due', 'sub_bg4_' || substr(md5(random()::text),1,8), 'cus_bg4', true,
          now() - interval '11 days', now() - interval '200 days', now() - interval '11 days')
  returning id into v_s4;
  j := public.tenant_trial_status(v_t4);
  if j->>'state' <> 'expired' or j->>'lock_reason' <> 'payment_failed' then fails := fails || '[G8 no-clock tenant not locked: ' || j::text || '] '; end if;

  -- ---- G9 Stripe cancelled after the failure ----------------------------------------------------------------
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id, stripe_customer_id, is_platform_billing,
                                    past_due_since, first_paid_at, last_payment_failed_at)
  values (v_t5, 'business', 'canceled', 'sub_bg5_' || substr(md5(random()::text),1,8), 'cus_bg5', true,
          null, null, now() - interval '3 days')
  returning id into v_s5;
  j := public.tenant_trial_status(v_t5);
  if j->>'state' <> 'expired' or not (j->>'payment_locked')::boolean or j->>'activation' <> 'checkout'
     or not (j->>'first_payment_failed')::boolean then
    fails := fails || '[G9 cancelled-after-failure: ' || j::text || '] ';
  end if;

  -- ---- G10 card-less trial ends ---------------------------------------------------------------------------------
  perform public.expire_trials();
  j := public.tenant_trial_status(v_t3);
  if j->>'state' <> 'expired' or j->>'lock_reason' <> 'trial_ended' or (j->>'payment_locked')::boolean then
    fails := fails || '[G10a trial end without activation: ' || j::text || '] ';
  end if;
  if (select plan::text from public.tenants where id = v_t3) <> 'free' or (select trial_expired_at from public.tenants where id = v_t3) is null then
    fails := fails || '[G10b trial expiry not applied] ';
  end if;

  -- ---- G11 SMS hand-off -------------------------------------------------------------------------------------------
  select count(*) into n from public.billing_grace_notices where channel = 'sms' and status = 'pending' and tenant_id = v_t1;
  n2 := 0;
  for r in select * from public.billing_grace_pending_sms(500) loop
    if r.tenant_id = v_t1 then
      n2 := n2 + 1;
      if r.recipient <> '+61400000001' or r.message not like 'BG first charge:%' or r.attempts <> 1 then
        fails := fails || '[G11a claimed row ' || r.recipient || ' / ' || r.message || '] ';
      end if;
      perform public.record_billing_grace_sms(r.id, 'sent', 'queued');
    end if;
  end loop;
  if n2 <> n or n < 3 then fails := fails || '[G11b claimed ' || n2 || ' of ' || n || ' pending SMS] '; end if;
  if exists (select 1 from public.billing_grace_pending_sms(500) p where p.tenant_id = v_t1) then
    fails := fails || '[G11c a recorded SMS was claimed again] ';
  end if;
  -- three failed attempts end as 'failed'
  update public.billing_grace_notices set status = 'pending', attempts = 2
   where id = (select id from public.billing_grace_notices where subscription_id = v_s1 and channel = 'sms' and stage = 'start' and recipient_user_id = v_a1);
  for r in select * from public.billing_grace_pending_sms(500) loop
    if r.tenant_id = v_t1 then perform public.record_billing_grace_sms(r.id, 'pending', 'twilio timeout'); end if;
  end loop;
  if (select status from public.billing_grace_notices where subscription_id = v_s1 and channel = 'sms' and stage = 'start' and recipient_user_id = v_a1) <> 'failed' then
    fails := fails || '[G11d third failed attempt not recorded as failed] ';
  end if;

  -- ---- G12 hardening ----------------------------------------------------------------------------------------------
  select string_agg(f, ', ') into v_txt from unnest(array[
    'public.run_billing_grace_notices()', 'public.billing_grace_pending_sms(integer)',
    'public.record_billing_grace_sms(uuid,text,text)']) f
   where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute');
  if v_txt is not null then fails := fails || '[G12a client-callable: ' || v_txt || '] '; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_txt from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('run_billing_grace_notices', 'billing_grace_pending_sms', 'record_billing_grace_sms')
     and (p.provolatile <> 'v' or not p.prosecdef or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  if v_txt is not null then fails := fails || '[G12b not volatile/definer/search_path: ' || v_txt || '] '; end if;
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    execute $q$select count(*) from cron.job where jobname = 'billing-grace-notices' and schedule = '35 * * * *'$q$ into n;
    if n <> 1 then fails := fails || '[G12c cron job missing] '; end if;
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into n from public.billing_grace_notices;
  if n <> 0 then fails := fails || '[G12d a non-admin can read billing notices] '; end if;
  begin
    insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, status)
    values (v_t1, v_s1, now(), 'start', 'in_app', 'sent');
    fails := fails || '[G12e a client wrote a billing notice] ';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a1, 'role', 'authenticated')::text, true);
  select count(*) into n from public.billing_grace_notices;
  if n = 0 then fails := fails || '[G12f a company admin cannot read their notices] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  if fails <> '' then raise exception 'billing_grace_regression FAIL: %', fails; end if;
  raise notice 'billing_grace_regression PASS';
end $$;

rollback;
