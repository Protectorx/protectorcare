-- Aged Care Act 2024: the Statement of Rights record, and each organisation's provider registration categories.
--
-- WHY. The Aged Care Act 2024 has been in force since 1 November 2025. Checked against the primary sources on
-- 23 December 2026:
--   * Aged Care Act 2024, compilation C2026C00490 (31 October 2026), https://www.legislation.gov.au/C2024A00104/latest/text
--     - s 23 is the Statement of Rights: 13 subsections under six headings. Its text is the same as in the Act as made
--       (2 December 2024).
--     - s 24(2): registered providers take all reasonable and proportionate steps to act compatibly with those rights;
--       s 144(1) makes understanding them, and having practices that act compatibly with them, a condition of
--       registration.
--     - s 11(3): a provider is registered in one or more provider registration categories: residential care, and the
--       categories the rules prescribe. s 115: the registration period is 3 years unless the Commissioner sets another.
--     - Part 4 of Chapter 1 speaks of supporters (registered by the System Governor) and of guardians and others
--       appointed under State or Territory law; the old Act's "representative" is gone.
--   * Aged Care Rules 2025, compilation F2026C01343 (2 December 2026), https://www.legislation.gov.au/F2025L01173/latest/text
--     - s 155-15: before, or when, services start, a registered provider must give the person information about their
--       rights under the Statement AND a copy of it, and must help them understand both.
--     - s 154-2: records showing compliance are kept for 7 years from the day they are made.
--     - s 11-5: the prescribed categories are home and community services; assistive technology and home
--       modifications; advisory and support services; personal and care support in the home or community; nursing
--       and transition care; subscription trial. s 109-5: the categories that need audit findings to register are
--       personal and care support, nursing and transition care, and residential care.
--     - The later amending instrument F2026L01741 (in force 12 December 2026, not yet compiled) does not touch these
--       sections.
--   * Aged Care Quality and Safety Commission, https://www.agedcarequality.gov.au/providers/provider-registration/about-provider-registration
--     numbers the categories 1 to 6 (residential care is 6) and gives subscription trial no number; the Commission is
--     the registrar.
--
-- WHAT. Nothing existed for either.
--   1. aged_care_rights_statement_versions: the versions of the Statement a record can name (one today).
--   2. aged_care_rights_records: evidence that a person was given the Statement, that it was explained, and whether
--      they acknowledged it. Append-only, like client_consents: no client role can insert, update or delete a row
--      directly (no write policy, no write grant). Rows are written only by
--        - record_aged_care_rights(), for office staff (company_admin, manager, platform_admin of the client's
--          organisation; never an auditor or viewer), who record what happened in person, by phone or on paper;
--        - mportal_acknowledge_rights(), for the older person in the participant portal, or a family contact staff
--          have recorded as their legal decision-maker (guardian, attorney or other legal representative).
--      A mistake is corrected by a new row that supersedes the old one; a superseded row cannot be superseded again,
--      and staff cannot supersede the person's own acknowledgement in the app. A client with records cannot be hard
--      deleted (the records are evidence to keep for 7 years); the app archives clients instead. The one exception is
--      demo data: a record of a demo client is itself demo data (is_demo_data, copied from the client and fixed by
--      trg_demo_flag_fixed), and "Clear demo data" removes it with the client.
--      The version in force on a day is the newest one whose in_force_from has arrived, so a version added ahead of
--      its start is not shown or acknowledged early; the app sends the version of the text it shows.
--   3. tenant_aged_care_registration: the organisation's provider registration categories and registration period.
--      Written only by set_aged_care_registration_categories(): a company_admin for their own organisation, a
--      platform_admin for any; only for an organisation that has declared itself registered for aged care in
--      tenant_registrations (an unregistered one works under the umbrella's registration).
--
-- Nothing here changes claiming. tenant_registrations, set_tenant_registration and get_claiming_context are read,
-- never changed.

-- ── 1. statement versions ──────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.aged_care_rights_statement_versions (
  version       text primary key check (version ~ '^[a-z0-9][a-z0-9.-]{2,60}$'),
  title         text not null,
  in_force_from date not null,
  source_url    text not null,
  source_note   text not null,
  created_at    timestamptz not null default now()
);
alter table public.aged_care_rights_statement_versions enable row level security;
drop policy if exists acrsv_read on public.aged_care_rights_statement_versions;
create policy acrsv_read on public.aged_care_rights_statement_versions for select to authenticated using (true);
revoke all on public.aged_care_rights_statement_versions from anon, public;
revoke insert, update, delete, truncate, references, trigger on public.aged_care_rights_statement_versions from authenticated;
grant select on public.aged_care_rights_statement_versions to authenticated;

insert into public.aged_care_rights_statement_versions (version, title, in_force_from, source_url, source_note)
values ('aca2024-s23', 'Statement of Rights (Aged Care Act 2024, section 23)', date '2025-11-01',
        'https://www.legislation.gov.au/C2024A00104/latest/text',
        'Section 23 as made on 2 December 2024, unchanged in compilation C2026C00490 (31 October 2026). '
        'Checked against the Federal Register of Legislation on 23 December 2026.')
on conflict (version) do nothing;

comment on table public.aged_care_rights_statement_versions is
  'Versions of the aged care Statement of Rights (Aged Care Act 2024 s 23) that a rights record can name. Added by migration when section 23 changes; the app shows the newest.';

-- ── 2. the record ──────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.aged_care_rights_records (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  -- CASCADE, but the append-only trigger refuses every cascaded delete except of demo data, so hard-deleting a real
  -- client with records fails and the evidence stays (Rules s 154-2, 7 years), while "Clear demo data" still works.
  client_id          uuid not null references public.clients(id) on delete cascade,
  statement_version  text not null references public.aged_care_rights_statement_versions(version),
  -- The day it happened (a paper form may be entered later; recorded_at is when it was entered).
  given_on           date not null check (given_on >= date '2025-11-01'),
  -- Rules s 155-15(1)(b): a copy of the Statement.
  copy_given         boolean not null,
  copy_format        text check (copy_format in ('printed', 'electronic', 'in_app', 'easy_read', 'translated', 'accessible', 'other')),
  -- Rules s 155-15(2): help to understand it.
  explained          boolean not null,
  explained_how      text check (explained_how in ('in_person', 'phone', 'video', 'with_interpreter', 'other')),
  language           text check (language is null or length(btrim(language)) between 2 and 60),
  -- Whether the person (or the one who received it for them) acknowledged it.
  acknowledgement    text not null check (acknowledgement in ('in_app', 'signed', 'verbal', 'declined', 'none')),
  -- Who received it: the older person, their registered supporter, a guardian / attorney / other legal decision-maker,
  -- or another person they chose.
  received_by        text not null check (received_by in ('self', 'supporter', 'legal_decision_maker', 'other_person')),
  received_by_name   text check (received_by_name is null or length(btrim(received_by_name)) between 2 and 160),
  relationship       text check (relationship is null or length(btrim(relationship)) between 1 and 80),
  source             text not null check (source in ('staff', 'portal')),
  family_contact_id  uuid references public.family_portal_users(id) on delete set null,
  nominee_id         uuid references public.participant_legal_nominees(id) on delete set null,
  notes              text check (notes is null or length(notes) <= 2000),
  supersedes         uuid references public.aged_care_rights_records(id) on delete set null,
  recorded_by        uuid not null,
  recorded_at        timestamptz not null default now(),
  -- The client's own flag, copied when the record is written; set once (trg_demo_flag_fixed).
  is_demo_data       boolean not null default false,
  constraint acrr_says_something check (copy_given or explained),
  constraint acrr_copy_format check (copy_given = (copy_format is not null)),
  constraint acrr_explained_how check (explained = (explained_how is not null)),
  constraint acrr_named_receiver check (received_by = 'self' or received_by_name is not null),
  -- In the app the person reads it themselves: a copy in the app, acknowledged in the app, nothing explained by staff.
  constraint acrr_portal_shape check (
    (source = 'portal') = (acknowledgement = 'in_app')
    and (source <> 'portal' or (copy_given and copy_format = 'in_app' and not explained))
    and (source = 'portal' or copy_format is distinct from 'in_app')
    and (source = 'portal' or (family_contact_id is null and nominee_id is null)))
);
create index if not exists acrr_client_idx on public.aged_care_rights_records (client_id, given_on desc);
create index if not exists acrr_tenant_idx on public.aged_care_rights_records (tenant_id);
-- One correction per record: a superseded record cannot be superseded again (the chain stays a line, not a tree).
create unique index if not exists acrr_supersedes_once on public.aged_care_rights_records (supersedes) where supersedes is not null;

alter table public.aged_care_rights_records enable row level security;
drop policy if exists acrr_office_read on public.aged_care_rights_records;
create policy acrr_office_read on public.aged_care_rights_records for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or public._worker_scope_office_reader()));
revoke all on public.aged_care_rights_records from anon, public;
revoke insert, update, delete, truncate, references, trigger on public.aged_care_rights_records from authenticated;
grant select on public.aged_care_rights_records to authenticated;

