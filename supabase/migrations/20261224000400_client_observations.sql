-- P03: clinical observation charts (vitals, blood glucose, bowel, fluid balance, weight).
--
-- A worker records observations from the phone while completing a shift; staff and the client's coordinator record
-- them from the web, see the trends and set, per client, which charts are kept and the ranges that raise an alert.
--
--   * client_observations: one row per reading of one kind. Typed value columns, each with its range; a row holds
--     only its kind's values. A wrong reading is marked "entered in error" (with a reason), never deleted or edited:
--     a worker's corrected reading on the same shift marks the earlier one entered in error and adds a new row. The
--     thresholds the reading breached when it was recorded are kept on the row (breaches), and the breaches already
--     alerted (alerted_breaches), so a retried submit does not alert twice. Both tables carry the row audit
--     (tg_audit_row), so a change of thresholds is on record too.
--   * client_observation_settings: per client, the active charts (what the phone asks for) and min / max thresholds.
--     There are no built-in default ranges: staff set them from the client's health plan, and a chart with no
--     threshold raises no alert.
--
-- Who sees what: staff and office readers read the organisation's observations, the client's assigned coordinator
-- that client's, and a worker those of a client they are rostered or assigned to (is_my_client). No client
-- role writes either table directly: the phone uses worker_mobile_observation_chart / worker_mobile_record_observations
-- (session token, like the other worker_mobile_* calls; worker_mobile_complete_shift is unchanged and the phone calls
-- the recording function just before it), and the web uses observation_record, observation_void and
-- observation_settings_save.
--
-- Alerts: when a reading breaches a threshold, the organisation's managers and the client's assigned coordinators
-- are notified once for that breach (not the person who recorded it from the web).

-- ---- 1. tables ------------------------------------------------------------------------------------------------------
create table if not exists public.client_observations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  kind text not null constraint client_observations_kind_ck
    check (kind in ('vitals', 'glucose', 'bowel', 'fluid', 'weight')),
  observed_at timestamptz not null,
  source text not null constraint client_observations_source_ck check (source in ('worker_mobile', 'web')),
  shift_id uuid,
  employee_id uuid,
  recorded_by uuid,
  -- vitals
  systolic smallint constraint client_observations_systolic_ck check (systolic between 40 and 300),
  diastolic smallint constraint client_observations_diastolic_ck check (diastolic between 20 and 200),
  pulse smallint constraint client_observations_pulse_ck check (pulse between 20 and 250),
  resp_rate smallint constraint client_observations_resp_rate_ck check (resp_rate between 4 and 80),
  temperature numeric(3,1) constraint client_observations_temperature_ck check (temperature between 30.0 and 45.0),
  spo2 smallint constraint client_observations_spo2_ck check (spo2 between 50 and 100),
  -- blood glucose (mmol/L)
  bgl numeric(3,1) constraint client_observations_bgl_ck check (bgl between 0.5 and 40.0),
  bgl_timing text constraint client_observations_bgl_timing_ck
    check (bgl_timing in ('fasting', 'before_meal', 'after_meal', 'bedtime', 'other')),
  -- bowel
  bowel_opened boolean,
  bristol_type smallint constraint client_observations_bristol_type_ck check (bristol_type between 1 and 7),
  -- fluid balance (ml over the shift)
  fluid_in_ml integer constraint client_observations_fluid_in_ml_ck check (fluid_in_ml between 0 and 10000),
  fluid_out_ml integer constraint client_observations_fluid_out_ml_ck check (fluid_out_ml between 0 and 10000),
  -- weight (kg)
  weight_kg numeric(4,1) constraint client_observations_weight_kg_ck check (weight_kg between 1.0 and 400.0),
  note text constraint client_observations_note_ck check (length(note) <= 1000),
  breaches text[] not null default '{}',
  alerted_breaches text[] not null default '{}',
  status text not null default 'recorded' constraint client_observations_status_ck
    check (status in ('recorded', 'entered_in_error')),
  voided_by uuid,
  voided_at timestamptz,
  void_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- a row holds only its own kind's values, and at least the values that make it that kind
  constraint client_observations_shape_ck check (
    case kind
      when 'vitals' then coalesce(systolic, diastolic, pulse, resp_rate, spo2) is not null or temperature is not null
      when 'glucose' then bgl is not null
      when 'bowel' then bowel_opened is not null and (bowel_opened or bristol_type is null)
      when 'fluid' then coalesce(fluid_in_ml, fluid_out_ml) is not null
      when 'weight' then weight_kg is not null
    end
    and (kind = 'vitals' or (coalesce(systolic, diastolic, pulse, resp_rate, spo2) is null and temperature is null))
    and (kind = 'glucose' or (bgl is null and bgl_timing is null))
    and (kind = 'bowel' or (bowel_opened is null and bristol_type is null))
    and (kind = 'fluid' or coalesce(fluid_in_ml, fluid_out_ml) is null)
    and (kind = 'weight' or weight_kg is null)),
  constraint client_observations_bp_ck check (systolic is null or diastolic is null or diastolic < systolic),
  constraint client_observations_source_people_ck check (
    (source = 'worker_mobile' and employee_id is not null and shift_id is not null)
    or (source = 'web' and recorded_by is not null)),
  constraint client_observations_void_ck check (
    (status = 'recorded' and voided_by is null and voided_at is null and void_reason is null)
    or (status = 'entered_in_error' and voided_at is not null and length(btrim(void_reason)) >= 5))
);

-- one reading of each kind per shift from the phone: a retried submit updates it instead of adding another
create unique index if not exists client_observations_shift_kind_uq
  on public.client_observations (shift_id, kind) where shift_id is not null and status = 'recorded';
create index if not exists client_observations_chart_idx on public.client_observations (client_id, kind, observed_at desc);
create index if not exists client_observations_tenant_idx on public.client_observations (tenant_id, observed_at desc);

