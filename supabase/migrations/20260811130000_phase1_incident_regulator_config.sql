-- Coordinator Portal — PHASE 1 (slice 1 of 2): incident routing becomes CONFIG-DRIVEN, dual-regulator
-- aware, and fail-safe. Depends on Phase 0 (engagement_classifications).
--
-- What was wrong (all verified against the live code before this change):
--   * Regulator categories, priorities and timeframes were HARDCODED in five duplicated places, and
--     src/test/regulatory-router.test.ts reimplemented the logic in TS and had already DRIFTED
--     (missing the 4 SIRS types added in July) — so tests passed while diverging from production.
--   * NDIS Priority 2 was `interval '7 days'` (calendar). VERIFIED WRONG: the NDIS (Incident
--     Management and Reportable Incidents) Rules 2018 (F2018L00633) require notification within
--     24 HOURS (s20) or 5 BUSINESS DAYS (s21). Business days matter: an incident reported on a
--     Saturday is due Friday (6 calendar days), so a flat 7-day rule can tell a provider their
--     deadline is LATER than the law allows.
--   * Reportability/priority came from ONE flat type list applied to every programme — no SIRS
--     taxonomy, no NDIS taxonomy. The `ndis_reportable_incident_category` enum existed on the column
--     but routing never read it.
--   * The spec's fail-safe was absent AND inverted: when the programme could not be inferred the
--     trigger fired a transient notification and returned, leaving NO marker and nothing queryable;
--     a client holding BOTH an NDIS and an aged-care number was silently classified 'ndis'.
--
-- This migration moves all of it into data, resolves the programme through the Phase 0 engagement
-- classification, and gives ambiguity a blocking, queryable triage state.

-- ---------------------------------------------------------------------------
-- 0. Model the regulator BODY properly (the code stored the SIRS *scheme* as the regulator)
-- ---------------------------------------------------------------------------
alter table public.regulatory_notifications drop constraint if exists regulatory_notifications_regulator_check;
alter table public.regulatory_notifications add constraint regulatory_notifications_regulator_check
  check (regulator in ('acecqa','ndis_commission','sirs','acqsc'));
-- 'sirs' retained so historical rows stay valid; new aged-care rows use 'acqsc' (the body) with the
-- scheme carried in regulator_rules.scheme.

alter table public.regulatory_notifications
  add column if not exists scheme text,
  add column if not exists notify_within text,
  add column if not exists triage_note text;

-- ---------------------------------------------------------------------------
-- 1. Regulator rules as DATA (spec §7 — updatable without redeploy, provenance recorded)
-- ---------------------------------------------------------------------------
create table if not exists public.regulator_rules (
  id                  uuid primary key default gen_random_uuid(),
  program             text not null check (program in ('ndis','aged_care','childcare')),
  priority            smallint not null check (priority in (1,2)),
  regulator           text not null,
  scheme              text,
  notify_within_value integer not null check (notify_within_value > 0),
  notify_within_unit  text not null check (notify_within_unit in ('hours','business_days','calendar_days')),
  label               text not null,
  source              text,
  verified_at         timestamptz,
  is_active           boolean not null default true,
  created_at          timestamptz not null default now(),
  unique (program, priority)
);

comment on table public.regulator_rules is
  'Notification deadlines per programme + priority, as DATA. `verified_at IS NULL` means the value has NOT been confirmed against live regulator guidance and must not be trusted — see spec §7. Changing a deadline is an UPDATE, never a redeploy.';

create table if not exists public.incident_categories (
  id            uuid primary key default gen_random_uuid(),
  program       text not null check (program in ('ndis','aged_care','childcare')),
  code          text not null,
  label         text not null,
  is_reportable boolean not null default true,
  priority      smallint check (priority in (1,2)),
  source        text,
  verified_at   timestamptz,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (program, code)
);

comment on table public.incident_categories is
  'Per-PROGRAMME reportable-incident taxonomy (SIRS categories for aged care, NDIS Rules categories for NDIS) with the priority each maps to. Replaces the single flat type list that was applied to every programme regardless of regulator.';

alter table public.regulator_rules enable row level security;
alter table public.incident_categories enable row level security;

