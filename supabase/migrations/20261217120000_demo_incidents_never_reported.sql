-- A demo incident is never reported to a regulator.
--
-- The demo seed's sample incidents (is_demo_data = true, written by seed-demo-data's "load" and by onboarding's
-- "start with sample data") record no real person or event, and the schema already treats them so:
-- tg_retention_no_delete lets them be deleted (20261021100000), tg_incident_notify_family alerts no family about
-- them, and tg_workflow_event starts no workflow for demo rows. The regulator path did not. In an organisation with
-- exactly one care programme switched on (every onboarding on the free plan, which has one), the sample "behaviour"
-- incident (high severity) was routed: a pending reportable-incident notification was filed for the NDIS
-- Commission, chased by the deadline escalation as it fell due, the managers were told "Reportable incident -
-- notify NDIS_COMMISSION", and because that notification is kept for its retention period, every later "Clear demo
-- data" was refused (step "incidents"). In an organisation with no single programme the managers were told
-- "Reportable incident needs triage" instead, which "Clear demo data" left behind.
--
-- Now a demo incident is never routed: route_incident_to_regulator marks it 'not_required' (no programme inferred,
-- no clock), and the two notifiers do nothing for it. A real incident is routed exactly as before. This cannot be
-- used to keep a real incident from a regulator: is_demo_data is fixed when an incident is created, and only the
-- demo seed (the service role) may create a demo one (tg_demo_flag_fixed, 20261021100000 and 20261023100000).
--
-- Not changed: a demo incident routed before this migration keeps its regulator notification, which is kept for its
-- retention period; "Clear demo data" stays refused for that organisation until the notification is removed
-- through the retention job.

-- 1. Routing: each function as it stood (20261207100000), with the demo guard first.
create or replace function public.route_incident_to_regulator()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_program text; v_priority smallint; v_due timestamptz;
  v_rule public.regulator_rules; v_cat public.incident_categories;
  v_programs text[]; v_plan uuid; v_class uuid; v_reason text;
  v_reportable boolean := false; v_caps int;
begin
  -- Demo sample incidents record no real event: never reportable (see 20261217120000).
  if coalesce(new.is_demo_data, false) then
    new.triage_status := 'not_required';
    new.triage_reason := null;
    return new;
  end if;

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
        and tc.capability in ('care.ndis','care.aged_care');
    if v_caps = 1 then
      select case tc.capability when 'care.ndis' then 'ndis'
                                when 'care.aged_care' then 'aged_care' end
        into v_program
      from public.tenant_capabilities tc
      where tc.tenant_id = new.tenant_id and tc.enabled = true
        and tc.capability in ('care.ndis','care.aged_care');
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

-- 2. The regulator notification (as it stood, 20260906210000), never for a demo incident.
create or replace function public.tg_incident_regulatory_notification()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_rule public.regulator_rules;
begin
  if new.triage_status <> 'routed' or new.program is null or coalesce(new.is_demo_data, false) then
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

-- 3. The managers' triage alert (as it stood, 20260811130000), never for a demo incident.
create or replace function public.tg_incident_triage_notify()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if new.triage_status = 'needs_triage' and not coalesce(new.is_demo_data, false)
     and (tg_op = 'INSERT' or coalesce(old.triage_status,'') <> 'needs_triage') then
    perform public._notify_tenant_managers(new.tenant_id,
      'Reportable incident needs triage — NOT yet routed',
      format('A reportable incident could not be tied to a programme (%s). It will NOT be reported to any regulator until a human confirms the programme.',
             coalesce(new.triage_reason,'reason unrecorded')),
      'error', '/regulatory-notifications');
  end if;
  return new;
exception when others then return new;
end; $$;
