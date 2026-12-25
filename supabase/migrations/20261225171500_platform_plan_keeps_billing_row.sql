-- An organisation's plan in step in both places when a platform admin sets it (board task Q47).
--
-- WHY. An organisation's plan is held twice: tenants.plan (what it may use: modules, the sidebar's "... Plan") and
-- its platform billing row, subscriptions.plan_code (the plan it is billed on, or will be at the end of a card-less
-- trial, which Settings > Subscription and Apps & modules show as the current plan). The writers keep them in step:
-- the Stripe webhook and billing resync set tenants.plan from the Stripe row (billing-sync.ts), and the trial plan
-- switch (backend trial_plan.rs) writes both in one transaction. platform_set_tenant_plan (20261225094900) wrote
-- only tenants.plan, so after a platform admin set QA Care Co to Starter its own Apps page still said Business, and
-- offered "Downgrade" and "Upgrade" from the wrong plan.
--
-- WHAT CHANGES. platform_set_tenant_plan also moves the organisation's card-less trial billing rows (platform
-- billing, no Stripe subscription, status trialing; an organisation with a Stripe subscription on record is still
-- refused, as its plan follows Stripe): plan_code becomes the new plan (none for free, as the trial switch stores
-- it), and a scheduled change (pending_plan_code, pending_plan_effective_at) is cleared, since the platform admin's
-- choice replaces it. Their status, cycle, trial end and seats are left as they are. A lapsed trial's row
-- (trial_expired) keeps the plan it trialled, which is what it subscribes to: expire_trials moved tenants.plan to
-- free on purpose. Setting the plan the organisation already has still changes nothing, unless a trial row says
-- otherwise: then the row is brought into step. The audit row records the billing plan before and after when a row
-- moved. No row is added for an organisation that has none.
--
-- The retired multi_segment code (billed as Business, onboarding still stores it) counts as Business: it is in step
-- with tenants.plan business and is not rewritten.
--
-- And once, here: _bring_trial_billing_rows_into_step() brings trial rows already out of step with tenants.plan (left
-- by platform admins' changes before this) into step, by the same rules (card-less trialing rows only, organisations
-- with a Stripe subscription on record or being deleted left alone), with one audit row per organisation recording
-- the codes before and after, so the organisations' own pages show the plan they are on.