comment on table public.client_observations is
  'Clinical observations (vitals, blood glucose, bowel, fluid balance, weight), one row per reading of one kind. Written only through the observation functions; a wrong reading is marked entered_in_error, never deleted.';
comment on column public.client_observations.shift_id is 'The shift it was recorded on from the phone (a plain id: the reading outlives the shift).';
comment on column public.client_observations.employee_id is 'The worker who recorded it from the phone (a plain id).';
comment on column public.client_observations.recorded_by is 'The login that recorded it from the web (a plain id).';
comment on column public.client_observations.breaches is 'The client''s thresholds this reading was outside of when it was recorded, e.g. {systolic_high}.';
comment on column public.client_observations.alerted_breaches is 'The breaches already alerted, so a retried submit does not alert again.';

create table if not exists public.client_observation_settings (
  client_id uuid primary key references public.clients(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  charts text[] not null default '{}' constraint client_observation_settings_charts_ck
    check (charts <@ array['vitals', 'glucose', 'bowel', 'fluid', 'weight']::text[]),
  systolic_min smallint check (systolic_min between 40 and 300),
  systolic_max smallint check (systolic_max between 40 and 300),
  diastolic_min smallint check (diastolic_min between 20 and 200),
  diastolic_max smallint check (diastolic_max between 20 and 200),
  pulse_min smallint check (pulse_min between 20 and 250),
  pulse_max smallint check (pulse_max between 20 and 250),
  resp_rate_min smallint check (resp_rate_min between 4 and 80),
  resp_rate_max smallint check (resp_rate_max between 4 and 80),
  temperature_min numeric(3,1) check (temperature_min between 30.0 and 45.0),
  temperature_max numeric(3,1) check (temperature_max between 30.0 and 45.0),
  spo2_min smallint check (spo2_min between 50 and 100),
  bgl_min numeric(3,1) check (bgl_min between 0.5 and 40.0),
  bgl_max numeric(3,1) check (bgl_max between 0.5 and 40.0),
  weight_min numeric(4,1) check (weight_min between 1.0 and 400.0),
  weight_max numeric(4,1) check (weight_max between 1.0 and 400.0),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  constraint client_observation_settings_order_ck check (
    (systolic_min is null or systolic_max is null or systolic_min < systolic_max)
    and (diastolic_min is null or diastolic_max is null or diastolic_min < diastolic_max)
    and (pulse_min is null or pulse_max is null or pulse_min < pulse_max)
    and (resp_rate_min is null or resp_rate_max is null or resp_rate_min < resp_rate_max)
    and (temperature_min is null or temperature_max is null or temperature_min < temperature_max)
    and (bgl_min is null or bgl_max is null or bgl_min < bgl_max)
    and (weight_min is null or weight_max is null or weight_min < weight_max))
);
create index if not exists client_observation_settings_tenant_idx on public.client_observation_settings (tenant_id);

comment on column public.client_observation_settings.client_id is
  'The client (the key). The row audit records it in old_data / new_data; its entity_id is empty, as the table has no id column.';
comment on table public.client_observation_settings is
  'Per client: the observation charts kept (what the phone asks for) and the min / max thresholds that raise an alert. Set by staff or the client''s coordinator; no built-in defaults.';
comment on column public.client_observation_settings.updated_by is 'The login that last saved the settings (a plain id).';

-- ---- 2. breaches ----------------------------------------------------------------------------------------------------
-- The thresholds a reading is outside of, by name ({systolic_high, spo2_low}); none for a chart with no threshold.
create or replace function public._observation_breaches(o public.client_observations, s public.client_observation_settings)
returns text[]
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(array_agg(b order by b), '{}'::text[])
    from (values
      (case when o.systolic < s.systolic_min then 'systolic_low' when o.systolic > s.systolic_max then 'systolic_high' end),
      (case when o.diastolic < s.diastolic_min then 'diastolic_low' when o.diastolic > s.diastolic_max then 'diastolic_high' end),
      (case when o.pulse < s.pulse_min then 'pulse_low' when o.pulse > s.pulse_max then 'pulse_high' end),
      (case when o.resp_rate < s.resp_rate_min then 'resp_rate_low' when o.resp_rate > s.resp_rate_max then 'resp_rate_high' end),
      (case when o.temperature < s.temperature_min then 'temperature_low' when o.temperature > s.temperature_max then 'temperature_high' end),
      (case when o.spo2 < s.spo2_min then 'spo2_low' end),
      (case when o.bgl < s.bgl_min then 'bgl_low' when o.bgl > s.bgl_max then 'bgl_high' end),
      (case when o.weight_kg < s.weight_min then 'weight_low' when o.weight_kg > s.weight_max then 'weight_high' end)
    ) v(b)
   where b is not null
$$;
revoke all on function public._observation_breaches(public.client_observations, public.client_observation_settings) from public, anon, authenticated;

-- ---- 3. guards ------------------------------------------------------------------------------------------------------
create or replace function public.tg_client_observation_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare v_client_tenant uuid; v_settings public.client_observation_settings;
begin
  if tg_op = 'DELETE' then
    -- a reading goes only with its client or organisation (the foreign-key cascade, which runs after that row is
    -- gone), and only when staff or the server deletes it
    if exists (select 1 from public.clients c where c.id = old.client_id)
       and exists (select 1 from public.tenants t where t.id = old.tenant_id) then
      raise exception 'an observation is kept: mark it entered in error instead' using errcode = '55000';
    end if;
    if auth.uid() is not null and not public.is_tenant_staff(auth.uid()) then
      raise exception 'only a manager or administrator deletes a client with observations' using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'recorded' or new.alerted_breaches <> '{}' then
      raise exception 'an observation starts as recorded, with nothing alerted' using errcode = '55000';
    end if;
    select c.tenant_id into v_client_tenant from public.clients c where c.id = new.client_id and c.deleted_at is null;
    if v_client_tenant is distinct from new.tenant_id then
      raise exception 'the client is not in this organisation' using errcode = '42501';
    end if;
    new.created_at := now();
  else
    if (new.id, new.tenant_id, new.client_id, new.kind, new.source, new.shift_id, new.employee_id, new.recorded_by, new.created_at)
       is distinct from
       (old.id, old.tenant_id, old.client_id, old.kind, old.source, old.shift_id, old.employee_id, old.recorded_by, old.created_at) then
      raise exception 'an observation keeps its client, kind, shift and recorder' using errcode = '55000';
    end if;
    if old.status = 'entered_in_error' then
      raise exception 'an observation marked entered in error does not change' using errcode = '55000';
    end if;
    if new.status = 'entered_in_error' then
      -- marking it in error changes nothing else
      if (new.observed_at, new.systolic, new.diastolic, new.pulse, new.resp_rate, new.temperature, new.spo2, new.bgl,
          new.bgl_timing, new.bowel_opened, new.bristol_type, new.fluid_in_ml, new.fluid_out_ml, new.weight_kg, new.note,
          new.breaches, new.alerted_breaches)
         is distinct from
         (old.observed_at, old.systolic, old.diastolic, old.pulse, old.resp_rate, old.temperature, old.spo2, old.bgl,
          old.bgl_timing, old.bowel_opened, old.bristol_type, old.fluid_in_ml, old.fluid_out_ml, old.weight_kg, old.note,
          old.breaches, old.alerted_breaches) then
        raise exception 'marking an observation entered in error changes nothing else' using errcode = '55000';
      end if;
      new.updated_at := now();
      return new;
    end if;
    -- a recorded reading's values and breaches never change (a correction is a new reading); only the alert record grows
    if (new.observed_at, new.systolic, new.diastolic, new.pulse, new.resp_rate, new.temperature, new.spo2, new.bgl,
        new.bgl_timing, new.bowel_opened, new.bristol_type, new.fluid_in_ml, new.fluid_out_ml, new.weight_kg, new.note,
        new.breaches)
       is distinct from
       (old.observed_at, old.systolic, old.diastolic, old.pulse, old.resp_rate, old.temperature, old.spo2, old.bgl,
        old.bgl_timing, old.bowel_opened, old.bristol_type, old.fluid_in_ml, old.fluid_out_ml, old.weight_kg, old.note,
        old.breaches) then
      raise exception 'a recorded observation does not change: record a new one and mark this one entered in error'
        using errcode = '55000';
    end if;
    if not (old.alerted_breaches <@ new.alerted_breaches) then
      raise exception 'an alert that was sent stays recorded' using errcode = '55000';
    end if;
    new.updated_at := now();
    return new;
  end if;

  -- INSERT: the breaches are the client's thresholds as they are now
  select * into v_settings from public.client_observation_settings s where s.client_id = new.client_id;
  new.breaches := case when v_settings.client_id is null then '{}'::text[]
                       else public._observation_breaches(new, v_settings) end;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.tg_client_observation_guard() from public, anon, authenticated;

drop trigger if exists trg_client_observation_guard on public.client_observations;
create trigger trg_client_observation_guard
  before insert or update or delete on public.client_observations
  for each row execute function public.tg_client_observation_guard();

create or replace function public.tg_client_observation_settings_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare v_client_tenant uuid;
begin
  if tg_op = 'UPDATE' and (new.client_id, new.tenant_id) is distinct from (old.client_id, old.tenant_id) then
    raise exception 'observation settings stay with their client' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    select c.tenant_id into v_client_tenant from public.clients c where c.id = new.client_id and c.deleted_at is null;
    if v_client_tenant is distinct from new.tenant_id then
      raise exception 'the client is not in this organisation' using errcode = '42501';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.tg_client_observation_settings_guard() from public, anon, authenticated;

drop trigger if exists trg_client_observation_settings_guard on public.client_observation_settings;
create trigger trg_client_observation_settings_guard
  before insert or update on public.client_observation_settings
  for each row execute function public.tg_client_observation_settings_guard();

create or replace function public.tg_client_observation_no_truncate()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  raise exception 'clinical observations are kept: % cannot be truncated', tg_table_name using errcode = '55000';
end $$;
revoke all on function public.tg_client_observation_no_truncate() from public, anon, authenticated;

drop trigger if exists trg_client_observations_no_truncate on public.client_observations;
create trigger trg_client_observations_no_truncate
  before truncate on public.client_observations
  for each statement execute function public.tg_client_observation_no_truncate();

-- ---- 4. who sees what -----------------------------------------------------------------------------------------------
alter table public.client_observations enable row level security;
alter table public.client_observation_settings enable row level security;

revoke all on table public.client_observations from public, anon, authenticated, service_role;
revoke all on table public.client_observation_settings from public, anon, authenticated, service_role;
grant select on table public.client_observations to authenticated;
grant select on table public.client_observation_settings to authenticated;
grant select, insert, update, delete on table public.client_observations to service_role;
grant select, insert, update, delete on table public.client_observation_settings to service_role;

drop policy if exists client_observations_read on public.client_observations;
create policy client_observations_read on public.client_observations for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and ((select public.is_tenant_staff(auth.uid()))
              or (select public._worker_scope_office_reader())
              or public._is_client_coordinator(client_id)
              or public.is_my_client(client_id)));
