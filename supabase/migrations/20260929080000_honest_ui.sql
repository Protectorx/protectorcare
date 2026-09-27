-- Honest UI (audit batch 4).
--
-- 1. AI agent billing / usage / health: caller-scoped wrappers. The underlying functions take a
--    _tenant_id argument and are executable only by service_role, so every call from the browser
--    failed: the Agents billing tab sat on "Loading billing status..." forever, usage showed $0 and
--    Settings' "Usage & Limits" card silently vanished. Granting the originals to authenticated
--    would let any user read or snapshot ANY tenant by passing its id, so instead each wrapper takes
--    the tenant from the caller's session and checks the caller's role, then calls the original.
-- 2. integration_status: correct the stale rows (Stripe, trial expiry, Basiq) and add the missing
--    ones (email, SMS, accounting, bank feeds). Live credential checks come from the new
--    integration-health edge function; these rows are the explanatory text.
-- 3. subscription_plans.features: stop advertising placeholder modules (Helpdesk, Knowledge Base)
--    that only route to a "coming soon" page.
-- 4. communications: rows recorded as 'sent' by the old "no template -> mark sent" branch were never
--    sent by anything. Mark them failed with the reason, so the timeline tells the truth.
--
-- No new tables. Writing functions are VOLATILE; SECURITY DEFINER functions pin search_path.

-- ── 1. AI billing wrappers ────────────────────────────────────────────────────────────────────

create or replace function public._ai_billing_caller_tenant(_require_admin boolean default false)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
begin
  if v_uid is null then
    raise exception 'Sign in to view AI usage' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then
    raise exception 'Your account is not linked to an organisation' using errcode = '42501';
  end if;
  if _require_admin then
    if not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
      raise exception 'Only an organisation administrator can do this' using errcode = '42501';
    end if;
  elsif not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and administrators can view AI usage and billing' using errcode = '42501';
  end if;
  return v_tenant;
end;
$$;
revoke all on function public._ai_billing_caller_tenant(boolean) from public, anon, authenticated;

-- Usage per agent for the caller's tenant (read-only).
create or replace function public.my_ai_usage_summary()
returns table(agent_id uuid, total_cost numeric, action_count bigint)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
begin
  return query select s.agent_id, s.total_cost, s.action_count
    from public.get_usage_summary(public._ai_billing_caller_tenant(false)) s;
end;
$$;

-- Current cycle status. VOLATILE: check_billing_limit creates the usage row on first use and rolls
-- the cycle over at month start.
create or replace function public.my_ai_billing_status()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_tenant uuid := public._ai_billing_caller_tenant(false);
  v_status jsonb;
  v_plan text;
begin
  v_status := public.check_billing_limit(v_tenant);
  select t.plan::text into v_plan from public.tenants t where t.id = v_tenant;
  return coalesce(v_status, '{}'::jsonb) || jsonb_build_object('plan', coalesce(v_plan, 'free'));
end;
$$;

-- Cost breakdown by agent and action (read-only).
create or replace function public.my_ai_billing_breakdown()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
begin
  return public.calculate_tenant_billing(public._ai_billing_caller_tenant(false));
end;
$$;