-- Evidence: nothing changes a row once written, the service role included (a correction is a new row).
create or replace function public.tg_acrr_append_only() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  -- Deletes: a demo record goes with its demo client ("Clear demo data"), and an organisation's own removal reaches a
  -- row only once the organisation is gone. Anything else, a real client's hard delete included, is refused.
  if tg_op = 'DELETE' then
    if old.is_demo_data or not exists (select 1 from public.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
    raise exception 'aged_care_rights_records is append-only: a client with Statement of Rights records cannot be deleted (archive the client instead), and a record is corrected by a new one that supersedes it';
  end if;
  -- The foreign keys' ON DELETE SET NULL may clear a link to a removed contact, nominee or record (and only once that
  -- row is gone); nothing else moves.
  if new.id is not distinct from old.id and new.tenant_id is not distinct from old.tenant_id
     and new.client_id is not distinct from old.client_id and new.statement_version is not distinct from old.statement_version
     and new.given_on is not distinct from old.given_on and new.copy_given is not distinct from old.copy_given
     and new.copy_format is not distinct from old.copy_format and new.explained is not distinct from old.explained
     and new.explained_how is not distinct from old.explained_how and new.language is not distinct from old.language
     and new.acknowledgement is not distinct from old.acknowledgement and new.received_by is not distinct from old.received_by
     and new.received_by_name is not distinct from old.received_by_name and new.relationship is not distinct from old.relationship
     and new.source is not distinct from old.source and new.notes is not distinct from old.notes
     and new.recorded_by is not distinct from old.recorded_by and new.recorded_at is not distinct from old.recorded_at
     and new.is_demo_data is not distinct from old.is_demo_data
     and (new.family_contact_id is not distinct from old.family_contact_id
          or (new.family_contact_id is null and not exists (select 1 from public.family_portal_users f where f.id = old.family_contact_id)))
     and (new.nominee_id is not distinct from old.nominee_id
          or (new.nominee_id is null and not exists (select 1 from public.participant_legal_nominees n where n.id = old.nominee_id)))
     and (new.supersedes is not distinct from old.supersedes
          or (new.supersedes is null and not exists (select 1 from public.aged_care_rights_records r where r.id = old.supersedes))) then
    return new;
  end if;
  raise exception 'aged_care_rights_records is append-only: record a correction that supersedes this one';
