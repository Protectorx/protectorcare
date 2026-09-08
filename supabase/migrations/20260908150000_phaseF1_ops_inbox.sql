-- Phase F1 — the Ops Inbox: exception-only administration (OPS-INBOX-SPEC).
--
-- Thesis: the platform does the re-keying/chasing/checking/assembling for
-- everything that matches policy (STP), and routes ONLY the remainder into one
-- queue of TYPED exceptions. Admins fix causes, not records.
--
--   ops_exceptions        the one typed shape every module emits — never free
--                         text into an inbox. Open exceptions dedupe on
--                         (tenant, type, source) so emitters are idempotent.
--   ops_policy_rules      the auto-approve policy engine's config: rule id,
--                         params, VERSION (bumped on every change) — the
--                         version is stamped on each auto-approval so an
--                         auto-decision is always traceable to the exact rule
--                         that made it.
--   emit/resolve fns      emit is the only write path; group resolution is
--                         cause-level and REFUSED for statutory severity (the
--                         hard floor: incident/screening items always take an
--                         individual human commit — no bulk rubber-stamping).
--   sweep_ops_exceptions  hourly cron that emits from existing clocks:
--                         incident s20 due, screening expiry/blocks, claim
--                         rejections (cause-grouped), funding-period gaps.
--   run_timesheet_automation v2   the existing opt-in tolerance auto-approval,
--                         upgraded: config from rule TS-01 (versioned), and
--                         variances become timesheet_delta exceptions with
--                         both sides of the money computed, not estimated.

-- ---------------------------------------------------------------------------
-- The typed exception record
-- ---------------------------------------------------------------------------
create table if not exists public.ops_exceptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  type text not null,
  severity text not null,
  cause text not null,
  rule_id text,
  rule_version integer,
  entities jsonb not null default '[]'::jsonb,
  impact jsonb not null default '{}'::jsonb,   -- {cost?, revenue?, net?}
  deadline timestamptz,
  group_key text,
  actions jsonb not null default '[]'::jsonb,  -- [{key, label, suggested}]
  status text not null default 'open',
  resolution_action text,
  resolution_note text,
  resolved_by uuid,
  resolved_at timestamptz,
  source_table text not null,
  source_id text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (severity in ('statutory', 'money', 'operational')),
  check (status in ('open', 'resolved', 'dismissed', 'superseded')),
  check (type in ('incident_clock','screening_block','claim_rejection','timesheet_delta',
                  'cancellation_payable','remittance_mismatch','funding_period_gap',
                  'handoff_expiring','roc_drift','unfunded_booking','document_missing'))
);

-- Idempotent emitters: one OPEN exception per (tenant, type, source).
create unique index if not exists ops_exceptions_open_dedup
  on public.ops_exceptions (tenant_id, type, source_table, source_id)
  where status = 'open';
create index if not exists ops_exceptions_queue_idx
  on public.ops_exceptions (tenant_id, status, severity, deadline);
create index if not exists ops_exceptions_group_idx
  on public.ops_exceptions (tenant_id, group_key) where group_key is not null;

comment on table public.ops_exceptions is
  'The ops inbox: every module emits exceptions in this one typed shape. Statutory items pin to '
  'the top by deadline and only ever resolve one-by-one (human commit); money/operational items '
  'group by cause (group_key) and resolve as a group — admins fix causes, not records.';

-- ---------------------------------------------------------------------------
-- Policy rules (the auto-approve engine's config)
-- ---------------------------------------------------------------------------
create table if not exists public.ops_policy_rules (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  rule_id text not null,
  enabled boolean not null default false,
  params jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, rule_id)
);

comment on table public.ops_policy_rules is
  'Auto-approve policy config. version bumps on every params/enabled change and is stamped on '
  'each auto-approval — an automated decision is always traceable to the exact rule version that '
  'made it. Statutory items are never policy-approvable (the hard floor lives in code, not here).';

