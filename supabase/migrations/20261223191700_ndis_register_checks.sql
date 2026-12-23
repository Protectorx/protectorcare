-- Banned-worker checks: a dated record that staff searched the NDIS Commission's compliance and enforcement actions
-- for a worker or a provider the organisation works with, what they found, and when to check again.
--
-- WHY. The NDIS Commission publishes its enforcement actions in Part 2 of the NDIS Provider Register (NDIS Act
-- s 73ZDA): banning orders, compliance notices, enforceable undertakings, and suspensions or revocations of
-- registration, with infringement notices in a separate list. Checked 23 December 2026 at
-- https://www.ndiscommission.gov.au/about-us/compliance-and-enforcement/compliance-actions (page last updated 12 May
-- 2026); the search is .../compliance-actions/search and the infringement list .../compliance-actions/infringements.
-- The register has no API, so the check is manual: staff search it and record the result here. Nothing in the law
-- sets how often to check; the app suggests 90 days and the organisation chooses each next date.
--
-- WHAT.
--   register_checks           one row per check, append-only like aged_care_rights_records: no client role writes it
--                             directly, triggers refuse updates, deletes and TRUNCATE (a link may be cleared only once
--                             its row is gone), and a correction is a new row that supersedes one check once.
--                             A worker or provider with checks cannot be hard deleted. The one exception is demo data:
--                             a check of a demo worker is itself demo data (is_demo_data, fixed by trg_demo_flag_fixed)
--                             and "Clear demo data" removes it with the worker.
--   Providers are subcontractor businesses (business_entities of type 'provider'). They all sit with Protector & Care,
--   the platform organisation (tg_business_entities_prtcas_only), so only its staff check providers; every
--   organisation checks its own workers.
--   record_register_check()   the only write path: office staff (company_admin, manager, platform_admin; never an
--                             auditor or viewer) of the organisation the worker or provider belongs to. A check that
--                             finds a record tells the organisation's managers and admins at once.
--   register_check_reminders  which due checks have been reminded about, so each is reminded once.
--   remind_register_rechecks() daily (cron): for each current check due within 7 days or overdue, tells the managers
--                             and admins once. Service role only.
-- Reads: office staff, viewers and auditors of the organisation. A worker does not read the checks.
-- Nothing here blocks rostering: a check that finds a record is shown and notified, and staff decide what to do.

create table if not exists public.register_checks (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  subject_kind         text not null check (subject_kind in ('worker', 'provider')),
  -- CASCADE, but the append-only trigger refuses every cascaded delete except of demo data, so hard-deleting a real
  -- worker with checks fails while "Clear demo data" still removes demo workers. Providers are never hard deleted by the
  -- app (they exit), so their key stays NO ACTION.
  employee_id          uuid references public.employees(id) on delete cascade,
  business_entity_id   uuid references public.business_entities(id),
  searched_name        text not null check (length(btrim(searched_name)) between 2 and 200),
  checked_on           date not null check (checked_on >= date '2018-07-01'),
  result               text not null check (result in ('no_record', 'record_found')),
  action_types         text[] not null default '{}'::text[],
  infringements_checked boolean not null default false,
  details              text check (details is null or length(details) <= 2000),
  next_check_due       date not null,
  supersedes           uuid references public.register_checks(id) on delete set null,
  recorded_by          uuid not null,
  recorded_at          timestamptz not null default now(),
  -- The worker's own flag, copied when the check is written (false for a provider); set once (trg_demo_flag_fixed).
  is_demo_data         boolean not null default false,
  constraint rc_one_subject check (
    (subject_kind = 'worker' and employee_id is not null and business_entity_id is null)
    or (subject_kind = 'provider' and business_entity_id is not null and employee_id is null)),
  constraint rc_action_types check (action_types <@ array['banning_order', 'compliance_notice', 'enforceable_undertaking',
    'suspension_or_revocation', 'infringement_notice']::text[]),
  -- A record found says what kind and gives the detail; nothing found lists nothing.
  constraint rc_found_shape check (
    (result = 'record_found' and cardinality(action_types) > 0 and details is not null and length(btrim(details)) > 0)
    or (result = 'no_record' and cardinality(action_types) = 0)),
  constraint rc_next_due check (next_check_due > checked_on and next_check_due <= checked_on + 366)
);
create index if not exists rc_employee_idx on public.register_checks (employee_id, checked_on desc) where employee_id is not null;
create index if not exists rc_entity_idx on public.register_checks (business_entity_id, checked_on desc) where business_entity_id is not null;
create index if not exists rc_tenant_due_idx on public.register_checks (tenant_id, next_check_due);
create unique index if not exists rc_supersedes_once on public.register_checks (supersedes) where supersedes is not null;