end; $$;
revoke all on function public.tg_acrr_append_only() from public, anon, authenticated;
drop trigger if exists acrr_append_only on public.aged_care_rights_records;
create trigger acrr_append_only before update or delete on public.aged_care_rights_records
  for each row execute function public.tg_acrr_append_only();

-- Row triggers do not see TRUNCATE.
create or replace function public.tg_acrr_no_truncate() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  raise exception 'aged_care_rights_records is append-only: it cannot be truncated';
end; $$;
revoke all on function public.tg_acrr_no_truncate() from public, anon, authenticated;
drop trigger if exists acrr_no_truncate on public.aged_care_rights_records;
create trigger acrr_no_truncate before truncate on public.aged_care_rights_records
  for each statement execute function public.tg_acrr_no_truncate();

-- is_demo_data is fixed at creation, as on every table that has it (demo_flag_guard_regression G1).
drop trigger if exists trg_demo_flag_fixed on public.aged_care_rights_records;
create trigger trg_demo_flag_fixed before insert or update of is_demo_data on public.aged_care_rights_records
  for each row execute function public.tg_demo_flag_fixed();

drop trigger if exists trg_aged_care_rights_records_audit on public.aged_care_rights_records;
create trigger trg_aged_care_rights_records_audit
  after insert or update or delete on public.aged_care_rights_records
  for each row execute function public.tg_audit_row();

