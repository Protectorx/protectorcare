-- P11B: two fixes from P11's final review (20261224152500_calendar_feeds_telehealth.sql), before P11 reaches production.
--
-- 1. Staff checks failed open for a staff login with no organisation: get_user_tenant_id() is null, so a comparison
--    with it is null, and IF null does not raise. Such a login (a manager, company admin or platform admin whose profile
--    has no tenant) could set another organisation's appointment video link or stop its calendar feeds. Every tenant
--    comparison in these checks is now null-safe (is distinct from / is not distinct from), and each check is
--    coalesced to a refusal.
-- 2. The plpgsql ICS helpers were executable by anon and authenticated through the API. _ics_line folds a line one
--    character at a time, so a long input costs seconds of CPU per call. Only the server functions use the helpers
--    (they run as their owner), so EXECUTE is revoked from public, anon and authenticated. _is_telehealth_url stays
--    callable: the check constraints on client_shifts and clinical_appointment_telehealth use it, and it is one
--    linear-time regular expression over at most 2,048 characters.
-- 3. (Review round 1.) Revoking closes the direct calls, but a feed still folds whatever text it holds (a suburb, a
--    name), and the old fold took one character at a time, so a 40,000-character field cost about 5 s per event on
--    every fetch. _ics_line now folds the line's UTF-8 octets in one pass, never splitting a character.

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
  if v_uid is null or v_tenant is null or not coalesce(public.is_tenant_staff(v_uid), false)
     or v_tenant is distinct from public.get_user_tenant_id(v_uid) then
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
  if v_uid is null or v_tenant is null or not coalesce(public.is_tenant_staff(v_uid), false) then
    raise exception 'telehealth_link_staff_only: only the office reads appointment links here' using errcode = '42501';
  end if;
  return coalesce((select jsonb_object_agg(t.appointment_id, t.telehealth_url)
                     from public.clinical_appointment_telehealth t
                     join public.clinical_appointments a on a.id = t.appointment_id
                    where t.appointment_id = any (coalesce(p_appointment_ids, '{}'))
                      and a.tenant_id = v_tenant and t.tenant_id = v_tenant), '{}'::jsonb);
end $$;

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
     or not coalesce(f.created_by = v_uid
                     or (f.kind = 'client' and public._calendar_feed_is_participant(f.client_id, v_uid))
                     or (public.is_tenant_staff(v_uid) and f.tenant_id is not distinct from public.get_user_tenant_id(v_uid)),
                     false) then
    raise exception 'calendar_feed_not_found' using errcode = 'P0002';
  end if;
  if f.revoked_at is null then
    update public.calendar_feeds set revoked_at = now(), revoked_by = v_uid where id = f.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (f.tenant_id, v_uid, 'calendar_feed_revoked', 'calendar_feed', f.id, jsonb_build_object('kind', f.kind));
  end if;
end $$;

create or replace function public.calendar_feeds_for(p_kind text, p_subject uuid)
returns jsonb
language plpgsql stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public._calendar_feed_subject_tenant(p_kind, p_subject);
  v_staff boolean := coalesce(v_tenant is not null and public.is_tenant_staff(v_uid)
                               and v_tenant is not distinct from public.get_user_tenant_id(v_uid), false);
  v_all boolean := v_staff or coalesce(p_kind = 'client' and public._calendar_feed_is_participant(p_subject, v_uid), false);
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

-- One content line, folded so no physical line passes 75 octets (continuation lines start with a space), with CRLF.
-- Works on the line's UTF-8 octets in one pass; a fold point inside a character moves back to the character's start.
create or replace function public._ics_line(_name text, _value text)
returns text
language plpgsql immutable
set search_path to 'pg_catalog'
as $$
declare
  b bytea := convert_to(_name || ':' || coalesce(_value, ''), 'UTF8');
  n int := length(b);
  pos int := 0;   -- octets already placed
  lim int := 75;  -- octets allowed on this physical line (74 after the leading space of a continuation)
  cut int;
  parts text[] := '{}';
begin
  if _name is null then
    return null;
  end if;
  while n - pos > lim loop
    cut := pos + lim;
    -- never split a character: an octet 10xxxxxx continues the one before it
    while cut > pos and (get_byte(b, cut) & 192) = 128 loop
      cut := cut - 1;
    end loop;
    parts := parts || convert_from(substring(b from pos + 1 for cut - pos), 'UTF8');
    pos := cut;
    lim := 74;
  end loop;
  parts := parts || convert_from(substring(b from pos + 1), 'UTF8');
  return array_to_string(parts, E'\r\n ') || E'\r\n';
end $$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'public._ics_text(text)',
    'public._ics_line(text, text)',
    'public._ics_utc(timestamptz)',
    'public._first_name(text, text)',
    'public._calendar_feed_uid(uuid, uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;