do $$
declare t text;
begin
  foreach t in array array['regulator_rules','incident_categories'] loop
    execute format('drop policy if exists rr_read on public.%I', t);
    execute format('create policy rr_read on public.%I for select to authenticated using (true)', t);
    execute format('drop policy if exists rr_admin_write on public.%I', t);
    execute format($f$create policy rr_admin_write on public.%I for all to authenticated
      using (public.has_role(auth.uid(),'platform_admin'::app_role))
      with check (public.has_role(auth.uid(),'platform_admin'::app_role))$f$, t);
    execute format('drop policy if exists auditor_no_insert on public.%I', t);
    execute format('create policy auditor_no_insert on public.%I for insert to authenticated with check (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_update on public.%I', t);
    execute format('create policy auditor_no_update on public.%I for update to authenticated using (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_delete on public.%I', t);
    execute format('create policy auditor_no_delete on public.%I for delete to authenticated using (not public.current_user_is_auditor())', t);
  end loop;
end $$;

-- NDIS: VERIFIED against the primary source.
insert into public.regulator_rules
  (program, priority, regulator, scheme, notify_within_value, notify_within_unit, label, source, verified_at)
values
  ('ndis', 1, 'ndis_commission', 'reportable_incidents', 24, 'hours',
   'NDIS reportable incident — immediate notification',
   'NDIS (Incident Management and Reportable Incidents) Rules 2018 s20 (F2018L00633, legislation.gov.au)', now()),
  ('ndis', 2, 'ndis_commission', 'reportable_incidents', 5, 'business_days',
   'NDIS reportable incident — 5 business days',
   'NDIS (Incident Management and Reportable Incidents) Rules 2018 s21 (F2018L00633, legislation.gov.au)', now()),
  -- Aged care: NOT verified against live ACQSC guidance (agedcarequality.gov.au was unreachable at
  -- build time). Values agree with the operator spec and the previous implementation, but
  -- verified_at is deliberately NULL so they are visibly unconfirmed.
  ('aged_care', 1, 'acqsc', 'sirs', 24, 'hours',
   'SIRS Priority 1 — 24 hours', 'UNVERIFIED: operator spec + prior implementation only', null),
  ('aged_care', 2, 'acqsc', 'sirs', 30, 'calendar_days',
   'SIRS Priority 2 — 30 days', 'UNVERIFIED: operator spec + prior implementation only', null),
  ('childcare', 1, 'acecqa', 'nqf', 24, 'hours',
   'NQF serious incident — 24 hours', 'UNVERIFIED: prior implementation only', null),
  ('childcare', 2, 'acecqa', 'nqf', 7, 'calendar_days',
   'NQF notifiable complaint — 7 days', 'UNVERIFIED: prior implementation only', null)
on conflict (program, priority) do nothing;

-- SIRS categories (aged care). Priorities per the operator spec; UNVERIFIED pending an ACQSC check.
insert into public.incident_categories (program, code, label, is_reportable, priority, source, verified_at)
values
  ('aged_care','unreasonable_use_of_force','Unreasonable use of force',true,1,'UNVERIFIED: operator spec',null),
  ('aged_care','unlawful_sexual_contact','Unlawful sexual contact or inappropriate sexual conduct',true,1,'UNVERIFIED: operator spec',null),
  ('aged_care','psychological_or_emotional_abuse','Psychological or emotional abuse',true,2,'UNVERIFIED: operator spec',null),
  ('aged_care','unexpected_death','Unexpected death',true,1,'UNVERIFIED: operator spec',null),
  ('aged_care','neglect','Neglect',true,1,'UNVERIFIED: operator spec',null),
  ('aged_care','inappropriate_restrictive_practice','Inappropriate use of physical or chemical restraint',true,1,'UNVERIFIED: operator spec',null),
  ('aged_care','unexplained_absence','Unexplained absence from care',true,1,'UNVERIFIED: operator spec',null),
  ('aged_care','stealing_or_financial_coercion','Stealing or financial coercion by a staff member',true,2,'UNVERIFIED: operator spec',null),
  ('aged_care','missing_medication','Missing or unaccounted-for medication',true,2,'UNVERIFIED: operator spec',null)