comment on table public.aged_care_rights_records is
  'Evidence that an aged care client was given the Statement of Rights (Aged Care Rules 2025 s 155-15: information '
  'and a copy, before or when services start), that it was explained, and whether it was acknowledged. Keep 7 years '
  '(s 154-2). Append-only: written by record_aged_care_rights() and mportal_acknowledge_rights() only; a correction '
  'is a new row that supersedes the old one.';

-- The version of the Statement in force on a day: the newest whose start has arrived.
create or replace function public._aged_care_rights_version_on(_on date)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select v.version from public.aged_care_rights_statement_versions v
   where v.in_force_from <= _on
   order by v.in_force_from desc, v.created_at desc limit 1;
$$;
revoke all on function public._aged_care_rights_version_on(date) from public, anon, authenticated;

-- The current (not superseded) records of one client, newest first. For the definer functions below.
create or replace function public._aged_care_rights_current(_client_id uuid)
returns setof public.aged_care_rights_records
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select r.* from public.aged_care_rights_records r
   where r.client_id = _client_id
     and not exists (select 1 from public.aged_care_rights_records s where s.supersedes = r.id)
   order by r.given_on desc, r.recorded_at desc;
$$;
revoke all on function public._aged_care_rights_current(uuid) from public, anon, authenticated;

