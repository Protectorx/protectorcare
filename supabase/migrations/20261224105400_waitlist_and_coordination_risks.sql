-- P10: a waitlist for people the provider cannot take yet, and a crisis and risk register for coordination clients.
--
-- Waitlist (client_waitlist, with client_waitlist_events as its history):
--   * one row per person waiting: contact details, the services wanted, funding, where they live, priority, the day
--     they were added and the next follow-up;
--   * status waiting -> offered -> placed (linked to the client record they became) or closed (with a reason); a
--     closed or placed entry can be reopened;
--   * the organisation's staff (is_tenant_staff: managers and admins, like the intake pipeline) write it; office
--     readers read it; no one else sees it;
--   * a daily job tells the managers once when an entry's follow-up falls due.
--
-- Crisis and risk register (coordination_client_risks, with coordination_client_risk_updates as its history):
--   * one row per risk or crisis for a client: category, severity, what is being done, the next review;
--   * status open / monitoring / escalated / resolved; a critical risk is escalated to the managers as it is raised;
--     the client's coordinator escalates any risk, with a note; resolving needs an outcome; a resolved risk can be
--     reopened;
--   * written by the organisation's staff and the client's assigned coordinator (can_write_client_plan), read by them
--     and office readers; workers do not see it;
--   * a daily job reminds the client's coordinators once when a risk's review falls due.
--
-- Both: no client role writes the tables directly (select-only; definer functions below), the history tables only
-- grow (a row goes only with its entry), a register entry is never deleted while its client and organisation exist
-- (and then only by staff or the server), every table carries the row audit and the auditor write block.

-- ---- 1. tables ------------------------------------------------------------------------------------------------------
create table if not exists public.client_waitlist (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  person_name text not null constraint client_waitlist_name_ck check (length(btrim(person_name)) between 1 and 200),
  phone text constraint client_waitlist_phone_ck check (length(phone) <= 40),
  email text constraint client_waitlist_email_ck check (length(email) <= 200),
  services text[] not null default '{}' constraint client_waitlist_services_ck check (services <@ array[
    'personal_care', 'community_access', 'domestic_assistance', 'transport', 'nursing', 'allied_health',
    'supported_independent_living', 'respite', 'support_coordination', 'other']::text[]),
  funding text not null default 'unknown' constraint client_waitlist_funding_ck
    check (funding in ('ndis', 'aged_care', 'private', 'other', 'unknown')),
  suburb text constraint client_waitlist_suburb_ck check (length(suburb) <= 100),
  postcode text constraint client_waitlist_postcode_ck check (postcode ~ '^[0-9]{4}$'),
  priority text not null default 'normal' constraint client_waitlist_priority_ck
    check (priority in ('urgent', 'high', 'normal', 'low')),
  added_on date not null,
  follow_up_on date,
  notes text constraint client_waitlist_notes_ck check (length(notes) <= 2000),
  status text not null default 'waiting' constraint client_waitlist_status_ck
    check (status in ('waiting', 'offered', 'placed', 'closed')),
  client_id uuid references public.clients(id) on delete set null,
  closed_reason text constraint client_waitlist_closed_reason_ck
    check (closed_reason in ('placed_elsewhere', 'no_longer_needed', 'unable_to_contact', 'not_eligible', 'other')),
  source_submission_id uuid,
  created_by uuid,
  updated_by uuid,
  last_alerted_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint client_waitlist_closed_ck check ((status = 'closed') = (closed_reason is not null))
);
create index if not exists client_waitlist_open_idx on public.client_waitlist (tenant_id, status, priority, added_on);
create index if not exists client_waitlist_follow_up_idx on public.client_waitlist (follow_up_on) where status in ('waiting', 'offered');

comment on table public.client_waitlist is
  'People the provider cannot take yet: contact, services wanted, priority, follow-up. Written by staff through the waitlist_* functions.';
comment on column public.client_waitlist.client_id is 'The client record the person became when placed (cleared if that record is deleted).';
comment on column public.client_waitlist.source_submission_id is 'The form submission the entry came from, if any (a plain id).';
comment on column public.client_waitlist.last_alerted_on is 'The follow-up date run_waitlist_follow_up_cycle() last alerted for.';

create table if not exists public.client_waitlist_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  waitlist_id uuid not null references public.client_waitlist(id) on delete cascade,
  kind text not null constraint client_waitlist_events_kind_ck
    check (kind in ('added', 'updated', 'contacted', 'offered', 'placed', 'closed', 'reopened')),
  note text constraint client_waitlist_events_note_ck check (length(note) <= 2000),
  closed_reason text constraint client_waitlist_events_closed_reason_ck
    check (closed_reason in ('placed_elsewhere', 'no_longer_needed', 'unable_to_contact', 'not_eligible', 'other')),
  client_id uuid,
  follow_up_on date,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists client_waitlist_events_entry_idx on public.client_waitlist_events (waitlist_id, created_at);

comment on table public.client_waitlist_events is 'The history of a waitlist entry: what was done, by whom, when, with the close reason, the client it was placed as and the follow-up set. Only grows.';
comment on column public.client_waitlist_events.client_id is 'For placed: the client record (a plain id: the history outlives the record).';

