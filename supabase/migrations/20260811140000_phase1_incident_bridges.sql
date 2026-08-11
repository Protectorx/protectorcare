-- Coordinator Portal — PHASE 1 (slice 2 of 2): bridge the incident capture points that never
-- reached `incidents`, so they can actually be routed to a regulator.
--
-- The gap this closes is the most serious one found in the audit: ShiftCompletionWizard captures
-- has_incident / incident_behavioural / incident_medication / incident_environmental into
-- `shift_compliance_records`, and there was ZERO `INSERT INTO public.incidents` anywhere in the
-- database layer. So the place a worker is most likely to report something was a dead end for
-- regulatory routing — a reportable incident could be recorded at shift completion and never reach
-- the NDIS Commission or ACQSC.
--
-- Design decision (deliberate): the bridge does NOT invent a severity or a reportable category. The
-- wizard captures booleans and free text, not a clinical severity, so guessing one would either spam
-- regulators (if it guessed high) or hide a reportable incident (if it guessed low). Instead each
-- flagged channel becomes an incident with a neutral severity, flagged requires_review, with managers
-- notified to classify it. Because Phase 1's router is a BEFORE INSERT OR UPDATE trigger, the moment a
-- human sets the real type/severity the incident is re-routed and a regulator deadline is computed.

-- ---------------------------------------------------------------------------
-- 1. Provenance + idempotency on incidents
-- ---------------------------------------------------------------------------
alter table public.incidents
  add column if not exists source text not null default 'manual',
  add column if not exists source_compliance_record_id uuid references public.shift_compliance_records(id) on delete set null,
  add column if not exists source_channel text,
  add column if not exists source_submission_id uuid references public.form_submissions(id) on delete set null;

comment on column public.incidents.source is
  'Where the incident came from: manual | shift_completion | public_form. Lets the compliance team see which capture points are actually being used.';

-- One incident per (compliance record, channel) — re-saving a shift completion must not duplicate.
create unique index if not exists incidents_from_compliance_channel_uidx
  on public.incidents (source_compliance_record_id, source_channel)
  where source_compliance_record_id is not null;

create unique index if not exists incidents_from_submission_uidx
  on public.incidents (source_submission_id)
  where source_submission_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Shift-completion -> incidents bridge
-- ---------------------------------------------------------------------------
create or replace function public.tg_bridge_shift_compliance_incidents()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_ch record;
  v_new_id uuid;
  v_created int := 0;
  v_shift record;
begin
  -- Only bridge once the completion is actually recorded.
  if new.client_id is null then return new; end if;

  select cs.shift_date, cs.employee_id into v_shift
  from public.client_shifts cs where cs.id = new.shift_id;

  for v_ch in
    select * from (values
      ('general',       coalesce(new.has_incident, false),            new.incident_description,        'other'),
      ('behavioural',   coalesce(new.incident_behavioural, false),    new.incident_behavioural_desc,   'behavioural'),
      ('medication',    coalesce(new.incident_medication, false),     new.incident_medication_desc,    'medication'),
      ('environmental', coalesce(new.incident_environmental, false),  new.incident_environmental_desc, 'environmental')
    ) as t(channel, flagged, descr, incident_type)
  loop
    continue when not v_ch.flagged;
    -- Idempotent: skip if this channel already produced an incident for this record.
    continue when exists (
      select 1 from public.incidents i
      where i.source_compliance_record_id = new.id and i.source_channel = v_ch.channel);

    begin
      insert into public.incidents
        (tenant_id, client_id, shift_id, employee_id, incident_type, severity, description,
         reported_at, occurred_at, requires_review, source, source_compliance_record_id, source_channel,
         immediate_action_taken)
      values
        (new.tenant_id, new.client_id, new.shift_id, coalesce(new.employee_id, v_shift.employee_id),
         v_ch.incident_type,
         -- Neutral severity: the wizard records no severity, so this must be classified by a human.
         'medium',
         coalesce(nullif(btrim(v_ch.descr), ''),
                  format('%s incident flagged at shift completion (no description entered).', initcap(v_ch.channel))),
         coalesce(new.completed_at, now()),
         coalesce(v_shift.shift_date::timestamptz, new.completed_at, now()),
         true,
         'shift_completion', new.id, v_ch.channel,
         nullif(btrim(new.immediate_risks_notes), ''))
      returning id into v_new_id;
      v_created := v_created + 1;
    exception when others then
      -- Never fail a shift completion because the bridge could not write; alert instead.
      raise warning '[bridge_shift_compliance_incidents] record % channel %: %', new.id, v_ch.channel, sqlerrm;
    end;
  end loop;

  if v_created > 0 then
    perform public._notify_tenant_managers(new.tenant_id,
      'Incident reported at shift completion — needs classification',
      format('%s incident record(s) were created from a shift completion. They are recorded with a neutral severity and MUST be classified (type + severity) so any regulator deadline can be calculated.', v_created),
      'error', '/client-management');
  end if;

  return new;
