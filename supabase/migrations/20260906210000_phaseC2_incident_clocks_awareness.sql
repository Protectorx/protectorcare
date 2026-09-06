-- Phase C2 — incident clocks anchored to AWARENESS, the s20 content gate, and
-- the 60-business-day final report.
--
-- NDIS (Incident Management and Reportable Incidents) Rules 2018: the 24-hour
-- clock for categories 1–5 runs from the time KEY PERSONNEL BECAME AWARE of
-- the incident — not from when someone typed it into a system. The engine
-- anchored to reported_at (record creation), so an incident recorded the
-- morning after a night shift showed a deadline ~10 hours later than the law
-- allows. Three changes:
--
--   1. incidents.became_aware_at — THE clock anchor. Fallback chain for old
--      rows and bridged records: became_aware_at → reported_at → now().
--      Correcting the awareness time RECOMPUTES the deadline (on the incident
--      and on its pending notification row).
--   2. s20 content gate — the seven required fields (Rules s20(3)) block
--      "mark submitted" on an NDIS notification while allowing partial saves
--      (payload->'s20' is a free draft; only the SUBMIT transition is gated).
--   3. Final report — where the Commissioner requires one, a second clock:
--      require_final_report() spawns a kind='final' notification due 60
--      business days out (mirrors RATES.clocks.finalReportBusinessDays).

alter table public.incidents
  add column if not exists became_aware_at timestamptz;

comment on column public.incidents.became_aware_at is
  'When KEY PERSONNEL became aware of the incident — THE statutory clock anchor (NDIS Rules: 24h '
  'for cat 1–5 runs from awareness, not record creation). Null falls back to reported_at.';

-- Best available evidence for existing rows: the time the record was made.
update public.incidents set became_aware_at = reported_at
 where became_aware_at is null and reported_at is not null;

alter table public.regulatory_notifications
  add column if not exists kind text not null default 'notify';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'regnotif_kind_ck') then
    alter table public.regulatory_notifications
      add constraint regnotif_kind_ck check (kind in ('notify', 'final'));
  end if;
end $$;

comment on column public.regulatory_notifications.kind is
  'notify = the initial statutory notification; final = the 60-business-day final report the '
  'Commissioner may require after submission.';

-- ---------------------------------------------------------------------------
-- 1. Routing anchors to awareness; correcting awareness recomputes the clock
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.route_incident_to_regulator()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_program text; v_priority smallint; v_due timestamptz;
  v_rule public.regulator_rules; v_cat public.incident_categories;
  v_programs text[]; v_plan uuid; v_class uuid; v_reason text;
  v_reportable boolean := false; v_caps int;