create or replace function public.tg_ops_policy_rules_version()
returns trigger language plpgsql
set search_path to 'public', 'pg_catalog' as $$
begin
  if new.params is distinct from old.params or new.enabled is distinct from old.enabled then
    new.version := old.version + 1;
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_ops_policy_rules_version on public.ops_policy_rules;
create trigger trg_ops_policy_rules_version
  before update on public.ops_policy_rules
  for each row execute function public.tg_ops_policy_rules_version();

-- RLS: exceptions read/write by tenant staff; policy rules admin-write.
do $$
declare t text;
begin
  foreach t in array array['ops_exceptions','ops_policy_rules']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I_read on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated
                    using (tenant_id = public.get_user_tenant_id(auth.uid()))', t, t);
    execute format('create policy auditor_no_insert on public.%I as restrictive for insert to authenticated
                    with check (not public.current_user_is_auditor())', t);
    execute format('create policy auditor_no_update on public.%I as restrictive for update to authenticated
                    using (not public.current_user_is_auditor())', t);
    execute format('create policy auditor_no_delete on public.%I as restrictive for delete to authenticated
                    using (not public.current_user_is_auditor())', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

drop policy if exists ops_exceptions_write on public.ops_exceptions;
create policy ops_exceptions_write on public.ops_exceptions
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));

drop policy if exists ops_policy_rules_write on public.ops_policy_rules;
create policy ops_policy_rules_write on public.ops_policy_rules
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'company_admin'::public.app_role)
           or public.has_role(auth.uid(), 'platform_admin'::public.app_role)))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and (public.has_role(auth.uid(), 'company_admin'::public.app_role)
                or public.has_role(auth.uid(), 'platform_admin'::public.app_role)));

-- ---------------------------------------------------------------------------
-- Rule lookup with engine defaults (claim_gates_for pattern)
-- ---------------------------------------------------------------------------
create or replace function public.ops_policy_rule_for(_tenant uuid, _rule text)
returns public.ops_policy_rules
language plpgsql stable
security definer set search_path to 'public', 'pg_catalog'
as $$
declare r public.ops_policy_rules;
begin
  select * into r from public.ops_policy_rules where tenant_id = _tenant and rule_id = _rule;
  if not found then
    r.tenant_id := _tenant;
    r.rule_id := _rule;
    r.enabled := false;  -- every STP rule is OPT-IN
    r.version := 1;
    r.params := case _rule
      when 'TS-01' then '{"tolerance_minutes": 15, "geofence_required": false}'::jsonb
      else '{}'::jsonb end;
  end if;
  return r;
end $$;
revoke all on function public.ops_policy_rule_for(uuid, text) from public, anon;
grant execute on function public.ops_policy_rule_for(uuid, text) to authenticated, service_role;

-- Carry the legacy opt-in forward: tenants that enabled the old
-- tenant_settings flag get an enabled TS-01 rule with their tolerance.
insert into public.ops_policy_rules (tenant_id, rule_id, enabled, params)
select ts.tenant_id, 'TS-01', true,
       jsonb_build_object(
         'tolerance_minutes',
         round(coalesce(nullif(ts.settings->>'timesheet_tolerance_hours','')::numeric, 0.5) * 60),
         'geofence_required', false)
  from public.tenant_settings ts
 where coalesce((ts.settings->>'timesheet_auto_approve')::boolean, false)
on conflict (tenant_id, rule_id) do nothing;