end; $$;

comment on function public.tg_bridge_shift_compliance_incidents() is
  'Creates public.incidents rows from the incident channels captured at shift completion (general / behavioural / medication / environmental). Idempotent per (compliance record, channel). Deliberately does NOT invent a severity or reportable category — records are flagged requires_review with a neutral severity so a human classifies them, at which point the Phase 1 router re-routes and computes the regulator deadline. Never blocks the shift completion.';

drop trigger if exists bridge_shift_compliance_incidents on public.shift_compliance_records;
create trigger bridge_shift_compliance_incidents
  after insert or update of has_incident, incident_behavioural, incident_medication,
                            incident_environmental, completed_at, status
  on public.shift_compliance_records
  for each row execute function public.tg_bridge_shift_compliance_incidents();

-- ---------------------------------------------------------------------------
-- 3. Public incident submission -> incidents (operator action, not automatic)
-- ---------------------------------------------------------------------------
-- A public report cannot become an incident automatically: incidents.client_id is NOT NULL and a
-- public form does not reliably identify a participant. So this is an explicit staff action that
-- names the client and classifies the incident — mirroring convert_submission_to_client.
create or replace function public.convert_submission_to_incident(
  _submission_id uuid,
  _client_id uuid,
  _incident_type text,
  _severity text default 'medium'
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_sub public.form_submissions; v_id uuid; v_desc text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;

  select * into v_sub from public.form_submissions where id = _submission_id;
  if v_sub.id is null then raise exception 'submission not found'; end if;
  if v_sub.tenant_id is not null and v_sub.tenant_id <> v_tenant then raise exception 'not_authorised'; end if;

  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant) then
    raise exception 'client_id % is not in your tenant', _client_id;
  end if;

  if exists (select 1 from public.incidents where source_submission_id = _submission_id) then
    select id into v_id from public.incidents where source_submission_id = _submission_id;
    return v_id;   -- idempotent
  end if;

  v_desc := coalesce(
    nullif(btrim(v_sub.payload->>'description'), ''),
    nullif(btrim(v_sub.payload->>'details'), ''),
    nullif(btrim(v_sub.payload->>'note'), ''),
    'Incident reported via the public form (no description provided).');

  insert into public.incidents
    (tenant_id, client_id, incident_type, severity, description, reported_at, requires_review,
     source, source_submission_id)
  values
    (v_tenant, _client_id, _incident_type, _severity, v_desc,
     coalesce(v_sub.created_at, now()), true, 'public_form', _submission_id)
  returning id into v_id;

  update public.form_submissions set status = 'approved', updated_at = now() where id = _submission_id;

  begin
    insert into public.submission_events (tenant_id, submission_id, event_type, actor, detail)
    values (coalesce(v_sub.tenant_id, v_tenant), _submission_id, 'converted_to_incident',
            coalesce(v_uid::text,'staff'), jsonb_build_object('incident_id', v_id, 'client_id', _client_id));
  exception when others then null;
  end;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'submission_converted_to_incident', 'incident', v_id,
          jsonb_build_object('submission_id', _submission_id, 'client_id', _client_id,
                             'incident_type', _incident_type, 'severity', _severity));
  return v_id;
end; $$;

comment on function public.convert_submission_to_incident(uuid,uuid,text,text) is
  'Staff action converting a public incident submission into a first-class incident, so it enters regulator routing. Requires an explicit client (incidents.client_id is NOT NULL and a public form does not reliably identify a participant) and a classification. Idempotent per submission.';

revoke all on function public.convert_submission_to_incident(uuid,uuid,text,text) from public, anon;
grant execute on function public.convert_submission_to_incident(uuid,uuid,text,text) to authenticated, service_role;
