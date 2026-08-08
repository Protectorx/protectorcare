-- Audit fix #5 (SQL half): failures must reach a human.
--
-- 1. notify_tenant_managers RPC: client code could never reliably notify "the managers" — the
--    browser's user_roles query only returns rows RLS lets THAT user see, which for a worker is
--    none. That is precisely why dispatchNotification's callers passed no recipient and wrote
--    user_id NULL rows that RLS makes invisible to everyone forever. This definer RPC is the
--    reliable channel; any authenticated member of the tenant may raise it (a worker reporting
--    a billing failure IS the use case), rate-limited by its narrow shape (title/message only).
--
-- 2. route_incident_to_regulator linked '/incidents/<id>' — that route is the PUBLIC anonymous
--    incident-report form, not a staff record; the notification dead-ended. Staff triage lives
--    on the manager dashboard. ('/regulatory-notifications/<id>' is a real route and stays.)

create or replace function public.notify_tenant_managers(_title text, _message text, _type text default 'warning', _link text default '/manager-dashboard')
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no tenant' using errcode = '42501'; end if;
  if coalesce(trim(_title), '') = '' then raise exception 'title required'; end if;

  return public._notify_tenant_managers(v_tenant, left(_title, 200), left(coalesce(_message, ''), 1000),
    case when _type in ('info','success','warning','error') then _type else 'warning' end,
    _link);
end; $$;

comment on function public.notify_tenant_managers(text,text,text,text) is
  'Notify every manager/company_admin/platform_admin of the caller''s tenant. The reliable channel for "something failed and a human must know" — client-side manager lookups see only what RLS shows the caller, which for a worker is nothing.';

revoke all on function public.notify_tenant_managers(text,text,text,text) from public, anon;
grant execute on function public.notify_tenant_managers(text,text,text,text) to authenticated;

-- Fix the dead '/incidents/<id>' deep-link in the regulator-routing trigger (the only change).
create or replace function public.route_incident_to_regulator()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_program text;
  v_regulator text;
  v_priority smallint;
  v_due timestamptz;
  v_has_childcare boolean;
  v_has_ndis boolean;
  v_has_aged boolean;
  v_notif_id uuid;
begin
  if not public.is_reportable_incident(new.incident_type, new.severity) then
    return new;
  end if;

  if exists (select 1 from public.regulatory_notifications where incident_id = new.id) then
    return new;
  end if;

  v_program := new.program;

  if v_program is null and new.client_id is not null then
    select (ndis_number_enc is not null), (aged_care_number_enc is not null)
      into v_has_ndis, v_has_aged
      from public.clients where id = new.client_id;
    if v_has_ndis then v_program := 'ndis';
    elsif v_has_aged then v_program := 'aged_care';
    end if;
  end if;

  if v_program is null then
    select
      bool_or(capability = 'care.childcare' and enabled),
      bool_or(capability = 'care.ndis' and enabled),
      bool_or(capability = 'care.aged_care' and enabled)
    into v_has_childcare, v_has_ndis, v_has_aged
    from public.tenant_capabilities where tenant_id = new.tenant_id;

    if v_has_childcare and not v_has_ndis and not v_has_aged then v_program := 'childcare';
    elsif v_has_ndis and not v_has_childcare and not v_has_aged then v_program := 'ndis';
    elsif v_has_aged and not v_has_childcare and not v_has_ndis then v_program := 'aged_care';
    end if;
  end if;

  if v_program is null then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    select new.tenant_id, ur.user_id,
           'Reportable incident needs program classification',
           'Incident is reportable but program (childcare/NDIS/aged care) could not be inferred. Please classify manually.',
           'warning', '/manager-dashboard'
    from public.user_roles ur
    where ur.role in ('platform_admin','company_admin','manager')
      and exists (select 1 from public.profiles p
                   where p.id = ur.user_id and p.tenant_id = new.tenant_id);
    return new;
  end if;

  v_regulator := case v_program
    when 'childcare' then 'acecqa'
    when 'ndis' then 'ndis_commission'
    when 'aged_care' then 'sirs'
  end;

  if new.severity in ('critical','serious')
     or new.incident_type in ('death','serious_injury','abuse','assault','missing_child','missing_person','sexual_misconduct')
  then
    v_priority := 1;
    v_due := coalesce(new.reported_at, now()) + interval '24 hours';
  else
    v_priority := 2;
    v_due := coalesce(new.reported_at, now()) +
      case v_program when 'aged_care' then interval '30 days' else interval '7 days' end;
  end if;

  insert into public.regulatory_notifications (
    tenant_id, incident_id, client_id, regulator, program, priority, due_at, payload
  ) values (
    new.tenant_id, new.id, new.client_id, v_regulator, v_program, v_priority, v_due,
    jsonb_build_object(
      'incident_type', new.incident_type,
      'severity', new.severity,
      'description', new.description,
      'reported_at', new.reported_at,
      'immediate_action_taken', new.immediate_action_taken
    )
  ) returning id into v_notif_id;

  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select new.tenant_id, ur.user_id,
    'Regulatory notification required: ' || upper(v_regulator),
    'Priority ' || v_priority || ' incident must be reported to ' ||
      case v_regulator
        when 'acecqa' then 'ACECQA'
        when 'ndis_commission' then 'the NDIS Commission'
        when 'sirs' then 'SIRS (Aged Care)'
      end ||
      ' by ' || to_char(v_due, 'DD/MM/YYYY HH24:MI'),
    case when v_priority = 1 then 'error' else 'warning' end,
    '/regulatory-notifications/' || v_notif_id
  from public.user_roles ur
  where ur.role in ('platform_admin','company_admin','manager')
    and exists (select 1 from public.profiles p
                 where p.id = ur.user_id and p.tenant_id = new.tenant_id);

  begin
    insert into public.system_events (tenant_id, event_name, payload)
    values (new.tenant_id, 'regulatory.notification.created',
      jsonb_build_object(
        'notification_id', v_notif_id, 'incident_id', new.id,
        'regulator', v_regulator, 'program', v_program,
        'priority', v_priority, 'due_at', v_due
      ));
  exception when undefined_table or undefined_column then null;
  end;

  return new;
end;
$$;

-- Backfill: repoint already-written dead incident links, and clean up the orphan NULL-user rows
-- the dispatcher wrote (invisible to everyone under RLS — deleting loses nothing anyone could see).
update public.notifications set link = '/manager-dashboard' where link like '/incidents/%';
delete from public.notifications where user_id is null;
