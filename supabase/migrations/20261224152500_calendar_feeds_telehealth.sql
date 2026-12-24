-- P11: private calendar feeds (ICS) for a worker's shifts and a client's visits and appointments, and a telehealth link
-- on shifts and clinic appointments.
--
-- A calendar app (Google, Outlook, Apple) subscribes to a plain URL and fetches it without signing in, so the feed URL
-- carries a token. The token is the only thing that opens a feed, so:
--   * it is long and random (32 bytes from gen_random_bytes, "pcf_" plus 43 URL-safe characters) and shown once;
--   * only its SHA-256 is stored, so the table never holds a working token;
--   * it opens one calendar only (one worker's shifts, or one client's visits and appointments);
--   * only the calendar's own people make one: the worker for their shifts; the participant, or a family member with
--     full access, for the participant's calendar. Staff do not make links (they can list and stop them);
--   * it is served only while its maker may still keep it: each fetch re-checks the maker (an active, unsuspended
--     employee of the same organisation for their own shifts; the participant, not suspended; a family member still
--     approved, unexpired and with full access) and the calendar (client not deleted). When a fetch finds they may not,
--     the feed is stopped for good. (If access is restored before any calendar fetched in between, the feed carries on:
--     its maker may keep it again.);
--   * it is revocable: making a new one replaces the maker's previous one for the same calendar (a participant and a
--     family member each keep their own); the maker can stop their own, the participant any link of their calendar,
--     and staff any of their organisation's;
--   * the endpoint answers an unknown, revoked or malformed token exactly as one that never existed (not_found), and is
--     rate-limited: a live feed per feed, and misses per network.
-- The feed holds as little as a calendar needs: a first name and the suburb, the times, and "Open ProtectorCare for the
-- details". No full names, street addresses, notes, clinic or care details, and no meeting links (a video call says
-- "open ProtectorCare to join"): a subscribed calendar is stored by Google, Microsoft or Apple. It shows the visits the
-- participant portal shows (no drafts).
--
-- A clinic appointment's video link is kept apart (clinical_appointment_telehealth, no client grants), because every
-- login of the organisation can read clinical_appointments: staff set and read it through two functions, and the
-- participant sees it in the portal.
--
-- The work is all here. Two thin wrappers serve calendar_feed_ics() at /functions/v1/calendar-feed/<token>.ics: the
-- calendar-feed edge function (verify_jwt = false) now, and a Rust route of the same path after the cut-over.

-- ===================================================================================================================
-- 1. Telehealth links
-- ===================================================================================================================
create or replace function public._is_telehealth_url(_url text)
returns boolean
language sql immutable
set search_path to 'pg_catalog'
as $$
  select _url is not null
     and char_length(_url) <= 2048
     and _url !~ '[[:cntrl:]]'
     and _url ~* '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(:[0-9]{1,5})?([/?#][^[:space:]<>"''`\\]*)?$';
$$;

alter table public.client_shifts add column if not exists telehealth_url text;
alter table public.client_shifts drop constraint if exists client_shifts_telehealth_url_check;
alter table public.client_shifts add constraint client_shifts_telehealth_url_check
  check (telehealth_url is null or public._is_telehealth_url(telehealth_url));
comment on column public.client_shifts.telehealth_url is
  'P11: the video-call link for a shift delivered by telehealth (https only). Set by the office; shown to the worker and the participant in the apps (never put in a calendar feed).';