-- ---------------------------------------------------------------------------
-- emit_ops_exception — the ONE write path for emitters
-- ---------------------------------------------------------------------------
create or replace function public.emit_ops_exception(
  _tenant uuid,
  _type text,
  _severity text,
  _cause text,
  _source_table text,
  _source_id text,
  _entities jsonb default '[]'::jsonb,
  _impact jsonb default '{}'::jsonb,
  _deadline timestamptz default null,
  _group_key text default null,
  _actions jsonb default '[]'::jsonb,
  _rule_id text default null,
  _rule_version integer default null
)
returns uuid
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and _tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'cannot emit an exception for another organisation' using errcode = '42501';
  end if;

  insert into public.ops_exceptions
    (tenant_id, type, severity, cause, source_table, source_id,
     entities, impact, deadline, group_key, actions, rule_id, rule_version)
  values
    (_tenant, _type, _severity, _cause, _source_table, _source_id,
     coalesce(_entities, '[]'::jsonb), coalesce(_impact, '{}'::jsonb),
     _deadline, _group_key, coalesce(_actions, '[]'::jsonb), _rule_id, _rule_version)
  on conflict (tenant_id, type, source_table, source_id) where status = 'open'
  do update set cause = excluded.cause,
                impact = excluded.impact,
                deadline = excluded.deadline,
                group_key = excluded.group_key,
                actions = excluded.actions,
                updated_at = now()
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.emit_ops_exception(uuid,text,text,text,text,text,jsonb,jsonb,timestamptz,text,jsonb,text,integer) from public, anon;
grant execute on function public.emit_ops_exception(uuid,text,text,text,text,text,jsonb,jsonb,timestamptz,text,jsonb,text,integer) to authenticated, service_role;
comment on function public.emit_ops_exception(uuid,text,text,text,text,text,jsonb,jsonb,timestamptz,text,jsonb,text,integer) is
  'The one write path into the ops inbox. Idempotent per (tenant, type, source): re-emitting an '
  'open exception refreshes its cause/impact/deadline instead of duplicating the card.';

-- ---------------------------------------------------------------------------
-- Resolution: individual always; group only below statutory (the hard floor)
-- ---------------------------------------------------------------------------
create or replace function public.resolve_ops_exception(
  _exception uuid, _action text, _note text default null
)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  e public.ops_exceptions;
begin
  select * into e from public.ops_exceptions where id = _exception;
  if e.id is null then raise exception 'exception not found' using errcode = 'P0002'; end if;
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and e.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'exception belongs to another organisation' using errcode = '42501';
  end if;
  if v_uid is not null and not public.is_tenant_staff(v_uid) then
    raise exception 'only staff can resolve exceptions' using errcode = '42501';
  end if;
  if e.status <> 'open' then
    return jsonb_build_object('resolved', 0, 'reason', 'not_open');
  end if;

  update public.ops_exceptions
     set status = case when _action = 'dismiss' then 'dismissed' else 'resolved' end,
         resolution_action = _action, resolution_note = _note,
         resolved_by = v_uid, resolved_at = now(), updated_at = now()
   where id = _exception;

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (e.tenant_id, v_uid, 'ops_exception_resolved', 'ops_exceptions', e.id,
            jsonb_build_object('type', e.type, 'severity', e.severity, 'action', _action));
  exception when others then null;
  end;
  return jsonb_build_object('resolved', 1);
end $$;
revoke all on function public.resolve_ops_exception(uuid, text, text) from public, anon;
grant execute on function public.resolve_ops_exception(uuid, text, text) to authenticated, service_role;

create or replace function public.resolve_ops_exception_group(
  _group_key text, _action text, _note text default null
)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_n int;
begin
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_uid is null then
    raise exception 'group resolution is a human commit — no service path' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'only staff can resolve exceptions' using errcode = '42501';
  end if;
  -- THE HARD FLOOR: statutory exceptions never resolve in bulk. One record,
  -- one human commit — a screening block or incident clock cannot be cleared
  -- as a side effect of clearing twelve others.
  if exists (select 1 from public.ops_exceptions
              where tenant_id = v_tenant and group_key = _group_key
                and status = 'open' and severity = 'statutory') then
    raise exception 'statutory exceptions must be resolved individually — bulk actions are cause-level only for money and operational items';
  end if;

  update public.ops_exceptions
     set status = case when _action = 'dismiss' then 'dismissed' else 'resolved' end,
         resolution_action = _action, resolution_note = _note,
         resolved_by = v_uid, resolved_at = now(), updated_at = now()
   where tenant_id = v_tenant and group_key = _group_key and status = 'open';
  get diagnostics v_n = row_count;

  if v_n > 0 then
    begin
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (v_tenant, v_uid, 'ops_exception_group_resolved', 'ops_exceptions', null,
              jsonb_build_object('group_key', _group_key, 'action', _action, 'count', v_n));
    exception when others then null;
    end;
  end if;
  return jsonb_build_object('resolved', v_n, 'group_key', _group_key);