alter table public.register_checks enable row level security;
drop policy if exists rc_office_read on public.register_checks;
create policy rc_office_read on public.register_checks for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or public._worker_scope_office_reader()));
revoke all on public.register_checks from anon, public;
revoke insert, update, delete, truncate, references, trigger on public.register_checks from authenticated;
grant select on public.register_checks to authenticated;

create or replace function public.tg_rc_append_only() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  if tg_op = 'DELETE' then
    -- A demo check goes with its demo worker ("Clear demo data"), and an organisation's own removal reaches a row only
    -- once the organisation is gone. Anything else, a real worker's hard delete included, is refused.
    if old.is_demo_data or not exists (select 1 from public.tenants t where t.id = old.tenant_id) then return old; end if;
    raise exception 'register_checks is append-only: a worker with register checks cannot be deleted (archive them instead), and a check is corrected by a new one that supersedes it';
  end if;
  -- The supersedes foreign key's ON DELETE SET NULL may clear the link once that row is gone; nothing else moves.
  if new.id is not distinct from old.id and new.tenant_id is not distinct from old.tenant_id
     and new.subject_kind is not distinct from old.subject_kind and new.employee_id is not distinct from old.employee_id
     and new.business_entity_id is not distinct from old.business_entity_id
     and new.searched_name is not distinct from old.searched_name and new.checked_on is not distinct from old.checked_on
     and new.result is not distinct from old.result and new.action_types is not distinct from old.action_types
     and new.infringements_checked is not distinct from old.infringements_checked
     and new.details is not distinct from old.details and new.next_check_due is not distinct from old.next_check_due
     and new.recorded_by is not distinct from old.recorded_by and new.recorded_at is not distinct from old.recorded_at
     and new.is_demo_data is not distinct from old.is_demo_data
     and (new.supersedes is not distinct from old.supersedes
          or (new.supersedes is null and not exists (select 1 from public.register_checks r where r.id = old.supersedes))) then
    return new;
  end if;
  raise exception 'register_checks is append-only: record a correction that supersedes this check';
end; $$;
revoke all on function public.tg_rc_append_only() from public, anon, authenticated;
drop trigger if exists rc_append_only on public.register_checks;
create trigger rc_append_only before update or delete on public.register_checks
  for each row execute function public.tg_rc_append_only();

create or replace function public.tg_rc_no_truncate() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  raise exception 'register_checks is append-only: it cannot be truncated';
end; $$;
revoke all on function public.tg_rc_no_truncate() from public, anon, authenticated;
drop trigger if exists rc_no_truncate on public.register_checks;
create trigger rc_no_truncate before truncate on public.register_checks
  for each statement execute function public.tg_rc_no_truncate();

drop trigger if exists trg_demo_flag_fixed on public.register_checks;
create trigger trg_demo_flag_fixed before insert or update of is_demo_data on public.register_checks
  for each row execute function public.tg_demo_flag_fixed();

drop trigger if exists trg_register_checks_audit on public.register_checks;
create trigger trg_register_checks_audit
  after insert or update or delete on public.register_checks
  for each row execute function public.tg_audit_row();

comment on table public.register_checks is
  'Dated manual checks of a worker or provider against the NDIS Commission compliance and enforcement actions '
  '(Part 2 of the NDIS Provider Register). Append-only: written by record_register_check() only; a correction is a '
  'new row that supersedes the old one.';