create table if not exists public.coordination_client_risks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  category text not null constraint coordination_client_risks_category_ck check (category in (
    'mental_health', 'self_harm_suicide', 'safety_abuse', 'health_hospital', 'housing', 'carer_breakdown',
    'plan_funding', 'legal_justice', 'financial', 'other')),
  severity text not null constraint coordination_client_risks_severity_ck
    check (severity in ('low', 'medium', 'high', 'critical')),
  status text not null default 'open' constraint coordination_client_risks_status_ck
    check (status in ('open', 'monitoring', 'escalated', 'resolved')),
  title text not null constraint coordination_client_risks_title_ck check (length(btrim(title)) between 3 and 200),
  description text constraint coordination_client_risks_description_ck check (length(description) <= 4000),
  actions text constraint coordination_client_risks_actions_ck check (length(actions) <= 4000),
  review_on date,
  raised_by uuid not null,
  raised_at timestamptz not null default now(),
  escalated_by uuid,
  escalated_at timestamptz,
  escalation_note text,
  resolved_by uuid,
  resolved_at timestamptz,
  resolution text,
  last_alerted_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint coordination_client_risks_resolved_ck check (
    (status = 'resolved') = (resolved_at is not null) and (resolved_at is null or coalesce(length(btrim(resolution)), 0) >= 5)),
  constraint coordination_client_risks_escalated_ck check (status <> 'escalated' or escalated_at is not null),
  -- a critical risk is with the managers until it is resolved
  constraint coordination_client_risks_critical_ck check (severity <> 'critical' or status in ('escalated', 'resolved'))
);
create index if not exists coordination_client_risks_client_idx on public.coordination_client_risks (client_id, status);
create index if not exists coordination_client_risks_open_idx on public.coordination_client_risks (tenant_id, status, severity)
  where status <> 'resolved';

comment on table public.coordination_client_risks is
  'Crisis and risk register for coordination clients. Written by staff and the client''s assigned coordinator through the coordination_risk_* functions.';
comment on column public.coordination_client_risks.raised_by is 'The login that raised it (a plain id: the record outlives the login).';
comment on column public.coordination_client_risks.last_alerted_on is 'The review date run_coordination_risk_review_cycle() last reminded for.';

create table if not exists public.coordination_client_risk_updates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  risk_id uuid not null references public.coordination_client_risks(id) on delete cascade,
  kind text not null constraint coordination_client_risk_updates_kind_ck
    check (kind in ('raised', 'updated', 'escalated', 'resolved', 'reopened')),
  severity text not null constraint coordination_client_risk_updates_severity_ck check (severity in ('low', 'medium', 'high', 'critical')),
  status text not null constraint coordination_client_risk_updates_status_ck check (status in ('open', 'monitoring', 'escalated', 'resolved')),
  actions text,
  review_on date,
  note text constraint coordination_client_risk_updates_note_ck check (length(note) <= 4000),
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists coordination_client_risk_updates_risk_idx on public.coordination_client_risk_updates (risk_id, created_at);

comment on table public.coordination_client_risk_updates is
  'The history of a register entry: each change with the severity, status, actions and review after it, a note, by whom, when. Only grows.';

-- ---- 2. guards ------------------------------------------------------------------------------------------------------
-- The owner of a row's organisation and client never changes; a client named is the organisation's, not deleted.
create or replace function public.tg_p10_row_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_check boolean;
begin
  if tg_op = 'UPDATE' then
    if new.tenant_id is distinct from old.tenant_id or new.created_at is distinct from old.created_at then
      raise exception '% keeps its organisation', tg_table_name using errcode = '55000';
    end if;
    if tg_table_name = 'coordination_client_risks' then
      if (new.client_id, new.raised_by, new.raised_at, new.category)
         is distinct from (old.client_id, old.raised_by, old.raised_at, old.category) then
        raise exception 'a register entry keeps its client, kind and who raised it' using errcode = '55000';
      end if;
    end if;
  end if;
  -- a client the row names is the organisation's and not deleted (checked when it is set)
  if new.client_id is not null then
    if tg_op = 'INSERT' then
      v_check := true;
    else
      v_check := new.client_id is distinct from old.client_id;
    end if;
    if v_check then
      select c.tenant_id into v_tenant from public.clients c where c.id = new.client_id and c.deleted_at is null;
      if v_tenant is distinct from new.tenant_id then
        raise exception 'the client is not in this organisation' using errcode = '42501';
      end if;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.tg_p10_row_guard() from public, anon, authenticated;

-- A register entry goes only with its client or organisation (the foreign-key cascade, which runs after that row is
-- gone), and only when staff or the server deletes it.
create or replace function public.tg_coordination_risk_delete_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if exists (select 1 from public.clients c where c.id = old.client_id)
     and exists (select 1 from public.tenants t where t.id = old.tenant_id) then
    raise exception 'a crisis or risk is kept: resolve it instead' using errcode = '55000';
  end if;
  if auth.uid() is not null and not public.is_tenant_staff(auth.uid()) then
    raise exception 'only a manager or administrator deletes a client with a crisis and risk register' using errcode = '42501';
  end if;
  return old;
end $$;
revoke all on function public.tg_coordination_risk_delete_guard() from public, anon, authenticated;

drop trigger if exists trg_coordination_client_risks_delete_guard on public.coordination_client_risks;
create trigger trg_coordination_client_risks_delete_guard before delete on public.coordination_client_risks
  for each row execute function public.tg_coordination_risk_delete_guard();

drop trigger if exists trg_client_waitlist_guard on public.client_waitlist;
create trigger trg_client_waitlist_guard before insert or update on public.client_waitlist
  for each row execute function public.tg_p10_row_guard();
drop trigger if exists trg_coordination_client_risks_guard on public.coordination_client_risks;
create trigger trg_coordination_client_risks_guard before insert or update on public.coordination_client_risks
  for each row execute function public.tg_p10_row_guard();

