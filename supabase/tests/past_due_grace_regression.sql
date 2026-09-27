-- Failed-payment grace period (20260925160000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_fresh uuid; v_lapsed uuid; v_trial uuid; v_contract uuid; v_j jsonb; v_s text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Grace fresh', 'gf-' || substr(md5(random()::text),1,8), 'business') returning id into v_fresh;
  insert into public.tenants (name, slug, plan) values ('Grace lapsed', 'gl-' || substr(md5(random()::text),1,8), 'business') returning id into v_lapsed;
  -- Renewals of subscriptions that have paid before (first_paid_at): only those get the grace period
  -- (20260929070000; a failed FIRST charge is covered in resend_sms_trial_regression.sql).
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id, past_due_since, first_paid_at)
  values (v_fresh, 'business', 'past_due', 'sub_gf_' || substr(md5(random()::text),1,10), now() - interval '2 days', now() - interval '40 days'),
         (v_lapsed, 'business', 'past_due', 'sub_gl_' || substr(md5(random()::text),1,10), now() - interval '11 days', now() - interval '40 days');

  -- G1: inside the grace period the tenant stays paid, and is told when the grace ends
  v_j := public.tenant_trial_status(v_fresh);
  if v_j->>'state' <> 'paid' then fails := fails || '[G1a past_due tenant not paid: ' || (v_j->>'state') || '] '; end if;
  if v_j->>'grace_ends_at' is null then fails := fails || '[G1b grace end not reported] '; end if;

  -- G2: after the grace period it is no longer paid, and the sweep drops it to free
  v_j := public.tenant_trial_status(v_lapsed);
  if v_j->>'state' = 'paid' then fails := fails || '[G2a lapsed grace still paid] '; end if;
  perform public.expire_past_due();
  select plan::text into v_s from public.tenants where id = v_fresh;
  if v_s <> 'business' then fails := fails || '[G2b in-grace tenant downgraded: ' || v_s || '] '; end if;
  select plan::text into v_s from public.tenants where id = v_lapsed;
  if v_s <> 'free' then fails := fails || '[G2c lapsed tenant kept ' || v_s || '] '; end if;

  -- G3: trial expiry marks only the billing row, never a customer's contract
  insert into public.tenants (name, slug, plan, trial_ends_at) values ('Grace trial', 'gt-' || substr(md5(random()::text),1,8), 'starter', now() - interval '1 day') returning id into v_trial;
  insert into public.subscriptions (tenant_id, plan_code, status, trial_ends_at) values (v_trial, 'starter', 'trialing', now() - interval '1 day');
  insert into public.subscriptions (tenant_id, name, status, recurring_amount) values (v_trial, 'Weekly cleaning', 'active', 90) returning id into v_contract;
  perform public.expire_trials();
  select status into v_s from public.subscriptions where id = v_contract;
  if v_s <> 'active' then fails := fails || '[G3 customer contract marked ' || v_s || '] '; end if;
  select plan::text into v_s from public.tenants where id = v_trial;
  if v_s <> 'free' then fails := fails || '[G3b expired trial kept ' || v_s || '] '; end if;

  if fails <> '' then
    raise exception 'PAST DUE GRACE REGRESSION FAILED: %', fails;
  end if;
  raise notice 'past-due grace regression: all checks passed';
end $$;

rollback;