begin
  v_program := nullif(new.program, '');

  if v_program is null then
    select array_agg(distinct ec.program) into v_programs
    from public.engagement_classifications ec
    where ec.client_id = new.client_id
      and ec.effective_from <= coalesce(new.occurred_at, new.reported_at, now())::date
      and (ec.effective_to is null or ec.effective_to >= coalesce(new.occurred_at, new.reported_at, now())::date);
    if v_programs is not null and array_length(v_programs,1) = 1 then
      v_program := v_programs[1];
      select ec.care_plan_id, ec.id into v_plan, v_class
      from public.engagement_classifications ec
      where ec.client_id = new.client_id and ec.program = v_program
        and ec.effective_to is null
      order by ec.version desc limit 1;
    elsif v_programs is not null and array_length(v_programs,1) > 1 then
      v_reason := format('client holds concurrent engagements across programmes (%s) — incident cannot be tied to one',
                         array_to_string(v_programs, ' + '));
    end if;
  end if;

  if v_program is null and v_reason is null then
    select count(*) into v_caps from public.tenant_capabilities tc
      where tc.tenant_id = new.tenant_id and tc.enabled = true
        and tc.capability in ('care.ndis','care.aged_care','care.childcare');
    if v_caps = 1 then
      select case tc.capability when 'care.ndis' then 'ndis'
                                when 'care.aged_care' then 'aged_care'
                                else 'childcare' end
        into v_program
      from public.tenant_capabilities tc
      where tc.tenant_id = new.tenant_id and tc.enabled = true
        and tc.capability in ('care.ndis','care.aged_care','care.childcare');
    else
      v_reason := 'programme could not be inferred (no engagement classification, and the tenant has no single enabled care programme)';
    end if;
  end if;

  if v_program is not null then
    select * into v_cat from public.incident_categories
     where program = v_program and code = new.incident_type and is_active;
    if v_cat.id is not null then
      v_reportable := v_cat.is_reportable;
      v_priority := coalesce(v_cat.priority, 2);
    else
      v_reportable := new.severity in ('critical','high','serious');
      v_priority := case when new.severity in ('critical','serious') then 1 else 2 end;
    end if;
  else
    v_reportable := new.severity in ('critical','high','serious')
                    or exists (select 1 from public.incident_categories
                               where code = new.incident_type and is_reportable and is_active);
  end if;

  if not v_reportable then
    new.triage_status := 'not_required';
    return new;
  end if;

  if v_program is null then
    new.triage_status := 'needs_triage';
    new.triage_reason := coalesce(v_reason, 'programme unresolved');
    return new;
  end if;

  select * into v_rule from public.regulator_rules
   where program = v_program and priority = v_priority and is_active limit 1;
  if v_rule.id is null then
    new.triage_status := 'needs_triage';
    new.triage_reason := format('no regulator rule configured for %s priority %s', v_program, v_priority);
    return new;
  end if;

  -- THE CLOCK ANCHOR: key-personnel awareness, never record creation.
  v_due := public.incident_notification_due(
             coalesce(new.became_aware_at, new.reported_at, now()),
             new.tenant_id, v_program, v_priority);

  new.program      := v_program;
  new.care_plan_id := coalesce(new.care_plan_id, v_plan);
  new.engagement_classification_id := coalesce(new.engagement_classification_id, v_class);
  new.category_code := coalesce(new.category_code, v_cat.code);
  -- Legacy NDIS-only enum: populate ONLY when the code is genuinely one of its labels.
  if new.reportable_category is null and v_cat.code is not null
     and exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                 where t.typname = 'ndis_reportable_incident_category' and e.enumlabel = v_cat.code) then
    new.reportable_category := v_cat.code::public.ndis_reportable_incident_category;
  end if;
  -- Correcting the awareness time is a correction of the CLOCK — recompute.
  if tg_op = 'UPDATE' and new.became_aware_at is distinct from old.became_aware_at then
    new.notification_due_at := v_due;
  else
    new.notification_due_at := coalesce(new.notification_due_at, v_due);
  end if;
  new.triage_status := 'routed';
  new.triage_reason := null;
  return new;
end; $function$;

drop trigger if exists trg_route_incident_to_regulator on public.incidents;
create trigger trg_route_incident_to_regulator
  before insert or update of program, incident_type, severity, client_id, reported_at, occurred_at, became_aware_at
  on public.incidents
  for each row execute function public.route_incident_to_regulator();

-- ---------------------------------------------------------------------------
-- 2. Notification rows anchor to awareness too, and follow corrections
-- ---------------------------------------------------------------------------
create or replace function public.tg_incident_regulatory_notification()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_rule public.regulator_rules;
begin
  if new.triage_status <> 'routed' or new.program is null then
    return new;
  end if;
  select * into v_rule from public.regulator_rules
   where program = new.program and is_active
     and priority = case when new.severity in ('critical','serious') then 1 else 2 end
   limit 1;
  if v_rule.id is null then return new; end if;

  if exists (select 1 from public.regulatory_notifications where incident_id = new.id) then
    -- A corrected awareness time moves the PENDING notification's clock.
    if tg_op = 'UPDATE' and new.became_aware_at is distinct from old.became_aware_at
       and new.notification_due_at is not null then
      update public.regulatory_notifications
         set due_at = new.notification_due_at, updated_at = now()
       where incident_id = new.id and status = 'pending' and kind = 'notify';
    end if;
    return new;
  end if;

  insert into public.regulatory_notifications
    (tenant_id, incident_id, client_id, regulator, scheme, program, priority, status, due_at, notify_within, payload)
  values
    (new.tenant_id, new.id, new.client_id, v_rule.regulator, v_rule.scheme, new.program,
     v_rule.priority, 'pending',
     coalesce(new.notification_due_at,
              public.incident_notification_due(coalesce(new.became_aware_at, new.reported_at, now()),
                                               new.tenant_id, new.program, v_rule.priority)),
     format('%s %s', v_rule.notify_within_value, v_rule.notify_within_unit),
     jsonb_build_object('incident_type', new.incident_type, 'severity', new.severity,
                        'category_code', new.category_code,
                        'rule', v_rule.label, 'rule_verified', (v_rule.verified_at is not null)));

  perform public._notify_tenant_managers(new.tenant_id,
    format('Reportable incident — notify %s', upper(v_rule.regulator)),
    format('A reportable incident requires notification within %s %s. Open the regulatory queue.',
           v_rule.notify_within_value, v_rule.notify_within_unit),
    'error', '/regulatory-notifications');
  return new;