-- The history tables only grow: no update, and a delete only with the parent (the cascade, which runs after the
-- parent row is gone).
create or replace function public.tg_p10_history_append_only()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'TRUNCATE' then
    raise exception '% is history and is not truncated', tg_table_name using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    raise exception '% is history and does not change', tg_table_name using errcode = '55000';
  end if;
  -- (each table's own column, looked at only on that table)
  if tg_table_name = 'client_waitlist_events' then
    if exists (select 1 from public.client_waitlist w where w.id = old.waitlist_id) then
      raise exception '% is history and goes only with its entry', tg_table_name using errcode = '55000';
    end if;
  elsif exists (select 1 from public.coordination_client_risks r where r.id = old.risk_id) then
    raise exception '% is history and goes only with its entry', tg_table_name using errcode = '55000';
  end if;
  return old;
end $$;
revoke all on function public.tg_p10_history_append_only() from public, anon, authenticated;

drop trigger if exists trg_client_waitlist_events_append_only on public.client_waitlist_events;
create trigger trg_client_waitlist_events_append_only before update or delete on public.client_waitlist_events
  for each row execute function public.tg_p10_history_append_only();
drop trigger if exists trg_client_waitlist_events_no_truncate on public.client_waitlist_events;
create trigger trg_client_waitlist_events_no_truncate before truncate on public.client_waitlist_events
  for each statement execute function public.tg_p10_history_append_only();
drop trigger if exists trg_coordination_client_risk_updates_append_only on public.coordination_client_risk_updates;
create trigger trg_coordination_client_risk_updates_append_only before update or delete on public.coordination_client_risk_updates
  for each row execute function public.tg_p10_history_append_only();
drop trigger if exists trg_coordination_client_risk_updates_no_truncate on public.coordination_client_risk_updates;
create trigger trg_coordination_client_risk_updates_no_truncate before truncate on public.coordination_client_risk_updates
  for each statement execute function public.tg_p10_history_append_only();

-- ---- 3. who sees what -----------------------------------------------------------------------------------------------
alter table public.client_waitlist enable row level security;
alter table public.client_waitlist_events enable row level security;
alter table public.coordination_client_risks enable row level security;
alter table public.coordination_client_risk_updates enable row level security;

do $$
declare t text;
begin
  foreach t in array array['client_waitlist', 'client_waitlist_events', 'coordination_client_risks', 'coordination_client_risk_updates'] loop
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

drop policy if exists client_waitlist_read on public.client_waitlist;
create policy client_waitlist_read on public.client_waitlist for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and ((select public.is_tenant_staff(auth.uid())) or (select public._worker_scope_office_reader())));
comment on policy client_waitlist_read on public.client_waitlist is
  'The organisation''s staff and office readers read its waitlist; no one else does.';

drop policy if exists client_waitlist_events_read on public.client_waitlist_events;
create policy client_waitlist_events_read on public.client_waitlist_events for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and exists (select 1 from public.client_waitlist w where w.id = client_waitlist_events.waitlist_id));
comment on policy client_waitlist_events_read on public.client_waitlist_events is
  'Readable exactly when its waitlist entry is (client_waitlist_read).';

drop policy if exists coordination_client_risks_read on public.coordination_client_risks;
create policy coordination_client_risks_read on public.coordination_client_risks for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and ((select public.is_tenant_staff(auth.uid()))
              or (select public._worker_scope_office_reader())
              or public._is_client_coordinator(client_id)));
comment on policy coordination_client_risks_read on public.coordination_client_risks is
  'The organisation''s staff and office readers, and the client''s assigned coordinator, read the client''s register; workers do not.';

drop policy if exists coordination_client_risk_updates_read on public.coordination_client_risk_updates;
create policy coordination_client_risk_updates_read on public.coordination_client_risk_updates for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and exists (select 1 from public.coordination_client_risks r where r.id = coordination_client_risk_updates.risk_id));
comment on policy coordination_client_risk_updates_read on public.coordination_client_risk_updates is
  'Readable exactly when its register entry is (coordination_client_risks_read).';

-- ---- 4. shared helpers ----------------------------------------------------------------------------------------------
create or replace function public._p10_today(_tenant uuid)
returns date
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select (now() at time zone coalesce(public.tenant_tz(_tenant), 'Australia/Sydney'))::date
$$;
revoke all on function public._p10_today(uuid) from public, anon, authenticated;

-- the caller's organisation, when the caller is its staff (not an auditor or office reader)
create or replace function public._waitlist_gate()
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
  v_tenant := public.get_user_tenant_id(auth.uid());
  if v_tenant is null or not public.is_tenant_staff(auth.uid()) or public.current_user_is_auditor()
     or public._worker_scope_office_reader() then
    raise exception 'only a manager or administrator manages the waitlist' using errcode = '42501';
  end if;
  return v_tenant;
end $$;
revoke all on function public._waitlist_gate() from public, anon, authenticated;

-- the client a register writer works on: the caller's organisation's, not deleted (else 'client not found'), the
-- caller its staff or its assigned coordinator (can_write_client_plan, which refuses auditors), never an office reader
create or replace function public._coordination_risk_gate(_client_id uuid)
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
  if public._worker_scope_office_reader() or not public.can_write_client_plan(_client_id) then
    raise exception 'only staff or the client''s assigned coordinator keep the crisis and risk register' using errcode = '42501';
  end if;
  return v_tenant;
end $$;
revoke all on function public._coordination_risk_gate(uuid) from public, anon, authenticated;

-- notify the organisation's managers and the client's assigned coordinators (each once), never the caller
create or replace function public._coordination_risk_notify(_risk public.coordination_client_risks, _title text, _msg text,
                                                             _managers boolean, _coordinators boolean)
returns integer
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_n int := 0; v_rows int;
begin
  if _managers then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    select distinct _risk.tenant_id, ur.user_id, _title, _msg, 'warning',
           '/client-management?tab=crisis_register&client=' || _risk.client_id
      from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
     where pr.tenant_id = _risk.tenant_id
       and ur.role in ('manager'::public.app_role, 'company_admin'::public.app_role, 'platform_admin'::public.app_role)
       and ur.user_id is distinct from auth.uid();
    get diagnostics v_rows = row_count;
    v_n := v_n + v_rows;
  end if;
  if _coordinators then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    select distinct _risk.tenant_id, ca.user_id, _title, _msg, 'warning',
           '/coordination?client=' || _risk.client_id || '&tab=crisis'
      from public.coordinator_assignments ca
      join public.profiles p on p.id = ca.user_id and p.tenant_id = _risk.tenant_id
     where ca.client_id = _risk.client_id and ca.tenant_id = _risk.tenant_id and ca.is_active
       and ca.user_id is distinct from auth.uid()
       and not (_managers and exists (select 1 from public.user_roles ur where ur.user_id = ca.user_id
                and ur.role in ('manager'::public.app_role, 'company_admin'::public.app_role, 'platform_admin'::public.app_role)));
    get diagnostics v_rows = row_count;
    v_n := v_n + v_rows;
  end if;
  return v_n;
