-- Phase 6 slice 1 — privacy complaints and the notifiable-data-breach register.
--
-- WHAT WAS WRONG. The public site advertises "Privacy complaints" in its main navigation and has a
-- full page of APP/OAIC content explaining how to lodge one. The route redirects to /complaints,
-- which files a generic `feedback` row. So a person exercising a right under the Privacy Act 1988
-- got their complaint recorded as general feedback, with no acknowledgement obligation, no response
-- clock, and no path to the OAIC. The capability was advertised and absent — the same class of
-- overclaim as the price cap that never blocked.
--
-- And there was NO breach register of any kind. Not a table, not a column: `%breach%` matched nothing
-- in the schema. For a platform holding health information about disabled and elderly people, the
-- Notifiable Data Breaches scheme (Privacy Act Part IIIC) is not optional, and "we handle it in a
-- document under docs/isms/" is not a register.
--
-- TIMEFRAMES ARE CONFIG, NOT CONSTANTS. The defaults below reflect the NDB scheme's 30-day
-- assessment period and a 30-day complaint response, but this migration does NOT assert them as
-- verified current law — they have not been checked against OAIC guidance as part of this change,
-- and §7 forbids hardcoding a rule that can change. They are per-tenant settings so an operator sets
-- what their obligations actually are, and the UI states where the number came from.

-- ---------------------------------------------------------------------------
-- 1. Who handles this, and on what clock
-- ---------------------------------------------------------------------------
create table if not exists public.privacy_config (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  -- A named human. The Privacy Act expects an identifiable contact, and "the admin team" is not one.
  privacy_officer_id uuid,
  privacy_officer_email text,
  complaint_acknowledge_days integer not null default 7,
  complaint_response_days integer not null default 30,
  breach_assessment_days integer not null default 30,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.privacy_config enable row level security;
drop policy if exists pc_read on public.privacy_config;
create policy pc_read on public.privacy_config for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists pc_write on public.privacy_config;
create policy pc_write on public.privacy_config for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin')))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and (public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin')));
drop trigger if exists trg_privacy_config_updated_at on public.privacy_config;
create trigger trg_privacy_config_updated_at before update on public.privacy_config
  for each row execute function public.set_updated_at();
grant select, insert, update on public.privacy_config to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Privacy complaints — distinct from feedback because the handling is statutory
-- ---------------------------------------------------------------------------
create table if not exists public.privacy_complaints (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  reference text,

  -- The complainant may be the individual, or someone acting for them, or anonymous.
  complainant_name text,
  complainant_email text,
  complainant_phone text,
  is_anonymous boolean not null default false,
  acting_for_individual boolean not null default false,
  client_id uuid references public.clients(id) on delete set null,

  what_happened text not null,
  information_involved text,
  occurred_on date,
  desired_outcome text,

  received_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledge_due_at timestamptz,
  response_due_at timestamptz,
  responded_at timestamptz,
  outcome text,
  outcome_notes text,

  assigned_to uuid,
  status text not null default 'received',

  -- A complainant may go to the OAIC whether or not we escalate; recording it either way.
  escalated_to_oaic_at timestamptz,
  oaic_reference text,

  -- When a complaint reveals a breach, the two records are linked rather than duplicated.
  breach_id uuid,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='pcx_status_ck') then
    alter table public.privacy_complaints add constraint pcx_status_ck check (
      status in ('received','acknowledged','investigating','responded','closed','withdrawn'));
  end if;
  if not exists (select 1 from pg_constraint where conname='pcx_outcome_ck') then
    alter table public.privacy_complaints add constraint pcx_outcome_ck check (
      outcome is null or outcome in ('upheld','partially_upheld','not_upheld','resolved_informally','withdrawn'));
  end if;
  -- Anonymity has a consequence the form must be honest about: we cannot write back.
  if not exists (select 1 from pg_constraint where conname='pcx_contactable_ck') then
    alter table public.privacy_complaints add constraint pcx_contactable_ck check (
      is_anonymous or coalesce(complainant_email,'') <> '' or coalesce(complainant_phone,'') <> '');
  end if;
end $$;

create index if not exists pcx_open_idx on public.privacy_complaints (tenant_id, status)
  where status not in ('closed','withdrawn');

comment on table public.privacy_complaints is
  'Complaints about the handling of personal information, under the Privacy Act 1988 / APPs. Kept '
  'apart from feedback_submissions because the obligations differ: acknowledgement, a response '
  'deadline, and a route to the OAIC. Filing these as general feedback — which is what the dead '
  '/privacy-complaints redirect did — loses all three.';