-- ── staff record it ────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.record_aged_care_rights(
  _client_id        uuid,
  _given_on         date,
  _copy_given       boolean,
  _copy_format      text,
  _explained        boolean,
  _explained_how    text,
  _acknowledgement  text,
  _received_by      text,
  _received_by_name text default null,
  _relationship     text default null,
  _language         text default null,
  _notes            text default null,
  _supersedes       uuid default null,
  _statement_version text default null
) returns uuid
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare
  v_uid uuid := auth.uid(); c record; v_version text; v_from date; v_today date; v_id uuid; s record;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised: office staff record the Statement of Rights' using errcode = '42501';
  end if;
  select cl.id, cl.tenant_id, cl.segment, cl.deleted_at, cl.is_demo_data into c from public.clients cl where cl.id = _client_id for update;
  if c.id is null or c.deleted_at is not null or c.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'client not found' using errcode = '42704';
  end if;
  if c.segment is distinct from 'aged_care' then
    raise exception 'the Statement of Rights applies to aged care clients' using errcode = '22023';
  end if;

  v_today := (now() at time zone public.tenant_tz(c.tenant_id))::date;
  if _given_on is null or _given_on > v_today then
    raise exception 'the date it was given must be today or earlier' using errcode = '22023';
  end if;
  -- No version named: the one in force on the day it was given.
  select version, in_force_from into v_version, v_from from public.aged_care_rights_statement_versions
   where version = coalesce(_statement_version, public._aged_care_rights_version_on(_given_on));
  if v_version is null then raise exception 'unknown Statement of Rights version' using errcode = '22023'; end if;
  if _given_on < v_from then
    raise exception 'that version of the Statement of Rights was not in force on %', _given_on using errcode = '22023';
  end if;
  if _acknowledgement = 'in_app' or _copy_format = 'in_app' then
    raise exception 'in-app acknowledgement is recorded by the person in the portal' using errcode = '22023';
  end if;

  if _supersedes is not null then
    select r.id, r.client_id, r.source into s from public.aged_care_rights_records r where r.id = _supersedes;
    if s.id is null or s.client_id <> c.id then
      raise exception 'the record being corrected is not this client''s' using errcode = '22023';
    end if;
    -- The person's own acknowledgement in the app is theirs: staff record alongside it, never over it.
    if s.source = 'portal' then
      raise exception 'an acknowledgement made in the app cannot be corrected by staff; record what happened as a new record'
        using errcode = '22023';
    end if;
    if exists (select 1 from public.aged_care_rights_records r where r.supersedes = _supersedes) then
      raise exception 'that record has already been corrected' using errcode = '22023';
    end if;
  end if;

  insert into public.aged_care_rights_records (
    tenant_id, client_id, statement_version, given_on, copy_given, copy_format, explained, explained_how, language,
    acknowledgement, received_by, received_by_name, relationship, source, notes, supersedes, recorded_by, is_demo_data)
  values (
    c.tenant_id, c.id, v_version, _given_on, coalesce(_copy_given, false),
    case when coalesce(_copy_given, false) then _copy_format end,
    coalesce(_explained, false), case when coalesce(_explained, false) then _explained_how end,
    nullif(btrim(_language), ''), _acknowledgement, _received_by,
    case when _received_by = 'self' then null else nullif(regexp_replace(btrim(coalesce(_received_by_name, '')), '\s+', ' ', 'g'), '') end,
    nullif(btrim(_relationship), ''), 'staff', nullif(btrim(_notes), ''), _supersedes, v_uid, coalesce(c.is_demo_data, false))
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.record_aged_care_rights(uuid, date, boolean, text, boolean, text, text, text, text, text, text, text, uuid, text) from public, anon;
grant execute on function public.record_aged_care_rights(uuid, date, boolean, text, boolean, text, text, text, text, text, text, text, uuid, text) to authenticated;
comment on function public.record_aged_care_rights(uuid, date, boolean, text, boolean, text, text, text, text, text, text, text, uuid, text) is
  'Office staff (company_admin, manager, platform_admin of the client''s organisation; not auditors or viewers) record '
  'that an aged care client was given and/or had explained the Statement of Rights, and whether it was acknowledged. '
  'Append-only; _supersedes corrects one earlier record of the same client, once.';