end $$;
revoke all on function public._coordination_risk_notify(public.coordination_client_risks, text, text, boolean, boolean) from public, anon, authenticated;

-- ---- 5. the waitlist ------------------------------------------------------------------------------------------------
-- Add (no _id) or change an entry's details. _fields: person_name, phone, email, services (array), funding, suburb,
-- postcode, priority, follow_up_on, notes, source_submission_id (on adding only). A missing key keeps the value; a
-- null clears it. Returns the entry's id.
create or replace function public.waitlist_save(_id uuid, _fields jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid; w public.client_waitlist; f jsonb := coalesce(_fields, '{}'::jsonb); k text; v_today date;
  v_keys text[] := array['person_name', 'phone', 'email', 'services', 'funding', 'suburb', 'postcode', 'priority',
                         'follow_up_on', 'notes', 'source_submission_id'];
begin
  v_tenant := public._waitlist_gate();
  v_today := public._p10_today(v_tenant);
  if jsonb_typeof(f) <> 'object' then
    raise exception 'the entry''s details are a JSON object' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(f) loop
    if not (k = any (v_keys)) then
      raise exception '% is not a waitlist field', k using errcode = '22023';
    end if;
  end loop;
  if _id is null then
    w.id := gen_random_uuid(); w.tenant_id := v_tenant; w.added_on := v_today; w.status := 'waiting';
    w.funding := 'unknown'; w.priority := 'normal'; w.services := '{}'; w.created_by := auth.uid();
    w.created_at := now(); w.updated_at := now();
  else
    select * into w from public.client_waitlist where id = _id and tenant_id = v_tenant for update;
    if w.id is null then
      raise exception 'waitlist entry not found' using errcode = '42704';
    end if;
    if f ? 'source_submission_id' then
      raise exception 'the source of an entry is set when it is added' using errcode = '22023';
    end if;
  end if;
  begin
    if f ? 'person_name' then w.person_name := nullif(btrim(f->>'person_name'), ''); end if;
    if f ? 'phone' then w.phone := nullif(btrim(f->>'phone'), ''); end if;
    if f ? 'email' then w.email := nullif(lower(btrim(f->>'email')), ''); end if;
    if f ? 'services' then
      if jsonb_typeof(f->'services') <> 'array' then
        raise exception 'services is a list' using errcode = '22023';
      end if;
      w.services := array(select distinct x from jsonb_array_elements_text(f->'services') x order by x);
    end if;
    if f ? 'funding' then w.funding := coalesce(nullif(f->>'funding', ''), 'unknown'); end if;
    if f ? 'suburb' then w.suburb := nullif(btrim(f->>'suburb'), ''); end if;
    if f ? 'postcode' then w.postcode := nullif(btrim(f->>'postcode'), ''); end if;
    if f ? 'priority' then w.priority := coalesce(nullif(f->>'priority', ''), 'normal'); end if;
    if f ? 'follow_up_on' then w.follow_up_on := nullif(f->>'follow_up_on', '')::date; end if;
    if f ? 'notes' then w.notes := nullif(btrim(f->>'notes'), ''); end if;
    if f ? 'source_submission_id' then w.source_submission_id := nullif(f->>'source_submission_id', '')::uuid; end if;
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
    raise exception 'a waitlist field is not a valid date or id' using errcode = '22023';
  end;
  if w.person_name is null then
    raise exception 'the person''s name is needed' using errcode = '22023';
  end if;
  if _id is null and w.source_submission_id is not null
     and not exists (select 1 from public.form_submissions fs where fs.id = w.source_submission_id and fs.tenant_id = v_tenant) then
    raise exception 'the form submission is not one of this organisation''s' using errcode = '22023';
  end if;
  if w.email is not null and w.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'the email address is not valid' using errcode = '22023';
  end if;
  if w.follow_up_on is not null and w.follow_up_on < v_today and (w.follow_up_on is distinct from
       (select x.follow_up_on from public.client_waitlist x where x.id = w.id)) then
    raise exception 'a follow-up is today or later' using errcode = '22023';
  end if;
  w.updated_by := auth.uid();
  begin
    if _id is null then
      insert into public.client_waitlist select w.*;
      insert into public.client_waitlist_events (tenant_id, waitlist_id, kind, follow_up_on, created_by) values (v_tenant, w.id, 'added', w.follow_up_on, auth.uid());
    else
      update public.client_waitlist set person_name = w.person_name, phone = w.phone, email = w.email, services = w.services,
             funding = w.funding, suburb = w.suburb, postcode = w.postcode, priority = w.priority,
             follow_up_on = w.follow_up_on, notes = w.notes, updated_by = w.updated_by
       where id = w.id;
      insert into public.client_waitlist_events (tenant_id, waitlist_id, kind, follow_up_on, created_by) values (v_tenant, w.id, 'updated', w.follow_up_on, auth.uid());
    end if;
  exception when check_violation then
    raise exception 'a waitlist field is out of range (services, funding, priority, postcode or length)' using errcode = '22023';
  end;
  return w.id;
end $$;
revoke all on function public.waitlist_save(uuid, jsonb) from public, anon;
grant execute on function public.waitlist_save(uuid, jsonb) to authenticated;
comment on function public.waitlist_save(uuid, jsonb) is 'Staff: add a waitlist entry or change its details.';

-- Record a contact with the person (a note, and the next follow-up).
create or replace function public.waitlist_log_contact(_id uuid, _note text, _next_follow_up_on date)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; w public.client_waitlist;
begin
  v_tenant := public._waitlist_gate();
  select * into w from public.client_waitlist where id = _id and tenant_id = v_tenant for update;
  if w.id is null then
    raise exception 'waitlist entry not found' using errcode = '42704';
  end if;
  if w.status not in ('waiting', 'offered') then
    raise exception 'reopen the entry before recording a contact' using errcode = '55000';
  end if;
  if length(btrim(coalesce(_note, ''))) < 3 or length(_note) > 2000 then
    raise exception 'say what happened (3 to 2000 characters)' using errcode = '22023';
  end if;
  if _next_follow_up_on is not null and _next_follow_up_on < public._p10_today(v_tenant) then
    raise exception 'a follow-up is today or later' using errcode = '22023';
  end if;
  update public.client_waitlist set follow_up_on = _next_follow_up_on, updated_by = auth.uid() where id = w.id;
  insert into public.client_waitlist_events (tenant_id, waitlist_id, kind, note, follow_up_on, created_by)
  values (v_tenant, w.id, 'contacted', btrim(_note), _next_follow_up_on, auth.uid());
end $$;
revoke all on function public.waitlist_log_contact(uuid, text, date) from public, anon;
grant execute on function public.waitlist_log_contact(uuid, text, date) to authenticated;
comment on function public.waitlist_log_contact(uuid, text, date) is 'Staff: record a contact with a waitlisted person and the next follow-up.';

-- Move an entry: offered, placed (with the client record it became), closed (with a reason) or reopened (waiting).
create or replace function public.waitlist_set_status(_id uuid, _status text, _client_id uuid, _closed_reason text, _note text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; w public.client_waitlist; v_kind text;
begin
  v_tenant := public._waitlist_gate();
  select * into w from public.client_waitlist where id = _id and tenant_id = v_tenant for update;
  if w.id is null then
    raise exception 'waitlist entry not found' using errcode = '42704';
  end if;
  if length(_note) > 2000 then
    raise exception 'a note is at most 2000 characters' using errcode = '22023';
  end if;
  if _status = 'offered' then
    if w.status <> 'waiting' then raise exception 'only a waiting entry is offered a place' using errcode = '55000'; end if;
    v_kind := 'offered';
  elsif _status = 'placed' then
    if w.status not in ('waiting', 'offered') then raise exception 'only a waiting or offered entry is placed' using errcode = '55000'; end if;
    if _client_id is null or not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant
                                                                          and c.deleted_at is null) then
      raise exception 'choose the client record the person became' using errcode = '22023';
    end if;
    v_kind := 'placed';
  elsif _status = 'closed' then
    if w.status not in ('waiting', 'offered') then raise exception 'only a waiting or offered entry is closed' using errcode = '55000'; end if;
    if _closed_reason is null or _closed_reason not in ('placed_elsewhere', 'no_longer_needed', 'unable_to_contact', 'not_eligible', 'other') then
      raise exception 'say why the entry is closed' using errcode = '22023';
    end if;
    if _closed_reason = 'other' and length(btrim(coalesce(_note, ''))) < 3 then
      raise exception 'say why the entry is closed' using errcode = '22023';
    end if;
    v_kind := 'closed';
  elsif _status = 'waiting' then
    if w.status not in ('placed', 'closed', 'offered') then raise exception 'the entry is already waiting' using errcode = '55000'; end if;
    v_kind := 'reopened';
  else
    raise exception 'a waitlist entry is waiting, offered, placed or closed' using errcode = '22023';
  end if;
  update public.client_waitlist
     set status = _status,
         client_id = case when _status = 'placed' then _client_id when _status = 'waiting' then null else client_id end,
         closed_reason = case when _status = 'closed' then _closed_reason end,
         follow_up_on = case when _status in ('placed', 'closed') then null else follow_up_on end,
         updated_by = auth.uid()
   where id = w.id;
  -- the history keeps why it closed and whom it became, which the entry itself clears on reopening
  insert into public.client_waitlist_events (tenant_id, waitlist_id, kind, note, closed_reason, client_id, created_by)
  values (v_tenant, w.id, v_kind, nullif(btrim(_note), ''),
          case when _status = 'closed' then _closed_reason end, case when _status = 'placed' then _client_id end, auth.uid());
end $$;
revoke all on function public.waitlist_set_status(uuid, text, uuid, text, text) from public, anon;
grant execute on function public.waitlist_set_status(uuid, text, uuid, text, text) to authenticated;
comment on function public.waitlist_set_status(uuid, text, uuid, text, text) is
  'Staff: offer a place, place (with the client record), close (with a reason) or reopen a waitlist entry.';

-- Daily: the managers hear once when an entry's follow-up falls due (today or overdue and not yet alerted for it).
create or replace function public.run_waitlist_follow_up_cycle()
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r record; v_n int; v_sent int := 0; v_due int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('public.run_waitlist_follow_up_cycle')) then
    return jsonb_build_object('skipped', 'another run is in progress', 'run_at', now());
  end if;
  for r in
    select w.* from public.client_waitlist w
     where w.status in ('waiting', 'offered') and w.follow_up_on is not null
       and w.follow_up_on <= current_date + 1
       and w.last_alerted_on is distinct from w.follow_up_on
     order by w.tenant_id, w.follow_up_on
  loop
    continue when r.follow_up_on > public._p10_today(r.tenant_id);
    v_n := coalesce(public._notify_tenant_managers(r.tenant_id, 'Waitlist follow-up due',
             format('%s (%s priority, waiting since %s): follow-up due %s.', r.person_name, r.priority,
                    to_char(r.added_on, 'DD Mon YYYY'), to_char(r.follow_up_on, 'DD Mon YYYY')),
             case when r.priority = 'urgent' then 'warning' else 'info' end, '/client-management?tab=waitlist&entry=' || r.id), 0);
    update public.client_waitlist set last_alerted_on = r.follow_up_on where id = r.id;
    v_due := v_due + 1;
    v_sent := v_sent + v_n;
  end loop;
  return jsonb_build_object('due', v_due, 'notified', v_sent, 'run_at', now());
