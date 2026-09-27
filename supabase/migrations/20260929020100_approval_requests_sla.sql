-- Approval SLA escalation covers the approval system that actually holds requests (audit
-- automations-10).
--
-- Two approval stores exist: approval_instances (the step engine, fed by start_approval_workflow)
-- and approval_requests (the Approvals page "New Request", and the worker portal's "Request
-- Access", actioned from /requests). The 6-hourly escalate-overdue-approvals job only read
-- approval_instances — which is empty in production — while every real pending request sat in
-- approval_requests with no due date, no reminder and no escalation.
--
-- This gives approval_requests an SLA (due_at, default 48h, tenant-overridable through
-- tenant_settings.settings->>'approval_sla_hours') and extends escalate_overdue_approvals() to
-- remind the people who can actually act on each request:
--   * worker_access  → company_admin (granting the employee role is company_admin-only under RLS);
--                      managers only when the tenant has no company_admin;
--   * everything else → managers and company_admins.
-- The requester is never asked to approve their own request. When a tenant has nobody who can
-- approve, platform admins are told once per request (it cannot be actioned inside the tenant).
-- approval_instances keep their step-role reminders; an instance whose step role has no holder
-- in the tenant now falls back to managers + company_admins instead of notifying nobody, and an
-- instance started with no SLA gets the same 48h default rather than never escalating.

alter table public.approval_requests add column if not exists due_at timestamptz;
alter table public.approval_requests add column if not exists last_reminder_at timestamptz;
alter table public.approval_requests add column if not exists reminder_count int not null default 0;
alter table public.approval_requests add column if not exists unroutable_notified_at timestamptz;

create or replace function public._approval_sla_hours(_tenant uuid)
returns int language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(
    (select case when (ts.settings->>'approval_sla_hours') ~ '^\d{1,4}$'
                 then greatest(1, (ts.settings->>'approval_sla_hours')::int) end
       from public.tenant_settings ts where ts.tenant_id = _tenant),
    48);
$$;
revoke all on function public._approval_sla_hours(uuid) from public, anon, authenticated;

create or replace function public.tg_approval_request_due()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.due_at is null then
    new.due_at := coalesce(new.created_at, now()) + make_interval(hours => public._approval_sla_hours(new.tenant_id));
  end if;
  return new;
end $$;
revoke all on function public.tg_approval_request_due() from public, anon, authenticated;
drop trigger if exists trg_approval_request_due on public.approval_requests;
create trigger trg_approval_request_due before insert on public.approval_requests
  for each row execute function public.tg_approval_request_due();

-- Backfill: every existing request gets its SLA from when it was raised.
update public.approval_requests ar
   set due_at = ar.created_at + make_interval(hours => public._approval_sla_hours(ar.tenant_id))
 where ar.due_at is null;

create index if not exists approval_requests_pending_due_idx
  on public.approval_requests (due_at) where status = 'pending';

-- Users of _tenant holding any of _roles (excluding _exclude).
create or replace function public._tenant_users_with_roles(_tenant uuid, _roles text[], _exclude uuid default null)
returns table (user_id uuid) language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select distinct p.id
    from public.profiles p join public.user_roles ur on ur.user_id = p.id
   where p.tenant_id = _tenant and ur.role::text = any(_roles)
     and (_exclude is null or p.id <> _exclude);
$$;
revoke all on function public._tenant_users_with_roles(uuid, text[], uuid) from public, anon, authenticated;

create or replace function public.escalate_overdue_approvals()
returns integer
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_count int := 0; r record; v_role text; v_hours numeric; v_escalate boolean;
  v_recipients uuid[]; v_link text; v_label text;
begin
  -- (a) Step-engine instances.
  for r in
    select i.id, i.tenant_id, i.subject, i.entity_type, i.current_step, i.created_by,
           coalesce(i.sla_deadline, i.created_at + make_interval(hours => public._approval_sla_hours(i.tenant_id))) as deadline,
           (coalesce(i.steps, w.steps)->i.current_step->>'approver_role') as role
      from public.approval_instances i join public.approval_workflows w on w.id = i.workflow_id
     where i.status = 'pending'
       and coalesce(i.sla_deadline, i.created_at + make_interval(hours => public._approval_sla_hours(i.tenant_id))) < now()
       and (i.last_reminder_at is null or i.last_reminder_at < now() - interval '24 hours')
  loop
    v_role := r.role;
    v_hours := round(extract(epoch from (now() - r.deadline)) / 3600);
    v_escalate := v_hours > 48;
    select array_agg(user_id) into v_recipients
      from public._tenant_users_with_roles(r.tenant_id, array[coalesce(v_role, '')], null);
    if v_recipients is null then
      select array_agg(user_id) into v_recipients
        from public._tenant_users_with_roles(r.tenant_id, array['manager','company_admin'], null);
    end if;

    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    select r.tenant_id, u, 'Approval overdue',
           coalesce(r.subject, r.entity_type) || ' is awaiting your approval (' || v_hours || 'h overdue).',
           'warning', '/approvals'
      from unnest(coalesce(v_recipients, '{}'::uuid[])) as u;

    if v_escalate and coalesce(v_role, '') <> 'company_admin' then
      insert into public.notifications (tenant_id, user_id, title, message, type, link)
      select r.tenant_id, u.user_id, 'Approval escalation',
             coalesce(r.subject, r.entity_type) || ' has been overdue ' || v_hours || 'h and needs attention.',
             'warning', '/approvals'
        from public._tenant_users_with_roles(r.tenant_id, array['company_admin'], null) u;
    end if;

    update public.approval_instances
       set last_reminder_at = now(),
           history = history || jsonb_build_object('event', 'reminder_sent', 'at', now(), 'overdue_hours', v_hours,
                                                   'escalated', v_escalate, 'recipients', coalesce(array_length(v_recipients, 1), 0))
     where id = r.id;
    v_count := v_count + 1;
  end loop;

  -- (b) approval_requests (Approvals page requests + worker-portal access requests).
  for r in
    select ar.id, ar.tenant_id, ar.title, ar.request_type, ar.requested_by, ar.due_at, ar.reminder_count,
           ar.unroutable_notified_at
      from public.approval_requests ar
     where ar.status = 'pending' and ar.due_at is not null and ar.due_at < now()
       and (ar.last_reminder_at is null or ar.last_reminder_at < now() - interval '24 hours')
  loop
    v_hours := round(extract(epoch from (now() - r.due_at)) / 3600);
    v_link := case when r.request_type = 'worker_access' then '/requests' else '/approvals' end;
    v_label := coalesce(nullif(btrim(r.title), ''), initcap(replace(coalesce(r.request_type, 'approval'), '_', ' ')) || ' request');

    if r.request_type = 'worker_access' then
      select array_agg(user_id) into v_recipients
        from public._tenant_users_with_roles(r.tenant_id, array['company_admin'], r.requested_by);
      if v_recipients is null then
        select array_agg(user_id) into v_recipients
          from public._tenant_users_with_roles(r.tenant_id, array['manager'], r.requested_by);
      end if;
    else
      select array_agg(user_id) into v_recipients
        from public._tenant_users_with_roles(r.tenant_id, array['manager','company_admin'], r.requested_by);
    end if;

    if v_recipients is null then
      -- Nobody in the tenant can act on it. Tell platform admins once, and don't pretend a
      -- reminder went out.
      if r.unroutable_notified_at is null then
        insert into public.notifications (tenant_id, user_id, title, message, type, link)
        select p.tenant_id, p.id, 'Approval request has no approver',
               v_label || ' (tenant ' || coalesce((select name from public.tenants where id = r.tenant_id), r.tenant_id::text)
                 || ') has been pending ' || v_hours || 'h past its due time and nobody in that organisation can approve it.',
               'warning', '/admin'
          from public.profiles p join public.user_roles ur on ur.user_id = p.id
         where ur.role = 'platform_admin'::app_role and p.tenant_id is not null;
        update public.approval_requests set unroutable_notified_at = now(), last_reminder_at = now() where id = r.id;
      else
        update public.approval_requests set last_reminder_at = now() where id = r.id;
      end if;
      continue;
    end if;

    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    select r.tenant_id, u,
           case when r.reminder_count >= 2 then 'Approval escalation' else 'Approval overdue' end,
           v_label || ' is awaiting a decision (' || v_hours || 'h overdue'
             || case when r.reminder_count >= 2 then ', reminder ' || (r.reminder_count + 1) else '' end || ').',
           'warning', v_link
      from unnest(v_recipients) as u;

    update public.approval_requests
       set last_reminder_at = now(), reminder_count = reminder_count + 1
     where id = r.id;
    v_count := v_count + 1;
  end loop;

  return v_count;
end $$;
revoke all on function public.escalate_overdue_approvals() from public, anon, authenticated;