on conflict (program, code) do nothing;

-- NDIS categories. The categories themselves are from the Rules; the 24h-vs-5-business-day split per
-- category still needs a primary-source check, so priority is seeded conservatively (1 = 24h) for the
-- most serious and flagged unverified.
insert into public.incident_categories (program, code, label, is_reportable, priority, source, verified_at)
values
  ('ndis','death','Death of a person with disability',true,1,'NDIS Rules 2018 (categories); priority UNVERIFIED',null),
  ('ndis','serious_injury','Serious injury of a person with disability',true,1,'NDIS Rules 2018 (categories); priority UNVERIFIED',null),
  ('ndis','abuse_or_neglect','Abuse or neglect of a person with disability',true,1,'NDIS Rules 2018 (categories); priority UNVERIFIED',null),
  ('ndis','unlawful_sexual_or_physical_contact','Unlawful sexual or physical contact with, or assault of, a person with disability',true,1,'NDIS Rules 2018 (categories); priority UNVERIFIED',null),
  ('ndis','sexual_misconduct','Sexual misconduct committed against, or in the presence of, a person with disability',true,1,'NDIS Rules 2018 (categories); priority UNVERIFIED',null),
  ('ndis','unauthorised_restrictive_practice','Use of a restrictive practice without authorisation or not in accordance with a behaviour support plan',true,2,'NDIS Rules 2018 (categories); priority UNVERIFIED',null)
