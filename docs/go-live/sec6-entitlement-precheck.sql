-- Run before migrations 20261226060300_module_entitlement_on_data and 20261226060400_tenant_lapse_window_purge (SEC6)
-- are applied to production (board tasks SEC6, SEC6B). Read-only: everything runs in a read-only transaction that is
-- rolled back. Uses only functions that exist before SEC6 (tenant_trial_status, module_entitled_for_tenant).
-- After they are applied, docs/go-live/sec6-lapse-status.sql shows the windows and the purge's dry runs.
--
-- What SEC6 does to an expired organisation (owner decision 25 Dec 2026): read-only access and export for 30 days
-- from the first hourly run of the lapse job after the migration (its company admins are told then, 7 days and 1 day
-- before the end); after that, no access, and the daily purge deletes its data and files unless it renews. The purge
-- ships as dry runs only (tenant_purge_setting.live = false): the first counts go to the owner before anything is
-- deleted.
--
--   0. Organisations by what happens to them when SEC6 is applied: open (subcontractor workspaces are exempt from the
--      lapse, owner decision 26 Dec 2026), or read-only (in the window). None is past
--      the window at apply time, by design: every organisation that is already expired gets the full 30 days from the
--      first run, so this query does not measure it (sec6-lapse-status.sql does, after the migrations).
--   1. The expired organisations, with when their lapse began (trial end, or the end of the failed payment's grace)
--      and how many company admins (with an email address) will be told. One with no company admin, or none with an
--      email address, is never purged automatically (no_administrator_told, no_administrator_emailed); one whose
--      Stripe subscription has not ended is not purged until it has (stripe_subscription_open).
--   2. Organisations holding rows in a module-gated table that the gate would hide, with the reason. Expected and
--      intended: the Laya agents row (agents) and its memory (agent_memory) of an organisation whose plan has no AI.
--      An expired organisation's module data stays readable in its window, whatever its plan; it is hidden once the
--      window has closed.
--   3. Modules switched on that the organisation's plan does not include. Their gated tables stop working when SEC6 is
--      applied, even where no rows exist yet. A subcontractor workspace's payroll is an add-on and is not listed.
begin transaction read only;

-- 0. what happens to each organisation when SEC6 is applied
select case
         when coalesce(t.is_platform, false) then 'platform: never expires'
         when exists (select 1 from public.business_entities be where be.own_tenant_id = t.id and be.exited_at is null
                        and be.status is distinct from 'exited') then 'open: subcontractor workspace (exempt from the lapse)'
         when s ->> 'state' = 'expired' then 'read-only: in the window (30 days from the first run), then closed and purged unless it renews'
         else 'open: ' || coalesce(s ->> 'state', 'exempt')
       end as when_applied,
       count(*) as organisations
  from public.tenants t, lateral (select public.tenant_trial_status(t.id) as s) x
 group by 1
 order by 1;

-- 1. expired organisations
select t.id, t.name, t.plan::text as plan, s ->> 'lock_reason' as lock_reason,
       case when s ->> 'lock_reason' = 'payment_failed'
            then coalesce(s ->> 'grace_ends_at', (select max(sb.last_payment_failed_at)::text from public.subscriptions sb
                                                   where sb.tenant_id = t.id and sb.is_platform_billing and sb.stripe_subscription_id is not null))
            else s ->> 'trial_ends_at' end as lapse_began,
       s ->> 'stripe_status' as stripe_status,
       (select count(distinct ur.user_id) from public.user_roles ur join public.profiles p on p.id = ur.user_id
         where p.tenant_id = t.id and ur.role = 'company_admin') as company_admins,
       (select count(distinct ur.user_id) from public.user_roles ur join public.profiles p on p.id = ur.user_id
          join auth.users u on u.id = ur.user_id
         where p.tenant_id = t.id and ur.role = 'company_admin' and nullif(btrim(u.email), '') is not null) as admins_with_email
  from public.tenants t, lateral (select public.tenant_trial_status(t.id) as s) x
 where not coalesce(t.is_platform, false) and s ->> 'state' = 'expired'
   and not exists (select 1 from public.business_entities be where be.own_tenant_id = t.id and be.exited_at is null
                    and be.status is distinct from 'exited')
 order by t.name;

-- 2. module data the gate would hide
-- SEC6 pre-check (read-only). Organisations that hold rows in a SEC6-gated table but would not pass the gate
-- (module_active_for_tenant) once SEC6 is applied. Runs before SEC6 (uses only pre-SEC6 functions).
-- Tables without tenant_id (sales_order_items, purchase_order_items, workflow_actions, campaign_contacts, lessons)
-- follow their parents and are left out.
with gate(tbl, modules) as (values
  ('crm_deals','{crm}'::text[]), ('crm_contacts','{crm,contacts,sales-agent}'), ('crm_activities','{crm}'),
  ('leads','{crm,sales-agent}'), ('sales_orders','{sales}'), ('purchase_orders','{purchase}'),
  ('supplier_invoices','{purchase}'), ('reorder_rules','{purchase,inventory}'), ('products','{inventory,sales,purchase}'),
  ('stock_movements','{inventory,sales,purchase}'), ('warehouses','{inventory}'), ('projects','{projects}'),
  ('workflows','{workflows}'), ('workflow_logs','{workflows}'), ('vehicles','{fleet}'), ('vehicle_costs','{fleet}'),
  ('automation_rules','{marketing-automation}'),
  ('email_campaigns','{marketing-automation,sms-marketing,email-marketing}'),
  ('email_campaign_recipients','{marketing-automation,sms-marketing,email-marketing}'),
  ('social_posts','{social-marketing}'), ('courses','{elearning}'), ('enrollments','{elearning}'),
  ('appraisals','{appraisals}'), ('field_tasks','{field-service}'), ('referrals','{referrals}'),
  ('bookings','{appointments}'), ('appointment_types','{appointments}'), ('locations','{locations}'),
  ('applicants','{recruitment}'), ('job_positions','{recruitment,referrals}'),
  ('payroll_runs','{payroll}'), ('payroll_entries','{payroll}'), ('payslips','{payroll}'), ('super_batches','{payroll}'),
  ('super_records','{payroll}'), ('payroll_entry_corrections','{payroll}'), ('payroll_entry_flags','{payroll}'),
  ('payroll_payment_batches','{payroll}'), ('payroll_bank_sessions','{payroll}'),
  ('usign_envelopes','{usign}'), ('usign_recipients','{usign}'), ('usign_fields','{usign}'), ('usign_audit_events','{usign}'),
  ('agents','{agents,ai}'), ('agent_actions','{agents,ai}'), ('agent_approvals','{agents,ai}'), ('agent_memory','{agents,ai}'),
  ('agent_messages','{agents,ai}'), ('agent_plans','{agents,ai}'), ('agent_scores','{agents,ai}'),
  ('agent_sessions','{agents,ai}'), ('agent_usage_logs','{agents,ai}'), ('manufacturing_orders','{inventory}')
), present as (
  select g.* from gate g
   where to_regclass('public.' || g.tbl) is not null
     and exists (select 1 from information_schema.columns c
                  where c.table_schema = 'public' and c.table_name = g.tbl and c.column_name = 'tenant_id')
), counts as (
  select p.tbl, p.modules,
         ((xpath('/row/tenant_id/text()', r))[1])::text::uuid as tenant_id,
         ((xpath('/row/n/text()', r))[1])::text::bigint as n
    from present p
    cross join lateral unnest(xpath('/table/row', query_to_xml(
      format('select tenant_id, count(*) as n from public.%I where tenant_id is not null group by tenant_id', p.tbl),
      true, false, ''))) r
), judged as (
  select c.*, t.name, t.plan::text as plan, coalesce(t.is_platform, false) as is_platform,
         coalesce(public.tenant_trial_status(t.id) ->> 'state', 'exempt') as access_state,
         array(select m from unnest(c.modules) m
                where exists (select 1 from public.tenant_modules tm
                               where tm.tenant_id = t.id and tm.module_id = m and tm.is_enabled)) as switched_on,
         array(select m from unnest(c.modules) m
                where coalesce(t.is_platform, false) or public.module_entitled_for_tenant(t.id, m)
                   or (m = 'payroll' and exists (select 1 from public.business_entities be
                                                  where be.own_tenant_id = t.id and be.exited_at is null
                                                    and be.status is distinct from 'exited'))) as in_plan,
         array(select m from unnest(c.modules) m
                where exists (select 1 from public.tenant_modules tm
                               where tm.tenant_id = t.id and tm.module_id = m and not tm.is_enabled)) as switched_off_rows
    from counts c join public.tenants t on t.id = c.tenant_id
)
select tenant_id, name, plan, is_platform, access_state, tbl, n as rows_hidden, modules,
       switched_on, in_plan, switched_off_rows,
       case
         when access_state = 'expired' then 'expired: readable in the 30-day window, then hidden'
         when exists (select 1 from unnest(switched_on) m where m = any(in_plan)) then 'ok'
         when cardinality(in_plan) = 0 then 'not in plan ' || plan
         when cardinality(switched_off_rows) > 0 then 'in plan but switched off'
         else 'in plan but no tenant_modules row'
       end as why
  from judged
 where not (access_state <> 'expired' and exists (select 1 from unnest(switched_on) m where m = any(in_plan)))
 order by why, name, tbl;

-- 3. modules switched on outside the plan (a subcontractor workspace's payroll add-on excepted)
select t.id, t.name, t.plan::text as plan, array_agg(tm.module_id order by tm.module_id) as modules_outside_plan
  from public.tenant_modules tm join public.tenants t on t.id = tm.tenant_id
 where tm.is_enabled and not coalesce(t.is_platform, false) and not public.module_entitled_for_tenant(t.id, tm.module_id)
   and not (tm.module_id = 'payroll' and exists (select 1 from public.business_entities be
                                                   where be.own_tenant_id = t.id and be.exited_at is null
                                                     and be.status is distinct from 'exited'))
 group by t.id, t.name, t.plan
 order by t.name;

rollback;
