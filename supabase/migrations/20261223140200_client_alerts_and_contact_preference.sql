-- Client alerts shown to workers, and a per-client contact-channel preference.
--
-- What a worker must know before they walk in is recorded (allergies, conditions, the standing clinical needs,
-- authorised restrictive practices, a behaviour support plan) but the worker app never showed any of it: the shift
-- screens carried only the client's age, disability and language. This adds:
--
-- * public.client_alerts: "need to know" flags staff write by hand (through client_alert_add / client_alert_end; the
--   API role may only read the table) (a falls risk, a dog at the property, a trigger to
--   avoid, a key-safe code to ask the office for). Each has a level (critical / warning / info), an optional date
--   window, and show_to_workers: an alert staff keep to themselves is never shown to a worker, here or in the app.
--   Staff (manager, company_admin, platform_admin) write; a viewer, an auditor and a worker do not.
--   Readers: staff, office readers (viewer / auditor, as on the clinical tables), the client's coordinator, and a
--   current worker rostered to the client (_client_alert_worker: an active assignment, or a shift from 30 days ago
--   on) for the shown alerts only.
--
-- * public._client_alert_items(client, date, for_worker): one list, most serious first, built from the client's
--   current allergies (severe or anaphylaxis = critical, any other = warning), the hand-written alerts, authorised
--   restrictive practices still within review, a behaviour support plan, current conditions, the clinical profile's
--   communication / mobility / dietary needs, and the contact preference. Internal: callable only from the definer
--   functions below.
--
-- * public.client_alert_summary(client, date): the same list for a signed-in member of the client's organisation who
--   may read it (staff, office reader, coordinator: every alert; a rostered worker: the shown ones). Anyone else is
--   refused. Used by the roster's shift panel, the client record and the worker portal.
--
-- * worker_mobile_get_shift now returns 'alerts' (the worker's list for that shift's date, while they are a current
--   worker of the client by the same rule as the table) and the client's
--   contact preference, so the check-in and on-shift screens show them. Otherwise unchanged (the body below is the
--   20260927170000 one with the two additions; it stays VOLATILE, as worker_mobile_volatility_guard requires).
--
-- * clients.contact_channel_preference ('phone' | 'sms' | 'email' | 'written'; null = none stated) and
--   clients.contact_preference_note. The rule, in public.contact_channel_allowed: with a preference, contact only
--   by that channel, and 'written' (no calls or texts) allows email. public.client_contact_withheld(tenant,
--   channel, address) says when a message to an address of one of the organisation's clients goes against that
--   client's preference; send-sms, the email service (Rust and edge) and email campaigns honour it.
--   Account emails (portal invites, password resets) and statements a client asks for are not notices and are not
--   withheld.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Contact preference on the client
-- ---------------------------------------------------------------------------------------------------------------
alter table public.clients
  add column if not exists contact_channel_preference text,
  add column if not exists contact_preference_note text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clients_contact_channel_preference_ck') then
    alter table public.clients add constraint clients_contact_channel_preference_ck
      check (contact_channel_preference is null or contact_channel_preference in ('phone', 'sms', 'email', 'written'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'clients_contact_preference_note_len_ck') then
    alter table public.clients add constraint clients_contact_preference_note_len_ck
      check (contact_preference_note is null or length(contact_preference_note) <= 500);
  end if;
end $$;

comment on column public.clients.contact_channel_preference is
  'How the client wants to be contacted: phone, sms, email or written (no calls or texts; email or post). Null when none is stated. Messages to the client honour it (contact_channel_allowed, client_contact_withheld).';
comment on column public.clients.contact_preference_note is
  'Free text that qualifies the preference, e.g. "after 10 am", "through their sister". Shown with it.';

-- authenticated reads clients column by column (20260816120000 rebuilt the grant that way), so a new column is
-- unreadable until granted. Row access stays with the clients policies.
grant select (contact_channel_preference, contact_preference_note) on public.clients to authenticated;

create or replace function public.contact_channel_allowed(_preference text, _channel text)
returns boolean
language sql immutable
set search_path to 'pg_catalog'
as $$
  select _preference is null
      or _preference = _channel
      or (_preference = 'written' and _channel = 'email');
$$;
revoke all on function public.contact_channel_allowed(text, text) from public, anon;
grant execute on function public.contact_channel_allowed(text, text) to authenticated, service_role;
comment on function public.contact_channel_allowed(text, text) is
  'True when contact by _channel (phone, sms, email) honours a client''s _preference: no preference, the preferred channel itself, or email for a written-only preference.';

-- One key per Australian number, from its digits: an international 00 prefix dropped, a trunk 0 kept after the
-- country code dropped ("+61 0412...", "61 0412..."), a local 0 turned into 61. "0412 345 678", "+61 412 345 678",
-- "0061 412 345 678" and "+61 (0)412 345 678" are all "+61412345678". Null when there are no digits.
create or replace function public._contact_phone_key(_phone text)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$
  select case when d = '' then null else '+' || d end
    from (select case
                   when x ~ '^610' then '61' || substr(x, 4)
                   when x ~ '^0[1-9][0-9]{8}$' then '61' || substr(x, 2)
                   else x
                 end as d
            from (select regexp_replace(regexp_replace(coalesce(_phone, ''), '[^0-9]', '', 'g'), '^00', '') as x) a) b;
$$;
revoke all on function public._contact_phone_key(text) from public, anon;
grant execute on function public._contact_phone_key(text) to authenticated, service_role;

-- The preference that withholds a message by _channel (sms, email) to _address, or null when the message may go:
-- withheld when the address is a live client's of the organisation whose preference rules the channel out. The
-- senders know only an address, not whom a message is for, so a phone or email shared with such a client (a
-- household phone, a carer's mobile) is withheld too: the client's stated wish wins, and staff record a separate
-- number for the other person. (Exempting the other person's number would let anyone who can edit their own phone
-- or a client record switch the preference off.) SECURITY INVOKER: a signed-in caller sees only the rows its own
-- policies let it read; the services that send call it as service_role.
create or replace function public.client_contact_withheld(_tenant_id uuid, _channel text, _address text)
returns text
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select c.contact_channel_preference
    from public.clients c
   where c.tenant_id = _tenant_id
     and c.deleted_at is null
     and c.contact_channel_preference is not null
     and not public.contact_channel_allowed(c.contact_channel_preference, _channel)
     and case _channel
           when 'email' then nullif(lower(btrim(_address)), '') is not null
                         and lower(btrim(c.email)) = lower(btrim(_address))
           when 'sms' then public._contact_phone_key(_address) is not null
                       and public._contact_phone_key(c.phone) = public._contact_phone_key(_address)
           else false
         end
   order by c.created_at, c.id
   limit 1;
$$;
revoke all on function public.client_contact_withheld(uuid, text, text) from public, anon;
grant execute on function public.client_contact_withheld(uuid, text, text) to authenticated, service_role;
comment on function public.client_contact_withheld(uuid, text, text) is
  'The contact preference that withholds a message by _channel (sms, email) to _address: the address is a live client''s of _tenant_id whose preference rules the channel out (shared addresses included). Null when the message may go. Security invoker.';

-- Email campaigns: a client who asked not to be emailed (phone or SMS only) is left out, as a suppressed address is.
-- (The 20261002060100 body, with the one addition: a lookup of that client's own row, so it stays one pass.)
create or replace function public._email_campaign_audience_rows(p_tenant uuid, p_audiences text[])
 returns table(email text, source text, source_id uuid, suppressed boolean)
 language sql
 stable security definer
 set search_path to 'public', 'pg_catalog'
as $function$
  with raw as (
    select lower(trim(c.email)) as email, 'client'::text as source, c.id as source_id, 1 as rank
      from public.clients c
     where 'clients' = any(p_audiences) and c.tenant_id = p_tenant and c.deleted_at is null and c.status = 'active'
       and c.email is not null
    union all
    select lower(trim(p.email)), 'partner', p.id, 2
      from public.partners p
     where 'partners' = any(p_audiences) and p.tenant_id = p_tenant and p.deleted_at is null and p.email is not null
    union all
    select lower(trim(l.email)), 'lead', l.id, 3
      from public.leads l
     where 'leads' = any(p_audiences) and l.tenant_id = p_tenant and l.deleted_at is null and l.email is not null
  ), one as (
    select distinct on (r.email) r.email, r.source, r.source_id
      from raw r
     where public._email_campaign_valid_email(r.email)
     order by r.email, r.rank, r.source_id
  )
  select o.email, o.source, o.source_id,
         exists (select 1 from public.suppressed_emails s where s.email = o.email)
         or exists (select 1 from public.email_unsubscribe_tokens t where t.email = o.email and t.used_at is not null)
         or (o.source = 'client' and exists (select 1 from public.clients pc
                                              where pc.id = o.source_id
                                                and not public.contact_channel_allowed(pc.contact_channel_preference, 'email')))
    from one o;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Hand-written client alerts
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.client_alerts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  category text not null default 'risk',
  level text not null default 'warning',
  title text not null,
  detail text,
  show_to_workers boolean not null default true,
  starts_on date,
  ends_on date,
  ended_at timestamptz,
  ended_by uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint client_alerts_category_ck check (category in ('risk', 'behaviour', 'medical', 'safety', 'home', 'communication', 'other')),
  constraint client_alerts_level_ck check (level in ('critical', 'warning', 'info')),
  constraint client_alerts_title_ck check (length(btrim(title)) between 1 and 120),
  constraint client_alerts_detail_ck check (detail is null or length(detail) <= 2000),
  constraint client_alerts_window_ck check (starts_on is null or ends_on is null or ends_on >= starts_on)
);

create index if not exists client_alerts_client_idx on public.client_alerts (client_id) where ended_at is null;
create index if not exists client_alerts_tenant_idx on public.client_alerts (tenant_id);

comment on table public.client_alerts is
  'Need-to-know flags staff record for a client (risks, behaviours, safety, home access). Shown on the worker''s shift when show_to_workers; written by staff only.';

alter table public.client_alerts enable row level security;

-- A worker who may see a client's alerts: a current worker of the organisation (active, not deleted) with an active
-- assignment to the client or a shift with them that is not cancelled, from 30 days ago on. (is_my_client, the
-- clinical tables' rule, also counts any past shift and an archived worker; staff-written alerts are narrower.)
-- _client_alert_worker_for is internal (the worker app's session gives the employee, not a login);
-- _client_alert_worker is the caller's own check.
create or replace function public._client_alert_worker_for(_employee_id uuid, _client_id uuid)
returns boolean
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select _client_id is not null and exists (
    select 1 from public.employees e
     where e.id = _employee_id and e.deleted_at is null and coalesce(e.is_active, true)
       and (exists (select 1 from public.client_assignments ca
                     where ca.client_id = _client_id and ca.employee_id = e.id and ca.is_active)
            or exists (select 1 from public.client_shifts cs
                        where cs.client_id = _client_id and cs.employee_id = e.id and cs.tenant_id = e.tenant_id
                          and coalesce(cs.status, '') <> 'cancelled'
                          and cs.shift_date >= (now() at time zone public.tenant_tz(e.tenant_id))::date - 30)));
$$;
revoke all on function public._client_alert_worker_for(uuid, uuid) from public, anon, authenticated;

create or replace function public._client_alert_worker(_client_id uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public._client_alert_worker_for(public.my_employee_id(), _client_id);
$$;
revoke all on function public._client_alert_worker(uuid) from public, anon;
grant execute on function public._client_alert_worker(uuid) to authenticated, service_role;
comment on function public._client_alert_worker(uuid) is
  'True when the caller is a current worker with an active assignment to the client, or a shift with them (not cancelled) from 30 days ago on. Who may read the alerts staff show to workers.';

drop policy if exists client_alerts_read on public.client_alerts;
create policy client_alerts_read on public.client_alerts for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid())
              or (select public._worker_scope_exempt())
              or public._is_client_coordinator(client_id)
              or (show_to_workers and public._client_alert_worker(client_id))));

-- No write policy and no write privilege: the API writes alerts only through client_alert_add and client_alert_end
-- below, which check the caller is staff of the client's organisation and stamp who did it.

drop policy if exists auditor_no_insert on public.client_alerts;
create policy auditor_no_insert on public.client_alerts as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.client_alerts;
create policy auditor_no_update on public.client_alerts as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.client_alerts;
create policy auditor_no_delete on public.client_alerts as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

drop policy if exists office_reader_no_insert on public.client_alerts;
create policy office_reader_no_insert on public.client_alerts as restrictive for insert to authenticated
  with check (not (select public._worker_scope_office_reader()));
drop policy if exists office_reader_no_update on public.client_alerts;
create policy office_reader_no_update on public.client_alerts as restrictive for update to authenticated
  using (true) with check (not (select public._worker_scope_office_reader()));
drop policy if exists office_reader_no_delete on public.client_alerts;
create policy office_reader_no_delete on public.client_alerts as restrictive for delete to authenticated
  using (not (select public._worker_scope_office_reader()));

drop trigger if exists trg_client_alerts_updated_at on public.client_alerts;
create trigger trg_client_alerts_updated_at before update on public.client_alerts
  for each row execute function public.set_updated_at();
drop trigger if exists trg_auditor_read_only on public.client_alerts;
create trigger trg_auditor_read_only before insert or update or delete or truncate on public.client_alerts
  for each statement execute function public.tg_block_auditor_writes();

revoke all on public.client_alerts from public, anon, authenticated;
grant select on public.client_alerts to authenticated;
grant all on public.client_alerts to service_role;

-- Staff add an alert to a live client of their own organisation; the author is the caller.
create or replace function public.client_alert_add(
  _client_id uuid,
  _title text,
  _category text default 'risk',
  _level text default 'warning',
  _detail text default null,
  _show_to_workers boolean default true,
  _starts_on date default null,
  _ends_on date default null
)
returns uuid
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_id uuid;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id and deleted_at is null;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'client not found' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(auth.uid()) or public.current_user_is_auditor() then
    raise exception 'only staff record client alerts' using errcode = '42501';
  end if;
  insert into public.client_alerts (tenant_id, client_id, category, level, title, detail, show_to_workers,
                                    starts_on, ends_on, created_by)
  values (v_tenant, _client_id, coalesce(_category, 'risk'), coalesce(_level, 'warning'), btrim(coalesce(_title, '')),
          nullif(btrim(_detail), ''), coalesce(_show_to_workers, true), _starts_on, _ends_on, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.client_alert_add(uuid, text, text, text, text, boolean, date, date) from public, anon;
grant execute on function public.client_alert_add(uuid, text, text, text, text, boolean, date, date) to authenticated;
comment on function public.client_alert_add(uuid, text, text, text, text, boolean, date, date) is
  'Staff (manager, company_admin, platform_admin) add an alert to a live client of their own organisation. Returns its id.';

-- Staff end a current alert of their own organisation (alerts are ended, not deleted: the record stays).
create or replace function public.client_alert_end(_alert_id uuid)
returns void
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if not public.is_tenant_staff(auth.uid()) or public.current_user_is_auditor() then
    raise exception 'only staff end client alerts' using errcode = '42501';
  end if;
  update public.client_alerts set ended_at = now(), ended_by = auth.uid()
   where id = _alert_id and tenant_id = public.get_user_tenant_id(auth.uid()) and ended_at is null;
  if not found then
    raise exception 'alert not found' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.client_alert_end(uuid) from public, anon;
grant execute on function public.client_alert_end(uuid) to authenticated;
comment on function public.client_alert_end(uuid) is
  'Staff end a current alert of their own organisation. The row is kept, with who ended it and when.';

-- ---------------------------------------------------------------------------------------------------------------
-- 3. The list a worker (or staff) sees
-- ---------------------------------------------------------------------------------------------------------------
-- Items: {kind, level, label, title, detail}. kind is allergy | alert | practice | plan | condition | need | contact.
-- Order: critical, warning, info; within a level, hand-written alerts, allergies, restrictive practices, the plan,
-- conditions, needs, contact; then by title.
create or replace function public._client_alert_items(_client_id uuid, _on date, _for_worker boolean)
returns jsonb
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  with c as (
    select id, tenant_id, contact_channel_preference as pref, nullif(btrim(contact_preference_note), '') as pref_note
      from public.clients where id = _client_id
  ), items as (
    select x.level, 0 as ord, x.title, jsonb_build_object(
             'kind', 'alert', 'level', x.level,
             'label', case x.category when 'risk' then 'Risk' when 'behaviour' then 'Behaviour' when 'medical' then 'Medical'
                                      when 'safety' then 'Safety' when 'home' then 'Home access'
                                      when 'communication' then 'Communication' else 'Note' end,
             'title', btrim(x.title), 'detail', nullif(btrim(x.detail), ''),
             'office_only', not x.show_to_workers) as item
      from public.client_alerts x join c on x.client_id = c.id and x.tenant_id = c.tenant_id
     where x.ended_at is null
       and (x.starts_on is null or x.starts_on <= _on)
       and (x.ends_on is null or x.ends_on >= _on)
       and (not coalesce(_for_worker, true) or x.show_to_workers)
    union all
    select case when a.severity in ('severe', 'anaphylaxis') then 'critical' else 'warning' end, 1, a.allergen,
           jsonb_build_object(
             'kind', 'allergy', 'level', case when a.severity in ('severe', 'anaphylaxis') then 'critical' else 'warning' end,
             'label', 'Allergy', 'title', btrim(a.allergen),
             'detail', nullif(concat_ws(' · ', case when a.severity <> 'unknown' then initcap(a.severity) end,
                                        nullif(btrim(a.reaction), ''), nullif(btrim(a.notes), '')), ''))
      from public.client_allergies a join c on a.client_id = c.id and a.tenant_id = c.tenant_id
     where a.ended_at is null
    union all
    select 'warning', 2, r.practice_type, jsonb_build_object(
             'kind', 'practice', 'level', 'warning', 'label', 'Restrictive practice',
             'title', initcap(replace(btrim(r.practice_type), '_', ' ')),
             'detail', concat_ws(' ', nullif(btrim(r.description), ''),
                                 'Use it only as the behaviour support plan sets out.'))
      from public.restrictive_practice_authorisations r join c on r.client_id = c.id and r.tenant_id = c.tenant_id
     where r.status = 'authorised' and (r.review_date is null or r.review_date >= _on)
    union all
    select 'info', 3, 'Behaviour support plan', jsonb_build_object(
             'kind', 'plan', 'level', 'info', 'label', 'Behaviour support',
             'title', 'Behaviour support plan in place',
             'detail', concat_ws(' ', 'Read it before you start.',
                                 'Practitioner: ' || nullif(btrim(b.practitioner_name), '') || '.'))
      from (select bp.practitioner_name from public.behaviour_support_plans bp join c on bp.client_id = c.id and bp.tenant_id = c.tenant_id
             order by bp.created_at desc limit 1) b
    union all
    select 'info', 4, k.condition, jsonb_build_object(
             'kind', 'condition', 'level', 'info', 'label', 'Condition',
             'title', btrim(k.condition) || case k.status when 'suspected' then ' (suspected)'
                                                         when 'in_remission' then ' (in remission)' else '' end,
             'detail', nullif(btrim(k.management_notes), ''))
      from public.client_conditions k join c on k.client_id = c.id and k.tenant_id = c.tenant_id
     where k.resolved_at is null and k.status <> 'resolved'
    union all
    select 'info', 5, n.title, jsonb_build_object('kind', 'need', 'level', 'info', 'label', n.title, 'title', n.title, 'detail', n.detail)
      from public.client_clinical_profile p join c on p.client_id = c.id and p.tenant_id = c.tenant_id
     cross join lateral (values ('Communication', nullif(btrim(p.communication_needs), '')),
                                ('Mobility', nullif(btrim(p.mobility_needs), '')),
                                ('Diet', nullif(btrim(p.dietary_requirements), ''))) as n(title, detail)
     where n.detail is not null
    union all
    select 'info', 6, 'Contact', jsonb_build_object(
             'kind', 'contact', 'level', 'info', 'label', 'Contact',
             'title', case c.pref when 'phone' then 'Prefers phone calls'
                                  when 'sms' then 'Prefers text messages'
                                  when 'email' then 'Prefers email'
                                  when 'written' then 'Written contact only: no phone calls or texts' end,
             'detail', c.pref_note)
      from c where c.pref is not null
  )
  select coalesce(jsonb_agg(item order by case level when 'critical' then 0 when 'warning' then 1 else 2 end, ord, lower(title)),
                  '[]'::jsonb)
    from items;
$$;
revoke all on function public._client_alert_items(uuid, date, boolean) from public, anon, authenticated;
comment on function public._client_alert_items(uuid, date, boolean) is
  'The alerts for a client on a date, most serious first. With _for_worker, alerts staff keep to themselves are left out. Internal: no access check, so not executable by any API role; called by client_alert_summary and worker_mobile_get_shift.';

create or replace function public.client_alert_summary(_client_id uuid, _on date default null)
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_client record;
  v_full boolean;
begin
  select id, tenant_id, contact_channel_preference, contact_preference_note into v_client
    from public.clients where id = _client_id and deleted_at is null;
  if v_client.id is null or v_client.tenant_id is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'client not found' using errcode = '42501';
  end if;
  v_full := public.is_tenant_staff(auth.uid())
         or public._worker_scope_office_reader()
         or public._is_client_coordinator(_client_id);
  if not v_full and not public._client_alert_worker(_client_id) then
    raise exception 'client not found' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'alerts', public._client_alert_items(_client_id,
                coalesce(_on, (now() at time zone public.tenant_tz(v_client.tenant_id))::date), not v_full),
    'contact_preference', v_client.contact_channel_preference,
    'contact_preference_note', nullif(btrim(v_client.contact_preference_note), ''));
end;
$$;
revoke all on function public.client_alert_summary(uuid, date) from public, anon;
grant execute on function public.client_alert_summary(uuid, date) to authenticated, service_role;
comment on function public.client_alert_summary(uuid, date) is
  'A client''s alerts (most serious first) and contact preference, for a signed-in member of its organisation: staff, office readers and its coordinators get every alert; a worker rostered to the client gets the ones shown to workers; anyone else is refused.';

-- ---------------------------------------------------------------------------------------------------------------
-- 4. The worker app's shift: alerts and the contact preference (otherwise the 20260927170000 body)
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.worker_mobile_get_shift(_session_token text, _shift_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; s record; c record; v_plan uuid; v_tasks jsonb; v_meds jsonb; v_coord text; v_att record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;

  select * into s from public.client_shifts
   where id = _shift_id and tenant_id = _session.tenant_id and employee_id = _session.employee_id;
  if s.id is null then raise exception 'Shift not found for this worker'; end if;
  select * into c from public.clients where id = s.client_id;

  -- Rostered supports: the shift's care plan, else the client's current active plan.
  v_plan := coalesce(s.care_plan_id, (
    select cp.id from public.care_plans cp
     where cp.client_id = s.client_id and coalesce(cp.review_status, 'active') = 'active' and coalesce(cp.status, 'active') = 'active'
       and (cp.plan_end_date is null or cp.plan_end_date >= s.shift_date)
     order by cp.plan_start_date desc nulls last limit 1));
  select coalesce(jsonb_agg(label order by ord), '[]'::jsonb) into v_tasks from (
    select distinct on (lower(label)) label, ord from (
      select coalesce(nullif(btrim(sp.description), ''), sp.support_category) as label, sp.created_at as ord
        from public.care_plan_supports sp
       where sp.care_plan_id = v_plan and coalesce(sp.review_status, 'active') = 'active'
    ) x where label is not null order by lower(label), ord
  ) t;
  if jsonb_array_length(v_tasks) = 0 and coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')) is not null then
    v_tasks := jsonb_build_array(coalesce(nullif(btrim(s.service_type), ''), btrim(s.title)));
  end if;

  select coalesce(jsonb_agg(concat_ws(' ', m.medication_name, nullif(btrim(m.dosage), '')) || coalesce(' (' || nullif(btrim(m.frequency), '') || ')', '')
                            order by m.medication_name), '[]'::jsonb) into v_meds
    from public.medications m
   where m.client_id = s.client_id and coalesce(m.is_active, true) and not coalesce(m.is_prn, false)
     and (m.end_date is null or m.end_date >= s.shift_date) and (m.start_date is null or m.start_date <= s.shift_date);

  select p.full_name into v_coord
    from public.coordinator_assignments ca join public.profiles p on p.id = ca.user_id
   where ca.client_id = s.client_id and ca.is_active order by ca.created_at limit 1;

  select check_in, check_out into v_att from public.client_attendance
   where shift_id = s.id and employee_id = _session.employee_id order by check_in desc limit 1;

  return jsonb_build_object(
    'id', s.id, 'shift_date', s.shift_date, 'start_time', s.start_time, 'end_time', s.end_time, 'status', s.status,
    'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')),
    'funding_tag', public._shift_funding_tag(coalesce(s.segment, c.segment), s.ndis_support_item_number, c.support_level),
    'ref', public._shift_ref(s.id),
    'checked_in_at', v_att.check_in, 'checked_out_at', v_att.check_out,
    'client', jsonb_build_object(
      'name', c.name,
      'first', coalesce(nullif(btrim(c.preferred_name), ''), split_part(btrim(coalesce(c.name, '')), ' ', 1)),
      'address', nullif(concat_ws(', ', nullif(btrim(c.address), ''), nullif(btrim(c.city), '')), ''),
      'address_short', nullif(btrim(c.address), ''),
      'lat', c.latitude, 'lng', c.longitude, 'radius_m', coalesce(c.geofence_radius_meters, 100),
      'about', nullif(concat_ws(' · ',
                 case when c.date_of_birth is not null then extract(year from age(s.shift_date, c.date_of_birth))::int::text end,
                 nullif(btrim(c.primary_disability), ''),
                 case when coalesce(c.segment, 'ndis') = 'ndis' and c.ndis_number_mask is not null then 'NDIS ' || c.ndis_number_mask end,
                 case when c.segment = 'aged_care' and nullif(btrim(c.support_level), '') is not null then btrim(c.support_level) end), ''),
      'about_detail', nullif(concat_ws(' ',
                 case when nullif(btrim(c.primary_language), '') is not null and lower(btrim(c.primary_language)) <> 'english'
                      then 'Speaks ' || btrim(c.primary_language) || ' first' || case when c.requires_interpreter then ' — interpreter required.' else '.' end end,
                 nullif(btrim(c.cultural_considerations), ''),
                 nullif(btrim(c.notes), '')), ''),
      'contact_preference', c.contact_channel_preference,
      'contact_preference_note', nullif(btrim(c.contact_preference_note), '')),
    'alerts', case when c.id is null or c.tenant_id is distinct from s.tenant_id
                     or not public._client_alert_worker_for(_session.employee_id, c.id) then '[]'::jsonb
                   else public._client_alert_items(c.id, s.shift_date, true) end,
    'tasks', v_tasks,
    'medications', v_meds,
    'km_rate', public.ato_km_rate(s.shift_date),
    'schads_level', coalesce(s.schads_level, (select schads_level from public.employees where id = _session.employee_id)),
    'coordinator', v_coord
  );
end; $$;
revoke all on function public.worker_mobile_get_shift(text, uuid) from public;
grant execute on function public.worker_mobile_get_shift(text, uuid) to anon, authenticated;