-- ── the person in the portal ───────────────────────────────────────────────────────────────────────────────────────
-- Who may acknowledge in the app: the participant, or a full-access family contact staff recorded as their guardian,
-- attorney or other legal representative (participant_legal_nominees, as for signing the service agreement). An NDIS
-- plan nominee is not an aged care decision-maker; anyone else linked may not either.
create or replace function public._mportal_rights_signer(_role text, _family uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare n public.participant_legal_nominees;
begin
  if _role = 'participant' then return jsonb_build_object('role', 'participant'); end if;
  if _role <> 'family' or _family is null then return null; end if;
  n := public._active_legal_nominee(_family);
  if n.id is null or n.nominee_type not in ('guardian', 'power_of_attorney', 'other_legal_representative') then return null; end if;
  return jsonb_build_object('role', 'nominee', 'nominee_id', n.id, 'legal_name', n.legal_name,
                            'nominee_type', n.nominee_type, 'nominee_label', public._legal_nominee_label(n.nominee_type));
end; $$;
revoke all on function public._mportal_rights_signer(text, uuid) from public, anon, authenticated;

create or replace function public.mportal_rights()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; c record; v_signer jsonb; v_version text; v_records jsonb; v_mine boolean;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  select cl.name, cl.segment, cl.deleted_at into c from public.clients cl where cl.id = v.vclient;
  if c.deleted_at is not null then raise exception 'not_a_portal_user'; end if;
  v_version := public._aged_care_rights_version_on((now() at time zone public.tenant_tz(v.vtenant))::date);
  -- The Statement itself is shown to everyone in the portal; what was recorded about the person only to the person
  -- and to full-access family.
  if v.vrole = 'family' and v.vscope <> 'full' then
    return jsonb_build_object('allowed', false, 'applies', c.segment = 'aged_care', 'version', v_version);
  end if;
  v_signer := public._mportal_rights_signer(v.vrole, v.vfamily);
  select coalesce(jsonb_agg(jsonb_build_object(
           'given_on', r.given_on, 'copy_given', r.copy_given, 'copy_format', r.copy_format, 'explained', r.explained,
           'explained_how', r.explained_how, 'acknowledgement', r.acknowledgement, 'received_by', r.received_by,
           'received_by_name', r.received_by_name, 'relationship', r.relationship, 'source', r.source,
           'statement_version', r.statement_version)
           order by r.given_on desc, r.recorded_at desc), '[]'::jsonb)
    into v_records from public._aged_care_rights_current(v.vclient) r;
  select exists (select 1 from public._aged_care_rights_current(v.vclient) r
                  where r.source = 'portal' and r.recorded_by = auth.uid() and r.statement_version = v_version)
    into v_mine;
  return jsonb_build_object(
    'allowed', true, 'applies', c.segment = 'aged_care', 'version', v_version, 'client_name', c.name,
    'provider', coalesce(public._mportal_brand(v.vtenant)->>'provider_name', 'Your provider'),
    'signer', v_signer, 'can_acknowledge', c.segment = 'aged_care' and v_version is not null and v_signer is not null and not v_mine,
    'acknowledged_by_me', v_mine, 'records', v_records);
end; $$;
revoke all on function public.mportal_rights() from public, anon;
grant execute on function public.mportal_rights() to authenticated;

create or replace function public.mportal_acknowledge_rights(_statement_version text, _confirm boolean)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; c record; v_signer jsonb; v_version text; v_today date; v_id uuid; v_who text; v_nominee uuid;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole = 'family' and v.vscope <> 'full' then raise exception 'participant_only'; end if;
  v_signer := public._mportal_rights_signer(v.vrole, v.vfamily);
  if v_signer is null then raise exception 'participant_only'; end if;
  if not coalesce(_confirm, false) then raise exception 'confirm_required'; end if;

  -- One at a time per client, so a double tap records once.
  select cl.id, cl.tenant_id, cl.name, cl.segment, cl.deleted_at, cl.is_demo_data into c from public.clients cl where cl.id = v.vclient for update;
  if c.id is null or c.deleted_at is not null or c.tenant_id is distinct from v.vtenant then raise exception 'not_a_portal_user'; end if;
  if c.segment is distinct from 'aged_care' then raise exception 'not_aged_care'; end if;
  v_today := (now() at time zone public.tenant_tz(c.tenant_id))::date;
  v_version := public._aged_care_rights_version_on(v_today);
  -- The person acknowledges the version of the text the app showed them, and only the one in force today.
  if v_version is null or _statement_version is distinct from v_version then raise exception 'statement_changed'; end if;

  select r.id into v_id from public._aged_care_rights_current(c.id) r
   where r.source = 'portal' and r.recorded_by = auth.uid() and r.statement_version = v_version limit 1;
  if v_id is not null then
    return jsonb_build_object('status', 'already_acknowledged', 'id', v_id);
  end if;

  v_nominee := nullif(v_signer->>'nominee_id', '')::uuid;
  insert into public.aged_care_rights_records (
    tenant_id, client_id, statement_version, given_on, copy_given, copy_format, explained, explained_how,
    acknowledgement, received_by, received_by_name, relationship, source, family_contact_id, nominee_id, recorded_by, is_demo_data)
  values (
    c.tenant_id, c.id, v_version, v_today, true, 'in_app', false, null, 'in_app',
    case when v_signer->>'role' = 'participant' then 'self' else 'legal_decision_maker' end,
    case when v_signer->>'role' = 'participant' then null else v_signer->>'legal_name' end,
    case when v_signer->>'role' = 'participant' then null else v_signer->>'nominee_label' end,
    'portal', case when v_nominee is not null then v.vfamily end, v_nominee, auth.uid(), coalesce(c.is_demo_data, false))
  returning id into v_id;

  v_who := case when v_nominee is not null
                then (v_signer->>'legal_name') || ' (' || (v_signer->>'nominee_label') || ') read and acknowledged the Statement of Rights in the app for ' || coalesce(c.name, 'the client') || '.'
                else coalesce(c.name, 'The client') || ' read and acknowledged the Statement of Rights in the app.' end;
  perform public._mportal_notify_team(c.tenant_id, c.id, 'Statement of Rights acknowledged — ' || coalesce(c.name, 'client'),
    v_who || ' Explaining it is still yours to do (Aged Care Rules 2025 s 155-15).', 'info', '/client-management?tab=aged_care_rights');
  return jsonb_build_object('status', 'acknowledged', 'id', v_id, 'given_on', v_today);
end; $$;
revoke all on function public.mportal_acknowledge_rights(text, boolean) from public, anon;
grant execute on function public.mportal_acknowledge_rights(text, boolean) to authenticated;

-- ── 3. registration categories ─────────────────────────────────────────────────────────────────────────────────────
create or replace function public._aged_care_registration_category_keys()
returns text[] language sql immutable set search_path to 'pg_catalog' as $$
  select array['home_and_community', 'assistive_technology_home_modifications', 'advisory_and_support',
               'personal_and_care_support', 'nursing_and_transition', 'residential_care', 'subscription_trial']::text[];
$$;
revoke all on function public._aged_care_registration_category_keys() from public, anon;
grant execute on function public._aged_care_registration_category_keys() to authenticated, service_role;

create table if not exists public.tenant_aged_care_registration (
  tenant_id        uuid primary key references public.tenants(id) on delete cascade,
  categories       text[] not null default '{}'::text[],
  registered_from  date,
  registered_until date,
  updated_by       uuid,
  updated_at       timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  constraint tacr_known_categories check (categories <@ public._aged_care_registration_category_keys()),
  constraint tacr_period check (registered_from is null or registered_until is null or registered_until > registered_from)
);
alter table public.tenant_aged_care_registration enable row level security;
drop policy if exists tacr_read on public.tenant_aged_care_registration;
create policy tacr_read on public.tenant_aged_care_registration for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) or public.has_role(auth.uid(), 'platform_admin'::app_role));
revoke all on public.tenant_aged_care_registration from anon, public;
revoke insert, update, delete, truncate, references, trigger on public.tenant_aged_care_registration from authenticated;
grant select on public.tenant_aged_care_registration to authenticated;

