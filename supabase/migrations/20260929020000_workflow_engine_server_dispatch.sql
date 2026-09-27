-- Workflow engine: atomic save + server-side triggering (audit automations-04, automations-13).
--
-- 1. save_workflow(): the workflow row and its actions are written in ONE transaction, and only
--    triggers the engine is actually fed and actions execute-workflow actually runs are accepted.
--    Previously the builders inserted the workflow first and the actions one by one, so an action
--    the enum rejected (send_sms, create_invoice …) left an orphan "Active" workflow with no
--    actions, and update_field / assign_user saved fine and then silently did nothing.
--
-- 2. workflow_event_outbox + DB triggers + dispatch_workflow_events(): tenant workflows used to
--    fire only when a browser tab called execute-workflow, so invoices created by the hourly
--    billing cron (bill_completed_shift), tasks made by other functions, etc. never triggered
--    anything. Now the source tables emit the event themselves (only when the tenant has an
--    active workflow for it), and a pg_cron job posts each event to execute-workflow with the
--    vault service_role key — the same auth every other cron → edge-function call uses.
--    Delivery is tracked per event (pending → dispatched → done | failed, with retries), using
--    pg_net's recorded response for the request. An event that permanently fails is reported to
--    the workflow authors rather than dropped silently.
--
-- 3. Loop protection: the engine creates tasks through workflow_create_task(), which marks the
--    transaction with its chain depth (app.workflow_depth). An event raised by a workflow-made
--    record inherits depth + 1 and events deeper than 3 are not queued, so a "Task Created →
--    Create Task" workflow can no longer re-trigger itself forever. (The old _depth guard only
--    covered browser calls, and the browser no longer calls the engine.)

-- ---------------------------------------------------------------------------
-- 1. Atomic save
-- ---------------------------------------------------------------------------
create or replace function public.workflow_supported_triggers()
returns text[] language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select array['deal_created','deal_stage_changed','invoice_created','invoice_overdue',
               'task_created','task_completed','order_created','employee_added']::text[];
$$;

create or replace function public.workflow_supported_actions()
returns text[] language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select array['send_notification','create_task','call_webhook','send_email']::text[];
$$;

-- SECURITY INVOKER on purpose: the inserts run under the caller's RLS (tenant isolation, auditor
-- block) exactly as the old client-side inserts did — this function only adds atomicity and
-- validation on top.
create or replace function public.save_workflow(
  p_name text,
  p_description text,
  p_trigger_type text,
  p_actions jsonb,
  p_is_active boolean default true
) returns uuid
language plpgsql volatile security invoker set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_id uuid;
  a jsonb;
  v_type text;
  v_cfg jsonb;
  v_ord int := 0;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no_tenant' using errcode = '42501'; end if;
  if not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
          or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'Only managers and admins can build workflows' using errcode = '42501';
  end if;
  if coalesce(length(btrim(p_name)), 0) < 2 or length(p_name) > 200 then
    raise exception 'Workflow name must be 2–200 characters' using errcode = '22023';
  end if;
  if p_trigger_type is null or not (p_trigger_type = any(public.workflow_supported_triggers())) then
    raise exception 'Unsupported trigger: %', coalesce(p_trigger_type, '(none)') using errcode = '22023';
  end if;
  if p_actions is null or jsonb_typeof(p_actions) <> 'array' or jsonb_array_length(p_actions) = 0 then
    raise exception 'Add at least one action' using errcode = '22023';
  end if;
  if jsonb_array_length(p_actions) > 10 then
    raise exception 'A workflow can have at most 10 actions' using errcode = '22023';
  end if;

  -- Validate every action before writing anything.
  for a in select value from jsonb_array_elements(p_actions) loop
    v_type := a->>'type';
    v_cfg := coalesce(a->'config', '{}'::jsonb);
    if v_type is null or not (v_type = any(public.workflow_supported_actions())) then
      raise exception 'Unsupported action: %', coalesce(v_type, '(none)') using errcode = '22023';
    end if;
    if v_type = 'call_webhook' and coalesce(v_cfg->>'url', '') !~* '^https://[^\s/@]+' then
      raise exception 'Webhook URL must be an https:// address' using errcode = '22023';
    end if;
    if v_type = 'send_email' and coalesce(v_cfg->>'to', '') !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
      raise exception 'Send Email needs a valid recipient address' using errcode = '22023';
    end if;
  end loop;

  insert into public.workflows (tenant_id, name, description, trigger_type, trigger_config, is_active, created_by)
  values (v_tenant, btrim(p_name), nullif(btrim(coalesce(p_description, '')), ''),
          p_trigger_type::public.workflow_trigger, '{}'::jsonb, coalesce(p_is_active, true), v_uid)
  returning id into v_id;

  for a in select value from jsonb_array_elements(p_actions) loop
    v_type := a->>'type';
    v_cfg := case v_type
               when 'call_webhook' then jsonb_build_object('url', btrim(a->'config'->>'url'))
               when 'send_email'   then jsonb_build_object('to', btrim(a->'config'->>'to'))
               else '{}'::jsonb end;
    insert into public.workflow_actions (workflow_id, action_type, action_config, action_order)
    values (v_id, v_type::public.workflow_action_type, v_cfg, v_ord);
    v_ord := v_ord + 1;
  end loop;

  return v_id;