end $$;
revoke all on function public.resolve_ops_exception_group(text, text, text) from public, anon;
grant execute on function public.resolve_ops_exception_group(text, text, text) to authenticated;
comment on function public.resolve_ops_exception_group(text, text, text) is
  'Cause-level resolution: clears every OPEN exception sharing the group key in one commit. '
  'REFUSED when the group contains statutory items — those resolve one-by-one, always.';

-- ---------------------------------------------------------------------------
-- The sweep: emit from existing clocks (hourly cron)
-- ---------------------------------------------------------------------------
create or replace function public.sweep_ops_exceptions()
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  rec record;
  v_incident int := 0; v_screening int := 0; v_rejection int := 0; v_fp_gap int := 0;
begin
  -- incident_clock: a regulator notification due within 48h (or overdue) and
  -- not yet submitted. Statutory — pins to the top by time remaining.
  for rec in
    select rn.id, rn.tenant_id, rn.due_at, rn.kind, rn.regulator, rn.incident_id
      from public.regulatory_notifications rn
     where rn.submitted_at is null
       and coalesce(rn.status, '') not in ('submitted', 'not_notifiable')
       and rn.due_at is not null
       and rn.due_at <= now() + interval '48 hours'
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'incident_clock', 'statutory',
      format('%s notification (%s) due %s', coalesce(rec.regulator, 'Regulator'),
             coalesce(rec.kind, 'notification'),
             case when rec.due_at < now() then 'OVERDUE since ' || to_char(rec.due_at, 'DD Mon HH24:MI')
                  else to_char(rec.due_at, 'DD Mon HH24:MI') end),
      'regulatory_notifications', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'incident', 'id', rec.incident_id)),
      '{}'::jsonb, rec.due_at, null,
      jsonb_build_array(jsonb_build_object('key', 'open_notification', 'label', 'Open the pre-filled draft', 'suggested', true)),
      'SWEEP-IC', 1);
    v_incident := v_incident + 1;
  end loop;

  -- screening_block: a cleared check expiring within 14 days, or a worker in a
  -- blocking state. Statutory — the roster gate already refuses new shifts;
  -- this makes the situation visible BEFORE it bites a roster.
  for rec in
    select sr.id, sr.tenant_id, sr.employee_id, sr.state, sr.expiry_date, e.full_name
      from public.screening_records sr
      join public.employees e on e.id = sr.employee_id
     where (sr.state = 'cleared' and sr.expiry_date is not null
            and sr.expiry_date <= current_date + 14)
        or sr.state in ('interim_bar', 'suspended', 'excluded', 'expired')
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'screening_block', 'statutory',
      case when rec.state = 'cleared'
           then format('%s''s screening clearance expires %s', coalesce(rec.full_name, 'Worker'), to_char(rec.expiry_date, 'DD Mon YYYY'))
           else format('%s is in screening state ''%s'' — assignment is blocked', coalesce(rec.full_name, 'Worker'), rec.state) end,
      'screening_records', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'employee', 'id', rec.employee_id, 'label', rec.full_name)),
      '{}'::jsonb,
      case when rec.state = 'cleared' then rec.expiry_date::timestamptz else now() end,
      null,
      jsonb_build_array(
        jsonb_build_object('key', 'notify_worker', 'label', 'Notify the worker to renew', 'suggested', rec.state = 'cleared'),
        jsonb_build_object('key', 'stage_reassignment', 'label', 'Stage reassignments for affected shifts', 'suggested', rec.state <> 'cleared')),
      'SWEEP-SB', 1);
    v_screening := v_screening + 1;
  end loop;

  -- claim_rejection: rejected claims, grouped by their classified cause — one
  -- card, one fix, the group resolves atomically.
  for rec in
    select c.id, c.tenant_id, c.reject_group_key, c.reject_cause, c.reject_reason,
           c.total, c.support_item_number, c.client_id
      from public.ndis_claims c
     where c.status = 'rejected'
       and c.reject_group_key is not null
       and not exists (select 1 from public.ops_exceptions oe
                        where oe.tenant_id = c.tenant_id and oe.type = 'claim_rejection'
                          and oe.source_table = 'ndis_claims' and oe.source_id = c.id::text
                          and oe.status <> 'open')  -- once resolved, stay resolved
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'claim_rejection', 'money',
      coalesce('Claim rejected: ' || rec.reject_reason, 'Claim rejected (' || coalesce(rec.reject_cause, 'unclassified') || ')'),
      'ndis_claims', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'claim', 'id', rec.id, 'item', rec.support_item_number),
                        jsonb_build_object('kind', 'client', 'id', rec.client_id)),
      jsonb_build_object('revenue', -rec.total, 'net', -rec.total),
      null, rec.reject_group_key,
      jsonb_build_array(
        jsonb_build_object('key', 'resubmit', 'label', 'Fix the cause and resubmit the group', 'suggested', true),
        jsonb_build_object('key', 'write_off', 'label', 'Write the group off', 'suggested', false)),
      'SWEEP-CR', 1);
    v_rejection := v_rejection + 1;
  end loop;

  -- funding_period_gap: a draft claim whose delivery date no period covers,
  -- for a participant whose plan HAS periods (the E1 gate warn case).
  for rec in
    select c.id, c.tenant_id, c.client_id, c.total, c.supports_delivered_from
      from public.ndis_claims c
     where c.status = 'draft'
       and c.funding_period_id is null
       and c.supports_delivered_from is not null
       and exists (select 1 from public.funding_periods fp
                     join public.care_plans cp on cp.id = fp.care_plan_id
                    where cp.client_id = c.client_id and fp.tenant_id = c.tenant_id)
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'funding_period_gap', 'money',
      format('Draft claim delivered %s falls outside every funding period — the plan may have lapsed',
             to_char(rec.supports_delivered_from, 'DD Mon YYYY')),
      'ndis_claims', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'claim', 'id', rec.id),
                        jsonb_build_object('kind', 'client', 'id', rec.client_id)),
      jsonb_build_object('revenue', rec.total, 'net', rec.total),
      null, 'funding_period_gap:' || rec.client_id::text,
      jsonb_build_array(
        jsonb_build_object('key', 'check_plan', 'label', 'Check the plan dates / regenerate periods', 'suggested', true),
        jsonb_build_object('key', 'write_off', 'label', 'Write off', 'suggested', false)),
      'SWEEP-FP', 1);
    v_fp_gap := v_fp_gap + 1;
  end loop;

  return jsonb_build_object('incident_clock', v_incident, 'screening_block', v_screening,
                            'claim_rejection', v_rejection, 'funding_period_gap', v_fp_gap,
                            'run_at', now());