on conflict (program, code) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Business-day deadline maths (weekends + the tenant's public holidays)
-- ---------------------------------------------------------------------------
-- Mirrors src/lib/holidays.ts jurisdictionFromTimezone so SQL and TS agree on the state.
create or replace function public.tenant_jurisdiction(_tenant uuid)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case public.tenant_tz(_tenant)
    when 'Australia/Sydney'    then 'NSW'
    when 'Australia/Melbourne' then 'VIC'
    when 'Australia/Brisbane'  then 'QLD'
    when 'Australia/Adelaide'  then 'SA'
    when 'Australia/Perth'     then 'WA'
    when 'Australia/Hobart'    then 'TAS'
    when 'Australia/Darwin'    then 'NT'
    when 'Australia/Canberra'  then 'ACT'
    else 'NATIONAL'
  end;
$$;

create or replace function public.add_business_days(_from timestamptz, _days integer, _jurisdiction text default 'NATIONAL')
returns timestamptz
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_d date := (_from)::date; v_left int := _days;
begin
  -- Counts forward whole business days: Mon-Fri that are not a public holiday in NATIONAL or the
  -- given jurisdiction. Returns the same time-of-day on the Nth business day, which is EARLIER than
  -- end-of-day and therefore deliberately conservative (an internal deadline that never drifts past
  -- the legal one).
  while v_left > 0 loop
    v_d := v_d + 1;
    if extract(isodow from v_d) < 6
       and not exists (select 1 from public.public_holidays h
                       where h.holiday_date = v_d
                         and h.jurisdiction in ('NATIONAL', coalesce(_jurisdiction,'NATIONAL'))) then
      v_left := v_left - 1;
    end if;
  end loop;
  return _from + (v_d - (_from)::date) * interval '1 day';
end; $$;

comment on function public.add_business_days(timestamptz,integer,text) is
  'Adds N business days, skipping weekends and public holidays for NATIONAL + the given jurisdiction. Used for the NDIS 5-business-day reportable-incident deadline (Rules 2018 s21). NOTE: accuracy depends on public_holidays being populated for the tenant''s state — it currently holds NATIONAL rows only.';

-- Resolves the deadline for a programme+priority from config.
create or replace function public.incident_notification_due(
  _reported_at timestamptz, _tenant uuid, _program text, _priority smallint)
returns timestamptz
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.regulator_rules;
begin
  select * into r from public.regulator_rules
   where program = _program and priority = _priority and is_active
   limit 1;
  if r.id is null then
    return null;   -- no rule configured -> caller must treat as needing triage, never assume a date
  end if;
  return case r.notify_within_unit
    when 'hours'         then _reported_at + (r.notify_within_value * interval '1 hour')
    when 'calendar_days' then _reported_at + (r.notify_within_value * interval '1 day')
    when 'business_days' then public.add_business_days(_reported_at, r.notify_within_value,
                                                      public.tenant_jurisdiction(_tenant))
  end;
end; $$;

revoke all on function public.add_business_days(timestamptz,integer,text) from public, anon;
revoke all on function public.incident_notification_due(timestamptz,uuid,text,smallint) from public, anon;
revoke all on function public.tenant_jurisdiction(uuid) from public, anon;
grant execute on function public.add_business_days(timestamptz,integer,text) to authenticated, service_role;
grant execute on function public.incident_notification_due(timestamptz,uuid,text,smallint) to authenticated, service_role;
grant execute on function public.tenant_jurisdiction(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Triage state on the incident itself (the spec's fail-safe, made queryable)
-- ---------------------------------------------------------------------------
alter table public.incidents
  add column if not exists triage_status text not null default 'not_required'
    check (triage_status in ('not_required','needs_triage','routed')),
  add column if not exists triage_reason text,
  add column if not exists care_plan_id uuid references public.care_plans(id),
  add column if not exists engagement_classification_id uuid references public.engagement_classifications(id),
  add column if not exists category_code text;

comment on column public.incidents.category_code is
  'Programme-agnostic reportable-incident category code, FK-by-convention to incident_categories(program, code). Use this for both SIRS and NDIS. The legacy reportable_category enum column is NDIS-only and is kept in sync where the code is a valid NDIS enum label.';

create index if not exists incidents_needs_triage_idx
  on public.incidents (tenant_id, reported_at desc) where triage_status = 'needs_triage';

comment on column public.incidents.triage_status is
  'needs_triage = reportable but the programme/regulator could not be determined unambiguously (unclassified engagement, or the client holds concurrent NDIS + aged-care engagements). BLOCKING: a human must confirm the programme before submission proceeds. Queryable via incidents_needs_triage_idx — the previous behaviour left no marker at all.';

-- ---------------------------------------------------------------------------
-- 4. Config-driven, fail-safe routing
-- ---------------------------------------------------------------------------
create or replace function public.route_incident_to_regulator()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_program text; v_priority smallint; v_due timestamptz;
  v_rule public.regulator_rules; v_cat public.incident_categories;
  v_programs text[]; v_plan uuid; v_class uuid; v_reason text;
  v_reportable boolean := false; v_caps int;
begin
  -- Only route reportable incidents; everything else is a local record.
  -- Reportability is decided per PROGRAMME from config, so resolve the programme first.

  -- (a) explicit on the incident
  v_program := nullif(new.program, '');

  -- (b) else from the client's ENGAGEMENTS (Phase 0). Concurrent programmes = ambiguous.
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
        and (ec.effective_to is null)
      order by ec.version desc limit 1;
    elsif v_programs is not null and array_length(v_programs,1) > 1 then
      v_reason := format('client holds concurrent engagements across programmes (%s) — incident cannot be tied to one',
                         array_to_string(v_programs, ' + '));
    end if;
  end if;

  -- (c) else a single enabled tenant capability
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

  -- Decide reportability + priority from the PROGRAMME'S taxonomy.
  if v_program is not null then
    select * into v_cat from public.incident_categories
     where program = v_program and code = new.incident_type and is_active;
    if v_cat.id is not null then
      v_reportable := v_cat.is_reportable;
      v_priority := coalesce(v_cat.priority, 2);
    else
      -- Not a named category for this programme: fall back to severity so a serious incident is
      -- never silently dropped just because its type string is not in the taxonomy.
      v_reportable := new.severity in ('critical','high','serious');
      v_priority := case when new.severity in ('critical','serious') then 1 else 2 end;
    end if;
  else
    -- Programme unknown: use severity only to decide whether this NEEDS triage.
    v_reportable := new.severity in ('critical','high','serious')
                    or exists (select 1 from public.incident_categories
                               where code = new.incident_type and is_reportable and is_active);
  end if;

  if not v_reportable then
    new.triage_status := 'not_required';
    return new;
  end if;

  -- FAIL-SAFE: reportable but unresolvable -> blocking, queryable triage state. Never auto-route,
  -- never drop, and never silently pick a programme.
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

  v_due := public.incident_notification_due(coalesce(new.reported_at, now()), new.tenant_id, v_program, v_priority);

  new.program                      := v_program;
  new.care_plan_id                 := coalesce(new.care_plan_id, v_plan);
  new.engagement_classification_id := coalesce(new.engagement_classification_id, v_class);
  new.category_code                := coalesce(new.category_code, v_cat.code);
  -- Legacy NDIS-only enum: populate ONLY when the code is genuinely one of its labels (SIRS codes
  -- are not members of ndis_reportable_incident_category).
  if new.reportable_category is null and v_cat.code is not null
     and exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                 where t.typname = 'ndis_reportable_incident_category' and e.enumlabel = v_cat.code) then
    new.reportable_category := v_cat.code::public.ndis_reportable_incident_category;
  end if;
  new.notification_due_at          := coalesce(new.notification_due_at, v_due);
  new.triage_status                := 'routed';
  new.triage_reason                := null;
  return new;
end; $$;

comment on function public.route_incident_to_regulator() is
  'BEFORE trigger. Resolves the programme (explicit -> engagement classification -> single tenant capability), decides reportability/priority from the programme''s own taxonomy, and computes the deadline from regulator_rules (NDIS P2 = 5 BUSINESS days). Ambiguous or unresolvable reportable incidents get triage_status=needs_triage — blocking and queryable — instead of being silently routed to NDIS.';

-- It must run BEFORE so it can populate the row, and it must re-run when the programme is filled in
-- later (the old AFTER-INSERT-only trigger never re-routed a manually classified incident).
drop trigger if exists route_incident_to_regulator on public.incidents;
drop trigger if exists trg_route_incident_to_regulator on public.incidents;
create trigger trg_route_incident_to_regulator
  before insert or update of program, incident_type, severity, client_id, reported_at, occurred_at
  on public.incidents
  for each row execute function public.route_incident_to_regulator();

-- Create/refresh the regulator notification row AFTER the routing decision is on the row.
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
    return new;
  end if;

  insert into public.regulatory_notifications
    (tenant_id, incident_id, client_id, regulator, scheme, program, priority, status, due_at, notify_within, payload)
  values
    (new.tenant_id, new.id, new.client_id, v_rule.regulator, v_rule.scheme, new.program,
     v_rule.priority, 'pending',
     coalesce(new.notification_due_at,
              public.incident_notification_due(coalesce(new.reported_at, now()), new.tenant_id, new.program, v_rule.priority)),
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
  after insert or update of triage_status, program on public.incidents
  for each row execute function public.tg_incident_regulatory_notification();

-- Notify managers when an incident lands in triage — it is blocking, so it must not sit unseen.
create or replace function public.tg_incident_triage_notify()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if new.triage_status = 'needs_triage'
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

drop trigger if exists trg_incident_triage_notify on public.incidents;
create trigger trg_incident_triage_notify
  after insert or update of triage_status on public.incidents
  for each row execute function public.tg_incident_triage_notify();

-- ---------------------------------------------------------------------------
-- 5. An incident with an outstanding regulator notification cannot be closed
-- ---------------------------------------------------------------------------
create or replace function public.validate_incident_resolution()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if new.assigned_to is null then
    raise exception 'Incident must be assigned before resolving';
  end if;
  if new.resolution_notes is null or length(trim(new.resolution_notes)) < 20 then
    raise exception 'Resolution notes must be at least 20 characters';
  end if;
  if new.triage_status = 'needs_triage' then
    raise exception 'This incident is awaiting triage — confirm the programme and regulator before resolving it';
  end if;
  if exists (select 1 from public.regulatory_notifications rn
             where rn.incident_id = new.id and rn.status in ('pending','overdue')) then
    raise exception 'A regulator notification for this incident is still outstanding — lodge it (or withdraw it) before resolving';
  end if;
  return new;
end; $$;

comment on function public.validate_incident_resolution() is
  'Blocks resolving an incident that is unassigned, under-documented, awaiting triage, or still has a pending/overdue regulator notification. Previously an incident with an un-lodged 24-hour report could be closed.';