end $$;
revoke all on function public.save_workflow(text, text, text, jsonb, boolean) from public, anon;
grant execute on function public.save_workflow(text, text, text, jsonb, boolean) to authenticated;

create index if not exists workflows_active_trigger_idx
  on public.workflows (tenant_id, trigger_type) where is_active;

-- ---------------------------------------------------------------------------
-- 2. Outbox
-- ---------------------------------------------------------------------------
create table if not exists public.workflow_event_outbox (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  trigger_type    public.workflow_trigger not null,
  record          jsonb not null default '{}'::jsonb,
  actor_user_id   uuid,
  dedupe_key      text unique,
  depth           int not null default 0,
  status          text not null default 'pending'
                  check (status in ('pending','dispatched','done','failed','skipped')),
  attempts        int not null default 0,
  next_attempt_at timestamptz not null default now(),
  request_id      bigint,
  dispatched_at   timestamptz,
  completed_at    timestamptz,
  last_error      text,
  created_at      timestamptz not null default now()
);
create index if not exists workflow_event_outbox_due_idx
  on public.workflow_event_outbox (next_attempt_at) where status = 'pending';
create index if not exists workflow_event_outbox_tenant_idx
  on public.workflow_event_outbox (tenant_id, created_at desc);

alter table public.workflow_event_outbox enable row level security;
drop policy if exists weo_staff_read on public.workflow_event_outbox;
create policy weo_staff_read on public.workflow_event_outbox for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
              or public.has_role(auth.uid(), 'platform_admin'::app_role)));
revoke insert, update, delete, truncate on public.workflow_event_outbox from anon, authenticated;
revoke all on public.workflow_event_outbox from anon;

create or replace function public._jsonb_pick(_j jsonb, _keys text[])
returns jsonb language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(_j) where key = any(_keys);
$$;

-- Queue one event, but only when the tenant has an active workflow listening for it (so the
-- outbox does not fill with events nobody consumes).
create or replace function public._enqueue_workflow_event(_tenant uuid, _trigger text, _record jsonb, _dedupe text default null)
returns boolean
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog'
as $$
declare v_depth int := 0;
begin
  if _tenant is null then return false; end if;
  -- Set (transaction-local) by workflow_create_task: this write was made by a workflow.
  begin
    v_depth := coalesce(nullif(current_setting('app.workflow_depth', true), '')::int, 0);
  exception when others then v_depth := 0;
  end;
  if v_depth >= 3 then
    raise warning 'workflow chain depth % reached; % event for tenant % not queued', v_depth, _trigger, _tenant;
    return false;
  end if;
  if not exists (select 1 from public.workflows w
                  where w.tenant_id = _tenant and w.is_active and w.trigger_type::text = _trigger) then
    return false;
  end if;
  insert into public.workflow_event_outbox (tenant_id, trigger_type, record, actor_user_id, dedupe_key, depth)
  values (_tenant, _trigger::public.workflow_trigger, coalesce(_record, '{}'::jsonb), auth.uid(), _dedupe, v_depth)
  on conflict (dedupe_key) do nothing;
  return found;
end $$;
revoke all on function public._enqueue_workflow_event(uuid, text, jsonb, text) from public, anon, authenticated;