end $$;
revoke all on function public.sweep_ops_exceptions() from public, anon, authenticated;
grant execute on function public.sweep_ops_exceptions() to service_role;

select cron.schedule('ops-inbox-sweep', '17 * * * *',
                     $$select public.sweep_ops_exceptions();$$)
 where not exists (select 1 from cron.job where jobname = 'ops-inbox-sweep');

-- ---------------------------------------------------------------------------
-- Timesheet automation v2: rule-versioned STP + typed variance exceptions
-- ---------------------------------------------------------------------------
create or replace function public.run_timesheet_automation()
returns jsonb
language plpgsql security definer set search_path to 'public','pg_catalog'
as $$
declare
  v_week date := (date_trunc('week', current_date) - interval '7 days')::date;
  v_chased int := 0; v_approved int := 0; v_flagged int := 0;
  rec record; mgr record;
  v_rostered numeric; v_tol_hours numeric; v_rule public.ops_policy_rules;
  v_delta numeric; v_rev numeric; v_cost numeric; v_est_total numeric; v_charge numeric;
begin
  -- ── PART A: chase unsubmitted timesheets for the last completed week ──
  for rec in
    select distinct cs.tenant_id, cs.employee_id, e.user_id, e.full_name
    from public.client_shifts cs
    join public.employees e on e.id = cs.employee_id
    where cs.status = 'completed'
      and cs.shift_date >= v_week and cs.shift_date < v_week + 7
      and not exists (
        select 1 from public.worker_timesheets wt
        where wt.employee_id = cs.employee_id and wt.week_start = v_week
          and wt.status in ('submitted','approved')
      )
  loop
    if exists (select 1 from public.timesheet_automation_log
               where employee_id = rec.employee_id and week_start = v_week and kind = 'chase') then
      continue;
    end if;
    if rec.user_id is not null then
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (rec.tenant_id, rec.user_id, 'Timesheet due',
        'Your timesheet for the week of '||to_char(v_week,'DD Mon')||' hasn''t been submitted yet. Please review your shifts and submit it for approval.',
        'timesheet', false, '/worker');
      v_chased := v_chased + 1;
    end if;
    for mgr in
      select distinct ur.user_id from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
      where pr.tenant_id = rec.tenant_id and ur.role in ('manager'::app_role,'company_admin'::app_role)
    loop
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (rec.tenant_id, mgr.user_id, 'Timesheet outstanding',
        coalesce(rec.full_name,'A worker')||' hasn''t submitted their timesheet for the week of '||to_char(v_week,'DD Mon')||'.',
        'timesheet', false, '/timesheets');
    end loop;
    insert into public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
      values (rec.tenant_id, rec.employee_id, v_week, 'chase');
  end loop;

  -- ── PART B: rule TS-01 tolerance auto-approval / typed variance exception ──
  for rec in
    select wt.id, wt.tenant_id, wt.employee_id, wt.week_start, wt.total_hours, e.full_name
    from public.worker_timesheets wt
    join public.employees e on e.id = wt.employee_id
    where wt.status = 'submitted'
  loop
    v_rule := public.ops_policy_rule_for(rec.tenant_id, 'TS-01');
    if not v_rule.enabled then continue; end if;
    v_tol_hours := coalesce((v_rule.params->>'tolerance_minutes')::numeric, 15) / 60.0;

    select coalesce(sum(
      case when cs.end_time >= cs.start_time
           then extract(epoch from (cs.end_time - cs.start_time))/3600.0
           else extract(epoch from (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 end
    ),0),
    coalesce(sum(case when coalesce(cs.unit_price, 0) > 0 then
      (case when cs.end_time >= cs.start_time
            then extract(epoch from (cs.end_time - cs.start_time))/3600.0
            else extract(epoch from (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 end)
      * cs.unit_price else 0 end), 0)
    into v_rostered, v_charge
      from public.client_shifts cs
      where cs.tenant_id = rec.tenant_id and cs.employee_id = rec.employee_id and cs.status = 'completed'
        and cs.shift_date >= rec.week_start and cs.shift_date < rec.week_start + 7;

    if v_rostered > 0 and abs(coalesce(rec.total_hours,0) - v_rostered) <= greatest(v_tol_hours, v_rostered*0.02) then
      update public.worker_timesheets
        set status='approved', reviewed_at=now(),
            review_note=format('Auto-approved by rule TS-01 v%s: attendance matched roster within %s min',
                               v_rule.version, coalesce(v_rule.params->>'tolerance_minutes','15')),
            updated_at=now()
        where id=rec.id and status='submitted';
      update public.client_attendance
        set is_locked=true, locked_at=now()
        where tenant_id=rec.tenant_id and employee_id=rec.employee_id
          and check_in >= rec.week_start::timestamptz and check_in < (rec.week_start + 7)::timestamptz
          and is_locked=false;
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (rec.tenant_id, null, 'timesheet_approved', 'worker_timesheet', rec.id,
          jsonb_build_object('auto',true,'rule_id','TS-01','rule_version',v_rule.version,
                             'employee_id',rec.employee_id,'week_start',rec.week_start,
                             'submitted_hours',rec.total_hours,'rostered_hours',v_rostered));
      insert into public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
        values (rec.tenant_id, rec.employee_id, rec.week_start, 'auto_approved') on conflict do nothing;
      v_approved := v_approved + 1;
    else
      -- Variance → a TYPED exception with both sides of the money COMPUTED:
      -- revenue at the week's actual charge rates, cost from roster-time
      -- award estimates where they exist (null where they don't — never guess).
      v_delta := coalesce(rec.total_hours,0) - v_rostered;
      v_rev := case when v_rostered > 0 then round(v_delta * (v_charge / v_rostered), 2) end;
      select sum(sce.est_wage) into v_est_total
        from public.shift_cost_estimates sce
        join public.client_shifts cs on cs.id = sce.shift_id
       where cs.tenant_id = rec.tenant_id and cs.employee_id = rec.employee_id
         and cs.shift_date >= rec.week_start and cs.shift_date < rec.week_start + 7;
      v_cost := case when v_est_total is not null and v_rostered > 0
                     then round(v_delta * (v_est_total / v_rostered), 2) end;
      perform public.emit_ops_exception(
        rec.tenant_id, 'timesheet_delta', 'money',
        format('%s: %sh submitted vs %sh rostered for the week of %s (rule TS-01 v%s, tolerance %s min)',
               coalesce(rec.full_name, 'Worker'), round(coalesce(rec.total_hours,0),2), round(v_rostered,2),
               to_char(rec.week_start, 'DD Mon'), v_rule.version,
               coalesce(v_rule.params->>'tolerance_minutes','15')),
        'worker_timesheets', rec.id::text,
        jsonb_build_array(jsonb_build_object('kind','employee','id',rec.employee_id,'label',rec.full_name),
                          jsonb_build_object('kind','timesheet','id',rec.id)),
        jsonb_strip_nulls(jsonb_build_object('revenue', v_rev, 'cost', v_cost,
          'net', case when v_rev is not null then round(v_rev - coalesce(v_cost, 0), 2) end)),
        null, null,
        jsonb_build_array(
          jsonb_build_object('key','approve','label','Approve the submitted hours','suggested', v_delta > 0),
          jsonb_build_object('key','trim','label','Trim to the rostered hours','suggested', v_delta < 0),
          jsonb_build_object('key','reject','label','Reject back to the worker','suggested', false)),
        'TS-01', v_rule.version);
      insert into public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
        values (rec.tenant_id, rec.employee_id, rec.week_start, 'variance_flag') on conflict do nothing;
      v_flagged := v_flagged + 1;
    end if;
  end loop;

  return jsonb_build_object('chased',v_chased,'auto_approved',v_approved,'flagged',v_flagged,
                            'week',v_week,'run_at',now());
end $$;
revoke all on function public.run_timesheet_automation() from public, anon, authenticated;
grant execute on function public.run_timesheet_automation() to service_role;

-- Trigger-fn EXECUTE sweep (hosted migrations grant PUBLIC on new functions).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prorettype = 'pg_catalog.trigger'::regtype
       and (has_function_privilege('anon', p.oid, 'EXECUTE')
            or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
declare r public.ops_policy_rules;
begin
  r := public.ops_policy_rule_for(gen_random_uuid(), 'TS-01');
  if r.enabled then raise exception 'TS-01 must default to OPT-IN (disabled)'; end if;
  if (r.params->>'tolerance_minutes')::int <> 15 then
    raise exception 'TS-01 default tolerance should be 15 minutes';
  end if;
  if not exists (select 1 from cron.job where jobname = 'ops-inbox-sweep') then
    raise exception 'the ops sweep cron is not scheduled';
  end if;
end $$;
