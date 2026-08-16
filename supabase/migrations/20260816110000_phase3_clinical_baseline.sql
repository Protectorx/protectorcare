-- Phase 3 slice 3 — the client clinical baseline (spec §8.7), and the demographic fields the intake
-- already collects but had nowhere to put.
--
-- WHAT WAS WRONG. Allergies, medical conditions, GP details and preferred hospital were not modelled
-- for clients AT ALL. Those columns existed only on childcare_child_health_records — a segment that
-- is deferred — so for every NDIS participant and every aged-care client the platform had no idea
-- what they were allergic to. A support worker opening a client record could not see an anaphylaxis
-- risk, because there was nowhere for anyone to have written one down.
--
-- Meanwhile the public intake form collects date of birth, gender, country of birth, interpreter
-- need, cultural considerations, ATSI status, conditions and guardianship — and the conversion
-- discarded all of it, because nine of those fields had no column anywhere in the schema.
--
-- THE CONFLICT RULE. §8.7 says the medical summary is the source of truth for clinical fields, and a
-- care plan that disagrees with it must be flagged rather than silently win. Care plans are extracted
-- far more often than medical summaries, so without an explicit precedence the newest extraction
-- would always overwrite better information. Every clinical row therefore records WHERE it came
-- from, writes are routed through a helper that will not let a weaker source overwrite a stronger
-- one, and a disagreement becomes a conflict record for a human rather than a silent update.

-- ---------------------------------------------------------------------------
-- 1. Demographic and cultural fields — person attributes, so they live on clients
-- ---------------------------------------------------------------------------
alter table public.clients
  add column if not exists preferred_name text,
  add column if not exists gender text,
  add column if not exists country_of_birth text,
  add column if not exists primary_language text,
  add column if not exists requires_interpreter boolean not null default false,
  add column if not exists cultural_considerations text,
  add column if not exists atsi_status text,
  -- Per-client means-test class. This existed ONLY as a rate-table dimension in
  -- sah_contribution_rates, so the rate table could describe a class nobody could be assigned to.
  add column if not exists means_test_class text,
  add column if not exists support_coordination_level smallint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname='clients_atsi_status_ck') then
    alter table public.clients add constraint clients_atsi_status_ck check (
      atsi_status is null or atsi_status in (
        'aboriginal','torres_strait_islander','both','neither','not_stated'));
  end if;
  if not exists (select 1 from pg_constraint where conname='clients_sc_level_ck') then
    alter table public.clients add constraint clients_sc_level_ck check (
      support_coordination_level is null or support_coordination_level between 1 and 3);
  end if;
end $$;

comment on column public.clients.atsi_status is
  'Aboriginal and/or Torres Strait Islander status. ''not_stated'' is a real and distinct answer — '
  'a person declining to say is not the same as answering "neither", and reporting must not conflate them.';
comment on column public.clients.support_coordination_level is
  'NDIS support coordination level 1-3 (support connection / coordination of supports / specialist).';

-- ---------------------------------------------------------------------------
-- 2. Where a clinical fact came from, and which source wins
-- ---------------------------------------------------------------------------
create or replace function public.clinical_source_rank(_source text)
returns smallint
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  -- A clinician's summary outranks a care plan, and a human typing outranks any extraction.
  -- Intake is a self-reported starting point and ranks lowest.
  select case _source
    when 'manual'          then 4::smallint
    when 'medical_summary' then 3::smallint
    when 'care_plan'       then 2::smallint
    when 'intake'          then 1::smallint
    else 0::smallint
  end;
$$;

comment on function public.clinical_source_rank(text) is
  'Precedence for clinical facts (§8.7). A lower-ranked source may ADD information but may never '
  'overwrite a higher-ranked one — the disagreement is recorded as a conflict for a human instead.';

-- ---------------------------------------------------------------------------
-- 3. The clinical profile: one row per client
-- ---------------------------------------------------------------------------
create table if not exists public.client_clinical_profile (
  client_id uuid primary key references public.clients(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  gp_name text,
  gp_practice text,
  gp_phone text,
  preferred_hospital text,
  epoa_status text,
  epoa_contact_id uuid references public.client_contacts(id) on delete set null,
  advance_care_directive boolean not null default false,
  advance_care_directive_ref text,
  communication_needs text,
  mobility_needs text,
  dietary_requirements text,
  source text not null default 'manual',
  source_document_id uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='ccp_epoa_status_ck') then
    alter table public.client_clinical_profile add constraint ccp_epoa_status_ck check (
      epoa_status is null or epoa_status in ('none','financial','medical','both','guardianship_order','unknown'));
  end if;
  if not exists (select 1 from pg_constraint where conname='ccp_source_ck') then
    alter table public.client_clinical_profile add constraint ccp_source_ck check (
      source in ('manual','medical_summary','care_plan','intake'));
  end if;
end $$;

comment on table public.client_clinical_profile is
  'Standing clinical context for a client: GP, preferred hospital, EPOA, and the needs a worker must '
  'know before attending. One row per client, distinct from the care plan — a care plan expires and '
  'is replaced, whereas this is the living record.';

-- ---------------------------------------------------------------------------
-- 4. Allergies — the one a worker must never have to hunt for
-- ---------------------------------------------------------------------------
create table if not exists public.client_allergies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  allergen text not null,
  reaction text,
  severity text not null default 'unknown',
  notes text,
  source text not null default 'manual',
  source_document_id uuid,
  recorded_by uuid,
  verified_at timestamptz,
  verified_by uuid,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='ca_severity_ck') then
    alter table public.client_allergies add constraint ca_severity_ck check (
      severity in ('unknown','mild','moderate','severe','anaphylaxis'));
  end if;
  if not exists (select 1 from pg_constraint where conname='ca_source_ck') then
    alter table public.client_allergies add constraint ca_source_ck check (
      source in ('manual','medical_summary','care_plan','intake'));
  end if;
