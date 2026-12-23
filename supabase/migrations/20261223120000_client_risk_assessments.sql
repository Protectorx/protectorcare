-- Client risk assessments (parity A07).
--
-- A risk assessment records the hazards around one client: who is at risk, how likely and how bad each is before
-- and after the controls, what the controls are and who owns them, and when the assessment is next reviewed.
--
-- Versions. Each assessment is a series of versions (series_id is the first version's id). A version starts as a
-- draft, is approved by staff, and is then fixed: a review copies the approved version into a new draft, and
-- approving that draft marks the old version superseded. So the history of every assessment is kept in full, and a
-- series has at most one draft and at most one approved (current) version. Archiving ends a series (the risk no
-- longer applies); its versions stay.
--
-- Risk matrix (the product's default, 5 x 5): likelihood 1 rare .. 5 almost certain, consequence 1 insignificant ..
-- 5 catastrophic; score = likelihood x consequence; 1-4 low, 5-9 medium, 10-16 high, 20-25 extreme. A hazard's
-- rating is its residual score (after controls); an assessment's overall rating is its worst hazard's. The same
-- matrix is in src/lib/risk-assessment.ts.
--
-- Who sees what (SELECT, by RLS):
--   * staff of the organisation (manager, company_admin, platform_admin), the client's assigned support
--     coordinator, and an office reader (viewer or auditor with no worker role or employee record,
--     _worker_scope_office_reader): every version, drafts included;
--   * a worker: only the current approved version, and only for a client they are rostered to or assigned to
--     (is_my_client, the rule the other clinical tables use);
--   * nobody outside the organisation, and no portal login.
-- Who writes (only through the functions below; no client role holds INSERT, UPDATE or DELETE on either table):
--   * staff and the client's assigned coordinator (can_write_client_plan) create and edit drafts, start reviews
--     and discard drafts;
--   * staff alone approve a draft and archive an assessment.
-- Triggers keep approved versions fixed whoever writes (the service role included): an approved, superseded or
-- archived version's content never changes, its hazards never change, and it is never deleted except when its
-- client (or organisation) is deleted, and then only by staff or the server. Neither table can be truncated.
-- The people columns (created_by, approved_by, archived_by) are kept as plain ids, not foreign keys, so deleting a
-- login neither fails on the fixed history nor erases who approved it.
--
-- Alerts. run_risk_assessment_review_cycle() runs daily (cron 'risk-assessment-reviews', 20:50 UTC, early morning in
-- Australia): once when a current assessment's review falls due within 14 days, once when it falls overdue and then
-- weekly while it stays overdue, it notifies the organisation's managers (linked to Client Management) and the
-- client's assigned coordinators (linked to their coordination workspace).

-- ---- 1. the matrix ----------------------------------------------------------------------------------------------
create or replace function public.risk_rating(_score integer)
returns text
language sql immutable parallel safe
set search_path to 'pg_catalog'
as $$
  select case when _score is null or _score < 1 or _score > 25 then null
              when _score <= 4 then 'low'
              when _score <= 9 then 'medium'
              when _score <= 16 then 'high'
              else 'extreme' end
$$;
revoke all on function public.risk_rating(integer) from public, anon;
grant execute on function public.risk_rating(integer) to authenticated, service_role;
comment on function public.risk_rating(integer) is
  'The default 5 x 5 risk matrix: a likelihood x consequence score of 1-4 is low, 5-9 medium, 10-16 high, 20-25 extreme.';

create or replace function public.risk_rating_rank(_rating text)
returns integer
language sql immutable parallel safe
set search_path to 'pg_catalog'
as $$
  select case _rating when 'low' then 1 when 'medium' then 2 when 'high' then 3 when 'extreme' then 4 end
$$;
revoke all on function public.risk_rating_rank(text) from public, anon;
grant execute on function public.risk_rating_rank(text) to authenticated, service_role;

-- ---- 2. tables --------------------------------------------------------------------------------------------------
create table if not exists public.client_risk_assessments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  series_id uuid not null,
  version integer not null default 1 check (version >= 1),
  supersedes_id uuid references public.client_risk_assessments(id),
  title text not null check (length(btrim(title)) between 1 and 200),
  assessment_type text not null default 'general' check (assessment_type in (
    'general', 'falls', 'home_environment', 'behaviour', 'manual_handling', 'medical', 'medication',
    'community_access', 'transport', 'mealtime', 'other')),
  status text not null default 'draft' check (status in ('draft', 'approved', 'superseded', 'archived')),
  review_reason text not null default 'initial' check (review_reason in (
    'initial', 'scheduled', 'incident', 'change_in_needs', 'new_hazard', 'other')),
  review_note text check (review_note is null or length(review_note) <= 2000),
  summary text check (summary is null or length(summary) <= 4000),
  review_interval_months integer not null default 12 check (review_interval_months between 1 and 24),
  assessed_on date not null default current_date,
  overall_rating text check (overall_rating in ('low', 'medium', 'high', 'extreme')),
  next_review_due date,
  created_by uuid,
  approved_by uuid,
  approved_at timestamptz,
  archived_by uuid,
  archived_at timestamptz,
  archive_reason text check (archive_reason is null or length(archive_reason) <= 2000),
  last_alerted_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint client_risk_assessments_series_version_uq unique (series_id, version),
  -- a draft carries no approval; anything past draft was approved, with its rating and review date
  constraint client_risk_assessments_approval_ck check (
    case when status = 'draft'
           then approved_at is null and overall_rating is null and next_review_due is null and archived_at is null
         else approved_at is not null and overall_rating is not null and next_review_due is not null
    end),
  constraint client_risk_assessments_archive_ck check (
    (status = 'archived') = (archived_at is not null) and (archived_at is null or archive_reason is not null))
);
create unique index if not exists client_risk_assessments_one_current_uq
  on public.client_risk_assessments (series_id) where status = 'approved';
create unique index if not exists client_risk_assessments_one_draft_uq
  on public.client_risk_assessments (series_id) where status = 'draft';
create index if not exists client_risk_assessments_client_idx
  on public.client_risk_assessments (tenant_id, client_id, status);
create index if not exists client_risk_assessments_due_idx
  on public.client_risk_assessments (next_review_due) where status = 'approved';

comment on table public.client_risk_assessments is
  'One version of a client risk assessment (series_id groups the versions). draft -> approved -> superseded by the next approved version, or archived. Written only through the risk_assessment_* functions; approved versions are fixed (tg_client_risk_assessment_guard).';
comment on column public.client_risk_assessments.series_id is 'The first version''s id; every version of one assessment shares it.';
comment on column public.client_risk_assessments.overall_rating is 'Set on approval: the worst residual rating of the version''s hazards.';
comment on column public.client_risk_assessments.next_review_due is 'Set on approval: assessed_on plus review_interval_months, or an earlier date staff chose.';
comment on column public.client_risk_assessments.created_by is 'The login that created this version (a plain id: history outlives the login).';
comment on column public.client_risk_assessments.approved_by is 'The login that approved this version (a plain id: history outlives the login).';
comment on column public.client_risk_assessments.last_alerted_on is 'The day run_risk_assessment_review_cycle() last raised a review alert for this version.';

create table if not exists public.client_risk_hazards (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  assessment_id uuid not null references public.client_risk_assessments(id) on delete cascade,
  position integer not null default 0,
  hazard text not null check (length(btrim(hazard)) between 1 and 500),
  category text not null default 'other' check (category in (
    'falls', 'behaviour', 'medical', 'medication', 'environment', 'manual_handling', 'community', 'transport',
    'mealtime', 'infection', 'self_harm', 'abuse_neglect', 'other')),
  at_risk text[] not null default array['client']::text[]
    check (cardinality(at_risk) between 1 and 3 and at_risk <@ array['client', 'worker', 'others']::text[]),
  likelihood smallint not null check (likelihood between 1 and 5),
  consequence smallint not null check (consequence between 1 and 5),
  controls text check (controls is null or length(controls) <= 4000),
  residual_likelihood smallint not null check (residual_likelihood between 1 and 5),
  residual_consequence smallint not null check (residual_consequence between 1 and 5),
  responsible text check (responsible is null or length(responsible) <= 200),
  inherent_score smallint generated always as (likelihood * consequence) stored,
  residual_score smallint generated always as (residual_likelihood * residual_consequence) stored,
  residual_rating text generated always as (
    case when residual_likelihood * residual_consequence <= 4 then 'low'
         when residual_likelihood * residual_consequence <= 9 then 'medium'
         when residual_likelihood * residual_consequence <= 16 then 'high'
         else 'extreme' end) stored,
  created_at timestamptz not null default now(),
  -- controls do not make a hazard worse
  constraint client_risk_hazards_residual_ck check (residual_likelihood * residual_consequence <= likelihood * consequence)
);
create index if not exists client_risk_hazards_assessment_idx on public.client_risk_hazards (assessment_id, position);
create index if not exists client_risk_hazards_client_idx on public.client_risk_hazards (tenant_id, client_id);

comment on table public.client_risk_hazards is
  'The hazards of one client_risk_assessments version: likelihood x consequence before and after controls (residual_rating by the default matrix). Changeable only while the version is a draft.';

-- ---- 3. guards: approved versions are fixed -----------------------------------------------------------------------
create or replace function public.tg_client_risk_assessment_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare v_prev public.client_risk_assessments; v_client_tenant uuid;
begin
  if tg_op = 'DELETE' then
    -- a draft may be discarded; a version past draft goes only with its client or organisation (the foreign-key
    -- cascade, which runs after that row is gone), and only when staff or the server deletes it
    if old.status <> 'draft' then
      if exists (select 1 from public.clients c where c.id = old.client_id)
         and exists (select 1 from public.tenants t where t.id = old.tenant_id) then
        raise exception 'an approved risk assessment version is kept: archive the assessment instead'
          using errcode = '55000';
      end if;
      if auth.uid() is not null and not public.is_tenant_staff(auth.uid()) then
        raise exception 'only a manager or administrator deletes a client with approved risk assessments'
          using errcode = '42501';
      end if;
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'a risk assessment version starts as a draft' using errcode = '55000';
    end if;
    select c.tenant_id into v_client_tenant from public.clients c where c.id = new.client_id and c.deleted_at is null;
    if v_client_tenant is distinct from new.tenant_id then
      raise exception 'the client is not in this organisation' using errcode = '42501';
    end if;
    if new.supersedes_id is null then
      new.series_id := coalesce(new.series_id, new.id);
      if new.series_id <> new.id or new.version <> 1 then
        raise exception 'a new risk assessment is version 1 of its own series' using errcode = '55000';
      end if;
    else
      select * into v_prev from public.client_risk_assessments p where p.id = new.supersedes_id;
      if v_prev.id is null or v_prev.status <> 'approved' or v_prev.client_id <> new.client_id
         or v_prev.tenant_id <> new.tenant_id or v_prev.series_id is distinct from new.series_id
         or new.version <> v_prev.version + 1 then
        raise exception 'a review must follow the current approved version of the same assessment' using errcode = '55000';
      end if;
    end if;
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;

  -- UPDATE
  if (new.id, new.tenant_id, new.client_id, new.series_id, new.version, new.created_by, new.created_at)
     is distinct from (old.id, old.tenant_id, old.client_id, old.series_id, old.version, old.created_by, old.created_at)
     or new.supersedes_id is distinct from old.supersedes_id then
    raise exception 'a risk assessment version keeps its identity, client and place in its series' using errcode = '55000';
  end if;
  if old.status = 'draft' then
    if new.status not in ('draft', 'approved') then
      raise exception 'a draft is approved before it can be superseded or archived' using errcode = '55000';
    end if;
  else
    -- past draft only the status moves on (approved -> superseded or archived) and the alert day is kept
    if (new.title, new.assessment_type, new.review_reason, new.review_note, new.summary, new.review_interval_months,
        new.assessed_on, new.overall_rating, new.next_review_due, new.approved_by, new.approved_at)
       is distinct from
       (old.title, old.assessment_type, old.review_reason, old.review_note, old.summary, old.review_interval_months,
        old.assessed_on, old.overall_rating, old.next_review_due, old.approved_by, old.approved_at) then
      raise exception 'an approved risk assessment version cannot be changed: start a review' using errcode = '55000';
    end if;
    if old.status = 'approved' then
      if new.status not in ('approved', 'superseded', 'archived') then
        raise exception 'an approved version is superseded or archived, never made a draft again' using errcode = '55000';
      end if;
      if new.status <> 'archived' and (new.archived_by, new.archived_at, new.archive_reason)
                                      is distinct from (old.archived_by, old.archived_at, old.archive_reason) then
        raise exception 'only archiving records an archive' using errcode = '55000';
      end if;
    elsif row(new.*) is distinct from row(old.*) then
      raise exception 'a superseded or archived risk assessment version is history and does not change' using errcode = '55000';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.tg_client_risk_assessment_guard() from public, anon, authenticated;

drop trigger if exists trg_client_risk_assessment_guard on public.client_risk_assessments;
create trigger trg_client_risk_assessment_guard
  before insert or update or delete on public.client_risk_assessments
  for each row execute function public.tg_client_risk_assessment_guard();

create or replace function public.tg_client_risk_hazard_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare v_parent public.client_risk_assessments;
begin
  if tg_op = 'DELETE' then
    -- with a draft, or after its version is gone; otherwise only with the client or organisation (as above)
    select * into v_parent from public.client_risk_assessments a where a.id = old.assessment_id;
    if v_parent.id is not null and v_parent.status <> 'draft' then
      if exists (select 1 from public.clients c where c.id = old.client_id)
         and exists (select 1 from public.tenants t where t.id = old.tenant_id) then
        raise exception 'the hazards of an approved risk assessment version are kept' using errcode = '55000';
      end if;
      if auth.uid() is not null and not public.is_tenant_staff(auth.uid()) then
        raise exception 'only a manager or administrator deletes a client with approved risk assessments'
          using errcode = '42501';
      end if;
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and new.assessment_id is distinct from old.assessment_id then
    raise exception 'a hazard stays with its assessment version' using errcode = '55000';
  end if;
  select * into v_parent from public.client_risk_assessments a where a.id = new.assessment_id;
  if v_parent.id is null or v_parent.status <> 'draft' then
    raise exception 'hazards change only while the risk assessment is a draft' using errcode = '55000';
  end if;
  -- the hazard belongs to its assessment's client and organisation, whatever the writer said
  new.tenant_id := v_parent.tenant_id;
  new.client_id := v_parent.client_id;
  return new;
end $$;
revoke all on function public.tg_client_risk_hazard_guard() from public, anon, authenticated;

drop trigger if exists trg_client_risk_hazard_guard on public.client_risk_hazards;
create trigger trg_client_risk_hazard_guard
  before insert or update or delete on public.client_risk_hazards
  for each row execute function public.tg_client_risk_hazard_guard();

-- TRUNCATE fires no row trigger, so it is refused outright (the history of every organisation is in these tables)
create or replace function public.tg_client_risk_no_truncate()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  raise exception 'risk assessment history is kept: % cannot be truncated', tg_table_name using errcode = '55000';
end $$;
revoke all on function public.tg_client_risk_no_truncate() from public, anon, authenticated;

drop trigger if exists trg_client_risk_assessments_no_truncate on public.client_risk_assessments;
create trigger trg_client_risk_assessments_no_truncate
  before truncate on public.client_risk_assessments
  for each statement execute function public.tg_client_risk_no_truncate();
drop trigger if exists trg_client_risk_hazards_no_truncate on public.client_risk_hazards;
create trigger trg_client_risk_hazards_no_truncate
  before truncate on public.client_risk_hazards
  for each statement execute function public.tg_client_risk_no_truncate();

-- ---- 4. who sees what -------------------------------------------------------------------------------------------
alter table public.client_risk_assessments enable row level security;
alter table public.client_risk_hazards enable row level security;

revoke all on table public.client_risk_assessments from public, anon, authenticated;
revoke all on table public.client_risk_hazards from public, anon, authenticated;
grant select on table public.client_risk_assessments to authenticated;
grant select on table public.client_risk_hazards to authenticated;
revoke all on table public.client_risk_assessments from service_role;
revoke all on table public.client_risk_hazards from service_role;
grant select, insert, update, delete on table public.client_risk_assessments to service_role;
grant select, insert, update, delete on table public.client_risk_hazards to service_role;

drop policy if exists client_risk_assessments_read on public.client_risk_assessments;
create policy client_risk_assessments_read on public.client_risk_assessments for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and ((select public.is_tenant_staff(auth.uid()))
              or (select public._worker_scope_office_reader())
              or public._is_client_coordinator(client_id)
              or (status = 'approved' and public.is_my_client(client_id))));
