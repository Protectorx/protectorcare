-- PRTCAS platform operations: Monitoring, integration status upkeep, and tenant billing lifecycle.
--
-- 1. Monitoring (PRTCAS-only in the design: "System health, agent metrics, event bus status, and
--    performance monitoring"). The page showed a hard-coded "All Systems Operational" badge and
--    counted rows of the operator's OWN tenant through RLS; its health card read v_system_health,
--    which authenticated users cannot evaluate (it reads cron.job), so a failure rendered as zeros.
--    prtcas_platform_monitoring() reports the real platform: every scheduled job's last run and
--    failures, the email/webhook/workflow/Stripe queues, the dead-letter queue, client error
--    reports, failed PRODA submissions and tenants whose audit chain failed verification.
-- 2. Integrations status is hand-maintained text; only SQL could change it. PRTCAS can now edit a
--    row (state, message, what the user should do) from the page; every change is audit-logged.
-- 3. Tenant billing lifecycle: PRTCAS had no view of which tenants are in trial, in the 10-day
--    payment grace, locked, or scheduled to change plan. prtcas_tenant_billing() lists every tenant
--    with tenant_trial_status() — the same function that drives each tenant's own banners.
--
-- No new tables. Read functions are STABLE; writing functions VOLATILE; SECURITY DEFINER pins
-- search_path.

create or replace function public.prtcas_platform_monitoring()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
declare v_jobs jsonb; v_queues jsonb; v_chain jsonb; v_email_q bigint; v_email_dlq bigint;
begin
  perform public._require_prtcas();

  select coalesce(jsonb_agg(j order by (j->>'failures_24h')::int desc, j->>'name'), '[]'::jsonb) into v_jobs
  from (
    select jsonb_build_object(
      'name', jb.jobname, 'schedule', jb.schedule, 'active', jb.active,
      'last_run_at', lr.start_time, 'last_status', lr.status, 'last_message', left(lr.return_message, 300),
      'runs_24h', coalesce(st.runs, 0), 'failures_24h', coalesce(st.failures, 0)) as j
      from cron.job jb
      left join lateral (select d.start_time, d.status, d.return_message from cron.job_run_details d
                          where d.jobid = jb.jobid order by d.start_time desc nulls last limit 1) lr on true
      left join lateral (select count(*) as runs, count(*) filter (where d.status = 'failed') as failures
                           from cron.job_run_details d
                          where d.jobid = jb.jobid and d.start_time > now() - interval '24 hours') st on true
  ) q;

  begin
    select coalesce(sum(m.queue_length) filter (where m.queue_name in ('transactional_emails', 'auth_emails')), 0),
           coalesce(sum(m.queue_length) filter (where m.queue_name like '%\_dlq'), 0)
      into v_email_q, v_email_dlq
      from pgmq.metrics_all() m;
  exception when others then
    v_email_q := null; v_email_dlq := null;       -- reported as "not measurable", never as 0
  end;

  v_queues := jsonb_build_object(
    'email_queued', v_email_q,
    'email_dlq', v_email_dlq,
    'email_failed_24h', (select count(*) from public.email_send_log e where e.created_at > now() - interval '24 hours' and e.status in ('failed', 'dlq', 'bounced')),
    'email_sent_24h', (select count(*) from public.email_send_log e where e.created_at > now() - interval '24 hours' and e.status = 'sent'),
    'webhooks_pending', (select count(*) from public.webhook_deliveries w where w.status = 'pending'),
    'webhooks_dead_24h', (select count(*) from public.webhook_deliveries w where w.status = 'dead' and w.created_at > now() - interval '24 hours'),
    'webhooks_delivered_24h', (select count(*) from public.webhook_deliveries w where w.status = 'delivered' and w.delivered_at > now() - interval '24 hours'),
    'workflow_pending_stale', (select count(*) from public.workflow_event_outbox o where o.status = 'pending' and o.created_at < now() - interval '10 minutes'),
    'workflow_failed_24h', (select count(*) from public.workflow_event_outbox o where o.status = 'failed' and o.created_at > now() - interval '24 hours'),
    'workflow_done_24h', (select count(*) from public.workflow_event_outbox o where o.status = 'done' and o.created_at > now() - interval '24 hours'),
    'stripe_events_failed_7d', (select count(*) from public.stripe_webhook_events s where s.status = 'failed' and s.received_at > now() - interval '7 days'),
    'stripe_events_stuck', (select count(*) from public.stripe_webhook_events s where s.status = 'processing' and s.started_at < now() - interval '15 minutes'),
    'dead_letters_unresolved', (select count(*) from public.dead_letter_events d where d.status in ('pending', 'retrying')),
    'system_events_failed_24h', (select count(*) from public.system_events e where e.status = 'failed' and e.created_at > now() - interval '24 hours'),
    'client_errors_24h', (select count(*) from public.error_logs e where e.occurred_at > now() - interval '24 hours'),
    'proda_failed', (select count(*) from public.proda_claim_queue p where p.status in ('failed', 'error', 'rejected')));

  select jsonb_build_object(
    'tenants_checked', count(*),
    'broken', count(*) filter (where a.verified_ok is false),
    'broken_tenants', coalesce(jsonb_agg(jsonb_build_object('tenant', t.name, 'first_break_seq', a.first_break_seq, 'anchored_at', a.anchored_at))
                                 filter (where a.verified_ok is false), '[]'::jsonb),
    'last_anchor_at', max(a.anchored_at))
    into v_chain
    from (select distinct on (x.tenant_id) x.* from public.audit_chain_anchors x order by x.tenant_id, x.anchored_at desc) a
    join public.tenants t on t.id = a.tenant_id;

  return jsonb_build_object('jobs', v_jobs, 'queues', v_queues, 'audit_chain', v_chain, 'checked_at', now());
end $$;
revoke all on function public.prtcas_platform_monitoring() from public, anon;
grant execute on function public.prtcas_platform_monitoring() to authenticated;

-- Recent client error reports, newest first (Monitoring drill-down).
create or replace function public.prtcas_recent_errors(_limit integer default 50)
returns table(occurred_at timestamptz, tenant_name text, component text, action text, error_msg text, url text)
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
begin
  perform public._require_prtcas();
  return query
  select e.occurred_at, t.name::text, e.component, e.action, left(e.error_msg, 400), left(e.url, 300)
    from public.error_logs e left join public.tenants t on t.id = e.tenant_id
   order by e.occurred_at desc
   limit greatest(1, least(coalesce(_limit, 50), 200));
end $$;
revoke all on function public.prtcas_recent_errors(integer) from public, anon;
grant execute on function public.prtcas_recent_errors(integer) to authenticated;

create or replace function public.prtcas_set_integration_status(_key text, _state text, _message text, _user_action text)
returns void
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_uid uuid := public._require_prtcas(); v_old public.integration_status;
begin
  select * into v_old from public.integration_status where integration_key = _key for update;
  if v_old.id is null then raise exception 'not_found'; end if;
  if _state is null or _state not in ('live', 'beta', 'manual', 'planned', 'disabled') then raise exception 'invalid_state'; end if;
  if coalesce(length(btrim(_message)), 0) < 10 then raise exception 'message_required'; end if;
  update public.integration_status
     set state = _state, status_message = btrim(_message), user_action = nullif(btrim(coalesce(_user_action, '')), ''),
         updated_by = v_uid, updated_at = now()
   where integration_key = _key;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (public.get_user_tenant_id(v_uid), v_uid, 'integration_status_updated', 'integration_status', v_old.id,
          jsonb_build_object('state', v_old.state, 'status_message', v_old.status_message, 'user_action', v_old.user_action),
          jsonb_build_object('state', _state, 'status_message', btrim(_message), 'user_action', nullif(btrim(coalesce(_user_action, '')), '')));
end $$;
revoke all on function public.prtcas_set_integration_status(text, text, text, text) from public, anon;
grant execute on function public.prtcas_set_integration_status(text, text, text, text) to authenticated;

create or replace function public.prtcas_tenant_billing()
returns table(tenant_id uuid, tenant_name text, plan text, is_platform boolean, created_at timestamptz,
              billing jsonb, subscription_status text, billing_cycle text, stripe_linked boolean,
              pending_plan_code text, pending_plan_effective_at timestamptz, current_period_end timestamptz,
              billable_workers integer, seats_synced_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
begin
  perform public._require_prtcas();
  return query
  select t.id, t.name::text, t.plan::text, coalesce(t.is_platform, false), t.created_at,
         public.tenant_trial_status(t.id),
         s.status::text, s.billing_cycle::text, s.stripe_subscription_id is not null,
         s.pending_plan_code::text, s.pending_plan_effective_at, s.current_period_end,
         coalesce(public.tenant_billable_seats(t.id), 0)::int, s.seats_synced_at
    from public.tenants t
    left join lateral (select x.* from public.subscriptions x
                        where x.tenant_id = t.id and x.is_platform_billing
                        order by (x.stripe_subscription_id is not null) desc, x.updated_at desc nulls last, x.created_at desc
                        limit 1) s on true
   where coalesce(t.org_status, 'active') <> 'pending_deletion'
   order by t.is_platform desc nulls last, t.name;
end $$;
revoke all on function public.prtcas_tenant_billing() from public, anon;
grant execute on function public.prtcas_tenant_billing() to authenticated;

-- 4. Enterprise → "Tenant Compliance Report" was a hard-coded list (it even said "MFA Enforcement:
--    not enforced" while admin MFA has been enforced since July). tenant_security_posture() reports
--    the caller's own tenant from real state: RLS coverage, admin/manager MFA enrolment, audit-chain
--    verification, webhook signing and SSO. Tenant admins only; own tenant only.
create or replace function public.tenant_security_posture()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog, auth
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v jsonb;
begin
  if v_uid is null or not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  with staff as (
    select p.id, bool_or(ur.role = 'company_admin'::app_role) as is_admin, bool_or(ur.role = 'manager'::app_role) as is_manager
      from public.profiles p join public.user_roles ur on ur.user_id = p.id
     where p.tenant_id = v_tenant and ur.role in ('company_admin'::app_role, 'manager'::app_role)
     group by p.id
  ), mfa as (
    select s.*, exists (select 1 from auth.mfa_factors f where f.user_id = s.id and f.status = 'verified') as has_mfa from staff s
  )
  select jsonb_build_object(
    'rls_tables', (select count(*) filter (where c.relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'),
    'total_tables', (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'),
    'admins', (select count(*) from mfa where is_admin),
    'admins_with_mfa', (select count(*) from mfa where is_admin and has_mfa),
    'managers', (select count(*) from mfa where is_manager and not is_admin),
    'managers_with_mfa', (select count(*) from mfa where is_manager and not is_admin and has_mfa),
    'audit_chain', (select jsonb_build_object('verified_ok', a.verified_ok, 'anchored_at', a.anchored_at, 'hashed_entries', a.hashed_entries)
                      from public.audit_chain_anchors a where a.tenant_id = v_tenant order by a.anchored_at desc limit 1),
    'audit_entries_30d', (select count(*) from public.audit_logs l where l.tenant_id = v_tenant and l.created_at > now() - interval '30 days'),
    'webhooks_active', (select count(*) from public.webhook_endpoints w where w.tenant_id = v_tenant and w.is_active),
    'webhooks_unsigned', (select count(*) from public.webhook_endpoints w where w.tenant_id = v_tenant and w.is_active and coalesce(w.secret, '') = ''),
    'sso_enabled', exists (select 1 from public.sso_configs s where s.tenant_id = v_tenant and s.enabled),
    'sso_enforced', exists (select 1 from public.sso_configs s where s.tenant_id = v_tenant and s.enabled and s.enforce_sso),
    'checked_at', now())
  into v;
  return v;
end $$;
revoke all on function public.tenant_security_posture() from public, anon;
grant execute on function public.tenant_security_posture() to authenticated;