end $$;
revoke all on function public.run_waitlist_follow_up_cycle() from public, anon, authenticated;
grant execute on function public.run_waitlist_follow_up_cycle() to service_role;
comment on function public.run_waitlist_follow_up_cycle() is
  'Daily: tells the managers once when a waiting or offered entry''s follow-up falls due (in the organisation''s time zone).';

-- ---- 6. the crisis and risk register --------------------------------------------------------------------------------
create or replace function public._coordination_risk_category_label(_category text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case _category
    when 'mental_health' then 'Mental health' when 'self_harm_suicide' then 'Self-harm or suicide'
    when 'safety_abuse' then 'Safety, abuse or neglect' when 'health_hospital' then 'Health or hospital'
    when 'housing' then 'Housing' when 'carer_breakdown' then 'Carer or family breakdown'
    when 'plan_funding' then 'Plan or funding' when 'legal_justice' then 'Legal or justice'
    when 'financial' then 'Financial' else 'Other' end
$$;
revoke all on function public._coordination_risk_category_label(text) from public, anon, authenticated;

create or replace function public._coordination_risk_check(_category text, _severity text, _title text, _description text,
                                                            _actions text, _review_on date, _tenant uuid)
returns void
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if _category is null or _category not in ('mental_health', 'self_harm_suicide', 'safety_abuse', 'health_hospital', 'housing',
                           'carer_breakdown', 'plan_funding', 'legal_justice', 'financial', 'other') then
    raise exception 'choose the kind of risk' using errcode = '22023';
  end if;
  if _severity is null or _severity not in ('low', 'medium', 'high', 'critical') then
    raise exception 'severity is low, medium, high or critical' using errcode = '22023';
  end if;
  if length(btrim(coalesce(_title, ''))) not between 3 and 200 then
    raise exception 'give the risk a short title (3 to 200 characters)' using errcode = '22023';
  end if;
  if length(_description) > 4000 or length(_actions) > 4000 then
    raise exception 'the description and actions are at most 4000 characters each' using errcode = '22023';
  end if;
  if _review_on is not null and _review_on < public._p10_today(_tenant) then
    raise exception 'a review is today or later' using errcode = '22023';
  end if;
end $$;
revoke all on function public._coordination_risk_check(text, text, text, text, text, date, uuid) from public, anon, authenticated;

-- Raise a risk for a client. A critical one is escalated at once and the managers are told. Returns its id.
create or replace function public.coordination_risk_raise(_client_id uuid, _category text, _severity text, _title text,
                                                          _description text, _actions text, _review_on date)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; r public.coordination_client_risks; v_client text;
begin
  v_tenant := public._coordination_risk_gate(_client_id);
  perform public._coordination_risk_check(_category, _severity, _title, _description, _actions, _review_on, v_tenant);
  insert into public.coordination_client_risks (tenant_id, client_id, category, severity, status, title, description, actions,
                                                review_on, raised_by, escalated_by, escalated_at, escalation_note)
  values (v_tenant, _client_id, _category, _severity, case when _severity = 'critical' then 'escalated' else 'open' end,
          btrim(_title), nullif(btrim(_description), ''), nullif(btrim(_actions), ''), _review_on, auth.uid(),
          case when _severity = 'critical' then auth.uid() end, case when _severity = 'critical' then now() end,
          case when _severity = 'critical' then 'Raised as critical' end)
  returning * into r;
  insert into public.coordination_client_risk_updates (tenant_id, client_id, risk_id, kind, severity, status, actions, review_on, note, created_by)
  values (v_tenant, _client_id, r.id, 'raised', r.severity, r.status, r.actions, r.review_on, r.description, auth.uid());
  if r.severity = 'critical' then
    select c.name into v_client from public.clients c where c.id = _client_id;
    perform public._coordination_risk_notify(r, 'Critical risk raised: ' || coalesce(v_client, 'a client'),
      format('%s: %s.', public._coordination_risk_category_label(r.category), r.title), true, true);
  end if;
  return r.id;
end $$;
revoke all on function public.coordination_risk_raise(uuid, text, text, text, text, text, date) from public, anon;
grant execute on function public.coordination_risk_raise(uuid, text, text, text, text, text, date) to authenticated;
comment on function public.coordination_risk_raise(uuid, text, text, text, text, text, date) is
  'Staff or the client''s coordinator: raise a crisis or risk; a critical one is escalated to the managers at once.';

-- The risk as the caller's organisation holds it, locked; 'risk not found' for another organisation's or none.
create or replace function public._coordination_risk_load(_id uuid)
returns public.coordination_client_risks
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.coordination_client_risks;
begin
  select * into r from public.coordination_client_risks
   where id = _id and tenant_id = public.get_user_tenant_id(auth.uid());
  if r.id is null then
    raise exception 'risk not found' using errcode = '42704';
  end if;
  perform public._coordination_risk_gate(r.client_id);
  select * into r from public.coordination_client_risks where id = _id for update;
  return r;
end $$;
revoke all on function public._coordination_risk_load(uuid) from public, anon, authenticated;

-- Change a risk's severity, actions or review and add a note; monitoring <-> open; raising it to critical escalates it.
-- _status: null keeps it; 'open' or 'monitoring' moves between them (an escalated risk stays escalated until resolved).
-- _actions: null keeps them, an empty string clears them. _review_on replaces the review (null clears it).
create or replace function public.coordination_risk_update(_id uuid, _severity text, _status text, _actions text,
                                                           _review_on date, _note text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.coordination_client_risks; v_status text; v_severity text; v_client text; v_escalate boolean;
begin
  r := public._coordination_risk_load(_id);
  if r.status = 'resolved' then
    raise exception 'reopen the risk before changing it' using errcode = '55000';
  end if;
  v_severity := coalesce(_severity, r.severity);
  perform public._coordination_risk_check(r.category, v_severity, r.title, r.description, coalesce(_actions, r.actions),
                                          case when _review_on is distinct from r.review_on then _review_on end, r.tenant_id);
  if _status is not null and _status not in ('open', 'monitoring') then
    raise exception 'escalate or resolve a risk with its own action' using errcode = '22023';
  end if;
  if length(_note) > 4000 then
    raise exception 'a note is at most 4000 characters' using errcode = '22023';
  end if;
  -- only a rise to critical escalates (a critical risk is escalated already, or was reopened and re-escalated)
  v_escalate := v_severity = 'critical' and r.severity <> 'critical' and r.status <> 'escalated';
  v_status := case when v_escalate then 'escalated' when r.status = 'escalated' then 'escalated' else coalesce(_status, r.status) end;
  update public.coordination_client_risks
     set severity = v_severity, status = v_status,
         actions = case when _actions is null then actions else nullif(btrim(_actions), '') end,
         review_on = _review_on, last_alerted_on = case when _review_on is distinct from review_on then null else last_alerted_on end,
         escalated_by = case when v_escalate then auth.uid() else escalated_by end,
         escalated_at = case when v_escalate then now() else escalated_at end,
         escalation_note = case when v_escalate then 'Severity raised to critical' else escalation_note end
   where id = r.id
  returning * into r;
  insert into public.coordination_client_risk_updates (tenant_id, client_id, risk_id, kind, severity, status, actions, review_on, note, created_by)
  values (r.tenant_id, r.client_id, r.id, case when v_escalate then 'escalated' else 'updated' end, r.severity, r.status,
          r.actions, r.review_on, nullif(btrim(_note), ''), auth.uid());
  if v_escalate then
    select c.name into v_client from public.clients c where c.id = r.client_id;
    perform public._coordination_risk_notify(r, 'Risk escalated: ' || coalesce(v_client, 'a client'),
      format('%s is now critical.', r.title), true, true);
  end if;
end $$;
revoke all on function public.coordination_risk_update(uuid, text, text, text, date, text) from public, anon;
grant execute on function public.coordination_risk_update(uuid, text, text, text, date, text) to authenticated;
comment on function public.coordination_risk_update(uuid, text, text, text, date, text) is
  'Staff or the client''s coordinator: change a risk''s severity, actions, review or open/monitoring status, with a note.';

-- Escalate to the managers, with a note saying why.
create or replace function public.coordination_risk_escalate(_id uuid, _note text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.coordination_client_risks; v_client text;
begin
  r := public._coordination_risk_load(_id);
  if r.status in ('escalated', 'resolved') then
    raise exception 'only an open or monitored risk is escalated' using errcode = '55000';
  end if;
  if length(btrim(coalesce(_note, ''))) < 5 or length(_note) > 4000 then
    raise exception 'say why it is escalated (5 to 4000 characters)' using errcode = '22023';
  end if;
  update public.coordination_client_risks
     set status = 'escalated', escalated_by = auth.uid(), escalated_at = now(), escalation_note = btrim(_note)
   where id = r.id
  returning * into r;
  insert into public.coordination_client_risk_updates (tenant_id, client_id, risk_id, kind, severity, status, actions, review_on, note, created_by)
  values (r.tenant_id, r.client_id, r.id, 'escalated', r.severity, r.status, r.actions, r.review_on, btrim(_note), auth.uid());
  select c.name into v_client from public.clients c where c.id = r.client_id;
  perform public._coordination_risk_notify(r, 'Risk escalated: ' || coalesce(v_client, 'a client'),
    format('%s (%s): %s', r.title, r.severity, btrim(_note)), true, true);
end $$;
revoke all on function public.coordination_risk_escalate(uuid, text) from public, anon;
grant execute on function public.coordination_risk_escalate(uuid, text) to authenticated;
comment on function public.coordination_risk_escalate(uuid, text) is
  'Staff or the client''s coordinator: escalate a risk to the managers with a note.';

-- Resolve with the outcome, or reopen a resolved one.
create or replace function public.coordination_risk_resolve(_id uuid, _resolution text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.coordination_client_risks;
begin
  r := public._coordination_risk_load(_id);
  if r.status = 'resolved' then
    raise exception 'the risk is already resolved' using errcode = '55000';
  end if;
  if length(btrim(coalesce(_resolution, ''))) < 5 or length(_resolution) > 4000 then
    raise exception 'say how it was resolved (5 to 4000 characters)' using errcode = '22023';
  end if;
  update public.coordination_client_risks
     set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolution = btrim(_resolution),
         review_on = null
   where id = r.id
  returning * into r;
  insert into public.coordination_client_risk_updates (tenant_id, client_id, risk_id, kind, severity, status, actions, review_on, note, created_by)
  values (r.tenant_id, r.client_id, r.id, 'resolved', r.severity, r.status, r.actions, r.review_on, btrim(_resolution), auth.uid());
end $$;
revoke all on function public.coordination_risk_resolve(uuid, text) from public, anon;
grant execute on function public.coordination_risk_resolve(uuid, text) to authenticated;
comment on function public.coordination_risk_resolve(uuid, text) is
  'Staff or the client''s coordinator: resolve a risk with the outcome.';

create or replace function public.coordination_risk_reopen(_id uuid, _note text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.coordination_client_risks; v_client text;
begin
  r := public._coordination_risk_load(_id);
  if r.status <> 'resolved' then
    raise exception 'only a resolved risk is reopened' using errcode = '55000';
  end if;
  if length(btrim(coalesce(_note, ''))) < 5 or length(_note) > 4000 then
    raise exception 'say why it is reopened (5 to 4000 characters)' using errcode = '22023';
  end if;
  -- a critical risk comes back escalated, and the managers are told again
  update public.coordination_client_risks
     set status = case when severity = 'critical' then 'escalated' else 'open' end,
         escalated_by = case when severity = 'critical' then auth.uid() else escalated_by end,
         escalated_at = case when severity = 'critical' then now() else escalated_at end,
         escalation_note = case when severity = 'critical' then 'Reopened as critical' else escalation_note end,
         resolved_by = null, resolved_at = null, resolution = null, last_alerted_on = null
   where id = r.id
  returning * into r;
  insert into public.coordination_client_risk_updates (tenant_id, client_id, risk_id, kind, severity, status, actions, review_on, note, created_by)
  values (r.tenant_id, r.client_id, r.id, 'reopened', r.severity, r.status, r.actions, r.review_on, btrim(_note), auth.uid());
  if r.status = 'escalated' then
    select c.name into v_client from public.clients c where c.id = r.client_id;
    perform public._coordination_risk_notify(r, 'Critical risk reopened: ' || coalesce(v_client, 'a client'),
      format('%s: %s', r.title, btrim(_note)), true, true);
  end if;
end $$;
revoke all on function public.coordination_risk_reopen(uuid, text) from public, anon;
grant execute on function public.coordination_risk_reopen(uuid, text) to authenticated;
comment on function public.coordination_risk_reopen(uuid, text) is
  'Staff or the client''s coordinator: reopen a resolved risk with a note; a critical one is escalated to the managers again.';

-- Daily: the client's coordinators hear once when a risk's review falls due (today or overdue, not yet reminded for
-- that date); a coordinator-less client's risk goes to the managers instead.
create or replace function public.run_coordination_risk_review_cycle()
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.coordination_client_risks; v_client text; v_n int; v_sent int := 0; v_due int := 0; v_has_coord boolean;
begin
  if not pg_try_advisory_xact_lock(hashtext('public.run_coordination_risk_review_cycle')) then
    return jsonb_build_object('skipped', 'another run is in progress', 'run_at', now());
  end if;
  for r in
    select x.* from public.coordination_client_risks x
      join public.clients c on c.id = x.client_id and c.deleted_at is null
     where x.status <> 'resolved' and x.review_on is not null and x.review_on <= current_date + 1
       and x.last_alerted_on is distinct from x.review_on
     order by x.tenant_id, x.review_on
  loop
    continue when r.review_on > public._p10_today(r.tenant_id);
    select c.name into v_client from public.clients c where c.id = r.client_id;
    v_has_coord := exists (select 1 from public.coordinator_assignments ca
                            where ca.client_id = r.client_id and ca.tenant_id = r.tenant_id and ca.is_active);
    v_n := public._coordination_risk_notify(r, 'Risk review due: ' || coalesce(v_client, 'a client'),
             format('%s (%s, %s): review due %s.', r.title, r.severity, r.status, to_char(r.review_on, 'DD Mon YYYY')),
             not v_has_coord, true);
    update public.coordination_client_risks set last_alerted_on = r.review_on where id = r.id;
    v_due := v_due + 1;
    v_sent := v_sent + v_n;
  end loop;
  return jsonb_build_object('due', v_due, 'notified', v_sent, 'run_at', now());
end $$;
revoke all on function public.run_coordination_risk_review_cycle() from public, anon, authenticated;
grant execute on function public.run_coordination_risk_review_cycle() to service_role;
comment on function public.run_coordination_risk_review_cycle() is
  'Daily: reminds the client''s coordinators (the managers when there are none) once when an unresolved risk''s review falls due.';

select cron.schedule('waitlist-follow-ups', '40 20 * * *', $$select public.run_waitlist_follow_up_cycle();$$)
 where not exists (select 1 from cron.job where jobname = 'waitlist-follow-ups');
select cron.schedule('coordination-risk-reviews', '45 20 * * *', $$select public.run_coordination_risk_review_cycle();$$)
 where not exists (select 1 from cron.job where jobname = 'coordination-risk-reviews');

-- ---- 7. the row audit and the auditor write block -------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['client_waitlist', 'client_waitlist_events', 'coordination_client_risks', 'coordination_client_risk_updates'] loop
    execute format('drop trigger if exists %I on public.%I', 'trg_' || t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.tg_audit_row()',
                   'trg_' || t || '_audit', t);
  end loop;
end $$;
select public._attach_auditor_write_block();

-- ---- 8. the migration checks its own claims -------------------------------------------------------------------------
do $$
declare t text; v_cmd text;
begin
  foreach t in array array['client_waitlist', 'client_waitlist_events', 'coordination_client_risks', 'coordination_client_risk_updates'] loop
    if not (select c.relrowsecurity from pg_class c where c.oid = ('public.' || t)::regclass) then
      raise exception 'P10: RLS is off on %', t;
    end if;
    foreach v_cmd in array array['insert', 'update', 'delete', 'truncate'] loop
      if has_table_privilege('authenticated', 'public.' || t, v_cmd) or has_table_privilege('anon', 'public.' || t, v_cmd) then
        raise exception 'P10: a client role may % on % directly', v_cmd, t;
      end if;
    end loop;
    if has_table_privilege('service_role', 'public.' || t, 'truncate') then
      raise exception 'P10: the service role may truncate %', t;
    end if;
    if not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'trg_auditor_read_only')
       or not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgfoid = 'public.tg_audit_row()'::regprocedure) then
      raise exception 'P10: % lacks the auditor block or the row audit', t;
    end if;
  end loop;
  if not exists (select 1 from pg_trigger g where g.tgrelid = 'public.coordination_client_risks'::regclass
                    and g.tgname = 'trg_coordination_client_risks_delete_guard') then
    raise exception 'P10: register entries can be deleted';
  end if;
  if (select count(*) from cron.job where jobname in ('waitlist-follow-ups', 'coordination-risk-reviews')) <> 2 then
    raise exception 'P10: the daily jobs are not scheduled';
  end if;
end $$;