comment on policy client_risk_assessments_read on public.client_risk_assessments is
  'Staff, office readers and the client''s assigned coordinator read every version; a worker reads only the current approved version, for a client they are rostered or assigned to.';

-- a hazard is visible exactly when its assessment version is (the subquery is itself under that table's RLS)
drop policy if exists client_risk_hazards_read on public.client_risk_hazards;
create policy client_risk_hazards_read on public.client_risk_hazards for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and exists (select 1 from public.client_risk_assessments a where a.id = client_risk_hazards.assessment_id));
comment on policy client_risk_hazards_read on public.client_risk_hazards is
  'A hazard is readable exactly when its assessment version is (client_risk_assessments_read).';

-- ---- 5. writes ----------------------------------------------------------------------------------------------------
-- The client a writer may work on: in the caller's organisation, not deleted, and the caller is staff of it or the
-- client's assigned coordinator (can_write_client_plan, which also refuses auditors); never an office reader.
create or replace function public._risk_assessment_client_gate(_client_id uuid, _approve boolean)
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
  if public._worker_scope_office_reader() or public.current_user_is_auditor() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if _approve then
    if not public.is_tenant_staff(auth.uid()) then
      raise exception 'only a manager or administrator approves or archives a risk assessment' using errcode = '42501';
    end if;
  elsif not public.can_write_client_plan(_client_id) then
    raise exception 'only staff or the client''s assigned coordinator write risk assessments' using errcode = '42501';
  end if;
  return v_tenant;