-- One trigger function for every source table. Payloads are a curated field list — never the
-- whole row (employees carry bank/super details; a tenant webhook must not receive them).
create or replace function public.tg_workflow_event()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
declare j jsonb := to_jsonb(new); o jsonb;
begin
  if coalesce((j->>'is_demo_data')::boolean, false) then return null; end if;
  if tg_op = 'UPDATE' then o := to_jsonb(old); end if;
  begin
    if tg_table_name = 'tasks' then
      if tg_op = 'INSERT' then
        perform public._enqueue_workflow_event(new.tenant_id, 'task_created',
          public._jsonb_pick(j, array['id','title','status','priority','assigned_to','created_by','project_id','due_date']),
          'task_created:' || new.id);
      end if;
      if j->>'status' = 'done' and (tg_op = 'INSERT' or o->>'status' is distinct from 'done') then
        perform public._enqueue_workflow_event(new.tenant_id, 'task_completed',
          public._jsonb_pick(j, array['id','title','status','priority','assigned_to','created_by','project_id','due_date']),
          null);
      end if;
    elsif tg_table_name = 'invoices' then
      if tg_op = 'INSERT' then
        perform public._enqueue_workflow_event(new.tenant_id, 'invoice_created',
          public._jsonb_pick(j, array['id','invoice_number','status','total','due_date','issued_date','created_by','contact_id','source_type','invoice_type','funding_source']),
          'invoice_created:' || new.id);
      end if;
      if j->>'status' = 'overdue' and (tg_op = 'INSERT' or o->>'status' is distinct from 'overdue') then
        perform public._enqueue_workflow_event(new.tenant_id, 'invoice_overdue',
          public._jsonb_pick(j, array['id','invoice_number','status','total','due_date','issued_date','created_by','contact_id']),
          'invoice_overdue:' || new.id);
      end if;
    elsif tg_table_name = 'crm_deals' then
      if tg_op = 'INSERT' then
        perform public._enqueue_workflow_event(new.tenant_id, 'deal_created',
          public._jsonb_pick(j, array['id','title','stage','value','probability','assigned_to','contact_id']),
          'deal_created:' || new.id);
      elsif o->>'stage' is distinct from j->>'stage' then
        perform public._enqueue_workflow_event(new.tenant_id, 'deal_stage_changed',
          public._jsonb_pick(j, array['id','title','stage','value','probability','assigned_to','contact_id'])
            || jsonb_build_object('previous_stage', o->'stage'),
          null);
      end if;
    elsif tg_table_name = 'sales_orders' then
      perform public._enqueue_workflow_event(new.tenant_id, 'order_created',
        public._jsonb_pick(j, array['id','order_number','status','total','order_date','created_by','contact_id']),
        'order_created:' || new.id);
    elsif tg_table_name = 'employees' then
      perform public._enqueue_workflow_event(new.tenant_id, 'employee_added',
        public._jsonb_pick(j, array['id','full_name','position','department','hire_date']),
        'employee_added:' || new.id);
    end if;
  exception when others then
    -- A workflow hook must never block the business write (e.g. the billing cron's invoice).
    raise warning 'workflow event enqueue failed on %.%: %', tg_table_name, tg_op, sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.tg_workflow_event() from public, anon, authenticated;

drop trigger if exists trg_workflow_event on public.tasks;
create trigger trg_workflow_event after insert or update of status on public.tasks
  for each row execute function public.tg_workflow_event();
drop trigger if exists trg_workflow_event on public.invoices;
create trigger trg_workflow_event after insert or update of status on public.invoices
  for each row execute function public.tg_workflow_event();
drop trigger if exists trg_workflow_event on public.crm_deals;
create trigger trg_workflow_event after insert or update of stage on public.crm_deals
  for each row execute function public.tg_workflow_event();
drop trigger if exists trg_workflow_event on public.sales_orders;
create trigger trg_workflow_event after insert on public.sales_orders
  for each row execute function public.tg_workflow_event();
drop trigger if exists trg_workflow_event on public.employees;
create trigger trg_workflow_event after insert on public.employees
  for each row execute function public.tg_workflow_event();

-- The engine's create_task action. Service role only (execute-workflow). Marks the transaction with
-- the chain depth so the task_created event this insert raises carries depth + 1 (see
-- _enqueue_workflow_event); the assignee must belong to the tenant.
create or replace function public.workflow_create_task(
  p_tenant uuid, p_title text, p_description text, p_assigned_to uuid, p_created_by uuid, p_depth int default 0
) returns uuid
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog'
as $$
declare v_id uuid; v_assignee uuid := p_assigned_to;
begin
  if p_tenant is null then raise exception 'tenant required' using errcode = '22023'; end if;
  if v_assignee is not null and not exists (select 1 from public.profiles where id = v_assignee and tenant_id = p_tenant) then
    v_assignee := null;
  end if;
  perform set_config('app.workflow_depth', (greatest(coalesce(p_depth, 0), 0) + 1)::text, true);
  insert into public.tasks (tenant_id, title, description, status, priority, assigned_to, created_by)
  values (p_tenant, left(coalesce(nullif(btrim(p_title), ''), 'Workflow follow-up'), 500), p_description,
          'todo', 'medium', v_assignee,
          case when p_created_by is not null and exists (select 1 from public.profiles where id = p_created_by and tenant_id = p_tenant)
               then p_created_by end)
  returning id into v_id;
  perform set_config('app.workflow_depth', '', true);
  return v_id;
end $$;
revoke all on function public.workflow_create_task(uuid, text, text, uuid, uuid, int) from public, anon, authenticated;
grant execute on function public.workflow_create_task(uuid, text, text, uuid, uuid, int) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Dispatcher (pg_cron)
-- ---------------------------------------------------------------------------
-- Split so the bookkeeping is testable without a network: _workflow_outbox_reconcile() settles
-- dispatched rows from pg_net's recorded responses; _workflow_outbox_sweep_overdue() raises
-- invoice_overdue for unpaid invoices past due (nothing flips invoices to 'overdue' on a schedule).
create or replace function public._workflow_outbox_settle(_id uuid, _ok boolean, _error text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_row public.workflow_event_outbox;
begin
  if _ok then
    update public.workflow_event_outbox
       set status = 'done', completed_at = now(), last_error = null
     where id = _id;
  else
    update public.workflow_event_outbox
       set status = case when attempts >= 5 then 'failed' else 'pending' end,
           completed_at = case when attempts >= 5 then now() end,
           next_attempt_at = now() + make_interval(mins => 5 * greatest(attempts, 1)),
           request_id = null,
           last_error = left(_error, 1000)
     where id = _id
    returning * into v_row;
    -- Gave up: tell the people who built the workflows for this trigger (never silent).
    if v_row.status = 'failed' then
      insert into public.notifications (tenant_id, user_id, title, message, type, link)
      select distinct v_row.tenant_id, w.created_by, 'Workflow did not run',
             'A "' || replace(v_row.trigger_type::text, '_', ' ') || '" event could not be delivered to your workflows after '
               || v_row.attempts || ' attempts: ' || left(coalesce(_error, 'unknown error'), 300),
             'warning', '/workflows'
        from public.workflows w
        join public.profiles p on p.id = w.created_by and p.tenant_id = v_row.tenant_id
       where w.tenant_id = v_row.tenant_id and w.trigger_type = v_row.trigger_type and w.created_by is not null;
    end if;
  end if;
end $$;
revoke all on function public._workflow_outbox_settle(uuid, boolean, text) from public, anon, authenticated;

create or replace function public._workflow_outbox_reconcile()
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r record; v_done int := 0; v_retry int := 0;
begin
  if to_regclass('net._http_response') is not null then
    for r in
      select o.id, h.status_code, h.timed_out, h.error_msg, left(h.content, 300) as content
        from public.workflow_event_outbox o
        join net._http_response h on h.id = o.request_id
       where o.status = 'dispatched'
    loop
      if r.status_code between 200 and 299 then
        perform public._workflow_outbox_settle(r.id, true, null); v_done := v_done + 1;
      else
        perform public._workflow_outbox_settle(r.id, false,
          coalesce(r.error_msg, case when r.timed_out then 'timed out' end,
                   'HTTP ' || coalesce(r.status_code::text, '?') || ': ' || coalesce(r.content, '')));
        v_retry := v_retry + 1;
      end if;
    end loop;
  end if;
  -- Dispatched long ago with no recorded response (pg_net keeps responses ~6h): retry.
  for r in
    select id from public.workflow_event_outbox
     where status = 'dispatched' and dispatched_at < now() - interval '30 minutes'
  loop
    perform public._workflow_outbox_settle(r.id, false, 'no response recorded for the dispatch request');
    v_retry := v_retry + 1;
  end loop;
  return jsonb_build_object('settled_ok', v_done, 'settled_retry', v_retry);
end $$;
revoke all on function public._workflow_outbox_reconcile() from public, anon, authenticated;

create or replace function public._workflow_outbox_sweep_overdue()
returns int language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_n int;
begin
  insert into public.workflow_event_outbox (tenant_id, trigger_type, record, dedupe_key)
  select i.tenant_id, 'invoice_overdue'::public.workflow_trigger,
         public._jsonb_pick(to_jsonb(i), array['id','invoice_number','status','total','due_date','issued_date','created_by','contact_id']),
         'invoice_overdue:' || i.id
    from public.invoices i
    join lateral (select min(w.created_at) as since from public.workflows w
                   where w.tenant_id = i.tenant_id and w.is_active and w.trigger_type = 'invoice_overdue') w on w.since is not null
   where i.deleted_at is null
     and i.status::text in ('sent','approved')
     and i.due_date < current_date
     -- only invoices that fall overdue after the workflow exists — creating a workflow must not
     -- replay years of history
     and i.due_date >= (w.since at time zone 'UTC')::date - 1
     and not coalesce(i.is_demo_data, false)
  on conflict (dedupe_key) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public._workflow_outbox_sweep_overdue() from public, anon, authenticated;

create or replace function public.dispatch_workflow_events(p_limit int default 50)
returns jsonb
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_url text; v_key text; r record; v_req bigint;
  v_reconcile jsonb; v_overdue int; v_sent int := 0; v_skipped int := 0; v_err int := 0; v_pending int;
begin
  v_reconcile := public._workflow_outbox_reconcile();
  v_overdue := public._workflow_outbox_sweep_overdue();

  delete from public.workflow_event_outbox
   where status in ('done','skipped') and completed_at < now() - interval '30 days';

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'supabase_url' limit 1;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key' limit 1;
  if v_url is null or v_key is null then
    select count(*) into v_pending from public.workflow_event_outbox where status = 'pending';
    -- Explicit: events stay queued; nothing is claimed as delivered.
    return jsonb_build_object('status', 'not_configured', 'reason', 'vault supabase_url/service_role_key missing',
                              'pending', v_pending, 'overdue_enqueued', v_overdue, 'reconcile', v_reconcile);
  end if;

  for r in
    select * from public.workflow_event_outbox
     where status = 'pending' and next_attempt_at <= now()
     order by created_at
     limit greatest(1, least(coalesce(p_limit, 50), 500))
     for update skip locked
  loop
    if not exists (select 1 from public.workflows w
                    where w.tenant_id = r.tenant_id and w.is_active and w.trigger_type = r.trigger_type) then
      update public.workflow_event_outbox
         set status = 'skipped', completed_at = now(), last_error = 'no active workflow for this trigger any more'
       where id = r.id;
      v_skipped := v_skipped + 1;
      continue;
    end if;
    begin
      v_req := net.http_post(
        url := v_url || '/functions/v1/execute-workflow',
        body := jsonb_build_object('trigger_type', r.trigger_type, 'tenant_id', r.tenant_id,
                                   'record', r.record, 'user_id', r.actor_user_id, 'outbox_id', r.id,
                                   '_depth', r.depth),
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
        timeout_milliseconds := 30000);
      update public.workflow_event_outbox
         set status = 'dispatched', request_id = v_req, attempts = attempts + 1, dispatched_at = now()
       where id = r.id;
      v_sent := v_sent + 1;
    exception when others then
      update public.workflow_event_outbox set attempts = attempts + 1 where id = r.id;
      perform public._workflow_outbox_settle(r.id, false, 'dispatch failed: ' || sqlerrm);
      v_err := v_err + 1;
    end;
  end loop;

  return jsonb_build_object('status', 'ran', 'dispatched', v_sent, 'skipped', v_skipped, 'dispatch_errors', v_err,
                            'overdue_enqueued', v_overdue, 'reconcile', v_reconcile, 'run_at', now());
end $$;
revoke all on function public.dispatch_workflow_events(int) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'dispatch-workflow-events') then
    perform cron.unschedule('dispatch-workflow-events');
  end if;
  perform cron.schedule('dispatch-workflow-events', '*/2 * * * *', 'select public.dispatch_workflow_events();');
end $$;

select public._attach_auditor_write_block();
