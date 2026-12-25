-- Module entitlement on data, not only on the menu (board task SEC6, from SEC2's inventory).
--
-- Before: the plan was checked only when a module was switched on (tenant_modules policies, module_entitled_for_tenant)
-- and the browser hid what the plan did not include. The data itself was tenant-only: any member of an organisation,
-- support workers included, on any plan, could read and write CRM deals, sales and purchase orders, products,
-- projects, fleet, workflows, marketing, e-learning, appraisals, field service and payroll tables through the API,
-- and an organisation whose trial or payment grace had run out kept using all of its data.
--
-- After:
--   1. public.module_in_use(modules): for the signed-in caller's organisation, one of the modules is switched on
--      (tenant_modules), its plan includes it (module_entitled_for_tenant; the platform organisation is exempt, as in
--      tenant_plan_sync_modules; a subcontractor workspace has payroll as an add-on), and its access is open (see 3).
--      public.module_data_readable(modules) is the check for reading: the same while open; in the read-only window
--      it holds for every module, switched on or not (the organisation may download everything it holds).
--   2. Each paid module's tables get a RESTRICTIVE policy entitlement_module_gate (every command): rows are seen while
--      module_data_readable holds, and written only while module_in_use holds. Where the module's screens are for
--      managers only or the module is run by managers (e-learning, appraisals), RESTRICTIVE entitlement_staff_insert /
--      _update / _delete policies on is_tenant_staff. Reads that other screens make (reporting, QFR, the enterprise
--      overview) see no rows instead of failing. Payroll tables already had staff-only writes and only gain the gate.
--   3. Expiry (owner decision, 25 Dec 2026): public.tenant_access_state(tenant) is
--        open       not expired (tenant_trial_status), or a subcontractor workspace (exempt: owner decision of
--                   26 Dec 2026);
--        read_only  expired (the trial ended without a paid subscription, or a failed payment's grace ran out), for
--                   30 days: the window in public.tenant_lapse_windows, opened by the hourly job of migration
--                   20261226060400 (which also tells the administrators and later purges the data); an expired
--                   organisation with no window yet is read_only;
--        closed     the window has ended: all access stops until the organisation renews or its data is purged.
--      Renewing at any time before the purge makes it open again. A RESTRICTIVE entitlement_access_open policy on
--      every table with a tenant_id column (except the ones an expired organisation's administrator needs to pay and
--      sign in, listed below) lets the caller's organisation read while open or read_only (caller_read_open) and
--      write only while open (caller_access_open); entitlement_access_open_delete holds deletes to open. A row
--      trigger on the same tables (tg_tenant_read_only_guard) refuses any write by a signed-in login of an
--      organisation that is not open, on every path, definer functions included. The worker app's sessions stop
--      while it is not open (worker_mobile_validate_session). Logins with no organisation (participant and family
--      portal, subcontractor and provider logins) are not affected by it.
--   4. public.module_active_for_tenant(tenant, module), public.module_readable_for_tenant(tenant, module) and
--      public.tenant_access_open(tenant) let server functions make the same checks; service_role only. The edge
--      functions that act (U-Sign send and the subcontractor agreement, the sales agent, payslip delivery, SMS, AI
--      agents, workflows, NDIS claims, super batches) need the module active; opening a payslip needs it readable.
--   5. Definer functions run as their owner, past the policies. So a paid module's tables also get write triggers
--      (tg_module_write_gate, once per statement) that hold a signed-in login to the organisations of the rows it
--      writes on every path; the email campaign functions check the module in their shared caller check, and the
--      scheduled sender checks each campaign's organisation; get_my_payslips returns nothing unless payroll is
--      readable. The definer functions that touch paid modules' tables are pinned in module_entitlement_regression.sql
--      (C8).
--   6. Audit logs, notifications and role history (written by the app on every page, so never held to it) are read
--      while open or read_only; stored files (storage.objects, every bucket) and the organisation's own customer
--      contracts (subscriptions rows that are not platform billing) follow the same read and write rule. An
--      administrator still reaches the subscription screen and pays (checkout and billing run as service_role); the
--      screen's worker count (tenant_billable_seats, kept SECURITY INVOKER) reads employees through the caller's
--      policies, so it shows 0 while closed.
--   7. tenants.is_platform (which exempts an organisation from plans and expiry) is set by the platform only.
--
-- service_role is not affected by any of it. Left without a module gate on purpose: tasks, automation_logs and the
-- approval tables (core plumbing used by every module), subscriptions (platform billing rows; customer contracts get
-- the expiry gate only), and funding, SIL and expense tables (read by core care, budget and worker screens on every
-- plan).

-- ── 1. the checks ─────────────────────────────────────────────────────────────────────────────────────────────────
-- How long an expired organisation keeps read-only access and export before access stops and its data is purged.
create or replace function public.tenant_lapse_window_period()
returns interval
language sql immutable
set search_path to 'pg_catalog'
as $$ select interval '30 days' $$;
comment on function public.tenant_lapse_window_period() is
  'SEC6 (owner decision 25 Dec 2026): an expired organisation keeps read-only access and a data export for this long.';

-- One row per organisation while it is expired: when its read-only window opened and when it closes, and when each
-- notice went out. Written by the lapse job (migration 20261226060400) only; renewing removes the row.
create table if not exists public.tenant_lapse_windows (
  tenant_id         uuid primary key references public.tenants(id) on delete cascade,
  lock_reason       text,
  opened_at         timestamptz not null default now(),
  closes_at         timestamptz not null,
  notice_opened_at  timestamptz,
  notice_7d_at      timestamptz,
  notice_1d_at      timestamptz,
  updated_at        timestamptz not null default now(),
  constraint tenant_lapse_windows_closes_after_opening check (closes_at > opened_at)
);
comment on table public.tenant_lapse_windows is
  'SEC6: the read-only window of an expired organisation (opened_at to closes_at) and its notices. Service role only; written by run_tenant_lapse_notices.';
alter table public.tenant_lapse_windows enable row level security;
revoke all on public.tenant_lapse_windows from public, anon, authenticated;
grant all on public.tenant_lapse_windows to service_role;

-- A subcontractor workspace (owner decision, 26 Dec 2026: "subcontractors exempt"): an entity's own tenant, made by
-- provision_subcontractor_workspace, until the entity exits PRTCAS and runs on the plan it chose. It keeps full
-- access and payroll whatever its billing state: no read-only window, no closing, no purge.
create or replace function public.tenant_is_subcontractor_workspace(_tenant_id uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select _tenant_id is not null
     and exists (select 1 from public.business_entities be
                  where be.own_tenant_id = _tenant_id and be.exited_at is null
                    and be.status is distinct from 'exited');
$$;
revoke all on function public.tenant_is_subcontractor_workspace(uuid) from public, anon, authenticated;
grant execute on function public.tenant_is_subcontractor_workspace(uuid) to service_role;

-- When the organisation's current lapse began: its trial's end, or the end of the failed payment's grace (for a
-- subscription Stripe cancelled after the failure, the last failed payment). Null while it is not expired. A window
-- opened before this belongs to an earlier lapse (the organisation renewed and lapsed again) and does not count.
create or replace function public._tenant_expired_since(_tenant_id uuid)
returns timestamptz
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when coalesce(x.s ->> 'state', 'exempt') <> 'expired' then null
    when x.s ->> 'lock_reason' = 'payment_failed' then coalesce(
      (x.s ->> 'grace_ends_at')::timestamptz,
      -- the billing row that decides the state, as tenant_trial_status picks it (the latest Stripe subscription)
      (select sb.last_payment_failed_at from public.subscriptions sb
        where sb.tenant_id = _tenant_id and sb.is_platform_billing and sb.stripe_subscription_id is not null
        order by sb.updated_at desc nulls last, sb.created_at desc limit 1),
      '-infinity'::timestamptz)
    else coalesce((x.s ->> 'trial_ends_at')::timestamptz, '-infinity'::timestamptz)
  end
  from (select public.tenant_trial_status(_tenant_id) as s) x;
$$;
revoke all on function public._tenant_expired_since(uuid) from public, anon, authenticated;
grant execute on function public._tenant_expired_since(uuid) to service_role;

create or replace function public.tenant_access_state(_tenant_id uuid)
returns text
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when _tenant_id is null then 'open'
    when coalesce(public.tenant_trial_status(_tenant_id) ->> 'state', 'exempt') <> 'expired' then 'open'
    when public.tenant_is_subcontractor_workspace(_tenant_id) then 'open'
    when exists (select 1 from public.tenant_lapse_windows w
                  where w.tenant_id = _tenant_id and w.closes_at <= now()
                    and w.opened_at >= public._tenant_expired_since(_tenant_id))
      then 'closed'
    else 'read_only'
  end;
$$;
revoke all on function public.tenant_access_state(uuid) from public, anon, authenticated;
grant execute on function public.tenant_access_state(uuid) to service_role;
comment on function public.tenant_access_state(uuid) is
  'open (not expired, or a subcontractor workspace), read_only (expired, inside its 30-day window or before the window of this lapse is recorded) or closed (the window of this lapse has ended). For server functions.';

create or replace function public.tenant_access_open(_tenant_id uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.tenant_access_state(_tenant_id) = 'open';
$$;
revoke all on function public.tenant_access_open(uuid) from public, anon, authenticated;
grant execute on function public.tenant_access_open(uuid) to service_role;
comment on function public.tenant_access_open(uuid) is
  'True while the organisation is not expired (tenant_access_state open): it may create and change records. For server functions; policies use caller_access_open().';

create or replace function public.tenant_read_open(_tenant_id uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.tenant_access_state(_tenant_id) <> 'closed';
$$;
revoke all on function public.tenant_read_open(uuid) from public, anon, authenticated;
grant execute on function public.tenant_read_open(uuid) to service_role;
comment on function public.tenant_read_open(uuid) is
  'True unless the organisation''s read-only window has ended (tenant_access_state closed): it may read and download its records. For server functions; policies use caller_read_open().';

create or replace function public.caller_access_open()
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.tenant_access_open(public.get_user_tenant_id(auth.uid()));
$$;
revoke all on function public.caller_access_open() from public, anon;
grant execute on function public.caller_access_open() to authenticated, service_role;
comment on function public.caller_access_open() is
  'True while the signed-in caller''s organisation may create and change records (not expired). A login with no organisation (portal, subcontractor) is not held to it.';

create or replace function public.caller_read_open()
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.tenant_read_open(public.get_user_tenant_id(auth.uid()));
$$;
revoke all on function public.caller_read_open() from public, anon;
grant execute on function public.caller_read_open() to authenticated, service_role;
comment on function public.caller_read_open() is
  'True unless the signed-in caller''s organisation''s read-only window has ended. A login with no organisation (portal, subcontractor) is not held to it.';

-- Switched on and in the plan, with no check of the subscription. The platform organisation is exempt from its plan;
-- a subcontractor workspace (provision_subcontractor_workspace: an entity's own tenant, on professional, with payroll
-- switched on as an add-on) keeps payroll until the entity exits PRTCAS and runs on the plan it chose.
create or replace function public.module_allowed_for_tenant(_tenant_id uuid, _module_id text)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce((
    select exists (select 1 from public.tenant_modules tm
                    where tm.tenant_id = t.id and tm.module_id = _module_id and tm.is_enabled)
       and (coalesce(t.is_platform, false)
            or public.module_entitled_for_tenant(t.id, _module_id)
            or (_module_id = 'payroll' and public.tenant_is_subcontractor_workspace(t.id)))
      from public.tenants t where t.id = _tenant_id), false);
$$;
revoke all on function public.module_allowed_for_tenant(uuid, text) from public, anon, authenticated;
grant execute on function public.module_allowed_for_tenant(uuid, text) to service_role;
comment on function public.module_allowed_for_tenant(uuid, text) is
  'The module is switched on and in the organisation''s plan (platform exempt; payroll is an add-on for a subcontractor workspace that has not exited). No subscription check: see module_active_for_tenant and module_readable_for_tenant.';

create or replace function public.module_active_for_tenant(_tenant_id uuid, _module_id text)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.tenant_access_open(_tenant_id) and public.module_allowed_for_tenant(_tenant_id, _module_id);
$$;
revoke all on function public.module_active_for_tenant(uuid, text) from public, anon, authenticated;
grant execute on function public.module_active_for_tenant(uuid, text) to service_role;
comment on function public.module_active_for_tenant(uuid, text) is
  'The organisation may use this module now: switched on, in its plan (platform exempt, workspace payroll add-on), and not expired. For server functions that act.';

-- While open, as module_allowed_for_tenant. In the read-only window every module's records are readable, switched on
-- or not and whatever the plan now says: the organisation may view and download everything it holds (and
-- expire_trials moves a lapsed trial to the free plan, which switches its paid modules off). Closed: nothing.
create or replace function public.module_readable_for_tenant(_tenant_id uuid, _module_id text)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case public.tenant_access_state(_tenant_id)
           when 'open' then public.module_allowed_for_tenant(_tenant_id, _module_id)
           when 'read_only' then exists (select 1 from public.tenants t where t.id = _tenant_id)
           else false
         end;
$$;
revoke all on function public.module_readable_for_tenant(uuid, text) from public, anon, authenticated;
grant execute on function public.module_readable_for_tenant(uuid, text) to service_role;
comment on function public.module_readable_for_tenant(uuid, text) is
  'The organisation may read and download this module''s records: while open, switched on and in its plan; in the read-only window, always (everything it holds); closed, never. For server functions that only read.';

create or replace function public.module_in_use(_modules text[])
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(bool_or(public.module_active_for_tenant(public.get_user_tenant_id(auth.uid()), m)), false)
    from unnest(_modules) m;
$$;
revoke all on function public.module_in_use(text[]) from public, anon;
grant execute on function public.module_in_use(text[]) to authenticated, service_role;
comment on function public.module_in_use(text[]) is
  'True when the signed-in caller''s organisation may use at least one of these modules now (module_active_for_tenant). Writes to the entitlement_module_gate tables need it.';

create or replace function public.module_data_readable(_modules text[])
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(bool_or(public.module_readable_for_tenant(public.get_user_tenant_id(auth.uid()), m)), false)
    from unnest(_modules) m;
$$;
revoke all on function public.module_data_readable(text[]) from public, anon;
grant execute on function public.module_data_readable(text[]) to authenticated, service_role;
comment on function public.module_data_readable(text[]) is
  'True when the signed-in caller''s organisation may read at least one of these modules'' records (module_readable_for_tenant: also in the read-only window). Reads of the entitlement_module_gate tables need it.';

-- The app's banner: the caller's own organisation (or any, for the platform and the service role).
create or replace function public.tenant_lapse_status(_tenant_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_state text; w public.tenant_lapse_windows;
begin
  if auth.uid() is not null and _tenant_id is distinct from public.get_user_tenant_id(auth.uid())
     and not public.has_role(auth.uid(), 'platform_admin'::app_role) then
    raise exception 'not_authorised: an organisation''s access state is for its own logins' using errcode = '42501';
  end if;
  v_state := public.tenant_access_state(_tenant_id);
  if v_state <> 'open' then
    select * into w from public.tenant_lapse_windows where tenant_id = _tenant_id;
  end if;
  return jsonb_build_object(
    'access', v_state,
    'window_opened_at', w.opened_at,
    'closes_at', w.closes_at,
    -- the last day records can be read, as the organisation's notices give it (its own time zone)
    'last_day', case when w.closes_at is not null
                     then to_char(((w.closes_at at time zone public.tenant_tz(_tenant_id)) - interval '1 second')::date, 'FMDD Mon YYYY') end,
    'window_days', extract(day from public.tenant_lapse_window_period())::int);
end $$;
revoke all on function public.tenant_lapse_status(uuid) from public, anon;
grant execute on function public.tenant_lapse_status(uuid) to authenticated, service_role;
comment on function public.tenant_lapse_status(uuid) is
  'The organisation''s access state (open, read_only, closed) and its read-only window, for the app''s banner. A signed-in login may ask about its own organisation only (the platform about any).';

-- A signed-in login's insert or update of a paid module's rows, on any path: each organisation the statement's rows
-- belong to (or, for a table without tenant_id, the caller's) must be allowed one of the trigger's modules
-- (module_active_for_tenant), checked once per statement and organisation. Callers without auth.uid() (service role,
-- scheduled jobs, the worker app's PIN sessions, anonymous forms) are not held to it, and neither are writes made by
-- other triggers or by foreign-key actions (pg_trigger_depth() > 1). Deletes are not held to it: clearing a module's
-- rows after a downgrade stays possible through the functions that do it, and a direct delete still meets the
-- module gate policy.
create or replace function public.tg_module_write_gate()
returns trigger
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenants uuid[];
  v_t uuid;
begin
  if v_uid is null or pg_trigger_depth() > 1 then return null; end if;
  if exists (select 1 from pg_attribute a where a.attrelid = tg_relid and a.attname = 'tenant_id' and not a.attisdropped) then
    if tg_op = 'UPDATE' then
      execute 'select array_agg(distinct x.t) from (select tenant_id t from gate_new union select tenant_id from gate_old) x' into v_tenants;
    else
      execute 'select array_agg(distinct tenant_id) from gate_new' into v_tenants;
    end if;
  else
    execute 'select case when exists (select 1 from gate_new) then array[null::uuid] end' into v_tenants;
  end if;
  foreach v_t in array coalesce(v_tenants, '{}') loop
    v_t := coalesce(v_t, public.get_user_tenant_id(v_uid));
    continue when v_t is null;
    if not exists (select 1 from unnest(tg_argv) m where public.module_active_for_tenant(v_t, m)) then
      raise exception 'module_not_enabled: % needs one of these modules switched on, in the plan and paid up: %',
        tg_table_name, array_to_string(tg_argv, ', ') using errcode = '42501';
    end if;
  end loop;
  return null;
end $$;
revoke all on function public.tg_module_write_gate() from public, anon, authenticated;
comment on function public.tg_module_write_gate() is
  'SEC6: a signed-in login writes a paid module''s rows only while the row''s organisation may use one of the trigger''s modules (module_active_for_tenant), on every path including definer functions.';

-- ── 2. paid modules' tables ───────────────────────────────────────────────────────────────────────────────────────
drop table if exists pg_temp._sec6_gate;
create temp table _sec6_gate (tbl text primary key, modules text[] not null, staff_write boolean not null);
insert into _sec6_gate values
  -- CRM and contacts (Business+, manager screens; the sales agent works the same contacts and leads)
  ('crm_deals',            '{crm}', true),
  ('crm_contacts',         '{crm,contacts,sales-agent}', true),
  ('crm_activities',       '{crm}', true),
  ('leads',                '{crm,sales-agent}', true),
  -- sales (Business+), purchase and inventory (Enterprise); products serve all three
  ('sales_orders',         '{sales}', true),
  ('sales_order_items',    '{sales}', true),
  ('purchase_orders',      '{purchase}', true),
  ('purchase_order_items', '{purchase}', true),
  ('supplier_invoices',    '{purchase}', true),
  ('reorder_rules',        '{purchase,inventory}', true),
  ('products',             '{inventory,sales,purchase}', true),
  ('stock_movements',      '{inventory,sales,purchase}', true),   -- confirming a sale or receiving a purchase moves stock
  ('warehouses',           '{inventory}', true),
  -- projects, workflows (Business+), fleet (Growth+)
  ('projects',             '{projects}', true),
  ('workflows',            '{workflows}', true),
  ('workflow_actions',     '{workflows}', true),
  ('workflow_logs',        '{workflows}', true),
  ('vehicles',             '{fleet}', true),
  ('vehicle_costs',        '{fleet}', true),
  -- marketing (Enterprise): campaigns serve email, SMS and automation
  ('automation_rules',     '{marketing-automation}', true),
  ('email_campaigns',      '{marketing-automation,sms-marketing,email-marketing}', true),
  ('campaign_contacts',    '{marketing-automation,sms-marketing,email-marketing}', true),
  ('email_campaign_recipients', '{marketing-automation,sms-marketing,email-marketing}', false),  -- written by the send functions
  ('social_posts',         '{social-marketing}', true),
  -- e-learning (Business+): managers create courses, invite workers and record completion; workers read
  ('courses',              '{elearning}', true),
  ('lessons',              '{elearning}', true),
  ('enrollments',          '{elearning}', true),
  -- appraisals, field service, referrals (Enterprise), appointments, locations (Business+), recruitment (Growth+)
  ('appraisals',           '{appraisals}', true),
  ('field_tasks',          '{field-service}', true),
  ('referrals',            '{referrals}', true),
  ('bookings',             '{appointments}', true),
  ('appointment_types',    '{appointments}', true),
  ('locations',            '{locations}', true),
  ('applicants',           '{recruitment}', false),   -- already applicants_staff_only
  ('job_positions',        '{recruitment,referrals}', true),
  -- payroll (Enterprise): runs, entries, payslips and super batches already have staff-only writes
  ('payroll_runs',         '{payroll}', false),
  ('payroll_entries',      '{payroll}', false),
  ('payslips',             '{payroll}', false),
  ('super_batches',        '{payroll}', false),
  ('super_records',        '{payroll}', true),
  ('payroll_entry_corrections', '{payroll}', false),
  ('payroll_entry_flags',  '{payroll}', false),        -- a worker flags their own entry through flag_payroll_entry
  ('payroll_payment_batches', '{payroll}', false),
  ('payroll_bank_sessions', '{payroll}', false),
  -- U-Sign (Growth+): already staff-only
  ('usign_envelopes',      '{usign}', false),
  ('usign_recipients',     '{usign}', false),
  ('usign_fields',         '{usign}', false),
  ('usign_audit_events',   '{usign}', false),
  -- AI agents (Enterprise: agents, and the ai assistant's settings row in agents), manager screens
  ('agents',               '{agents,ai}', true),
  ('agent_actions',        '{agents,ai}', true),
  ('agent_approvals',      '{agents,ai}', true),
  ('agent_memory',         '{agents,ai}', true),
  ('agent_messages',       '{agents,ai}', true),
  ('agent_plans',          '{agents,ai}', true),
  ('agent_scores',         '{agents,ai}', true),
  ('agent_sessions',       '{agents,ai}', true),
  ('agent_usage_logs',     '{agents,ai}', true),
  -- manufacturing orders: part of inventory (Enterprise)
  ('manufacturing_orders', '{inventory}', true);

do $$
declare r record; v_mod text; v_n int := 0; v_args text;
begin
  for r in select * from _sec6_gate order by tbl loop
    if to_regclass('public.' || r.tbl) is null then
      raise exception 'SEC6: table public.% does not exist', r.tbl;
    end if;
    foreach v_mod in array r.modules loop
      if not exists (select 1 from unnest(public.plan_default_modules('enterprise')) e where e = v_mod)
         and v_mod <> 'email-marketing' then
        raise exception 'SEC6: % is not a module of any plan', v_mod;
      end if;
    end loop;
    execute format('alter table public.%I enable row level security', r.tbl);
    execute format('drop policy if exists entitlement_module_gate on public.%I', r.tbl);
    execute format($p$create policy entitlement_module_gate on public.%I as restrictive for all to authenticated
                       using ((select public.module_data_readable(%L::text[])))
                       with check ((select public.module_in_use(%L::text[])))$p$, r.tbl, r.modules, r.modules);
    execute format('comment on policy entitlement_module_gate on public.%I is %L', r.tbl,
      'SEC6: only while the organisation may use one of ' || array_to_string(r.modules, ', ')
      || ' (switched on and in the plan): read while open or read_only (module_data_readable), written only while open (module_in_use).');
    if r.staff_write then
      execute format('drop policy if exists entitlement_staff_insert on public.%I', r.tbl);
      execute format('create policy entitlement_staff_insert on public.%I as restrictive for insert to authenticated with check ((select public.is_tenant_staff(auth.uid())))', r.tbl);
      execute format('drop policy if exists entitlement_staff_update on public.%I', r.tbl);
      execute format('create policy entitlement_staff_update on public.%I as restrictive for update to authenticated using ((select public.is_tenant_staff(auth.uid()))) with check ((select public.is_tenant_staff(auth.uid())))', r.tbl);
      execute format('drop policy if exists entitlement_staff_delete on public.%I', r.tbl);
      execute format('create policy entitlement_staff_delete on public.%I as restrictive for delete to authenticated using ((select public.is_tenant_staff(auth.uid())))', r.tbl);
    end if;
    -- Writes by a signed-in login on every path, definer functions included (policies do not reach those).
    -- agent_memory is also written when a manager rejects an AI-drafted care plan or price list, on any plan; agents
    -- is written by laya_update_settings, which checks the ai module itself and must still switch Laya off after a
    -- downgrade.
    execute format('drop trigger if exists trg_module_write_gate_ins on public.%I', r.tbl);
    execute format('drop trigger if exists trg_module_write_gate_upd on public.%I', r.tbl);
    if r.tbl not in ('agent_memory', 'agents') then
      v_args := (select string_agg(quote_literal(m), ', ') from unnest(r.modules) m);
      execute format('create trigger trg_module_write_gate_ins after insert on public.%I referencing new table as gate_new
                        for each statement execute function public.tg_module_write_gate(%s)', r.tbl, v_args);
      execute format('create trigger trg_module_write_gate_upd after update on public.%I referencing old table as gate_old new table as gate_new
                        for each statement execute function public.tg_module_write_gate(%s)', r.tbl, v_args);
    end if;
    v_n := v_n + 1;
  end loop;
  raise notice 'SEC6: module gate on % tables', v_n;
end $$;
drop table _sec6_gate;

-- ── 3. expiry: read-only for 30 days, then closed ─────────────────────────────────────────────────────────────────
-- A signed-in login of an organisation that is not open writes nothing, on any path: the policies below do not reach
-- definer functions. Checked once per transaction (the answer is kept in a transaction-local setting keyed by the
-- login and the transaction). Not held: callers with no signed-in login (service role, scheduled jobs, the worker
-- app's PIN sessions, anonymous forms) and writes made by other triggers or by foreign-key actions.
create or replace function public.tg_tenant_read_only_guard()
returns trigger
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid; v_key text; v_c text;
begin
  if pg_trigger_depth() > 1 then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  v_uid := auth.uid();
  if v_uid is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  v_key := v_uid::text || ':' || txid_current()::text;
  v_c := current_setting('app.sec6_write_open', true);
  if v_c is null or split_part(v_c, '=', 1) is distinct from v_key then
    v_c := v_key || '=' || case when public.caller_access_open() then 'open' else 'shut' end;
    perform set_config('app.sec6_write_open', v_c, true);
  end if;
  if split_part(v_c, '=', 2) = 'open' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'organisation_read_only: your organisation''s subscription has ended, so its records can be viewed and downloaded but not changed (renew in Settings > Subscription)'
    using errcode = '42501';
end $$;
revoke all on function public.tg_tenant_read_only_guard() from public, anon, authenticated;
comment on function public.tg_tenant_read_only_guard() is
  'SEC6: a signed-in login of an organisation whose subscription has ended (tenant_access_state read_only or closed) creates, changes and deletes nothing, on every path including definer functions.';

-- The expiry gate of one table: reads while open or read_only, writes while open, and the guard trigger. A table
-- created by a later migration calls this; module_entitlement_regression.sql (C3) fails until it does.
create or replace function public.apply_tenant_access_gate(_table regclass)
returns void
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if not (select c.relrowsecurity from pg_class c where c.oid = _table) then
    raise exception 'apply_tenant_access_gate: % has row level security off', _table;
  end if;
  execute format('drop policy if exists entitlement_access_open on %s', _table);
  execute format($p$create policy entitlement_access_open on %s as restrictive for all to authenticated
                     using ((select public.caller_read_open())) with check ((select public.caller_access_open()))$p$, _table);
  execute format('drop policy if exists entitlement_access_open_delete on %s', _table);
  execute format($p$create policy entitlement_access_open_delete on %s as restrictive for delete to authenticated
                     using ((select public.caller_access_open()))$p$, _table);
  execute format('drop trigger if exists trg_tenant_read_only_guard on %s', _table);
  execute format('create trigger trg_tenant_read_only_guard before insert or update or delete on %s
                    for each row execute function public.tg_tenant_read_only_guard()', _table);
end $$;
revoke all on function public.apply_tenant_access_gate(regclass) from public, anon, authenticated, service_role;
comment on function public.apply_tenant_access_gate(regclass) is
  'SEC6: puts the expiry gate on a tenant table (entitlement_access_open, entitlement_access_open_delete, trg_tenant_read_only_guard). For migrations.';

-- Every RLS table with a tenant_id column, except what an expired organisation's administrator needs to sign in, see
-- the subscription screen and pay (and the append-only logs the app writes on every page).
do $$
declare r record; v_n int := 0;
  v_exempt constant text[] := array[
    'profiles', 'subscriptions', 'tenant_modules', 'tenant_capabilities', 'tenant_settings', 'billing_grace_notices',
    'notifications', 'audit_logs', 'error_logs', 'security_logs', 'user_presence', 'user_role_history',
    'module_sessions', 'rate_limit_counters', 'help_conversations', 'help_guide_feedback', 'help_guide_misses',
    'tenant_lapse_windows', 'print_jobs'];
begin
  for r in
    select c.oid::regclass as tbl from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
       and not (c.relname = any (v_exempt))
     order by c.relname
  loop
    perform public.apply_tenant_access_gate(r.tbl);
    v_n := v_n + 1;
  end loop;
  if v_n < 300 then raise exception 'SEC6: expected at least 300 tenant tables, found %', v_n; end if;
  raise notice 'SEC6: expiry gate on % tables', v_n;
end $$;

-- Tables with no tenant_id of their own whose rows belong to an organisation's row (an invoice's lines, an order's
-- items, a thread's participants): their policies read the parent, which stays readable while read-only, so they get
-- the read-only guard as well. Children of the exempt tables only are left out.
do $$
declare r record; v_n int := 0;
  v_exempt constant text[] := array[
    'profiles', 'subscriptions', 'tenant_modules', 'tenant_capabilities', 'tenant_settings', 'billing_grace_notices',
    'notifications', 'audit_logs', 'error_logs', 'security_logs', 'user_presence', 'user_role_history',
    'module_sessions', 'rate_limit_counters', 'help_conversations', 'help_guide_feedback', 'help_guide_misses',
    'tenant_lapse_windows', 'print_jobs'];
begin
  for r in
    select c.oid::regclass as tbl from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
       and not exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
       and exists (select 1 from pg_constraint con join pg_class pc on pc.oid = con.confrelid
                    where con.conrelid = c.oid and con.contype = 'f' and con.confrelid <> c.oid
                      and pc.relnamespace = 'public'::regnamespace and not (pc.relname = any (v_exempt))
                      and exists (select 1 from pg_attribute a where a.attrelid = con.confrelid and a.attname = 'tenant_id' and not a.attisdropped))
     order by c.relname
  loop
    execute format('drop trigger if exists trg_tenant_read_only_guard on %s', r.tbl);
    execute format('create trigger trg_tenant_read_only_guard before insert or update or delete on %s
                      for each row execute function public.tg_tenant_read_only_guard()', r.tbl);
    v_n := v_n + 1;
  end loop;
  raise notice 'SEC6: read-only guard on % tables without tenant_id', v_n;
end $$;

-- Tables added by migrations merged shortly before this one (forms #153, check-in alerts and sick calls #154, claim
-- deadlines #152, among others) get the gate from the loop above. This stops the migration if one of these is missing
-- (apply the earlier migrations first) or was left without the gate. A table created by a later migration calls
-- public.apply_tenant_access_gate; module_entitlement_regression.sql (C3) fails until it does.
do $$
declare v_missing text;
begin
  select string_agg(t, ', ' order by t) into v_missing
    from unnest(array['form_responses', 'form_requests', 'missed_checkin_log', 'shift_sick_calls',
                      'ndis_claim_deadline_alerts']) t
   where to_regclass('public.' || t) is null
      or not exists (select 1 from pg_policy p
                      where p.polrelid = to_regclass('public.' || t) and p.polname = 'entitlement_access_open'
                        and not p.polpermissive)
      or not exists (select 1 from pg_trigger g
                      where g.tgrelid = to_regclass('public.' || t) and g.tgname = 'trg_tenant_read_only_guard');
  if v_missing is not null then
    raise exception 'SEC6: no entitlement_access_open policy on % (apply the earlier migrations first)', v_missing;
  end if;
end $$;

-- ── 4. logs, notifications, contracts and files ───────────────────────────────────────────────────────────────────
-- Logs and notifications: always written (the app writes them on every page, and every print is recorded in
-- print_jobs, so printing an invoice or a care plan keeps working in the read-only window); read while open or
-- read_only; changed or removed only while open, except that a login may still mark its notifications read in the
-- read-only window.
-- notifications' own update policy reads notifications in a subquery, so its gate calls the checks directly (a
-- subquery there would make Postgres refuse the policy as recursive); a login's own notifications are few rows.
do $$
declare v_t text; v_read text; v_write text;
begin
  foreach v_t in array array['audit_logs', 'notifications', 'user_role_history', 'print_jobs'] loop
    v_read := case when v_t = 'notifications' then 'public.caller_read_open()' else '(select public.caller_read_open())' end;
    v_write := case when v_t = 'notifications' then 'public.caller_access_open()' else '(select public.caller_access_open())' end;
    execute format('drop policy if exists entitlement_access_open_read on public.%I', v_t);
    execute format('create policy entitlement_access_open_read on public.%I as restrictive for select to authenticated using (%s)', v_t, v_read);
    execute format('drop policy if exists entitlement_access_open_update on public.%I', v_t);
    execute format('create policy entitlement_access_open_update on public.%I as restrictive for update to authenticated using (%s) with check (%s)',
                   v_t, case when v_t = 'notifications' then v_read else v_write end, case when v_t = 'notifications' then v_read else v_write end);
    execute format('drop policy if exists entitlement_access_open_delete on public.%I', v_t);
    execute format('create policy entitlement_access_open_delete on public.%I as restrictive for delete to authenticated using (%s)', v_t, v_write);
  end loop;
end $$;

-- The organisation's own customer contracts (subscriptions also holds the platform billing rows the administrator
-- needs to pay).
drop policy if exists entitlement_access_open_contracts on public.subscriptions;
create policy entitlement_access_open_contracts on public.subscriptions as restrictive for all to authenticated
  using (coalesce(is_platform_billing, false) or (select public.caller_read_open()))
  with check (coalesce(is_platform_billing, false) or (select public.caller_access_open()));
drop policy if exists entitlement_access_open_contracts_delete on public.subscriptions;
create policy entitlement_access_open_contracts_delete on public.subscriptions as restrictive for delete to authenticated
  using (coalesce(is_platform_billing, false) or (select public.caller_access_open()));

-- Stored files, every bucket: downloaded while open or read_only, uploaded, replaced or removed only while open.
-- Public buckets' public URLs do not go through these policies.
do $$
begin
  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists entitlement_access_open on storage.objects';
    execute $p$create policy entitlement_access_open on storage.objects as restrictive for all to authenticated
                 using ((select public.caller_read_open())) with check ((select public.caller_access_open()))$p$;
    execute 'drop policy if exists entitlement_access_open_delete on storage.objects';
    execute $p$create policy entitlement_access_open_delete on storage.objects as restrictive for delete to authenticated
                 using ((select public.caller_access_open()))$p$;
  end if;
end $$;

-- ── 5. definer functions of paid modules ──────────────────────────────────────────────────────────────────────────
-- Every email campaign function (list, report, audience, save, schedule, send, test, delete) starts with this check.
create or replace function public._email_campaign_caller_tenant()
returns uuid
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if auth.uid() is null or v_tenant is null or not public._email_campaign_can_manage(auth.uid(), v_tenant) then
    raise exception 'not_authorised: only your organisation''s admins and managers can run email campaigns'
      using errcode = '42501';
  end if;
  if not public.module_in_use(array['marketing-automation', 'sms-marketing', 'email-marketing']) then
    raise exception 'module_not_enabled: email campaigns need a marketing module switched on, in the plan and paid up'
      using errcode = '42501';
  end if;
  return v_tenant;
end $function$;

-- The scheduled sender: a campaign scheduled before its organisation lost marketing (switched off, a downgrade, or a
-- lapsed subscription) is not sent; it is marked failed with the reason, like any other failed send.
create or replace function public.dispatch_due_email_campaigns(p_limit integer default 20)
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare r record; v_sent int := 0; v_failed int := 0; v_msg text;
begin
  for r in select id, tenant_id, scheduled_by from public.email_campaigns
            where status = 'scheduled' and deleted_at is null and scheduled_at <= now()
            order by scheduled_at limit greatest(1, coalesce(p_limit, 20))
            for update skip locked loop
    begin
      if not exists (select 1 from unnest(array['marketing-automation', 'sms-marketing', 'email-marketing']) m
                      where public.module_active_for_tenant(r.tenant_id, m)) then
        raise exception 'module_not_enabled: the organisation may not send email campaigns now (marketing switched off, not in its plan, or not paid up)';
      end if;
      perform public._email_campaign_dispatch(r.id, r.scheduled_by);
      v_sent := v_sent + 1;
    exception when others then
      v_msg := sqlerrm;
      perform set_config('app.email_campaign_rpc', 'on', true);
      update public.email_campaigns set status = 'failed', last_error = left(v_msg, 500), updated_at = now() where id = r.id;
      perform set_config('app.email_campaign_rpc', '', true);
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (r.tenant_id, r.scheduled_by, 'email_campaign_failed', 'email_campaign', r.id, jsonb_build_object('error', left(v_msg, 500)));
      v_failed := v_failed + 1;
    end;
  end loop;
  return jsonb_build_object('sent', v_sent, 'failed', v_failed);
end $function$;

-- A worker's payslips list: nothing unless the organisation's payroll records are readable (also in the read-only
-- window, so a worker can still see and download their payslips then).
create or replace function public.get_my_payslips()
returns table(id uuid, period_start date, period_end date, gross_pay numeric, tax_amount numeric, super_amount numeric, net_pay numeric, total_hours numeric, run_status text, approved_at timestamp with time zone)
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE v_emp uuid := public.my_employee_id();
BEGIN
  IF v_emp IS NULL OR NOT public.module_data_readable(array['payroll']) THEN RETURN; END IF;
  RETURN QUERY
  SELECT pe.id, pr.period_start, pr.period_end, pe.gross_pay, pe.tax_amount, pe.super_amount,
         pe.net_pay, pe.total_hours, pr.status, pr.approved_at
  FROM public.payroll_entries pe JOIN public.payroll_runs pr ON pr.id = pe.payroll_run_id
  WHERE pe.employee_id = v_emp AND pr.approved_at IS NOT NULL
  ORDER BY pr.period_end DESC;
END; $function$;

-- Decrypting a client's NDIS and aged care numbers: not once the organisation is closed. Same definition as before
-- (latest before this: migration 20261028150000), plus the access check.
create or replace function public.decrypt_client_pii(_client_id uuid)
returns table(ndis_number text, aged_care_number text)
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  k text;
  r record;
  _uid uuid := auth.uid();
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
BEGIN
  -- Role gate: PII decryption is a privileged action, not a default for every
  -- authenticated tenant member.
  IF NOT (
        public.has_role(_uid, 'company_admin'::app_role)
     OR public.has_role(_uid, 'platform_admin'::app_role)
     OR public.has_role(_uid, 'manager'::app_role)
  ) THEN
    RETURN;
  END IF;

  -- SEC6: nothing once the organisation's read-only window has ended
  IF NOT public.caller_read_open() THEN
    RETURN;
  END IF;

  SELECT c.tenant_id, c.ndis_number_enc, c.aged_care_number_enc
  INTO r
  FROM public.clients c
  WHERE c.id = _client_id;

  IF NOT FOUND THEN RETURN; END IF;

  -- Fail closed on tenant.
  IF _caller_tenant IS NULL OR r.tenant_id IS DISTINCT FROM _caller_tenant THEN
    RETURN;
  END IF;

  -- Log the PII access before returning plaintext.
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (_caller_tenant, _uid, 'client_pii_decrypt', 'clients',
          jsonb_build_object('client_id', _client_id));

  k := public._pii_key();

  RETURN QUERY SELECT
    CASE WHEN r.ndis_number_enc      IS NOT NULL THEN pgp_sym_decrypt(r.ndis_number_enc,      k) END,
    CASE WHEN r.aged_care_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.aged_care_number_enc, k) END;
END;
$function$;

-- ── 6. the platform flag ──────────────────────────────────────────────────────────────────────────────────────────
-- is_platform exempts an organisation from plans and expiry. An organisation's administrator may edit its tenants
-- row (name, branding) but not this flag; the same callers as tg_tenants_guard_billing_columns may.
create or replace function public.tg_tenants_guard_platform_flag()
returns trigger
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_role text := current_setting('role', true);
begin
  if new.is_platform is not distinct from old.is_platform then return new; end if;
  if v_role is null or v_role in ('none', 'postgres', 'supabase_admin', 'service_role') then return new; end if;
  if public.has_role(auth.uid(), 'platform_admin') then return new; end if;
  raise exception 'platform_flag_forbidden: only the platform sets is_platform' using errcode = '42501';
end $$;
revoke all on function public.tg_tenants_guard_platform_flag() from public, anon, authenticated;
drop trigger if exists trg_tenants_guard_platform_flag on public.tenants;
create trigger trg_tenants_guard_platform_flag before update of is_platform on public.tenants
  for each row execute function public.tg_tenants_guard_platform_flag();

-- The worker app (PIN sessions, definer RPCs) records work, so it stops once the organisation is no longer open (read
-- only or closed). Same definition as before, plus the access check.
create or replace function public.worker_mobile_validate_session(_session_token text)
returns table(session_id uuid, tenant_id uuid, employee_id uuid)
language plpgsql security definer
set search_path to 'public'
as $function$
declare _hash text;
begin
  _hash := encode(digest(_session_token, 'sha256'), 'hex');
  update public.worker_mobile_sessions wms
     set last_seen_at = now()
   where wms.session_token_hash = _hash and wms.revoked_at is null
     and (wms.last_seen_at is null or wms.last_seen_at < now() - interval '1 minute');
  return query
  select wms.id, wms.tenant_id, wms.employee_id
    from public.worker_mobile_sessions wms
    join public.employees e on e.id = wms.employee_id and e.is_active and e.deleted_at is null
   where wms.session_token_hash = _hash and wms.revoked_at is null and wms.expires_at > now()
     and not public._worker_app_suspended(wms.employee_id)
     -- SEC6: not while the organisation's subscription has ended (read-only window or closed)
     and public.tenant_access_open(wms.tenant_id)
   limit 1;
end; $function$;

-- tenant_lapse_windows gets the auditor write block, as every table does.
select public._attach_auditor_write_block();

-- ── 8. subcontractor workspaces keep their plan ──────────────────────────────────────────────────────────────────
-- A workspace is exempt from the lapse (owner decision, 26 Dec 2026), so the hourly expire_trials no longer moves it to
-- the free plan when its trial clock runs out (the plan sync would switch off its modules, payroll included). Same
-- definition as before (latest: 20260925160000), plus the workspace clause.
create or replace function public.expire_trials()
returns integer language plpgsql set search_path = public as $$
declare n integer := 0;
begin
  with lapsed as (
    update public.tenants t
       set plan = 'free', trial_expired_at = now(), updated_at = now()
     where t.trial_ends_at is not null
       and t.trial_ends_at < now()
       and t.trial_expired_at is null
       and coalesce(t.is_platform, false) = false
       and t.plan <> 'enterprise'
       and not exists (select 1 from public.subscriptions s where s.tenant_id = t.id and public.billing_row_is_paid(s))
       -- SEC6: a subcontractor workspace keeps its plan and modules whatever its billing state
       and not public.tenant_is_subcontractor_workspace(t.id)
     returning t.id)
  select count(*) into n from lapsed;

  update public.subscriptions s
     set status = 'trial_expired', updated_at = now()
   where s.is_platform_billing
     and s.stripe_subscription_id is null
     and coalesce(s.status, '') <> 'trial_expired'
     and exists (select 1 from public.tenants t where t.id = s.tenant_id and t.trial_expired_at is not null);
  return n;
end; $$;
revoke all on function public.expire_trials() from public, anon, authenticated;
grant execute on function public.expire_trials() to service_role;

-- Workspaces expire_trials already moved to free go back to professional, where provision_subcontractor_workspace put
-- them (the plan sync switches professional's modules back on), with payroll switched on again as their add-on.
do $$
declare v_n int;
begin
  with back as (
    update public.tenants t set plan = 'professional', updated_at = now()
     where t.plan = 'free' and t.trial_expired_at is not null and public.tenant_is_subcontractor_workspace(t.id)
    returning t.id)
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select b.id, 'payroll', true from back b
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  get diagnostics v_n = row_count;
  raise notice 'SEC6: % subcontractor workspaces moved back from free to professional, payroll on', v_n;
end $$;