-- ---------------------------------------------------------------------------
-- 3. The breach register (NDB scheme, Privacy Act Part IIIC)
-- ---------------------------------------------------------------------------
create table if not exists public.data_breach_assessments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  reference text,

  discovered_at timestamptz not null default now(),
  discovered_by uuid,
  description text not null,
  -- Health information raises the harm threshold; recording what was involved drives that judgement.
  information_types text[] not null default '{}',
  individuals_affected integer,
  individuals_identified boolean not null default false,

  containment_actions text,
  contained_at timestamptz,

  -- The assessment clock starts at discovery, not at whenever someone opens the file.
  assessment_due_at timestamptz,
  assessment_completed_at timestamptz,
  assessed_by uuid,
  -- "Eligible data breach" = likely to result in serious harm and not prevented by remedial action.
  is_eligible_data_breach boolean,
  assessment_reasons text,
  serious_harm_factors text,

  oaic_notified_at timestamptz,
  oaic_reference text,
  individuals_notified_at timestamptz,
  individuals_notification_method text,

  status text not null default 'assessing',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='dba_status_ck') then
    alter table public.data_breach_assessments add constraint dba_status_ck check (
      status in ('assessing','not_eligible','eligible_notifying','notified','closed'));
  end if;
  -- A completed assessment must say what it decided. "Assessed" with no verdict is not an assessment.
  if not exists (select 1 from pg_constraint where conname='dba_verdict_ck') then
    alter table public.data_breach_assessments add constraint dba_verdict_ck check (
      assessment_completed_at is null or is_eligible_data_breach is not null);
  end if;
end $$;

create index if not exists dba_open_idx on public.data_breach_assessments (tenant_id, status)
  where status not in ('closed','not_eligible');

comment on table public.data_breach_assessments is
  'Notifiable Data Breaches register (Privacy Act Part IIIC). A suspected breach is assessed within '
  'the configured period; if it is likely to cause serious harm and remedial action has not removed '
  'that likelihood, the OAIC and the affected individuals must be notified. Before this table there '
  'was no register at all — %breach% matched nothing in the schema.';

do $$
begin
  if not exists (select 1 from pg_constraint where conname='pcx_breach_fk') then
    alter table public.privacy_complaints
      add constraint pcx_breach_fk foreign key (breach_id)
      references public.data_breach_assessments(id) on delete set null;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 4. RLS — privacy matters are not general staff reading
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['privacy_complaints','data_breach_assessments'] loop
    execute format('alter table public.%I enable row level security', t);

    -- Only the privacy officer and administrators. A complaint about mishandled information must not
    -- itself be readable by every staff member in the organisation.
    execute format('drop policy if exists %I on public.%I', t||'_read', t);
    execute format($f$
      create policy %I on public.%I for select to authenticated
        using (tenant_id = public.get_user_tenant_id(auth.uid())
               and (public.has_role(auth.uid(),'company_admin')
                    or public.has_role(auth.uid(),'platform_admin')
                    or auth.uid() = (select privacy_officer_id from public.privacy_config pc
                                      where pc.tenant_id = %I.tenant_id)))$f$, t||'_read', t, t);

    execute format('drop policy if exists %I on public.%I', t||'_write', t);
    execute format($f$
      create policy %I on public.%I for all to authenticated
        using (tenant_id = public.get_user_tenant_id(auth.uid())
               and (public.has_role(auth.uid(),'company_admin')
                    or public.has_role(auth.uid(),'platform_admin')
                    or auth.uid() = (select privacy_officer_id from public.privacy_config pc
                                      where pc.tenant_id = %I.tenant_id)))
        with check (tenant_id = public.get_user_tenant_id(auth.uid()))$f$, t||'_write', t, t);

    execute format('drop policy if exists auditor_no_insert on public.%I', t);
    execute format('create policy auditor_no_insert on public.%I as restrictive for insert to authenticated with check (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_update on public.%I', t);
    execute format('create policy auditor_no_update on public.%I as restrictive for update to authenticated using (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_delete on public.%I', t);
    execute format('create policy auditor_no_delete on public.%I as restrictive for delete to authenticated using (not public.current_user_is_auditor())', t);

    execute format('drop trigger if exists %I on public.%I', 'trg_'||t||'_updated_at', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()',
                   'trg_'||t||'_updated_at', t);
    execute format('drop trigger if exists %I on public.%I', 'trg_'||t||'_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.tg_audit_row()',
                   'trg_'||t||'_audit', t);

    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Lodging — the clocks start on receipt, computed, never typed