end $$;
revoke all on function public._risk_assessment_client_gate(uuid, boolean) from public, anon, authenticated;

-- The assessment as the caller's organisation holds it: one answer ('risk assessment not found') for an id that does
-- not exist and for another organisation's. With _lock, every version of its series is locked first, in id order,
-- so approve, start_review and archive on one series queue behind each other instead of deadlocking; the callers
-- load once without the lock, check the caller may act, then load again with it (so a refused caller locks nothing).
create or replace function public._risk_assessment_load(_assessment_id uuid, _lock boolean)
returns public.client_risk_assessments
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_row public.client_risk_assessments; v_series uuid;
begin
  select a.series_id into v_series from public.client_risk_assessments a
   where a.id = _assessment_id and a.tenant_id = public.get_user_tenant_id(auth.uid());
  if v_series is null then
    raise exception 'risk assessment not found' using errcode = '42704';
  end if;
  if _lock then
    perform 1 from public.client_risk_assessments a where a.series_id = v_series order by a.id for update;
  end if;
  select * into v_row from public.client_risk_assessments a where a.id = _assessment_id;
  if v_row.id is null then
    -- discarded (or its draft archived away) while this call waited for the lock
    raise exception 'risk assessment not found' using errcode = '42704';
  end if;
  return v_row;