-- ── record a check ─────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.record_register_check(
  _subject_kind          text,
  _subject_id            uuid,
  _searched_name         text,
  _checked_on            date,
  _result                text,
  _next_check_due        date,
  _action_types          text[] default '{}'::text[],
  _infringements_checked boolean default false,
  _details               text default null,
  _supersedes            uuid default null
) returns uuid
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid; v_name text; v_today date; v_id uuid; s record; v_types text[];
  v_demo boolean := false; v_self uuid; v_prev_result text; v_prev_next date;
  v_searched text := regexp_replace(btrim(coalesce(_searched_name, '')), '\s+', ' ', 'g');
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised: office staff record register checks' using errcode = '42501';
  end if;
  if _subject_kind = 'worker' then
    select e.tenant_id, e.full_name, coalesce(e.is_demo_data, false), e.user_id into v_tenant, v_name, v_demo, v_self
      from public.employees e where e.id = _subject_id and e.deleted_at is null;
  elsif _subject_kind = 'provider' then
    select b.tenant_id, coalesce(nullif(btrim(b.trading_name), ''), b.legal_name) into v_tenant, v_name
      from public.business_entities b where b.id = _subject_id;
  else
    raise exception 'a check is of a worker or a provider' using errcode = '22023';
  end if;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not found in your organisation' using errcode = '42704';
  end if;
  -- Nobody checks themselves.
  if v_self is not distinct from v_uid then
    raise exception 'another staff member must check you against the register' using errcode = '42501';
  end if;

  v_today := (now() at time zone public.tenant_tz(v_tenant))::date;
  if _checked_on is null or _checked_on > v_today or _checked_on < date '2018-07-01' then
    raise exception 'the date of the check must be today or earlier, and not before the register began (July 2018)' using errcode = '22023';
  end if;
  -- A check entered late (from paper) may already be due again: the reminder then goes out at once.
  if _next_check_due is null or _next_check_due <= _checked_on or _next_check_due > _checked_on + 366 then
    raise exception 'the next check must be after the check, and within a year of it' using errcode = '22023';
  end if;
  if _result is null or _result not in ('no_record', 'record_found') then
    raise exception 'the result is no_record or record_found' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(coalesce(_action_types, '{}'::text[])) t
              where t is null or t not in ('banning_order', 'compliance_notice', 'enforceable_undertaking',
                                           'suspension_or_revocation', 'infringement_notice')) then
    raise exception 'unknown action type' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct t order by t), '{}'::text[]) into v_types from unnest(coalesce(_action_types, '{}'::text[])) t;

  if _supersedes is not null then
    select r.id, r.tenant_id, r.employee_id, r.business_entity_id, r.result, r.next_check_due into s
      from public.register_checks r where r.id = _supersedes;
    if s.id is null or s.tenant_id is distinct from v_tenant
       or (case when _subject_kind = 'worker' then s.employee_id else s.business_entity_id end) is distinct from _subject_id then
      raise exception 'the check being corrected is not of this worker or provider' using errcode = '22023';
    end if;
    if exists (select 1 from public.register_checks r where r.supersedes = _supersedes) then
      raise exception 'that check has already been corrected' using errcode = '22023';
    end if;
    v_prev_result := s.result; v_prev_next := s.next_check_due;
  end if;

  insert into public.register_checks (tenant_id, subject_kind, employee_id, business_entity_id, searched_name, checked_on,
                                      result, action_types, infringements_checked, details, next_check_due, supersedes, recorded_by,
                                      is_demo_data)
  values (v_tenant, _subject_kind, case when _subject_kind = 'worker' then _subject_id end,
          case when _subject_kind = 'provider' then _subject_id end, v_searched, _checked_on, _result, v_types,
          coalesce(_infringements_checked, false), nullif(btrim(_details), ''), _next_check_due, _supersedes, v_uid, v_demo)
  returning id into v_id;

  -- A correction that keeps the next date was already reminded if the check it replaces was.
  if _supersedes is not null and v_prev_next = _next_check_due
     and exists (select 1 from public.register_check_reminders m where m.check_id = _supersedes) then
    insert into public.register_check_reminders (check_id, tenant_id) values (v_id, v_tenant) on conflict do nothing;
  end if;

  -- Tell the managers when a record is found, but not again for a correction of a check that had already found one.
  if _result = 'record_found' and v_prev_result is distinct from 'record_found' then
    perform public._mportal_notify_managers(v_tenant,
      'NDIS Commission register: a record was found for ' || coalesce(v_name, v_searched),
      'A check on ' || to_char(_checked_on, 'DD Mon YYYY') || ' found an entry in the NDIS Commission compliance and '
        || 'enforcement actions. Review it before they work with participants.',
      'warning', '/client-management?tab=doc_compliance');
  end if;
  return v_id;