drop trigger if exists trg_tenant_aged_care_registration_audit on public.tenant_aged_care_registration;
create trigger trg_tenant_aged_care_registration_audit
  after insert or update or delete on public.tenant_aged_care_registration
  for each row execute function public.tg_audit_row();

comment on table public.tenant_aged_care_registration is
  'The organisation''s provider registration categories under the Aged Care Act 2024 (s 11(3); Aged Care Rules 2025 '
  's 11-5) and its registration period (s 115). Written only by set_aged_care_registration_categories(). Shown, not '
  'enforced: nothing gates claiming or rostering on it yet.';

create or replace function public.set_aged_care_registration_categories(
  _categories text[], _registered_from date default null, _registered_until date default null, _tenant_id uuid default null
) returns jsonb
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_cats text[]; v_bad text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() then raise exception 'not authorised' using errcode = '42501'; end if;
  if _categories is null then raise exception 'name the categories (an empty list clears them)' using errcode = '22023'; end if;
  if public.has_role(v_uid, 'platform_admin'::app_role) then
    v_tenant := coalesce(_tenant_id, public.get_user_tenant_id(v_uid));
  elsif public.has_role(v_uid, 'company_admin'::app_role) then
    v_tenant := public.get_user_tenant_id(v_uid);
    if _tenant_id is not null and _tenant_id is distinct from v_tenant then
      raise exception 'not authorised for that organisation' using errcode = '42501';
    end if;
  else
    raise exception 'not authorised: an organisation admin sets registration categories' using errcode = '42501';
  end if;
  if v_tenant is null or not exists (select 1 from public.tenants t where t.id = v_tenant) then
    raise exception 'no organisation' using errcode = '42704';
  end if;
  if not exists (select 1 from public.tenant_registrations r
                  where r.tenant_id = v_tenant and r.program = 'aged_care' and r.status = 'registered') then
    raise exception 'declare the organisation registered for aged care first; an unregistered provider works under its umbrella''s registration'
      using errcode = '22023';
  end if;
  select string_agg(coalesce(x, 'NULL'), ', ') into v_bad from unnest(coalesce(_categories, '{}'::text[])) x
   where x is null or not (x = any(public._aged_care_registration_category_keys()));
  if v_bad is not null then
    raise exception 'unknown registration category: %', v_bad using errcode = '22023';
  end if;
  if _registered_from is not null and _registered_until is not null and _registered_until <= _registered_from then
    raise exception 'the registration must end after it starts' using errcode = '22023';
  end if;
  select coalesce(array_agg(k order by o), '{}'::text[]) into v_cats
    from unnest(public._aged_care_registration_category_keys()) with ordinality as t(k, o)
   where k = any(coalesce(_categories, '{}'::text[]));

  insert into public.tenant_aged_care_registration (tenant_id, categories, registered_from, registered_until, updated_by, updated_at)
  values (v_tenant, v_cats, _registered_from, _registered_until, v_uid, now())
  on conflict (tenant_id) do update
    set categories = excluded.categories, registered_from = excluded.registered_from,
        registered_until = excluded.registered_until, updated_by = excluded.updated_by, updated_at = now();
  return jsonb_build_object('tenant_id', v_tenant, 'categories', to_jsonb(v_cats),
                            'registered_from', _registered_from, 'registered_until', _registered_until);