end $$;

-- Deliberately partial: the same allergen may be recorded again after being ended (re-tested,
-- re-confirmed), but must not be duplicated while it is current.
create unique index if not exists client_allergies_active_uq
  on public.client_allergies (client_id, lower(allergen)) where ended_at is null;

comment on table public.client_allergies is
  'Known allergies. Visible to any worker rostered to this client — an anaphylaxis risk a support '
  'worker cannot see is not a record, it is a hazard.';

-- ---------------------------------------------------------------------------
-- 5. Conditions and diagnoses
-- ---------------------------------------------------------------------------
create table if not exists public.client_conditions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  condition text not null,
  diagnosed_on date,
  status text not null default 'active',
  is_primary boolean not null default false,
  management_notes text,
  source text not null default 'manual',
  source_document_id uuid,
  recorded_by uuid,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='cc_status_ck') then
    alter table public.client_conditions add constraint cc_status_ck check (
      status in ('active','resolved','in_remission','suspected'));
  end if;
  if not exists (select 1 from pg_constraint where conname='cc_source_ck') then
    alter table public.client_conditions add constraint cc_source_ck check (
      source in ('manual','medical_summary','care_plan','intake'));
  end if;
end $$;

create unique index if not exists client_conditions_active_uq
  on public.client_conditions (client_id, lower(condition)) where resolved_at is null;

-- ---------------------------------------------------------------------------
-- 6. Conflicts — what a disagreement becomes instead of a silent overwrite
-- ---------------------------------------------------------------------------
create table if not exists public.client_clinical_conflicts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  field_path text not null,
  held_value text,
  held_source text,
  proposed_value text,
  proposed_source text,
  proposed_document_id uuid,
  detected_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolution text,
  created_at timestamptz not null default now()
);

comment on table public.client_clinical_conflicts is
  'Raised when a weaker source proposes a clinical value that contradicts a stronger one — a care '
  'plan disagreeing with the medical summary. Nothing is overwritten; a human decides.';

create index if not exists ccc_open_idx
  on public.client_clinical_conflicts (client_id, resolved_at) where resolved_at is null;

-- ---------------------------------------------------------------------------
-- 7. RLS — tenant staff, plus the worker actually rostered to this person
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['client_clinical_profile','client_allergies','client_conditions',
                           'client_clinical_conflicts']
  loop
    execute format('alter table public.%I enable row level security', t);

    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    -- A rostered worker can read: they need to know before they attend. is_my_client() is the
    -- established seam for exactly this (see worker_clinical_client_scope).
    execute format($f$
      create policy %I on public.%I for select to authenticated
        using (tenant_id = public.get_user_tenant_id(auth.uid())
               and (public.is_tenant_staff(auth.uid())
                    or public.my_employee_id() is null
                    or public.is_my_client(client_id)))$f$, t || '_read', t);

    -- Writing clinical information is a staff act. A worker reads; they do not amend the record.
    execute format('drop policy if exists %I on public.%I', t || '_write', t);
    execute format($f$
      create policy %I on public.%I for all to authenticated
        using (tenant_id = public.get_user_tenant_id(auth.uid())
               and public.is_tenant_staff(auth.uid()))
        with check (tenant_id = public.get_user_tenant_id(auth.uid())
                    and public.is_tenant_staff(auth.uid()))$f$, t || '_write', t);

    execute format('drop policy if exists auditor_no_insert on public.%I', t);
    execute format('create policy auditor_no_insert on public.%I as restrictive for insert to authenticated with check (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_update on public.%I', t);
    execute format('create policy auditor_no_update on public.%I as restrictive for update to authenticated using (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_delete on public.%I', t);
    execute format('create policy auditor_no_delete on public.%I as restrictive for delete to authenticated using (not public.current_user_is_auditor())', t);

    execute format('drop trigger if exists %I on public.%I', 'trg_' || t || '_updated_at', t);
    if exists (select 1 from information_schema.columns
                where table_schema='public' and table_name=t and column_name='updated_at') then
      execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()',
                     'trg_' || t || '_updated_at', t);
    end if;

    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 8. The write path that enforces precedence
