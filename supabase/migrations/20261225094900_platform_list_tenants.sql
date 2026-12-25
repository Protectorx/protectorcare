-- Platform admins see every organisation in Admin > Tenants (board task Q06).
--
-- Admin > Tenants read public.tenants straight from the browser. The tenants table's only read policy is "Users can
-- view their own tenant", so a platform admin (a PRTCAS operator) saw one organisation, their own, while Tenant
-- billing (prtcas_tenant_billing) listed them all; and the Plan tab could only change the operator's own plan, so
-- there was no in-app way to set another organisation's plan.
--
-- platform_list_tenants() returns, to a platform admin only (not an auditor login), every organisation not being
-- deleted: its id, name, slug, plan, status, created date, trial end and whether its plan follows a Stripe
-- subscription, what Admin > Tenants shows and warns about, nothing more. The tenants table's policies are unchanged.
--
-- platform_set_tenant_plan(_tenant_id, _plan) is what Admin > Tenants (on each row) and the Plan tab now call: the
-- same platform_admin rule as set_tenant_plan, but it refuses an organisation whose plan follows a Stripe
-- subscription, or one being deleted, and records each change in that organisation's audit log. set_tenant_plan is
-- no longer callable from a browser login (the service role keeps it), so Admin has no unaudited plan path.
--
-- "Follows a Stripe subscription": the organisation has a platform-billing subscription row with a Stripe id, live or
-- not. Billing resync (supabase/functions/billing/resync.ts) re-reads every such row from Stripe, and the payment
-- sync (billing-sync.ts) then sets tenants.plan from it, a cancelled one to free; a plan set here would be undone.
-- A card-less trial (a platform row with no Stripe id) is not one.

create or replace function public._tenant_stripe_billed(_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.subscriptions s
                  where s.tenant_id = _tenant_id and s.is_platform_billing and s.stripe_subscription_id is not null);
$$;
revoke all on function public._tenant_stripe_billed(uuid) from public, anon, authenticated;
comment on function public._tenant_stripe_billed(uuid) is
  'Whether the organisation''s plan follows a Stripe platform subscription (any status): billing resync re-reads every '
  'such row and sets tenants.plan from it (Q06).';

create or replace function public.platform_list_tenants()
returns table (id uuid, name text, slug text, plan text, is_active boolean, is_platform boolean, org_status text,
               created_at timestamptz, trial_ends_at timestamptz, stripe_billed boolean)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or public._is_auditor_account(v_uid) or not public.has_role(v_uid, 'platform_admin'::public.app_role) then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Only a platform admin can list every organisation.';
  end if;
  return query
    select t.id, t.name::text, t.slug::text, t.plan::text, coalesce(t.is_active, false), coalesce(t.is_platform, false),
           coalesce(t.org_status, 'active')::text, t.created_at, t.trial_ends_at, public._tenant_stripe_billed(t.id)
      from public.tenants t
     where coalesce(t.org_status, 'active') <> 'pending_deletion'
     order by t.created_at desc, t.id;
end $$;
revoke all on function public.platform_list_tenants() from public, anon;
grant execute on function public.platform_list_tenants() to authenticated;
comment on function public.platform_list_tenants() is
  'Every organisation not being deleted (id, name, slug, plan, status, created date, trial end, plan follows Stripe), for a platform '
  'admin (not an auditor) only: Admin > Tenants (Q06). The tenants table''s own policies are unchanged.';

-- An operator changing an organisation's plan (Admin > Tenants, and the Plan tab). set_tenant_plan writes only
-- tenants.plan; for an organisation whose plan follows Stripe that is wrong both ways (a downgrade takes its modules
-- while Stripe keeps charging the old plan, an upgrade gives access nobody is billed for, and the next Stripe sync
-- puts the plan back), so that change is refused here and is made in Stripe. Every change is recorded in the
-- organisation's audit log, with the operator and the old and new plans.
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
  if v_t.plan = _plan then
    return jsonb_build_object('changed', false, 'plan', _plan);
  end if;
  update public.tenants set plan = _plan::public.subscription_plan, updated_at = now() where id = _tenant_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (_tenant_id, v_uid, 'platform_plan_set', 'tenants', _tenant_id,
          jsonb_build_object('plan', v_t.plan), jsonb_build_object('plan', _plan));
  return jsonb_build_object('changed', true, 'old_plan', v_t.plan, 'plan', _plan);
end $$;
revoke all on function public.platform_set_tenant_plan(uuid, text) from public, anon;
grant execute on function public.platform_set_tenant_plan(uuid, text) to authenticated;
comment on function public.platform_set_tenant_plan(uuid, text) is
  'A platform admin (not an auditor) sets an organisation''s plan: refused for one whose plan follows a Stripe '
  'subscription, or pending deletion; each change is audited with the old and new plans (Q06).';

-- The unaudited path: Admin was its only browser caller, and now calls platform_set_tenant_plan.
revoke execute on function public.set_tenant_plan(uuid, text) from authenticated;

-- platform_plan_set is written only by platform_set_tenant_plan: it joins the server-only audit actions (added to
-- the list in force, as 20261223100000 does).
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
begin
  if position('''platform_plan_set''' in v_def) = 0 then
    v_new := replace(v_def, 'select array[', 'select array[''platform_plan_set'', ');
    if v_new = v_def then
      raise exception 'audit_server_only_actions(): anchor "select array[" not found';
    end if;
    execute v_new;
  end if;
  if not ('platform_plan_set' = any (public.audit_server_only_actions())) then
    raise exception 'platform_plan_set is not a server-only audit action';
  end if;
end $$;