end; $$;
revoke all on function public.set_aged_care_registration_categories(text[], date, date, uuid) from public, anon;
grant execute on function public.set_aged_care_registration_categories(text[], date, date, uuid) to authenticated;
comment on function public.set_aged_care_registration_categories(text[], date, date, uuid) is
  'Sets an organisation''s aged care provider registration categories and period, replacing what was there. '
  'company_admin: own organisation; platform_admin: any. Refused for an organisation not declared registered for aged care.';

-- New tables carry the auditor write block like every other (auditor_portal_regression / the catalogue gate W).
select public._attach_auditor_write_block();

-- ── assertions ─────────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare n int;
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename in ('aged_care_rights_records', 'aged_care_rights_statement_versions', 'tenant_aged_care_registration')
     and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL');
  if n > 0 then raise exception 'the Statement of Rights tables must have no permissive write policy, found %', n; end if;
  if has_table_privilege('authenticated', 'public.aged_care_rights_records', 'insert')
     or has_table_privilege('authenticated', 'public.aged_care_rights_records', 'update')
     or has_table_privilege('authenticated', 'public.aged_care_rights_records', 'delete')
     or has_table_privilege('authenticated', 'public.tenant_aged_care_registration', 'insert')
     or has_table_privilege('authenticated', 'public.tenant_aged_care_registration', 'update') then
    raise exception 'a client role can write a Statement of Rights table directly';
  end if;
end $$;