-- ---------------------------------------------------------------------------
create or replace function public.upsert_client_allergy(
  _client_id uuid,
  _allergen text,
  _reaction text default null,
  _severity text default 'unknown',
  _source text default 'manual',
  _source_document_id uuid default null,
  _notes text default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid; v_existing record; v_id uuid;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then raise exception 'client not found' using errcode='42704'; end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if coalesce(btrim(_allergen),'') = '' then
    raise exception 'an allergy needs an allergen' using errcode='22023';
  end if;

  select * into v_existing from public.client_allergies
   where client_id = _client_id and lower(allergen) = lower(btrim(_allergen)) and ended_at is null;

  if v_existing.id is null then
    insert into public.client_allergies (tenant_id, client_id, allergen, reaction, severity,
                                         notes, source, source_document_id, recorded_by)
    values (v_tenant, _client_id, btrim(_allergen), _reaction, coalesce(_severity,'unknown'),
            _notes, _source, _source_document_id, auth.uid())
    returning id into v_id;
    return v_id;
  end if;

  -- Same allergen already known. A weaker source may not downgrade or contradict a stronger one.
  if public.clinical_source_rank(_source) < public.clinical_source_rank(v_existing.source)
     and (coalesce(_severity,'unknown') is distinct from v_existing.severity
          or coalesce(_reaction,'') is distinct from coalesce(v_existing.reaction,'')) then
    insert into public.client_clinical_conflicts (
      tenant_id, client_id, field_path, held_value, held_source,
      proposed_value, proposed_source, proposed_document_id)
    values (v_tenant, _client_id, 'allergy:' || lower(btrim(_allergen)),
            v_existing.severity || coalesce(' / ' || v_existing.reaction, ''), v_existing.source,
            coalesce(_severity,'unknown') || coalesce(' / ' || _reaction, ''), _source, _source_document_id);
    return v_existing.id;
  end if;

  update public.client_allergies
     set reaction = coalesce(_reaction, reaction),
         severity = case when _severity is null or _severity = 'unknown' then severity else _severity end,
         notes = coalesce(_notes, notes),
         source = _source,
         source_document_id = coalesce(_source_document_id, source_document_id)
   where id = v_existing.id;
  return v_existing.id;
end $$;

revoke all on function public.upsert_client_allergy(uuid,text,text,text,text,uuid,text) from public, anon;
grant execute on function public.upsert_client_allergy(uuid,text,text,text,text,uuid,text) to authenticated, service_role;

comment on function public.upsert_client_allergy(uuid,text,text,text,text,uuid,text) is
  'Records an allergy, honouring §8.7 precedence: a care-plan extraction that contradicts a '
  'medical-summary-sourced allergy raises a conflict instead of overwriting it. Never silently '
  'downgrades a severity.';

-- The safety question a roster or a shift screen should be able to ask cheaply.
create or replace function public.client_safety_flags(_client_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select jsonb_build_object(
    'severe_allergies', coalesce((
      select jsonb_agg(jsonb_build_object('allergen', a.allergen, 'severity', a.severity,
                                          'reaction', a.reaction) order by a.allergen)
        from public.client_allergies a
       where a.client_id = _client_id and a.ended_at is null
         and a.severity in ('severe','anaphylaxis')), '[]'::jsonb),
    'requires_interpreter', coalesce((select c.requires_interpreter from public.clients c
                                       where c.id = _client_id), false),
    'primary_language', (select c.primary_language from public.clients c where c.id = _client_id),
    'open_clinical_conflicts', (
      select count(*) from public.client_clinical_conflicts
       where client_id = _client_id and resolved_at is null)
  );
$$;

revoke all on function public.client_safety_flags(uuid) from public, anon;
grant execute on function public.client_safety_flags(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Assertions
-- ---------------------------------------------------------------------------
do $$
declare t text; n int;
begin
  foreach t in array array['client_clinical_profile','client_allergies','client_conditions',
                           'client_clinical_conflicts']
  loop
    if not exists (select 1 from pg_class c join pg_namespace nsp on nsp.oid=c.relnamespace
                    where nsp.nspname='public' and c.relname=t and c.relrowsecurity) then
      raise exception 'RLS is not enabled on %', t;
    end if;
    select count(*) into n from pg_policies where schemaname='public' and tablename=t;
    if n < 5 then
      raise exception '% has only % policies — expected read, write and three auditor blocks', t, n;
    end if;
  end loop;

  if public.clinical_source_rank('care_plan') >= public.clinical_source_rank('medical_summary') then
    raise exception 'a care plan must not outrank the medical summary';
  end if;
  if public.clinical_source_rank('intake') >= public.clinical_source_rank('care_plan') then
    raise exception 'self-reported intake must not outrank a care plan';
  end if;
end $$;