create or replace function public.platform_set_tenant_plan(_tenant_id uuid, _plan text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_t record;
  v_code text;
  v_rows int := 0;
  v_old_codes text;
  v_tenant_changed boolean;
begin
  if v_uid is null or public._is_auditor_account(v_uid) or not public.has_role(v_uid, 'platform_admin'::public.app_role) then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Only a platform admin can set an organisation''s plan.';
  end if;
  if _plan is null or _plan not in ('free', 'starter', 'professional', 'business', 'enterprise') then
    raise exception 'invalid_plan' using errcode = '22023', detail = format('%s is not a plan.', coalesce(_plan, '(none)'));
  end if;
  select t.id, t.name, t.plan::text as plan, coalesce(t.org_status, 'active') as org_status into v_t
    from public.tenants t where t.id = _tenant_id for update;
  if v_t.id is null then
    raise exception 'not_found' using errcode = 'P0002', detail = 'No organisation has that id.';
  end if;
  if v_t.org_status = 'pending_deletion' then
    raise exception 'pending_deletion' using errcode = '22023', detail = format('%s is being deleted: its plan is not changed.', v_t.name);
  end if;
  if public._tenant_stripe_billed(_tenant_id) then
    raise exception 'billed_through_stripe' using errcode = '22023',
      detail = format('%s has a Stripe subscription on record, and its plan follows it: change the subscription in Stripe, then Resync from Stripe in Tenant billing.', v_t.name);
  end if;

  -- The billing plan code the trial switch stores for this plan: none for free.
  v_code := nullif(_plan, 'free');
  select string_agg(coalesce(s.plan_code, '(none)') || coalesce(' -> ' || s.pending_plan_code, ''), ', ' order by s.created_at, s.id)
    into v_old_codes
    from public.subscriptions s
   where s.tenant_id = _tenant_id and s.is_platform_billing and s.stripe_subscription_id is null and s.status = 'trialing'
     and ((case when s.plan_code = 'multi_segment' then 'business' else s.plan_code end) is distinct from v_code
          or s.pending_plan_code is not null);
  v_tenant_changed := v_t.plan is distinct from _plan;
  if not v_tenant_changed and v_old_codes is null then
    return jsonb_build_object('changed', false, 'plan', _plan);
  end if;

  if v_tenant_changed then
    update public.tenants set plan = _plan::public.subscription_plan, updated_at = now() where id = _tenant_id;
  end if;
  if v_old_codes is not null then
    update public.subscriptions s
       set plan_code = v_code, pending_plan_code = null, pending_plan_effective_at = null, updated_at = now()
     where s.tenant_id = _tenant_id and s.is_platform_billing and s.stripe_subscription_id is null and s.status = 'trialing'
       and ((case when s.plan_code = 'multi_segment' then 'business' else s.plan_code end) is distinct from v_code
            or s.pending_plan_code is not null);
    get diagnostics v_rows = row_count;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (_tenant_id, v_uid, 'platform_plan_set', 'tenants', _tenant_id,
          jsonb_build_object('plan', v_t.plan)
            || case when v_rows > 0 then jsonb_build_object('billing_plan_code', v_old_codes) else '{}'::jsonb end,
          jsonb_build_object('plan', _plan)
            || case when v_rows > 0 then jsonb_build_object('billing_plan_code', coalesce(v_code, '(none)')) else '{}'::jsonb end);
  return jsonb_build_object('changed', true, 'old_plan', v_t.plan, 'plan', _plan, 'billing_rows_updated', v_rows);
end $$;
revoke all on function public.platform_set_tenant_plan(uuid, text) from public, anon;
grant execute on function public.platform_set_tenant_plan(uuid, text) to authenticated;
comment on function public.platform_set_tenant_plan(uuid, text) is
  'A platform admin (not an auditor) sets an organisation''s plan: refused for one whose plan follows a Stripe '
  'subscription, or pending deletion; its card-less trial billing rows move with it (plan_code, scheduled change '
  'cleared); each change is audited (Q06, Q47).';

-- Trial rows already out of step, brought into step by the same rules, audited per organisation. Run once below.
create or replace function public._bring_trial_billing_rows_into_step()
returns integer
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select t.id as tenant_id, t.plan::text as plan, nullif(t.plan::text, 'free') as code,
           string_agg(coalesce(s.plan_code, '(none)') || coalesce(' -> ' || s.pending_plan_code, ''), ', ' order by s.created_at, s.id) as old_codes
      from public.tenants t
      join public.subscriptions s on s.tenant_id = t.id
     where s.is_platform_billing and s.stripe_subscription_id is null and s.status = 'trialing'
       and coalesce(t.org_status, 'active') <> 'pending_deletion'
       and not public._tenant_stripe_billed(t.id)
       and ((case when s.plan_code = 'multi_segment' then 'business' else s.plan_code end) is distinct from nullif(t.plan::text, 'free')
            or s.pending_plan_code is not null)
     group by t.id, t.plan
  loop
    update public.subscriptions s
       set plan_code = r.code, pending_plan_code = null, pending_plan_effective_at = null, updated_at = now()
     where s.tenant_id = r.tenant_id and s.is_platform_billing and s.stripe_subscription_id is null and s.status = 'trialing'
       and ((case when s.plan_code = 'multi_segment' then 'business' else s.plan_code end) is distinct from r.code
            or s.pending_plan_code is not null);
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (r.tenant_id, null, 'platform_plan_set', 'tenants', r.tenant_id,
            jsonb_build_object('plan', r.plan, 'billing_plan_code', r.old_codes),
            jsonb_build_object('plan', r.plan, 'billing_plan_code', coalesce(r.code, '(none)'),
                               'repair', 'Q47: trial billing row brought into step with the organisation''s plan'));
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public._bring_trial_billing_rows_into_step() from public, anon, authenticated;
comment on function public._bring_trial_billing_rows_into_step() is
  'Bring card-less trial billing rows that disagree with tenants.plan into step (not for organisations with a Stripe '
  'subscription on record or being deleted), one audit row per organisation; run once by 20261225171500 (Q47).';

do $$
begin
  raise notice 'Q47: % organisation(s) had trial billing rows brought into step with their plan', public._bring_trial_billing_rows_into_step();
end $$;