end $$;
revoke all on function public._risk_assessment_load(uuid, boolean) from public, anon, authenticated;

create or replace function public._risk_assessment_today(_tenant uuid)
returns date
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select (now() at time zone coalesce(public.tenant_tz(_tenant), 'Australia/Sydney'))::date
$$;
revoke all on function public._risk_assessment_today(uuid) from public, anon, authenticated;

-- Create a draft (no _assessment_id) or replace an existing draft's details and hazards. _hazards is a JSON array
-- of objects: hazard, category, at_risk (array), likelihood, consequence, controls, residual_likelihood,
-- residual_consequence, responsible. Returns the draft's id.
create or replace function public.risk_assessment_save_draft(
  _assessment_id uuid,
  _client_id uuid,
  _title text,
  _assessment_type text default 'general',
  _summary text default null,
  _review_interval_months integer default 12,
  _assessed_on date default null,
  _review_note text default null,
  _hazards jsonb default '[]'::jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_row public.client_risk_assessments;
  v_tenant uuid; v_id uuid; v_today date; v_on date;
  h jsonb; n int := 0; v_at text[];
  v_l int; v_c int; v_rl int; v_rc int;
begin
  if _assessment_id is null then
    v_tenant := public._risk_assessment_client_gate(_client_id, false);
  else
    v_row := public._risk_assessment_load(_assessment_id, false);
    v_tenant := public._risk_assessment_client_gate(v_row.client_id, false);
    v_row := public._risk_assessment_load(_assessment_id, true);
    if _client_id is not null and _client_id <> v_row.client_id then
      raise exception 'a risk assessment stays with its client' using errcode = '22023';
    end if;
    if v_row.status <> 'draft' then
      raise exception 'only a draft can be edited: start a review of the approved version' using errcode = '55000';
    end if;
  end if;

  v_today := public._risk_assessment_today(v_tenant);
  v_on := coalesce(_assessed_on, v_row.assessed_on, v_today);
  if v_on > v_today then
    raise exception 'the assessment date cannot be in the future' using errcode = '22023';
  end if;
  if coalesce(btrim(_title), '') = '' then
    raise exception 'a risk assessment needs a title' using errcode = '22023';
  end if;
  if _hazards is null or jsonb_typeof(_hazards) <> 'array' then
    raise exception 'hazards must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(_hazards) > 60 then
    raise exception 'a risk assessment holds at most 60 hazards' using errcode = '22023';
  end if;

  if _assessment_id is null then
    insert into public.client_risk_assessments (tenant_id, client_id, title, assessment_type, summary,
                                                review_interval_months, assessed_on, review_note, created_by)
    values (v_tenant, _client_id, btrim(_title), coalesce(_assessment_type, 'general'), nullif(btrim(_summary), ''),
            coalesce(_review_interval_months, 12), v_on, nullif(btrim(_review_note), ''), auth.uid())
    returning id into v_id;
  else
    update public.client_risk_assessments
       set title = btrim(_title),
           assessment_type = coalesce(_assessment_type, 'general'),
           summary = nullif(btrim(_summary), ''),
           review_interval_months = coalesce(_review_interval_months, 12),
           assessed_on = v_on,
           review_note = nullif(btrim(_review_note), '')
     where id = _assessment_id;
    v_id := _assessment_id;
    delete from public.client_risk_hazards where assessment_id = v_id;
  end if;

  for h in select x from jsonb_array_elements(_hazards) x loop
    n := n + 1;
    if jsonb_typeof(h) <> 'object' then
      raise exception 'hazard % is not an object', n using errcode = '22023';
    end if;
    if coalesce(h->>'likelihood', '') !~ '^[1-5]$' or coalesce(h->>'consequence', '') !~ '^[1-5]$'
       or coalesce(h->>'residual_likelihood', '') !~ '^[1-5]$' or coalesce(h->>'residual_consequence', '') !~ '^[1-5]$' then
      raise exception 'hazard %: likelihood and consequence, before and after controls, are each 1 to 5', n
        using errcode = '22023';
    end if;
    v_l := (h->>'likelihood')::int; v_c := (h->>'consequence')::int;
    v_rl := (h->>'residual_likelihood')::int; v_rc := (h->>'residual_consequence')::int;
    if v_rl * v_rc > v_l * v_c then
      raise exception 'hazard %: the risk after controls cannot be higher than before', n using errcode = '22023';
    end if;
    if h ? 'at_risk' and jsonb_typeof(h->'at_risk') = 'array' then
      select coalesce(array_agg(distinct e), array[]::text[]) into v_at from jsonb_array_elements_text(h->'at_risk') e;
    elsif h ? 'at_risk' and jsonb_typeof(h->'at_risk') <> 'null' then
      raise exception 'hazard %: at_risk is a list', n using errcode = '22023';
    else
      v_at := array['client'];
    end if;
    if cardinality(v_at) = 0 or not v_at <@ array['client', 'worker', 'others'] then
      raise exception 'hazard %: who is at risk is one or more of client, worker, others', n using errcode = '22023';
    end if;
    insert into public.client_risk_hazards (tenant_id, client_id, assessment_id, position, hazard, category, at_risk,
                                            likelihood, consequence, controls, residual_likelihood,
                                            residual_consequence, responsible)
    values (v_tenant, coalesce(_client_id, v_row.client_id), v_id, n, btrim(coalesce(h->>'hazard', '')),
            coalesce(nullif(h->>'category', ''), 'other'), v_at, v_l, v_c, nullif(btrim(h->>'controls'), ''),
            v_rl, v_rc, nullif(btrim(h->>'responsible'), ''));
  end loop;
  return v_id;
end $$;
revoke all on function public.risk_assessment_save_draft(uuid, uuid, text, text, text, integer, date, text, jsonb) from public, anon;
grant execute on function public.risk_assessment_save_draft(uuid, uuid, text, text, text, integer, date, text, jsonb) to authenticated;
comment on function public.risk_assessment_save_draft(uuid, uuid, text, text, text, integer, date, text, jsonb) is
  'Create a risk assessment draft for a client, or replace a draft''s details and hazards. Staff or the client''s assigned coordinator.';

-- Start a review of an assessment (any version id of the series): copies the current approved version and its
-- hazards into a new draft version, or returns the series' open draft if there is one.
create or replace function public.risk_assessment_start_review(_assessment_id uuid, _reason text default 'scheduled',
                                                               _note text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_row public.client_risk_assessments; v_cur public.client_risk_assessments; v_tenant uuid; v_id uuid;
begin
  -- one review at a time per series (the second load locks the series)
  v_row := public._risk_assessment_load(_assessment_id, false);
  v_tenant := public._risk_assessment_client_gate(v_row.client_id, false);
  v_row := public._risk_assessment_load(_assessment_id, true);
  if coalesce(_reason, '') not in ('scheduled', 'incident', 'change_in_needs', 'new_hazard', 'other') then
    raise exception 'a review reason is scheduled, incident, change_in_needs, new_hazard or other' using errcode = '22023';
  end if;
  select a.id into v_id from public.client_risk_assessments a where a.series_id = v_row.series_id and a.status = 'draft';
  if v_id is not null then
    return v_id;
  end if;
  select * into v_cur from public.client_risk_assessments a where a.series_id = v_row.series_id and a.status = 'approved';
  if v_cur.id is null then
    raise exception 'this assessment has no current approved version to review' using errcode = '55000';
  end if;
  insert into public.client_risk_assessments (tenant_id, client_id, series_id, version, supersedes_id, title,
                                              assessment_type, review_reason, review_note, summary,
                                              review_interval_months, assessed_on, created_by)
  values (v_cur.tenant_id, v_cur.client_id, v_cur.series_id, v_cur.version + 1, v_cur.id, v_cur.title,
          v_cur.assessment_type, _reason, nullif(btrim(_note), ''), v_cur.summary, v_cur.review_interval_months,
          public._risk_assessment_today(v_tenant), auth.uid())
  returning id into v_id;
  insert into public.client_risk_hazards (tenant_id, client_id, assessment_id, position, hazard, category, at_risk,
                                          likelihood, consequence, controls, residual_likelihood,
                                          residual_consequence, responsible)
  select h.tenant_id, h.client_id, v_id, h.position, h.hazard, h.category, h.at_risk, h.likelihood, h.consequence,
         h.controls, h.residual_likelihood, h.residual_consequence, h.responsible
    from public.client_risk_hazards h where h.assessment_id = v_cur.id
   order by h.position;
  return v_id;
end $$;
revoke all on function public.risk_assessment_start_review(uuid, text, text) from public, anon;
grant execute on function public.risk_assessment_start_review(uuid, text, text) to authenticated;
comment on function public.risk_assessment_start_review(uuid, text, text) is
  'Start reviewing a risk assessment: a new draft version copied from the current approved one (or the open draft). Staff or the client''s assigned coordinator.';

-- Approve a draft: it becomes the current version (the previous one is superseded), rated by its worst hazard,
-- next reviewed on _next_review_due or, by default, review_interval_months after it was assessed. Staff only.
create or replace function public.risk_assessment_approve(_assessment_id uuid, _next_review_due date default null)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_row public.client_risk_assessments; v_tenant uuid; v_today date; v_due date; v_latest date; v_rating text;
begin
  v_row := public._risk_assessment_load(_assessment_id, false);
  v_tenant := public._risk_assessment_client_gate(v_row.client_id, true);
  v_row := public._risk_assessment_load(_assessment_id, true);
  if v_row.status <> 'draft' then
    raise exception 'only a draft can be approved' using errcode = '55000';
  end if;
  select h.residual_rating into v_rating from public.client_risk_hazards h
   where h.assessment_id = v_row.id order by public.risk_rating_rank(h.residual_rating) desc limit 1;
  if v_rating is null then
    raise exception 'add at least one hazard before approving' using errcode = '22023';
  end if;
  v_today := public._risk_assessment_today(v_tenant);
  v_latest := (v_row.assessed_on + make_interval(months => v_row.review_interval_months))::date;
  v_due := coalesce(_next_review_due, v_latest);
  if v_due <= v_today then
    raise exception 'the next review must be after today (the assessment date may be too old for its review interval)'
      using errcode = '22023';
  end if;
  if v_due > v_latest then
    raise exception 'the next review is due by % at the latest (% months after the assessment)',
      to_char(v_latest, 'DD Mon YYYY'), v_row.review_interval_months using errcode = '22023';
  end if;
  update public.client_risk_assessments set status = 'superseded'
   where series_id = v_row.series_id and status = 'approved';
  update public.client_risk_assessments
     set status = 'approved', approved_by = auth.uid(), approved_at = now(), overall_rating = v_rating,
         next_review_due = v_due
   where id = v_row.id;
  return v_row.id;
end $$;
revoke all on function public.risk_assessment_approve(uuid, date) from public, anon;
grant execute on function public.risk_assessment_approve(uuid, date) to authenticated;
comment on function public.risk_assessment_approve(uuid, date) is
  'Approve a risk assessment draft: it becomes current, the previous version is superseded. Managers and administrators only.';

create or replace function public.risk_assessment_discard_draft(_assessment_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_row public.client_risk_assessments;
begin
  v_row := public._risk_assessment_load(_assessment_id, false);
  perform public._risk_assessment_client_gate(v_row.client_id, false);
  v_row := public._risk_assessment_load(_assessment_id, true);
  if v_row.status <> 'draft' then
    raise exception 'only a draft can be discarded' using errcode = '55000';
  end if;
  delete from public.client_risk_assessments where id = v_row.id;
end $$;
revoke all on function public.risk_assessment_discard_draft(uuid) from public, anon;
grant execute on function public.risk_assessment_discard_draft(uuid) to authenticated;
comment on function public.risk_assessment_discard_draft(uuid) is
  'Discard a risk assessment draft. Staff or the client''s assigned coordinator.';

-- Archive an assessment (any version id of the series): its current version is archived with the reason, any open
-- draft is discarded, and no further review falls due. Staff only.
create or replace function public.risk_assessment_archive(_assessment_id uuid, _reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_row public.client_risk_assessments; v_cur uuid;
begin
  v_row := public._risk_assessment_load(_assessment_id, false);
  perform public._risk_assessment_client_gate(v_row.client_id, true);
  v_row := public._risk_assessment_load(_assessment_id, true);
  if coalesce(btrim(_reason), '') = '' then
    raise exception 'say why the assessment is archived' using errcode = '22023';
  end if;
  select a.id into v_cur from public.client_risk_assessments a where a.series_id = v_row.series_id and a.status = 'approved';
  if v_cur is null then
    raise exception 'only an approved assessment is archived (discard a draft instead)' using errcode = '55000';
  end if;
  delete from public.client_risk_assessments where series_id = v_row.series_id and status = 'draft';
  update public.client_risk_assessments
     set status = 'archived', archived_by = auth.uid(), archived_at = now(), archive_reason = btrim(_reason)
   where id = v_cur;
  return v_cur;
end $$;
revoke all on function public.risk_assessment_archive(uuid, text) from public, anon;
grant execute on function public.risk_assessment_archive(uuid, text) to authenticated;
comment on function public.risk_assessment_archive(uuid, text) is
  'Archive a risk assessment: its current version is archived with the reason and any draft discarded. Managers and administrators only.';

-- ---- 6. review alerts ---------------------------------------------------------------------------------------------
create or replace function public.run_risk_assessment_review_cycle()
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  r record; v_today date; v_days int; v_overdue boolean; v_title text; v_msg text; v_type text;
  v_soon int := 0; v_late int := 0; v_sent int := 0; v_n int; v_rows int;
begin
  -- one run at a time (two at once would both see last_alerted_on unset and notify twice)
  if not pg_try_advisory_xact_lock(hashtext('public.run_risk_assessment_review_cycle')) then
    return jsonb_build_object('skipped', 'another run is in progress', 'run_at', now());
  end if;
  for r in
    select a.id, a.tenant_id, a.client_id, a.title, a.next_review_due, a.last_alerted_on, c.name as client_name
      from public.client_risk_assessments a
      join public.clients c on c.id = a.client_id and c.deleted_at is null
     where a.status = 'approved' and a.next_review_due is not null
       and a.next_review_due <= current_date + 15
     order by a.tenant_id, a.next_review_due
  loop
    v_today := public._risk_assessment_today(r.tenant_id);
    v_days := r.next_review_due - v_today;
    continue when v_days > 14;
    v_overdue := v_days < 0;
    -- due soon: once, on entering the 14-day window; overdue: once on falling overdue, then weekly
    if not v_overdue then
      continue when r.last_alerted_on is not null and r.last_alerted_on >= r.next_review_due - 14;
    else
      continue when r.last_alerted_on is not null and r.last_alerted_on > r.next_review_due
                    and v_today - r.last_alerted_on < 7;
    end if;

    v_title := case when v_overdue then 'Risk assessment review overdue' else 'Risk assessment review due' end;
    v_msg := format('%s: "%s" %s %s.', r.client_name, r.title,
                    case when v_overdue then 'was due for review on' else 'is due for review on' end,
                    to_char(r.next_review_due, 'DD Mon YYYY'));
    v_type := case when v_overdue then 'error' else 'warning' end;

    v_n := public._notify_tenant_managers(r.tenant_id, v_title, v_msg, v_type,
                                          '/client-management?tab=risk_assessments&client=' || r.client_id);
    -- and the client's assigned coordinators who are not already told as managers, linked to their workspace
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    select distinct r.tenant_id, ca.user_id, v_title, v_msg, v_type,
           '/coordination?client=' || r.client_id || '&tab=risks'
      from public.coordinator_assignments ca
      join public.profiles p on p.id = ca.user_id and p.tenant_id = r.tenant_id
     where ca.client_id = r.client_id and ca.tenant_id = r.tenant_id and ca.is_active
       and not exists (select 1 from public.user_roles ur
                        where ur.user_id = ca.user_id
                          and ur.role in ('manager'::public.app_role, 'company_admin'::public.app_role,
                                          'platform_admin'::public.app_role));
    get diagnostics v_rows = row_count;
    v_sent := v_sent + v_rows + coalesce(v_n, 0);

    update public.client_risk_assessments set last_alerted_on = v_today where id = r.id;
    if v_overdue then v_late := v_late + 1; else v_soon := v_soon + 1; end if;
  end loop;
  return jsonb_build_object('due_soon', v_soon, 'overdue', v_late, 'notified', v_sent, 'run_at', now());
end $$;
revoke all on function public.run_risk_assessment_review_cycle() from public, anon, authenticated;
grant execute on function public.run_risk_assessment_review_cycle() to service_role;
comment on function public.run_risk_assessment_review_cycle() is
  'Daily: notifies managers and the client''s assigned coordinators once when a current risk assessment''s review falls due within 14 days, and weekly while it is overdue.';

select cron.schedule('risk-assessment-reviews', '50 20 * * *', $$select public.run_risk_assessment_review_cycle();$$)
 where not exists (select 1 from cron.job where jobname = 'risk-assessment-reviews');

-- ---- 7. the auditor write block on the new tables (the catalogue gate requires it) --------------------------------
select public._attach_auditor_write_block();

-- ---- 8. the migration checks its own claims -------------------------------------------------------------------------
do $$
declare t text; v_cmd text;
begin
  foreach t in array array['client_risk_assessments', 'client_risk_hazards'] loop
    if not (select c.relrowsecurity from pg_class c where c.oid = ('public.' || t)::regclass) then
      raise exception 'risk assessments: RLS is off on %', t;
    end if;
    foreach v_cmd in array array['insert', 'update', 'delete'] loop
      if has_table_privilege('authenticated', 'public.' || t, v_cmd) or has_table_privilege('anon', 'public.' || t, v_cmd) then
        raise exception 'risk assessments: a client role may % on % directly', v_cmd, t;
      end if;
    end loop;
    if not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'trg_auditor_read_only') then
      raise exception 'risk assessments: % has no auditor write block', t;
    end if;
    if has_table_privilege('service_role', 'public.' || t, 'truncate')
       or not exists (select 1 from pg_trigger g
                       where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'trg_' || t || '_no_truncate') then
      raise exception 'risk assessments: % can be truncated', t;
    end if;
  end loop;
  if not exists (select 1 from cron.job where jobname = 'risk-assessment-reviews') then
    raise exception 'risk assessments: the review cron is not scheduled';
  end if;
end $$;