-- Lock a billing snapshot for a period. Money record: organisation administrators only.
create or replace function public.generate_my_billing_snapshot(_period_start timestamptz, _period_end timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_tenant uuid := public._ai_billing_caller_tenant(true);
begin
  if _period_start is null or _period_end is null or _period_end <= _period_start then
    raise exception 'The snapshot period must end after it starts' using errcode = '22023';
  end if;
  if _period_end > now() then
    raise exception 'A billing snapshot can only lock a period that has already ended' using errcode = '22023';
  end if;
  -- Only whole calendar months (UTC, matching check_billing_limit's cycle). Arbitrary periods would
  -- let two overlapping snapshots (e.g. 1 Aug–1 Sep and 2 Aug–1 Sep) bill the same usage twice.
  if _period_start <> (date_trunc('month', _period_start at time zone 'UTC') at time zone 'UTC')
     or _period_end <> ((date_trunc('month', _period_start at time zone 'UTC') + interval '1 month') at time zone 'UTC') then
    raise exception 'A billing snapshot must cover exactly one calendar month (UTC)' using errcode = '22023';
  end if;
  -- Serialise per tenant so two concurrent clicks cannot both pass the overlap check.
  perform pg_advisory_xact_lock(hashtextextended('generate_my_billing_snapshot:' || v_tenant::text, 0));
  if exists (
    select 1 from public.billing_snapshots b
     where b.tenant_id = v_tenant and b.locked
       and b.period_start < _period_end and b.period_end > _period_start
  ) then
    return jsonb_build_object('error', 'snapshot_already_locked');
  end if;
  return public.generate_billing_snapshot(v_tenant, _period_start, _period_end);
end;
$$;

-- Run the tenant health evaluation (writes system_alerts rows when thresholds are crossed).
create or replace function public.evaluate_my_system_health()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  return public.evaluate_system_health(public._ai_billing_caller_tenant(false));
end;
$$;

revoke all on function public.my_ai_usage_summary() from public, anon;
revoke all on function public.my_ai_billing_status() from public, anon;
revoke all on function public.my_ai_billing_breakdown() from public, anon;
revoke all on function public.generate_my_billing_snapshot(timestamptz, timestamptz) from public, anon;
revoke all on function public.evaluate_my_system_health() from public, anon;
grant execute on function public.my_ai_usage_summary() to authenticated;
grant execute on function public.my_ai_billing_status() to authenticated;
grant execute on function public.my_ai_billing_breakdown() to authenticated;
grant execute on function public.generate_my_billing_snapshot(timestamptz, timestamptz) to authenticated;
grant execute on function public.evaluate_my_system_health() to authenticated;

-- The originals stay service-role only (they trust their _tenant_id argument).
revoke all on function public.get_usage_summary(uuid) from public, anon, authenticated;
revoke all on function public.check_billing_limit(uuid) from public, anon, authenticated;
revoke all on function public.calculate_tenant_billing(uuid) from public, anon, authenticated;
revoke all on function public.generate_billing_snapshot(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.evaluate_system_health(uuid) from public, anon, authenticated;

-- ── 2. integration_status: correct and complete ───────────────────────────────────────────────

update public.integration_status set
  state = 'manual',
  status_message = 'Checkout, plan changes and payment webhooks run through Stripe. A plan can only be bought online once its Stripe price is configured — the live check on this page shows which plans are not purchasable yet; those are invoiced manually.',
  user_action = 'If your plan cannot be bought online yet, reply to your invoice email to confirm billing details.',
  updated_at = now()
where integration_key = 'stripe';

update public.integration_status set
  state = 'live',
  status_message = 'Trials are enforced automatically: an hourly job drops a lapsed trial workspace to the free plan unless a paid plan is active.',
  user_action = 'Choose a plan under Settings → Subscription before your trial ends to keep your modules.',
  updated_at = now()
where integration_key = 'trial_expiry';

update public.integration_status set
  display_name = 'Basiq (parent direct debit)',
  status_message = 'Direct-debit authorisations are captured with a full audit trail. Debits are processed manually; Basiq is not used to collect payments.',
  updated_at = now()
where integration_key = 'basiq';

insert into public.integration_status (integration_key, display_name, state, status_message, user_action, docs_url, display_order) values
  ('email', 'Outbound email', 'disabled',
   'Invites, family-portal access, invoice and demo emails are queued by the platform and handed to the mail provider. Until outbound email is configured nothing leaves the queue — screens say "queued — not delivered" rather than "sent". The live check shows the current state.',
   'Share access links and invite codes directly (copy link) until email is configured.', null, 0),
  ('sms', 'SMS', 'disabled',
   'Text messages are sent through Twilio once it is configured. The live check shows whether SMS credentials are present.',
   null, null, 10),
  ('accounting', 'Accounting (Xero / QuickBooks / MYOB)', 'beta',
   'Invoices and payments sync to your accounting system once a connection is configured and you connect it under Finance → Accounting sync. The live check shows which providers are available.',
   'Connect your accounting system under Finance → Accounting sync.', null, 11),
  ('bank_feeds', 'Bank feeds (Basiq)', 'planned',
   'Automatic bank feeds are not available yet: connecting a bank through Basiq cannot be completed in ProtectorCare. Import bank statements as CSV in Finance → Reconciliation.',
   'Import a CSV bank statement in Finance → Reconciliation.', null, 12)
on conflict (integration_key) do update set
  display_name = excluded.display_name,
  state = excluded.state,
  status_message = excluded.status_message,
  user_action = excluded.user_action,
  display_order = excluded.display_order,
  updated_at = now();

-- ── 3. Plan features: no placeholder modules ──────────────────────────────────────────────────
-- Helpdesk and Knowledge Base are 'coming_soon' modules that route to a placeholder page.

update public.subscription_plans
   set features = (
         select coalesce(jsonb_agg(
                  case f
                    when 'Projects & helpdesk' then 'Projects'
                    when 'Knowledge base & e-learning' then 'Worker training (e-learning)'
                    else f
                  end order by ord), '[]'::jsonb)
           from jsonb_array_elements_text(features) with ordinality as x(f, ord)
       ),
       updated_at = now()
 where code = 'business'
   and features ?| array['Projects & helpdesk', 'Knowledge base & e-learning'];

-- ── 4. communications: undo false "sent" records ──────────────────────────────────────────────

update public.communications
   set status = 'failed',
       sent_at = null,
       metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
         'error', 'Not sent: recorded as sent by an earlier version that had no way to send a message without a template.',
         'send_outcome', 'failed',
         'corrected_at', now())
 where direction = 'outbound'
   and channel = 'email'
   and status = 'sent'
   and template_name is null;