-- ---------------------------------------------------------------------------
create or replace function public.tg_privacy_complaint_clocks()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_ack int; v_resp int;
begin
  if tg_op = 'INSERT' then
    select coalesce(complaint_acknowledge_days, 7), coalesce(complaint_response_days, 30)
      into v_ack, v_resp from public.privacy_config where tenant_id = new.tenant_id;
    v_ack := coalesce(v_ack, 7);
    v_resp := coalesce(v_resp, 30);

    new.acknowledge_due_at := coalesce(new.acknowledge_due_at,
                                       new.received_at + make_interval(days => v_ack));
    new.response_due_at := coalesce(new.response_due_at,
                                    new.received_at + make_interval(days => v_resp));
    new.reference := coalesce(new.reference,
      'PC-' || to_char(new.received_at, 'YYYYMM') || '-' || upper(substr(replace(new.id::text,'-',''), 1, 6)));
  end if;
  return new;
end $$;

drop trigger if exists trg_pcx_clocks on public.privacy_complaints;
create trigger trg_pcx_clocks before insert on public.privacy_complaints
  for each row execute function public.tg_privacy_complaint_clocks();

create or replace function public.tg_breach_clocks()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_days int;
begin
  if tg_op = 'INSERT' then
    select coalesce(breach_assessment_days, 30) into v_days
      from public.privacy_config where tenant_id = new.tenant_id;
    -- Measured from DISCOVERY, so a file opened late does not buy extra time.
    new.assessment_due_at := coalesce(new.assessment_due_at,
                                      new.discovered_at + make_interval(days => coalesce(v_days, 30)));
    new.reference := coalesce(new.reference,
      'DB-' || to_char(new.discovered_at, 'YYYYMM') || '-' || upper(substr(replace(new.id::text,'-',''), 1, 6)));
  end if;
  return new;
end $$;

drop trigger if exists trg_dba_clocks on public.data_breach_assessments;
create trigger trg_dba_clocks before insert on public.data_breach_assessments
  for each row execute function public.tg_breach_clocks();

-- Public lodgement: someone whose information was mishandled may have no login at all.
create or replace function public.lodge_privacy_complaint(
  _tenant_id uuid,
  _what_happened text,
  _complainant_name text default null,
  _complainant_email text default null,
  _complainant_phone text default null,
  _is_anonymous boolean default false,
  _acting_for_individual boolean default false,
  _information_involved text default null,
  _occurred_on date default null,
  _desired_outcome text default null
)
returns text
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_id uuid; v_ref text;
begin
  if coalesce(btrim(_what_happened), '') = '' then
    raise exception 'describe what happened' using errcode='22023';
  end if;
  if not _is_anonymous
     and coalesce(btrim(_complainant_email),'') = ''
     and coalesce(btrim(_complainant_phone),'') = '' then
    raise exception 'give an email or phone number so we can respond, or lodge it anonymously'
      using errcode='22023';
  end if;
  if not exists (select 1 from public.tenants where id = _tenant_id) then
    raise exception 'unknown organisation' using errcode='42704';
  end if;

  insert into public.privacy_complaints (
    tenant_id, what_happened, complainant_name, complainant_email, complainant_phone,
    is_anonymous, acting_for_individual, information_involved, occurred_on, desired_outcome)
  values (
    _tenant_id, btrim(_what_happened), nullif(btrim(_complainant_name),''),
    nullif(btrim(_complainant_email),''), nullif(btrim(_complainant_phone),''),
    coalesce(_is_anonymous,false), coalesce(_acting_for_individual,false),
    nullif(btrim(_information_involved),''), _occurred_on, nullif(btrim(_desired_outcome),''))
  returning id, reference into v_id, v_ref;

  return v_ref;
end $$;

-- Deliberately callable by anon: a person exercising a privacy right should not need an account.
revoke all on function public.lodge_privacy_complaint(uuid,text,text,text,text,boolean,boolean,text,date,text) from public;
grant execute on function public.lodge_privacy_complaint(uuid,text,text,text,text,boolean,boolean,text,date,text) to anon, authenticated, service_role;

comment on function public.lodge_privacy_complaint(uuid,text,text,text,text,boolean,boolean,text,date,text) is
  'Public lodgement of a privacy complaint. Executable by anon on purpose — the person whose '
  'information was mishandled may not be a user of this system. Returns the reference only, never '
  'the row, so nothing about other complaints is readable from the public path.';