end; $$;
revoke all on function public.record_register_check(text, uuid, text, date, text, date, text[], boolean, text, uuid) from public, anon;
grant execute on function public.record_register_check(text, uuid, text, date, text, date, text[], boolean, text, uuid) to authenticated;
comment on function public.record_register_check(text, uuid, text, date, text, date, text[], boolean, text, uuid) is
  'Office staff record a dated manual check of a worker or provider of their organisation against the NDIS Commission '
  'compliance and enforcement actions, and the next check date. Append-only; _supersedes corrects one earlier check of '
  'the same worker or provider, once.';

-- ── reminders ──────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.register_check_reminders (
  check_id    uuid primary key references public.register_checks(id) on delete cascade,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  reminded_at timestamptz not null default now()
);
alter table public.register_check_reminders enable row level security;
drop policy if exists rcr_office_read on public.register_check_reminders;
create policy rcr_office_read on public.register_check_reminders for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke all on public.register_check_reminders from anon, public;
revoke insert, update, delete, truncate, references, trigger on public.register_check_reminders from authenticated;
grant select on public.register_check_reminders to authenticated;

-- The latest check of each worker and provider that nobody has corrected: the one whose next date counts.
create or replace function public._register_checks_current()
returns setof public.register_checks
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select distinct on (r.subject_kind, coalesce(r.employee_id, r.business_entity_id)) r.*
    from public.register_checks r
   where not exists (select 1 from public.register_checks s where s.supersedes = r.id)
   order by r.subject_kind, coalesce(r.employee_id, r.business_entity_id), r.checked_on desc, r.recorded_at desc;
$$;
revoke all on function public._register_checks_current() from public, anon, authenticated;

create or replace function public.remind_register_rechecks()
returns integer
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r record; n int := 0;
begin
  for r in
    select c.id, c.tenant_id, c.searched_name, c.next_check_due, c.subject_kind,
           coalesce(e.full_name, coalesce(nullif(btrim(b.trading_name), ''), b.legal_name), c.searched_name) as who
      from public._register_checks_current() c
      left join public.employees e on e.id = c.employee_id
      left join public.business_entities b on b.id = c.business_entity_id
     where c.next_check_due <= (now() at time zone public.tenant_tz(c.tenant_id))::date + 7
       -- a worker who has left, or a provider no longer engaged, is not rechecked
       and (c.employee_id is null or (e.deleted_at is null and e.is_active is true))
       and (c.business_entity_id is null or b.status not in ('exited', 'declined', 'removed'))
       and not exists (select 1 from public.register_check_reminders m where m.check_id = c.id)
  loop
    insert into public.register_check_reminders (check_id, tenant_id) values (r.id, r.tenant_id) on conflict do nothing;
    if found then
      perform public._mportal_notify_managers(r.tenant_id,
        'NDIS Commission register recheck due: ' || r.who,
        'The next check of ' || r.who || ' against the NDIS Commission compliance and enforcement actions is due '
          || to_char(r.next_check_due, 'DD Mon YYYY') || '.',
        'info', '/client-management?tab=doc_compliance');
      n := n + 1;
    end if;
  end loop;
  return n;
end; $$;
revoke all on function public.remind_register_rechecks() from public, anon, authenticated;
grant execute on function public.remind_register_rechecks() to service_role;

select cron.schedule('register-recheck-reminders', '23 21 * * *', $$select public.remind_register_rechecks();$$)
 where not exists (select 1 from cron.job where jobname = 'register-recheck-reminders');

select public._attach_auditor_write_block();

-- ── assertions ─────────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare n int;
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename in ('register_checks', 'register_check_reminders')
     and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL');
  if n > 0 then raise exception 'the register check tables must have no permissive write policy, found %', n; end if;
  if not exists (select 1 from cron.job where jobname = 'register-recheck-reminders') then
    raise exception 'the register recheck reminder is not scheduled';
  end if;
end $$;