exception when others then
  raise warning '[tg_incident_regulatory_notification] incident %: %', new.id, sqlerrm;
  return new;
end; $$;

drop trigger if exists trg_incident_regulatory_notification on public.incidents;
create trigger trg_incident_regulatory_notification
  after insert or update of triage_status, program, became_aware_at on public.incidents
  for each row execute function public.tg_incident_regulatory_notification();

-- ---------------------------------------------------------------------------
-- 3. The s20 content gate: seven fields block SUBMISSION, never a draft save
-- ---------------------------------------------------------------------------
create or replace function public.tg_regnotif_s20_gate()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if new.status = 'submitted' and coalesce(old.status, '') <> 'submitted'
     and new.regulator = 'ndis_commission' and coalesce(new.kind, 'notify') = 'notify' then
    if not (
      coalesce(new.payload->'s20'->>'provider_details', '') <> '' and
      coalesce(new.payload->'s20'->>'description', '') <> '' and
      coalesce(new.payload->'s20'->>'impact_harm', '') <> '' and
      coalesce(new.payload->'s20'->>'immediate_actions', '') <> '' and
      coalesce(new.payload->'s20'->>'notifier_contact', '') <> '' and
      coalesce(new.payload->'s20'->>'when_where', '') <> '' and
      coalesce(new.payload->'s20'->>'persons_involved', '') <> ''
    ) then
      raise exception
        'The s20 notification needs all seven content fields before it can be marked submitted (draft saves are unrestricted): provider details, description, impact/harm, immediate actions, notifier contact, time/date/place, persons involved.'
        using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_regnotif_s20_gate on public.regulatory_notifications;
create trigger trg_regnotif_s20_gate
  before update on public.regulatory_notifications
  for each row execute function public.tg_regnotif_s20_gate();

-- ---------------------------------------------------------------------------
-- 4. The 60-business-day final report, where the Commissioner requires it
-- ---------------------------------------------------------------------------
create or replace function public.require_final_report(_notification_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); n public.regulatory_notifications; v_id uuid;
begin
  if v_uid is null or not (public.has_role(v_uid,'manager'::app_role)
        or public.has_role(v_uid,'company_admin'::app_role)
        or public.has_role(v_uid,'platform_admin'::app_role)) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  select * into n from public.regulatory_notifications where id = _notification_id;
  if n.id is null then raise exception 'notification not found'; end if;
  if not public.has_role(v_uid,'platform_admin'::app_role)
     and n.tenant_id <> public.get_user_tenant_id(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if n.kind <> 'notify' or n.status <> 'submitted' then
    raise exception 'a final report follows a SUBMITTED notification';
  end if;

  select id into v_id from public.regulatory_notifications
   where incident_id = n.incident_id and kind = 'final';
  if v_id is not null then return v_id; end if;

  -- 60 business days (Rules; mirrors RATES.clocks.finalReportBusinessDays),
  -- from when the Commissioner's requirement is recorded.
  insert into public.regulatory_notifications
    (tenant_id, incident_id, client_id, regulator, scheme, program, priority,
     status, kind, due_at, notify_within, payload)
  values
    (n.tenant_id, n.incident_id, n.client_id, n.regulator, n.scheme, n.program, n.priority,
     'pending', 'final',
     public.add_business_days(now(), 60, public.tenant_jurisdiction(n.tenant_id)),
     '60 business_days',
     jsonb_build_object('source_notification', n.id, 'required_recorded_by', v_uid))
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (n.tenant_id, v_uid, 'final_report_required', 'regulatory_notifications', v_id,
          jsonb_build_object('incident_id', n.incident_id, 'source_notification', n.id));

  perform public._notify_tenant_managers(n.tenant_id,
    'Final incident report required',
    'The Commissioner requires a final report — due in 60 business days. Open the regulatory queue.',
    'warning', '/regulatory-notifications');
  return v_id;
end $$;
revoke all on function public.require_final_report(uuid) from public, anon;
grant execute on function public.require_final_report(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
begin
  if position('became_aware_at' in
       lower(pg_get_functiondef('public.route_incident_to_regulator()'::regprocedure))) = 0 then
    raise exception 'incident routing does not anchor to awareness';
  end if;
  if position('became_aware_at' in
       lower(pg_get_functiondef('public.tg_incident_regulatory_notification()'::regprocedure))) = 0 then
    raise exception 'notification rows do not anchor to awareness';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'regulatory_notifications' and t.tgname = 'trg_regnotif_s20_gate') then
    raise exception 'the s20 submission gate is missing';
  end if;
end $$;