-- ---------------------------------------------------------------------------
-- 6. What is overdue — the question the register exists to answer
-- ---------------------------------------------------------------------------
create or replace function public.privacy_obligations_due(_tenant uuid default null)
returns table (
  kind text, id uuid, reference text, what text,
  due_at timestamptz, days_remaining numeric, overdue boolean
)
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  with t as (select coalesce(_tenant, public.get_user_tenant_id(auth.uid())) as tid)
  select 'complaint_acknowledgement', c.id, c.reference, left(c.what_happened, 120),
         c.acknowledge_due_at,
         round(extract(epoch from (c.acknowledge_due_at - now()))/86400.0, 1),
         c.acknowledge_due_at < now()
    from public.privacy_complaints c, t
   where c.tenant_id = t.tid and c.acknowledged_at is null
     and c.status not in ('closed','withdrawn')
  union all
  select 'complaint_response', c.id, c.reference, left(c.what_happened, 120),
         c.response_due_at,
         round(extract(epoch from (c.response_due_at - now()))/86400.0, 1),
         c.response_due_at < now()
    from public.privacy_complaints c, t
   where c.tenant_id = t.tid and c.responded_at is null
     and c.status not in ('closed','withdrawn')
  union all
  select 'breach_assessment', b.id, b.reference, left(b.description, 120),
         b.assessment_due_at,
         round(extract(epoch from (b.assessment_due_at - now()))/86400.0, 1),
         b.assessment_due_at < now()
    from public.data_breach_assessments b, t
   where b.tenant_id = t.tid and b.assessment_completed_at is null
     and b.status not in ('closed','not_eligible')
  union all
  -- An eligible breach that has been assessed but not notified is the most urgent state there is:
  -- the obligation is "as soon as practicable", so there is no future due date to count down to.
  select 'oaic_notification', b.id, b.reference, left(b.description, 120),
         b.assessment_completed_at,
         0, true
    from public.data_breach_assessments b, t
   where b.tenant_id = t.tid and coalesce(b.is_eligible_data_breach,false)
     and b.oaic_notified_at is null and b.status <> 'closed'
  order by 5 nulls last;
$$;

revoke all on function public.privacy_obligations_due(uuid) from public, anon;
grant execute on function public.privacy_obligations_due(uuid) to authenticated, service_role;

-- Completing an assessment is a decision, so it must record what was decided and why.
create or replace function public.complete_breach_assessment(
  _breach_id uuid,
  _is_eligible boolean,
  _reasons text,
  _serious_harm_factors text default null
)
returns text
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid;
begin
  if coalesce(btrim(_reasons),'') = '' then
    raise exception 'record the reasoning — an assessment without reasons cannot be defended later'
      using errcode='22023';
  end if;
  select tenant_id into v_tenant from public.data_breach_assessments where id = _breach_id;
  if v_tenant is null then raise exception 'breach not found' using errcode='42704'; end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;

  update public.data_breach_assessments
     set assessment_completed_at = now(),
         assessed_by = auth.uid(),
         is_eligible_data_breach = _is_eligible,
         assessment_reasons = _reasons,
         serious_harm_factors = coalesce(_serious_harm_factors, serious_harm_factors),
         status = case when _is_eligible then 'eligible_notifying' else 'not_eligible' end
   where id = _breach_id;

  return case when _is_eligible then 'eligible_notifying' else 'not_eligible' end;
end $$;

revoke all on function public.complete_breach_assessment(uuid,boolean,text,text) from public, anon;
grant execute on function public.complete_breach_assessment(uuid,boolean,text,text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Assertions
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conname='dba_verdict_ck') then
    raise exception 'a breach assessment could be marked complete with no verdict';
  end if;
  if not exists (select 1 from pg_constraint where conname='pcx_contactable_ck') then
    raise exception 'a named complaint could be lodged with no way to reply to it';
  end if;
  if not has_function_privilege('anon', 'public.lodge_privacy_complaint(uuid,text,text,text,text,boolean,boolean,text,date,text)', 'execute') then
    raise exception 'anon cannot lodge a privacy complaint — the public path is still dead';
  end if;
  if has_table_privilege('anon', 'public.privacy_complaints', 'select') then
    raise exception 'anon can READ privacy complaints — lodging must not imply reading';
  end if;
end $$;