comment on policy client_observations_read on public.client_observations is
  'Staff and office readers read the organisation''s observations, the client''s assigned coordinator that client''s, and a worker those of a client they are rostered or assigned to.';

drop policy if exists client_observation_settings_read on public.client_observation_settings;
create policy client_observation_settings_read on public.client_observation_settings for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and ((select public.is_tenant_staff(auth.uid()))
              or (select public._worker_scope_office_reader())
              or public._is_client_coordinator(client_id)
              or public.is_my_client(client_id)));
comment on policy client_observation_settings_read on public.client_observation_settings is
  'Readable by whoever reads the client''s observations (client_observations_read).';

-- ---- 5. reading the input -------------------------------------------------------------------------------------------
-- One observation from JSON: {kind, observed_at?, note?, <the kind's fields>}. Unknown fields, a value that is not a
-- number, or one out of range are refused with a message the phone can show (22023).
create or replace function public._observation_from_json(_v jsonb)
returns public.client_observations
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  r public.client_observations; k text; v_allowed text[]; v_field record;
begin
  if _v is null or jsonb_typeof(_v) <> 'object' then
    raise exception 'an observation is a JSON object' using errcode = '22023';
  end if;
  r.kind := _v->>'kind';
  v_allowed := case r.kind
    when 'vitals' then array['systolic', 'diastolic', 'pulse', 'resp_rate', 'temperature', 'spo2']
    when 'glucose' then array['bgl', 'bgl_timing']
    when 'bowel' then array['bowel_opened', 'bristol_type']
    when 'fluid' then array['fluid_in_ml', 'fluid_out_ml']
    when 'weight' then array['weight_kg'] end;
  if v_allowed is null then
    raise exception 'unknown observation kind: %', coalesce(r.kind, '(none)') using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(_v) loop
    if not (k = any (v_allowed || array['kind', 'observed_at', 'note'])) then
      raise exception '% is not a % field', k, r.kind using errcode = '22023';
    end if;
  end loop;
  begin
    r.systolic := nullif(_v->>'systolic', '')::smallint;
    r.diastolic := nullif(_v->>'diastolic', '')::smallint;
    r.pulse := nullif(_v->>'pulse', '')::smallint;
    r.resp_rate := nullif(_v->>'resp_rate', '')::smallint;
    r.temperature := round(nullif(_v->>'temperature', '')::numeric, 1);
    r.spo2 := nullif(_v->>'spo2', '')::smallint;
    r.bgl := round(nullif(_v->>'bgl', '')::numeric, 1);
    r.bristol_type := nullif(_v->>'bristol_type', '')::smallint;
    r.bowel_opened := nullif(_v->>'bowel_opened', '')::boolean;
    r.fluid_in_ml := nullif(_v->>'fluid_in_ml', '')::integer;
    r.fluid_out_ml := nullif(_v->>'fluid_out_ml', '')::integer;
    r.weight_kg := round(nullif(_v->>'weight_kg', '')::numeric, 1);
    r.observed_at := nullif(_v->>'observed_at', '')::timestamptz;
  exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format
                 or datetime_field_overflow then
    raise exception 'an observation value is not a valid number, yes/no or time' using errcode = '22023';
  end;
  r.bgl_timing := nullif(btrim(_v->>'bgl_timing'), '');
  if r.bgl_timing is not null and r.bgl_timing not in ('fasting', 'before_meal', 'after_meal', 'bedtime', 'other') then
    raise exception 'blood glucose timing is fasting, before_meal, after_meal, bedtime or other' using errcode = '22023';
  end if;
  r.note := nullif(btrim(_v->>'note'), '');
  if length(r.note) > 1000 then
    raise exception 'an observation note is at most 1000 characters' using errcode = '22023';
  end if;
  for v_field in
    select * from (values
      ('systolic', 'systolic blood pressure', r.systolic::numeric, 40::numeric, 300::numeric),
      ('diastolic', 'diastolic blood pressure', r.diastolic::numeric, 20, 200),
      ('pulse', 'pulse', r.pulse::numeric, 20, 250),
      ('resp_rate', 'respiratory rate', r.resp_rate::numeric, 4, 80),
      ('temperature', 'temperature', r.temperature, 30.0, 45.0),
      ('spo2', 'oxygen saturation', r.spo2::numeric, 50, 100),
      ('bgl', 'blood glucose', r.bgl, 0.5, 40.0),
      ('bristol_type', 'Bristol stool type', r.bristol_type::numeric, 1, 7),
      ('fluid_in_ml', 'fluid in', r.fluid_in_ml::numeric, 0, 10000),
      ('fluid_out_ml', 'fluid out', r.fluid_out_ml::numeric, 0, 10000),
      ('weight_kg', 'weight', r.weight_kg, 1.0, 400.0)) f(name, label, val, lo, hi)
     where val is not null and (val < lo or val > hi)
  loop
    raise exception '% must be between % and %', v_field.label, v_field.lo, v_field.hi using errcode = '22023';
  end loop;
  if r.systolic is not null and r.diastolic is not null and r.diastolic >= r.systolic then
    raise exception 'diastolic blood pressure must be lower than systolic' using errcode = '22023';
  end if;
  if r.kind = 'vitals' and coalesce(r.systolic, r.diastolic, r.pulse, r.resp_rate, r.spo2) is null and r.temperature is null
     or r.kind = 'glucose' and r.bgl is null
     or r.kind = 'bowel' and r.bowel_opened is null
     or r.kind = 'fluid' and coalesce(r.fluid_in_ml, r.fluid_out_ml) is null
     or r.kind = 'weight' and r.weight_kg is null then
    raise exception 'a % observation needs a value', r.kind using errcode = '22023';
  end if;
  if r.kind = 'bowel' and not r.bowel_opened and r.bristol_type is not null then
    raise exception 'a Bristol stool type goes with a bowel motion' using errcode = '22023';
  end if;
  return r;
end $$;
revoke all on function public._observation_from_json(jsonb) from public, anon, authenticated;

-- Alert the managers and the client's assigned coordinators about a reading's new breaches, once: records them as
-- alerted. Returns how many people were notified.
create or replace function public._observation_alert(_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare o public.client_observations; v_client text; v_new text[]; v_title text; v_msg text; v_n int := 0; v_rows int;
begin
  select * into o from public.client_observations where id = _id for update;
  if o.id is null or o.status <> 'recorded' then return 0; end if;
  select coalesce(array_agg(b order by b), '{}'::text[]) into v_new
    from unnest(o.breaches) b where not (b = any (o.alerted_breaches));
  if cardinality(v_new) = 0 then return 0; end if;
  select c.name into v_client from public.clients c where c.id = o.client_id;
  v_title := 'Observation outside ' || coalesce(v_client, 'the client') || '''s range';
  v_msg := format('%s %s at %s: %s.',
    case o.kind when 'vitals' then 'Vital signs' when 'glucose' then 'Blood glucose' when 'weight' then 'Weight'
                else initcap(o.kind) end,
    nullif(concat_ws(', ',
      case when o.systolic is not null or o.diastolic is not null
           then 'BP ' || coalesce(o.systolic::text, '?') || '/' || coalesce(o.diastolic::text, '?') end,
      case when o.pulse is not null then 'pulse ' || o.pulse end,
      case when o.resp_rate is not null then 'resp ' || o.resp_rate end,
      case when o.temperature is not null then 'temp ' || o.temperature || ' C' end,
      case when o.spo2 is not null then 'SpO2 ' || o.spo2 || '%' end,
      case when o.bgl is not null then o.bgl || ' mmol/L' end,
      case when o.weight_kg is not null then o.weight_kg || ' kg' end), ''),
    to_char(o.observed_at at time zone coalesce(public.tenant_tz(o.tenant_id), 'Australia/Sydney'), 'DD Mon HH24:MI'),
    array_to_string(array(select replace(replace(replace(b, '_high', ' high'), '_low', ' low'), '_', ' ') from unnest(v_new) b), ', '));
  -- the managers (as _notify_tenant_managers picks them) but not the login that recorded it
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select distinct o.tenant_id, ur.user_id, v_title, v_msg, 'warning', '/client-management?tab=observations&client=' || o.client_id
    from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
   where pr.tenant_id = o.tenant_id
     and ur.role in ('manager'::public.app_role, 'company_admin'::public.app_role, 'platform_admin'::public.app_role)
     and ur.user_id is distinct from o.recorded_by;
  get diagnostics v_n = row_count;
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select distinct o.tenant_id, ca.user_id, v_title, v_msg, 'warning', '/coordination?client=' || o.client_id || '&tab=observations'
    from public.coordinator_assignments ca
    join public.profiles p on p.id = ca.user_id and p.tenant_id = o.tenant_id
   where ca.client_id = o.client_id and ca.tenant_id = o.tenant_id and ca.is_active
     and ca.user_id is distinct from o.recorded_by
     and not exists (select 1 from public.user_roles ur
                      where ur.user_id = ca.user_id
                        and ur.role in ('manager'::public.app_role, 'company_admin'::public.app_role,
                                        'platform_admin'::public.app_role));
  get diagnostics v_rows = row_count;
  update public.client_observations
     set alerted_breaches = (select array_agg(distinct b order by b) from unnest(o.alerted_breaches || v_new) b)
   where id = o.id;
  return v_n + v_rows;
end $$;
revoke all on function public._observation_alert(uuid) from public, anon, authenticated;

-- ---- 6. the phone ---------------------------------------------------------------------------------------------------
-- The shift the session's worker may record on: theirs, in their organisation, of a client that is not deleted,
-- checked in, not cancelled, off sick, approved or locked, and dated today or yesterday (an overnight shift completed
-- the next morning). Returns its status and when the worker checked in.
-- (dropped first: an earlier draft of this migration returned fewer columns, and a changed result cannot be replaced)
drop function if exists public._observation_worker_shift(text, uuid);
create or replace function public._observation_worker_shift(_session_token text, _shift_id uuid)
returns table (tenant_id uuid, employee_id uuid, client_id uuid, shift_date date, shift_status text, checked_in_at timestamptz)
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_session record; v_shift record; v_today date; v_in timestamptz;
begin
  select * into v_session from public.worker_mobile_validate_session(_session_token) limit 1;
  if v_session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select s.id, s.tenant_id, s.client_id, s.shift_date, s.status, coalesce(s.is_locked, false) as is_locked into v_shift
    from public.client_shifts s join public.clients c on c.id = s.client_id and c.deleted_at is null
   where s.id = _shift_id and s.tenant_id = v_session.tenant_id and s.employee_id = v_session.employee_id;
  if v_shift.id is null then raise exception 'Shift not found for this worker'; end if;
  v_today := (now() at time zone coalesce(public.tenant_tz(v_shift.tenant_id), 'Australia/Sydney'))::date;
  if coalesce(v_shift.status, '') in ('cancelled', 'sick', 'approved') or v_shift.is_locked
     or v_shift.shift_date not between v_today - 1 and v_today then
    raise exception 'observations are recorded on a shift you are working today' using errcode = '55000';
  end if;
  select min(a.check_in) into v_in from public.client_attendance a
   where a.shift_id = _shift_id and a.employee_id = v_session.employee_id and a.check_in is not null;
  if v_in is null then
    raise exception 'check in to the shift before recording observations' using errcode = '55000';
  end if;
  return query select v_shift.tenant_id, v_session.employee_id, v_shift.client_id, v_shift.shift_date, v_shift.status::text, v_in;
end $$;
revoke all on function public._observation_worker_shift(text, uuid) from public, anon, authenticated;

-- What the phone asks for on this shift: the client's active charts and, for each, the last reading.
create or replace function public.worker_mobile_observation_chart(_session_token text, _shift_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare w record; v_charts text[]; v_last jsonb;
begin
  select * into w from public._observation_worker_shift(_session_token, _shift_id);
  select s.charts into v_charts from public.client_observation_settings s where s.client_id = w.client_id;
  select coalesce(jsonb_object_agg(l.kind, to_jsonb(l) - 'kind'), '{}'::jsonb) into v_last
    from (select distinct on (o.kind) o.kind, o.observed_at, o.systolic, o.diastolic, o.pulse, o.resp_rate, o.temperature,
                 o.spo2, o.bgl, o.bgl_timing, o.bowel_opened, o.bristol_type, o.fluid_in_ml, o.fluid_out_ml, o.weight_kg,
                 o.shift_id = _shift_id as this_shift
            from public.client_observations o
           where o.client_id = w.client_id and o.tenant_id = w.tenant_id and o.status = 'recorded'
             and o.kind = any (coalesce(v_charts, '{}'::text[]))
           order by o.kind, o.observed_at desc) l;
  return jsonb_build_object('charts', to_jsonb(coalesce(v_charts, '{}'::text[])), 'last', v_last);
end $$;
revoke all on function public.worker_mobile_observation_chart(text, uuid) from public;
grant execute on function public.worker_mobile_observation_chart(text, uuid) to anon, authenticated;
comment on function public.worker_mobile_observation_chart(text, uuid) is
  'Phone: the client''s active observation charts and the last reading of each, for a shift the session''s worker is working.';

-- Record the shift's observations: _observations is a JSON array of {kind, <fields>, observed_at?, note?}, one per
-- kind, each an active chart of the client, timed after the worker checked in and not in the future. The same values
-- sent again (a retried submit) change nothing. Different values for a kind already recorded on the shift mark the
-- earlier reading entered in error ("replaced") and add the new one, so nothing is edited away. Once the shift is
-- completed only the same values may be sent again; a correction then is a manager marking the reading entered in
-- error. A corrected reading that is still out of range alerts again (it is a new reading).
-- Returns {recorded, breaches: {kind: [...]}}.
create or replace function public.worker_mobile_record_observations(_session_token text, _shift_id uuid, _observations jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  w record; v_charts text[]; x jsonb; o public.client_observations; v_id uuid; v_kinds text[] := '{}';
  v_breaches jsonb := '{}'::jsonb; v_n int := 0; v_at timestamptz; v_prev public.client_observations;
begin
  select * into w from public._observation_worker_shift(_session_token, _shift_id);
  -- one submit per shift at a time (a double tap): the second sees the first's rows; the status is read again under
  -- the lock, so a completion that committed meanwhile is seen
  select s.status::text into w.shift_status from public.client_shifts s where s.id = _shift_id for update;
  if _observations is null or jsonb_typeof(_observations) <> 'array' or jsonb_array_length(_observations) = 0 then
    raise exception 'send the observations as a list' using errcode = '22023';
  end if;
  if jsonb_array_length(_observations) > 5 then
    raise exception 'at most one observation of each kind per shift' using errcode = '22023';
  end if;
  select s.charts into v_charts from public.client_observation_settings s where s.client_id = w.client_id;
  for x in select * from jsonb_array_elements(_observations) loop
    o := public._observation_from_json(x);
    if o.kind = any (v_kinds) then
      raise exception 'at most one observation of each kind per shift' using errcode = '22023';
    end if;
    v_kinds := v_kinds || o.kind;
    if not (o.kind = any (coalesce(v_charts, '{}'::text[]))) then
      raise exception 'the % chart is not kept for this client', o.kind using errcode = '22023';
    end if;
    v_at := o.observed_at;
    if v_at > now() + interval '10 minutes' or v_at < w.checked_in_at - interval '10 minutes' then
      raise exception 'an observation''s time is after you checked in and not in the future' using errcode = '22023';
    end if;
    -- (the shift row is locked above, so this reading cannot change between this look and the writes below)
    select * into v_prev from public.client_observations p
     where p.shift_id = _shift_id and p.kind = o.kind and p.status = 'recorded';
    if v_prev.id is not null and v_prev.employee_id is distinct from w.employee_id then
      -- the shift's reading of this kind was recorded by someone else (the shift moved to this worker since)
      raise exception 'this shift''s % observation was recorded by another worker', o.kind using errcode = '55000';
    end if;
    if v_prev.id is not null
       and (o.systolic, o.diastolic, o.pulse, o.resp_rate, o.temperature, o.spo2, o.bgl, o.bgl_timing, o.bowel_opened,
            o.bristol_type, o.fluid_in_ml, o.fluid_out_ml, o.weight_kg, o.note, coalesce(v_at, v_prev.observed_at))
           is not distinct from
           (v_prev.systolic, v_prev.diastolic, v_prev.pulse, v_prev.resp_rate, v_prev.temperature, v_prev.spo2, v_prev.bgl,
            v_prev.bgl_timing, v_prev.bowel_opened, v_prev.bristol_type, v_prev.fluid_in_ml, v_prev.fluid_out_ml,
            v_prev.weight_kg, v_prev.note, v_prev.observed_at) then
      -- sent again unchanged: nothing to do
      v_id := v_prev.id;
    else
      if w.shift_status = 'completed' then
        if v_prev.id is not null then
          raise exception 'the shift is completed: ask a manager to mark the % reading entered in error', o.kind
            using errcode = '55000';
        end if;
        raise exception 'the shift is completed: observations are recorded before it is completed' using errcode = '55000';
      end if;
      if v_prev.id is not null then
        update public.client_observations
           set status = 'entered_in_error', voided_at = now(),
               void_reason = 'Replaced by a corrected reading from the same shift'
         where id = v_prev.id;
      end if;
      insert into public.client_observations
        (tenant_id, client_id, kind, observed_at, source, shift_id, employee_id, systolic, diastolic, pulse, resp_rate,
         temperature, spo2, bgl, bgl_timing, bowel_opened, bristol_type, fluid_in_ml, fluid_out_ml, weight_kg, note)
      values (w.tenant_id, w.client_id, o.kind, coalesce(v_at, now()), 'worker_mobile', _shift_id, w.employee_id,
              o.systolic, o.diastolic, o.pulse, o.resp_rate, o.temperature, o.spo2, o.bgl, o.bgl_timing, o.bowel_opened,
              o.bristol_type, o.fluid_in_ml, o.fluid_out_ml, o.weight_kg, o.note)
      returning id into v_id;
    end if;
    perform public._observation_alert(v_id);
    v_breaches := v_breaches || jsonb_build_object(o.kind, (select to_jsonb(t.breaches) from public.client_observations t where t.id = v_id));
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('recorded', v_n, 'breaches', v_breaches);
end $$;
revoke all on function public.worker_mobile_record_observations(text, uuid, jsonb) from public;
grant execute on function public.worker_mobile_record_observations(text, uuid, jsonb) to anon, authenticated;
comment on function public.worker_mobile_record_observations(text, uuid, jsonb) is
  'Phone: record the shift''s observations (one per kind, an active chart of the client). A changed reading replaces the earlier one, which stays marked entered in error. Alerts once on a breached threshold.';

-- ---- 7. the web -----------------------------------------------------------------------------------------------------
-- The client a web writer works on: in the caller's organisation and not deleted (else 'client not found'), the caller
-- staff of it or the client's assigned coordinator (can_write_client_plan, which also refuses auditors), never an
-- office reader. Returns the client's organisation.
create or replace function public._observation_client_gate(_client_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select c.tenant_id into v_tenant from public.clients c where c.id = _client_id and c.deleted_at is null;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'client not found' using errcode = '42704';
  end if;
  if public._worker_scope_office_reader() or public.current_user_is_auditor()
     or not public.can_write_client_plan(_client_id) then
    raise exception 'only staff or the client''s assigned coordinator record observations or change the charts'
      using errcode = '42501';
  end if;
  return v_tenant;
end $$;
revoke all on function public._observation_client_gate(uuid) from public, anon, authenticated;

-- Record one observation from the web: _values is {kind, <fields>, observed_at?, note?}. Returns its id.
create or replace function public.observation_record(_client_id uuid, _values jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; o public.client_observations; v_id uuid;
begin
  v_tenant := public._observation_client_gate(_client_id);
  o := public._observation_from_json(_values);
  o.observed_at := coalesce(o.observed_at, now());
  if o.observed_at > now() + interval '10 minutes' or o.observed_at < now() - interval '1 year' then
    raise exception 'an observation''s time is in the last year and not in the future' using errcode = '22023';
  end if;
  insert into public.client_observations
    (tenant_id, client_id, kind, observed_at, source, recorded_by, systolic, diastolic, pulse, resp_rate, temperature,
     spo2, bgl, bgl_timing, bowel_opened, bristol_type, fluid_in_ml, fluid_out_ml, weight_kg, note)
  values (v_tenant, _client_id, o.kind, o.observed_at, 'web', auth.uid(), o.systolic, o.diastolic, o.pulse, o.resp_rate,
          o.temperature, o.spo2, o.bgl, o.bgl_timing, o.bowel_opened, o.bristol_type, o.fluid_in_ml, o.fluid_out_ml,
          o.weight_kg, o.note)
  returning id into v_id;
  perform public._observation_alert(v_id);
  return v_id;
end $$;
revoke all on function public.observation_record(uuid, jsonb) from public, anon;
grant execute on function public.observation_record(uuid, jsonb) to authenticated;
comment on function public.observation_record(uuid, jsonb) is
  'Web: staff or the client''s assigned coordinator record one observation; alerts once on a breached threshold.';

-- Mark a reading entered in error (staff only, with a reason). The reading stays, out of the charts.
create or replace function public.observation_void(_observation_id uuid, _reason text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare o public.client_observations;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select * into o from public.client_observations
   where id = _observation_id and tenant_id = public.get_user_tenant_id(auth.uid());
  if o.id is null then
    raise exception 'observation not found' using errcode = '42704';
  end if;
  if not public.is_tenant_staff(auth.uid()) or public.current_user_is_auditor() or public._worker_scope_office_reader() then
    raise exception 'only a manager or administrator marks an observation entered in error' using errcode = '42501';
  end if;
  if length(btrim(coalesce(_reason, ''))) < 5 then
    raise exception 'say why the observation is wrong' using errcode = '22023';
  end if;
  update public.client_observations
     set status = 'entered_in_error', voided_by = auth.uid(), voided_at = now(), void_reason = btrim(_reason)
   where id = o.id and status = 'recorded';
  if not found then
    raise exception 'the observation is already marked entered in error' using errcode = '55000';
  end if;
end $$;
revoke all on function public.observation_void(uuid, text) from public, anon;
grant execute on function public.observation_void(uuid, text) to authenticated;
comment on function public.observation_void(uuid, text) is
  'Web: a manager or administrator marks an observation entered in error, with a reason; it stays on record.';

-- Save a client's charts and thresholds: _charts is the active kinds; _thresholds is {systolic_min, systolic_max, ...}
-- (a missing or null key clears that threshold). Readings already recorded keep the breaches they were recorded with.
create or replace function public.observation_settings_save(_client_id uuid, _charts text[], _thresholds jsonb)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; k text; t jsonb := coalesce(_thresholds, '{}'::jsonb); v_field record; v_lo numeric; v_hi numeric;
  v_keys text[] := array['systolic_min', 'systolic_max', 'diastolic_min', 'diastolic_max', 'pulse_min', 'pulse_max',
                         'resp_rate_min', 'resp_rate_max', 'temperature_min', 'temperature_max', 'spo2_min',
                         'bgl_min', 'bgl_max', 'weight_min', 'weight_max'];
begin
  v_tenant := public._observation_client_gate(_client_id);
  if _charts is null or exists (select 1 from unnest(_charts) c where c is null
                                   or c not in ('vitals', 'glucose', 'bowel', 'fluid', 'weight'))
     or cardinality(_charts) <> (select count(distinct c) from unnest(_charts) c) then
    raise exception 'the charts are some of vitals, glucose, bowel, fluid and weight, each once' using errcode = '22023';
  end if;
  if jsonb_typeof(t) <> 'object' then
    raise exception 'the thresholds are a JSON object' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(t) loop
    if not (k = any (v_keys)) then
      raise exception '% is not a threshold', k using errcode = '22023';
    end if;
    if jsonb_typeof(t->k) not in ('number', 'null') then
      raise exception 'the % threshold is a number', k using errcode = '22023';
    end if;
  end loop;
  for v_field in
    select * from (values
      ('systolic', 40::numeric, 300::numeric, 0), ('diastolic', 20, 200, 0), ('pulse', 20, 250, 0), ('resp_rate', 4, 80, 0),
      ('temperature', 30.0, 45.0, 1), ('spo2', 50, 100, 0), ('bgl', 0.5, 40.0, 1), ('weight', 1.0, 400.0, 1)) f(name, lo, hi, dp)
  loop
    v_lo := (t->>(v_field.name || '_min'))::numeric;
    v_hi := (t->>(v_field.name || '_max'))::numeric;
    if v_field.dp = 0 and (v_lo <> trunc(v_lo) or v_hi <> trunc(v_hi)) then
      raise exception 'the % thresholds are whole numbers', replace(v_field.name, '_', ' ') using errcode = '22023';
    end if;
    -- checked as they will be stored (one decimal place)
    v_lo := round(v_lo, v_field.dp);
    v_hi := round(v_hi, v_field.dp);
    if v_lo not between v_field.lo and v_field.hi or v_hi not between v_field.lo and v_field.hi then
      raise exception 'the % thresholds must be between % and %', replace(v_field.name, '_', ' '), v_field.lo, v_field.hi
        using errcode = '22023';
    end if;
    if v_lo >= v_hi then
      raise exception 'the % minimum must be below its maximum', replace(v_field.name, '_', ' ') using errcode = '22023';
    end if;
  end loop;
  insert into public.client_observation_settings as s
    (client_id, tenant_id, charts, systolic_min, systolic_max, diastolic_min, diastolic_max, pulse_min, pulse_max,
     resp_rate_min, resp_rate_max, temperature_min, temperature_max, spo2_min, bgl_min, bgl_max, weight_min, weight_max,
     updated_by)
  values (_client_id, v_tenant, _charts,
          (t->>'systolic_min')::numeric, (t->>'systolic_max')::numeric, (t->>'diastolic_min')::numeric,
          (t->>'diastolic_max')::numeric, (t->>'pulse_min')::numeric, (t->>'pulse_max')::numeric,
          (t->>'resp_rate_min')::numeric, (t->>'resp_rate_max')::numeric, round((t->>'temperature_min')::numeric, 1),
          round((t->>'temperature_max')::numeric, 1), (t->>'spo2_min')::numeric, round((t->>'bgl_min')::numeric, 1),
          round((t->>'bgl_max')::numeric, 1), round((t->>'weight_min')::numeric, 1), round((t->>'weight_max')::numeric, 1),
          auth.uid())
  on conflict (client_id) do update
     set charts = excluded.charts, systolic_min = excluded.systolic_min, systolic_max = excluded.systolic_max,
         diastolic_min = excluded.diastolic_min, diastolic_max = excluded.diastolic_max,
         pulse_min = excluded.pulse_min, pulse_max = excluded.pulse_max, resp_rate_min = excluded.resp_rate_min,
         resp_rate_max = excluded.resp_rate_max, temperature_min = excluded.temperature_min,
         temperature_max = excluded.temperature_max, spo2_min = excluded.spo2_min, bgl_min = excluded.bgl_min,
         bgl_max = excluded.bgl_max, weight_min = excluded.weight_min, weight_max = excluded.weight_max,
         updated_by = excluded.updated_by;
end $$;
revoke all on function public.observation_settings_save(uuid, text[], jsonb) from public, anon;
grant execute on function public.observation_settings_save(uuid, text[], jsonb) to authenticated;
comment on function public.observation_settings_save(uuid, text[], jsonb) is
  'Web: staff or the client''s assigned coordinator set the client''s active observation charts and alert thresholds.';

-- ---- 8. the row audit and the auditor write block on the new tables --------------------------------------------------
drop trigger if exists trg_client_observations_audit on public.client_observations;
create trigger trg_client_observations_audit
  after insert or update or delete on public.client_observations
  for each row execute function public.tg_audit_row();
drop trigger if exists trg_client_observation_settings_audit on public.client_observation_settings;
create trigger trg_client_observation_settings_audit
  after insert or update or delete on public.client_observation_settings
  for each row execute function public.tg_audit_row();

select public._attach_auditor_write_block();

-- ---- 9. the migration checks its own claims -------------------------------------------------------------------------
do $$
declare t text; v_cmd text;
begin
  foreach t in array array['client_observations', 'client_observation_settings'] loop
    if not (select c.relrowsecurity from pg_class c where c.oid = ('public.' || t)::regclass) then
      raise exception 'observations: RLS is off on %', t;
    end if;
    foreach v_cmd in array array['insert', 'update', 'delete', 'truncate'] loop
      if has_table_privilege('authenticated', 'public.' || t, v_cmd) or has_table_privilege('anon', 'public.' || t, v_cmd) then
        raise exception 'observations: a client role may % on % directly', v_cmd, t;
      end if;
    end loop;
    if has_table_privilege('service_role', 'public.' || t, 'truncate') then
      raise exception 'observations: the service role may truncate %', t;
    end if;
    if not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'trg_auditor_read_only') then
      raise exception 'observations: % has no auditor write block', t;
    end if;
  end loop;
  if (select count(distinct g.tgrelid) from pg_trigger g
       where g.tgrelid in ('public.client_observations'::regclass, 'public.client_observation_settings'::regclass)
         and g.tgfoid = 'public.tg_audit_row()'::regprocedure) <> 2 then
    raise exception 'observations: the row audit is not attached';
  end if;
  if not exists (select 1 from pg_trigger g where g.tgrelid = 'public.client_observations'::regclass
                  and g.tgname = 'trg_client_observations_no_truncate') then
    raise exception 'observations: client_observations can be truncated';
  end if;
end $$;