-- A clinic appointment's video link. Not a column of clinical_appointments, which every login of the organisation can
-- read: here no client role has any grant, staff set and read links through set_clinical_appointment_telehealth and
-- clinical_appointment_telehealth_for, and the participant sees them through mportal_telehealth_links.
create table if not exists public.clinical_appointment_telehealth (
  appointment_id uuid primary key references public.clinical_appointments(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  telehealth_url text not null check (public._is_telehealth_url(telehealth_url)),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.clinical_appointment_telehealth enable row level security;
revoke all on public.clinical_appointment_telehealth from public, anon, authenticated;
grant all on public.clinical_appointment_telehealth to service_role;
drop trigger if exists trg_auditor_read_only on public.clinical_appointment_telehealth;
create trigger trg_auditor_read_only before insert or update or delete or truncate on public.clinical_appointment_telehealth
  for each statement execute function public.tg_block_auditor_writes();
comment on table public.clinical_appointment_telehealth is
  'P11: a clinic appointment''s video link (https only). No client grants: staff use set_clinical_appointment_telehealth and clinical_appointment_telehealth_for; the participant sees it through mportal_telehealth_links; never put in a calendar feed.';

-- Staff of the appointment's organisation set (or, with a blank link, clear) its video link.
create or replace function public.set_clinical_appointment_telehealth(p_appointment_id uuid, p_url text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_url text := nullif(btrim(coalesce(p_url, '')), '');
begin
  select a.tenant_id into v_tenant from public.clinical_appointments a where a.id = p_appointment_id;
  if v_uid is null or v_tenant is null or not public.is_tenant_staff(v_uid) or v_tenant <> public.get_user_tenant_id(v_uid) then
    raise exception 'telehealth_link_staff_only: the office sets an appointment''s telehealth link' using errcode = '42501';
  end if;
  if v_url is null then
    delete from public.clinical_appointment_telehealth where appointment_id = p_appointment_id;
    return;
  end if;
  if not public._is_telehealth_url(v_url) then
    raise exception 'telehealth_link_invalid: a telehealth link must be an https:// web address' using errcode = '22023';
  end if;
  insert into public.clinical_appointment_telehealth (appointment_id, tenant_id, telehealth_url, updated_at, updated_by)
  values (p_appointment_id, v_tenant, v_url, now(), v_uid)
  on conflict (appointment_id) do update
    set telehealth_url = excluded.telehealth_url, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
end $$;

-- Staff: the video links of the given appointments of their organisation, as {appointment_id: link}.
create or replace function public.clinical_appointment_telehealth_for(p_appointment_ids uuid[])
returns jsonb
language plpgsql stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if v_uid is null or v_tenant is null or not public.is_tenant_staff(v_uid) then
    raise exception 'telehealth_link_staff_only: only the office reads appointment links here' using errcode = '42501';
  end if;
  return coalesce((select jsonb_object_agg(t.appointment_id, t.telehealth_url)
                     from public.clinical_appointment_telehealth t
                     join public.clinical_appointments a on a.id = t.appointment_id
                    where t.appointment_id = any (coalesce(p_appointment_ids, '{}'))
                      and a.tenant_id = v_tenant and t.tenant_id = v_tenant), '{}'::jsonb);
end $$;
revoke all on function public.set_clinical_appointment_telehealth(uuid, text) from public, anon;
grant execute on function public.set_clinical_appointment_telehealth(uuid, text) to authenticated, service_role;
revoke all on function public.clinical_appointment_telehealth_for(uuid[]) from public, anon;
grant execute on function public.clinical_appointment_telehealth_for(uuid[]) to authenticated, service_role;

-- The office sets a shift's link: a worker's login cannot set or change it (it is shown to the participant, so a worker
-- must not be able to point it somewhere else). Runs as the writer, like the other client_shifts guards.
create or replace function public.tg_client_shift_telehealth_staff_only()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if current_user in ('authenticated', 'anon')
     and ((tg_op = 'INSERT' and new.telehealth_url is not null)
          or (tg_op = 'UPDATE' and new.telehealth_url is distinct from old.telehealth_url))
     and not coalesce(public.is_tenant_staff(auth.uid()), false) then
    raise exception 'telehealth_link_staff_only: the office sets a shift''s telehealth link' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.tg_client_shift_telehealth_staff_only() from public, anon, authenticated;
drop trigger if exists trg_client_shift_telehealth_staff_only on public.client_shifts;
create trigger trg_client_shift_telehealth_staff_only
  before insert or update on public.client_shifts
  for each row execute function public.tg_client_shift_telehealth_staff_only();

-- ===================================================================================================================
-- 2. Feeds
-- ===================================================================================================================
create table if not exists public.calendar_feeds (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('worker', 'client')),
  employee_id uuid references public.employees(id) on delete cascade,
  client_id uuid references public.clients(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_hint text not null check (char_length(token_hint) = 4),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid,
  last_used_at timestamptz,
  check ((kind = 'worker') = (employee_id is not null) and (kind = 'client') = (client_id is not null))
);
create unique index if not exists calendar_feeds_one_live_per_maker
  on public.calendar_feeds (kind, coalesce(employee_id, client_id), created_by) where revoked_at is null;
create index if not exists calendar_feeds_tenant_idx on public.calendar_feeds (tenant_id, created_at desc);

alter table public.calendar_feeds enable row level security;
revoke all on public.calendar_feeds from public, anon, authenticated;
grant all on public.calendar_feeds to service_role;
drop trigger if exists trg_auditor_read_only on public.calendar_feeds;
create trigger trg_auditor_read_only before insert or update or delete or truncate on public.calendar_feeds
  for each statement execute function public.tg_block_auditor_writes();
comment on table public.calendar_feeds is
  'P11: private calendar feed tokens (only their SHA-256 is kept). No client grants: create_calendar_feed, revoke_calendar_feed and calendar_feeds_for are the ways in; calendar_feed_ics (service role) serves a feed.';

-- Who may make, and keep, a feed of a calendar: the worker (an active employee of the organisation their login belongs
-- to, not suspended from the worker app) for their own shifts; the participant
-- (not suspended from the portal), or a family member still approved, unexpired and with full access, for the
-- participant's calendar (the rules _mportal_viewer reads, for one given login and client). Returns the calendar's
-- tenant, or null. Checked when a feed is made and again on every fetch, for the feed's maker.
drop function if exists public._calendar_feed_tenant_for(text, uuid);
create or replace function public._calendar_feed_maker_tenant(_kind text, _subject uuid, _uid uuid)
returns uuid
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid;
begin
  if _uid is null or _subject is null then return null; end if;
  if _kind = 'worker' then
    select e.tenant_id into v_tenant from public.employees e
     where e.id = _subject and e.user_id = _uid and e.is_active and e.deleted_at is null
       and e.tenant_id = public.get_user_tenant_id(_uid) and not public._worker_app_suspended(e.id);
    return v_tenant;
  elsif _kind = 'client' then
    select c.tenant_id into v_tenant from public.clients c where c.id = _subject and c.deleted_at is null;
    if v_tenant is null then return null; end if;
    if exists (select 1 from public.clients c where c.id = _subject and c.user_id = _uid)
       and not public._client_portal_suspended(_uid) then
      return v_tenant;
    end if;
    if exists (select 1 from public.family_portal_users fu
                where fu.user_id = _uid and fu.client_id = _subject and fu.tenant_id = v_tenant
                  and coalesce(fu.is_active, true) and fu.revoked_at is null
                  and coalesce(fu.approval_status, 'approved') = 'approved'
                  and (fu.expires_at is null or fu.expires_at > now())
                  and fu.access_scope = 'full') then
      return v_tenant;
    end if;
  end if;
  return null;
end $$;
revoke all on function public._calendar_feed_maker_tenant(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public._calendar_feed_maker_tenant(text, uuid, uuid) to service_role;

-- Whether a login is the participant of a client's calendar (who sees and may stop every link of it), not suspended.
create or replace function public._calendar_feed_is_participant(_client uuid, _uid uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select _uid is not null and exists (select 1 from public.clients c where c.id = _client and c.user_id = _uid and c.deleted_at is null)
         and not public._client_portal_suspended(_uid);
$$;
revoke all on function public._calendar_feed_is_participant(uuid, uuid) from public, anon, authenticated;
grant execute on function public._calendar_feed_is_participant(uuid, uuid) to service_role;

-- The tenant of a calendar whatever its state (for staff listing and stopping links), or null.
create or replace function public._calendar_feed_subject_tenant(_kind text, _subject uuid)
returns uuid
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case _kind when 'worker' then (select e.tenant_id from public.employees e where e.id = _subject)
                    when 'client' then (select c.tenant_id from public.clients c where c.id = _subject) end;
$$;
revoke all on function public._calendar_feed_subject_tenant(text, uuid) from public, anon, authenticated;
grant execute on function public._calendar_feed_subject_tenant(text, uuid) to service_role;

-- Make (or replace) a calendar's feed. The token is returned once and never kept.
create or replace function public.create_calendar_feed(p_kind text, p_subject uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_token text;
  v_id uuid;
begin
  if p_kind is null or p_kind not in ('worker', 'client') then
    raise exception 'calendar_feed_bad_kind' using errcode = '22023';
  end if;
  v_tenant := public._calendar_feed_maker_tenant(p_kind, p_subject, v_uid);
  if v_tenant is null then
    raise exception 'calendar_feed_not_allowed: you cannot make a feed for this calendar' using errcode = '42501';
  end if;
  if not public.check_rate_limit_window(v_uid::text, 'calendar_feed_create', 20, 3600) then
    raise exception 'calendar_feed_rate_limited: too many new feed links; try again later' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('calendar_feed'), hashtext(p_kind || p_subject::text || v_uid::text));
  update public.calendar_feeds
     set revoked_at = now(), revoked_by = v_uid
   where kind = p_kind and coalesce(employee_id, client_id) = p_subject and created_by = v_uid and revoked_at is null;
  v_token := 'pcf_' || rtrim(translate(encode(gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  insert into public.calendar_feeds (tenant_id, kind, employee_id, client_id, token_hash, token_hint, created_by)
  values (v_tenant, p_kind, case when p_kind = 'worker' then p_subject end, case when p_kind = 'client' then p_subject end,
          encode(digest(v_token, 'sha256'), 'hex'), right(v_token, 4), v_uid)
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'calendar_feed_created', 'calendar_feed', v_id,
          jsonb_build_object('kind', p_kind, 'subject', p_subject));
  return jsonb_build_object('id', v_id, 'token', v_token, 'hint', right(v_token, 4));
end $$;

-- Stop a feed: its maker, the participant of its calendar, or the staff of its organisation (whatever state the
-- worker or client is in).
create or replace function public.revoke_calendar_feed(p_feed_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  f record;
begin
  select * into f from public.calendar_feeds where id = p_feed_id for update;
  if not found or v_uid is null
     or not (f.created_by = v_uid
             or (f.kind = 'client' and public._calendar_feed_is_participant(f.client_id, v_uid))
             or (public.is_tenant_staff(v_uid) and f.tenant_id = public.get_user_tenant_id(v_uid))) then
    raise exception 'calendar_feed_not_found' using errcode = 'P0002';
  end if;
  if f.revoked_at is null then
    update public.calendar_feeds set revoked_at = now(), revoked_by = v_uid where id = f.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (f.tenant_id, v_uid, 'calendar_feed_revoked', 'calendar_feed', f.id, jsonb_build_object('kind', f.kind));
  end if;
end $$;

-- A calendar's live feeds (no token: only the last four characters, to tell links apart), each marked mine or not.
-- Staff of the organisation and the participant see every link of the calendar; a worker or family member their own.
create or replace function public.calendar_feeds_for(p_kind text, p_subject uuid)
returns jsonb
language plpgsql stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public._calendar_feed_subject_tenant(p_kind, p_subject);
  v_staff boolean := v_tenant is not null and public.is_tenant_staff(v_uid) and v_tenant = public.get_user_tenant_id(v_uid);
  v_all boolean := v_staff or (p_kind = 'client' and public._calendar_feed_is_participant(p_subject, v_uid));
begin
  if v_uid is null or v_tenant is null
     or not (v_staff or public._calendar_feed_maker_tenant(p_kind, p_subject, v_uid) is not distinct from v_tenant) then
    raise exception 'calendar_feed_not_allowed: you cannot see this calendar''s feed' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'hint', f.token_hint, 'created_at', f.created_at,
                                                       'last_used_at', f.last_used_at, 'mine', f.created_by = v_uid)
                                     order by (f.created_by = v_uid) desc, f.created_at desc)
                     from public.calendar_feeds f
                    where f.kind = p_kind and coalesce(f.employee_id, f.client_id) = p_subject
                      and f.tenant_id = v_tenant and f.revoked_at is null
                      and (v_all or f.created_by = v_uid)),
                  '[]'::jsonb);
end $$;

-- ===================================================================================================================
-- 3. The ICS
-- ===================================================================================================================
-- RFC 5545 TEXT: backslash, semicolon, comma and newlines escaped; control characters dropped.
create or replace function public._ics_text(_t text)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$
  select regexp_replace(
           replace(replace(replace(replace(replace(coalesce(_t, ''), '\', '\\'), ';', '\;'), ',', '\,'), E'\r\n', '\n'), E'\n', '\n'),
           '[[:cntrl:]]', '', 'g');
$$;

-- One content line, folded so no physical line passes 75 octets (continuation lines start with a space), with CRLF.
create or replace function public._ics_line(_name text, _value text)
returns text
language plpgsql immutable
set search_path to 'pg_catalog'
as $$
declare
  v_line text := _name || ':' || coalesce(_value, '');
  v_out text := '';
  v_chunk text;
  v_limit int := 75;
begin
  while octet_length(v_line) > v_limit loop
    v_chunk := '';
    -- take whole characters up to the octet limit
    while v_line <> '' and octet_length(v_chunk || left(v_line, 1)) <= v_limit loop
      v_chunk := v_chunk || left(v_line, 1);
      v_line := substr(v_line, 2);
    end loop;
    v_out := v_out || v_chunk || E'\r\n ';
    v_limit := 74; -- the leading space counts on continuation lines
  end loop;
  return v_out || v_line || E'\r\n';
end $$;

create or replace function public._ics_utc(_t timestamptz)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$ select to_char(_t at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"'); $$;

-- A person's first name only (the preferred name if there is one; "Surname, Given" gives the given name).
create or replace function public._first_name(_preferred text, _name text)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$
  select nullif(split_part(btrim(case when position(',' in n) > 0 then split_part(n, ',', 2) else n end), ' ', 1), '')
    from (select btrim(coalesce(nullif(btrim(_preferred), ''), _name, '')) as n) x;
$$;

-- An event's UID in one feed: stable for that feed, different in every other feed, and not the record's id.
create or replace function public._calendar_feed_uid(_feed_id uuid, _event_id uuid)
returns text
language sql immutable
set search_path to 'public', 'pg_catalog'
as $$ select left(encode(digest(_feed_id::text || ':' || _event_id::text, 'sha256'), 'hex'), 32) || '@calendar.protectorcare'; $$;

-- The body of a feed: the calendar's events from 30 days back to 120 days ahead, in the organisation's dates.
create or replace function public._calendar_feed_body(_feed_id uuid)
returns text
language plpgsql stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  f record;
  v_today date;
  v_out text;
  r record;
  v_cancelled boolean;
begin
  select * into f from public.calendar_feeds where id = _feed_id;
  v_today := (now() at time zone public.tenant_tz(f.tenant_id))::date;
  v_out := public._ics_line('BEGIN', 'VCALENDAR') || public._ics_line('VERSION', '2.0')
        || public._ics_line('PRODID', '-//ProtectorCare//Calendar feed//EN') || public._ics_line('CALSCALE', 'GREGORIAN')
        || public._ics_line('METHOD', 'PUBLISH')
        || public._ics_line('X-WR-CALNAME', case f.kind when 'worker' then 'My shifts (ProtectorCare)' else 'Visits and appointments (ProtectorCare)' end)
        || public._ics_line('REFRESH-INTERVAL;VALUE=DURATION', 'PT1H') || public._ics_line('X-PUBLISHED-TTL', 'PT1H');

  for r in
    select s.id, s.status, s.updated_at, s.telehealth_url, b.starts_at, b.ends_at,
           case when f.kind = 'worker' then public._first_name(c.preferred_name, c.name)
                else public._first_name(null, e.full_name) end as who,
           nullif(btrim(c.city), '') as suburb
      from public.client_shifts s
      cross join lateral public._shift_bounds(s.id) b
      left join public.clients c on c.id = s.client_id
      left join public.employees e on e.id = s.employee_id
     where s.tenant_id = f.tenant_id
       and ((f.kind = 'worker' and s.employee_id = f.employee_id) or (f.kind = 'client' and s.client_id = f.client_id))
       and s.shift_date between v_today - 30 and v_today + 120
       and not coalesce(s.is_demo_data, false)
       -- what the apps show: booked and done visits, and cancellations (for a participant, those the portal shows);
       -- never drafts
       and (s.status in ('scheduled', 'approved', 'completed')
            or (f.kind = 'worker' and s.status in ('cancelled', 'sick', 'missed', 'no_show'))
            or (f.kind = 'client' and s.status = 'cancelled'
                and exists (select 1 from public.shift_cancellations sc where sc.shift_id = s.id)))
     order by b.starts_at
  loop
    v_cancelled := r.status in ('cancelled', 'sick', 'missed', 'no_show');
    v_out := v_out || public._ics_line('BEGIN', 'VEVENT')
          || public._ics_line('UID', public._calendar_feed_uid(f.id, r.id))
          || public._ics_line('DTSTAMP', public._ics_utc(now()))
          || public._ics_line('LAST-MODIFIED', public._ics_utc(coalesce(r.updated_at, now())))
          || public._ics_line('DTSTART', public._ics_utc(r.starts_at))
          || public._ics_line('DTEND', public._ics_utc(r.ends_at))
          -- "Cancelled:" as well as STATUS, since some calendars show a cancelled event of a subscription as normal
          || public._ics_line('SUMMARY', public._ics_text(
               case when v_cancelled then 'Cancelled: ' else '' end
               || case when f.kind = 'worker' then 'Shift' || coalesce(' with ' || r.who, '')
                       else 'Support visit' || coalesce(' with ' || r.who, '') end))
          || case when r.telehealth_url is not null then public._ics_line('LOCATION', 'Video call')
                  when r.suburb is not null then public._ics_line('LOCATION', public._ics_text(r.suburb)) else '' end
          || public._ics_line('DESCRIPTION', case when r.telehealth_url is not null
                                                   then 'Video call: open ProtectorCare to join.'
                                                   else 'Open ProtectorCare for the details.' end)
          || public._ics_line('STATUS', case when v_cancelled then 'CANCELLED' else 'CONFIRMED' end)
          || public._ics_line('END', 'VEVENT');
  end loop;

  if f.kind = 'client' then
    for r in
      select a.id, a.state, a.updated_at, t.telehealth_url, a.appointment_start, a.appointment_end
        from public.clinical_appointments a
        left join public.clinical_appointment_telehealth t on t.appointment_id = a.id and t.tenant_id = a.tenant_id
       where a.tenant_id = f.tenant_id and a.client_id = f.client_id
         and a.state in ('handed_off', 'confirmed', 'completed', 'cancelled_by_clinic')
         and a.appointment_start >= (v_today - 30)::timestamp at time zone public.tenant_tz(f.tenant_id)
         and a.appointment_start < (v_today + 121)::timestamp at time zone public.tenant_tz(f.tenant_id)
       order by a.appointment_start
    loop
      -- no discipline, clinic name or address: which clinic a participant sees is health information
      v_out := v_out || public._ics_line('BEGIN', 'VEVENT')
            || public._ics_line('UID', public._calendar_feed_uid(f.id, r.id))
            || public._ics_line('DTSTAMP', public._ics_utc(now()))
            || public._ics_line('LAST-MODIFIED', public._ics_utc(coalesce(r.updated_at, now())))
            || public._ics_line('DTSTART', public._ics_utc(r.appointment_start))
            || public._ics_line('DTEND', public._ics_utc(r.appointment_end))
            || public._ics_line('SUMMARY', case when r.state = 'cancelled_by_clinic' then 'Cancelled: ' else '' end
                                           || 'Clinic appointment')
            || case when r.telehealth_url is not null then public._ics_line('LOCATION', 'Video call') else '' end
            || public._ics_line('DESCRIPTION', case when r.telehealth_url is not null
                                                     then 'Video call: open ProtectorCare to join.'
                                                     else 'Open ProtectorCare for the details.' end)
            || public._ics_line('STATUS', case when r.state = 'cancelled_by_clinic' then 'CANCELLED'
                                               when r.state = 'handed_off' then 'TENTATIVE' else 'CONFIRMED' end)
            || public._ics_line('END', 'VEVENT');
    end loop;
  end if;

  return v_out || public._ics_line('END', 'VCALENDAR');
end $$;
revoke all on function public._calendar_feed_body(uuid) from public, anon, authenticated;
grant execute on function public._calendar_feed_body(uuid) to service_role;

-- Rate-limit rows older than a day, as check_public_rate_limit clears them. Returns how many went.
create or replace function public._calendar_feed_prune()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_n integer;
begin
  delete from public.rate_limit_log where hit_at < now() - interval '1 day';
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public._calendar_feed_prune() from public, anon, authenticated;
grant execute on function public._calendar_feed_prune() to service_role;

-- Serve a feed (the edge function and the Rust route, as the service role). The answer never says whether a token
-- exists: an unknown, revoked or malformed token, or one whose maker or calendar has gone, is not_found.
-- Rate limits: a live feed is served at most 60 times an hour; a network gets at most 120 misses an hour, then
-- rate_limited for misses only (a token is looked up first, so a busy shared network, such as a calendar provider's,
-- never stops a live feed, and stale subscriptions to stopped links cannot crowd it out).
create or replace function public.calendar_feed_ics(p_token text, p_network text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  f record;
  v_live boolean := false;
  v_net text := left(coalesce(nullif(btrim(p_network), ''), 'unknown'), 64);
begin
  if p_token is not null and p_token ~ '^pcf_[A-Za-z0-9_-]{43}$' then
    select cf.* into f
      from public.calendar_feeds cf
     where cf.token_hash = encode(digest(p_token, 'sha256'), 'hex') and cf.revoked_at is null;
    v_live := found;
  end if;
  -- the feed lives only while its maker may still keep it: if not, it is stopped for good now
  if v_live and public._calendar_feed_maker_tenant(f.kind, coalesce(f.employee_id, f.client_id), f.created_by)
                  is distinct from f.tenant_id then
    update public.calendar_feeds set revoked_at = now() where id = f.id and revoked_at is null;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (f.tenant_id, null, 'calendar_feed_revoked', 'calendar_feed', f.id,
            jsonb_build_object('kind', f.kind, 'reason', 'access_ended'));
    v_live := false;
  end if;
  if not v_live then
    if (select count(*) from public.rate_limit_log
         where identifier = v_net and endpoint = 'calendar_feed_miss' and hit_at > now() - interval '1 hour') >= 120 then
      return jsonb_build_object('status', 'rate_limited');
    end if;
    insert into public.rate_limit_log (identifier, endpoint) values (v_net, 'calendar_feed_miss');
    return jsonb_build_object('status', 'not_found');
  end if;
  if not public.check_rate_limit_window(f.id::text, 'calendar_feed_token', 60, 3600) then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  -- old rate-limit rows go on a sample of live fetches (never on misses, which anyone can send)
  if random() < 0.01 then
    perform public._calendar_feed_prune();
  end if;
  if f.last_used_at is null or f.last_used_at < now() - interval '5 minutes' then
    update public.calendar_feeds set last_used_at = now() where id = f.id;
  end if;
  return jsonb_build_object('status', 'ok', 'body', public._calendar_feed_body(f.id));
end $$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'public.create_calendar_feed(text, uuid)',
    'public.revoke_calendar_feed(uuid)',
    'public.calendar_feeds_for(text, uuid)'] loop
    execute format('revoke all on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated, service_role', fn);
  end loop;
end $$;
revoke all on function public.calendar_feed_ics(text, text) from public, anon, authenticated;
grant execute on function public.calendar_feed_ics(text, text) to service_role;

-- ===================================================================================================================
-- 4. Where the worker and the participant see a telehealth link
-- ===================================================================================================================
-- The worker app (PIN session, anon key): the link of one of the session worker's own current shifts (booked, not
-- ended more than 12 hours ago), or null.
create or replace function public.worker_mobile_get_telehealth(_session_token text, _shift_id uuid)
returns text
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  _session record;
  v_url text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select s.telehealth_url into v_url
    from public.client_shifts s
    cross join lateral public._shift_bounds(s.id) b
   where s.id = _shift_id and s.tenant_id = _session.tenant_id and s.employee_id = _session.employee_id
     and s.status in ('scheduled', 'approved', 'completed')
     and b.ends_at > now() - interval '12 hours';
  return v_url;
end $$;
revoke all on function public.worker_mobile_get_telehealth(text, uuid) from public;
grant execute on function public.worker_mobile_get_telehealth(text, uuid) to anon, authenticated, service_role;

-- The participant portal (the participant, or a family member with full access, as _mportal_viewer reads them): the
-- coming fortnight's visits and appointments that have a telehealth link.
create or replace function public.mportal_telehealth_links()
returns jsonb
language plpgsql stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  vw record;
begin
  select * into vw from public._mportal_viewer();
  if vw.vclient is null or not (vw.vrole = 'participant' or (vw.vrole = 'family' and vw.vscope = 'full')) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(x order by x->>'starts_at') from (
      select jsonb_build_object('kind', 'visit', 'id', s.id, 'starts_at', b.starts_at, 'ends_at', b.ends_at,
                                'url', s.telehealth_url, 'with', public._first_name(null, e.full_name)) as x
        from public.client_shifts s
        cross join lateral public._shift_bounds(s.id) b
        left join public.employees e on e.id = s.employee_id
       where s.client_id = vw.vclient and s.tenant_id = vw.vtenant and s.telehealth_url is not null
         and s.status in ('scheduled', 'approved', 'completed')
         and b.ends_at > now() and b.starts_at < now() + interval '15 days'
      union all
      select jsonb_build_object('kind', 'appointment', 'id', a.id, 'starts_at', a.appointment_start,
                                'ends_at', a.appointment_end, 'url', t.telehealth_url, 'with', a.clinic_name)
        from public.clinical_appointments a
        join public.clinical_appointment_telehealth t on t.appointment_id = a.id and t.tenant_id = a.tenant_id
       where a.client_id = vw.vclient and a.tenant_id = vw.vtenant
         and a.state in ('handed_off', 'confirmed')
         and a.appointment_end > now() and a.appointment_start < now() + interval '15 days') q), '[]'::jsonb);
end $$;
revoke all on function public.mportal_telehealth_links() from public, anon;
grant execute on function public.mportal_telehealth_links() to authenticated, service_role;

-- ===================================================================================================================
-- 5. The audit rows are written only by the functions above. Appended in place by anchor.
-- ===================================================================================================================
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
begin
  if position('''calendar_feed_created''' in v_def) = 0 then
    v_new := replace(v_def, '''claim_outside_funding_periods'',',
                     '''claim_outside_funding_periods'', ''calendar_feed_created'', ''calendar_feed_revoked'',');
    if v_new = v_def then
      raise exception 'audit_server_only_actions(): anchor claim_outside_funding_periods not found';
    end if;
    execute v_new;
  end if;
  if not (array['calendar_feed_created', 'calendar_feed_revoked'] <@ public.audit_server_only_actions()) then
    raise exception 'calendar feed audit actions are not server-only';
  end if;
end $$;
