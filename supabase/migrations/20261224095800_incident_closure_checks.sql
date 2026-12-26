-- Incident closure: the resolution checks apply however an incident is finished (board task SEC2, fix F4).
--
-- validate_incident_resolution() refuses to finish an incident that is unassigned, has under 20 characters of
-- resolution notes, is still awaiting triage, or still has a pending or overdue regulator notification (a 24-hour
-- report not yet lodged). Its trigger ran only WHEN new.status = 'resolved' AND old.status <> 'resolved'. Moving an
-- incident straight to 'closed' (or inserting it as resolved or closed) skipped every check, and the reporting or
-- assigned worker may write the incident (worker_incident_scope). The Incidents screen offers Close only once an
-- incident is resolved, but that is the browser.
--
-- Now:
--   * The same checks run whenever an incident moves into 'resolved' or 'closed' from any other status, and when one
--     is inserted as resolved or closed. Resolved to closed is checked again, so a regulator notification raised
--     after the incident was resolved must be lodged before it is closed. Editing an incident that is already
--     resolved or closed (without changing its status) is not re-checked, as before.
--   * The outstanding regulator notification check is made again AFTER the write, with the owner's rights, by
--     trg_incident_resolution_notice_check (named to run after trg_incident_regulatory_notification, which raises the
--     notification AFTER the write). So an incident made reportable and finished in the same write (inserted closed as
--     critical, or severity raised and closed in one update) is refused, and so is a worker resolving one: the BEFORE
--     check runs with the caller's rights, and a worker cannot see regulatory_notifications.
--   * Only staff (manager, company admin or platform admin) can close an incident. Calls with no signed-in user
--     (owner-run jobs) are not limited by that.
--   * An incident inserted already resolved or closed is checked when a signed-in user inserts it. Owner-run inserts
--     (imports and server jobs, no signed-in user) and the demo-data seeder's sample incidents (is_demo_data, which
--     only the seeder can set) are not: they are made finished on purpose. Moving into resolved or closed is checked
--     for every caller, as before.

create or replace function public.tg_incident_close_staff_only()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if auth.uid() is not null and not public.is_tenant_staff(auth.uid()) then
    raise exception 'Only a manager or admin can close an incident.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.tg_incident_close_staff_only() from public, anon, authenticated;
comment on function public.tg_incident_close_staff_only() is
  'incidents BEFORE INSERT/UPDATE into status closed: only staff (or an owner-run call) may close an incident (SEC2 F4).';

drop trigger if exists trg_validate_incident_resolution on public.incidents;
create trigger trg_validate_incident_resolution
  before update on public.incidents
  for each row
  when (new.status in ('resolved', 'closed') and old.status is distinct from new.status)
  execute function public.validate_incident_resolution();

drop trigger if exists trg_validate_incident_resolution_insert on public.incidents;
create trigger trg_validate_incident_resolution_insert
  before insert on public.incidents
  for each row
  when (new.status in ('resolved', 'closed') and not coalesce(new.is_demo_data, false) and auth.uid() is not null)
  execute function public.validate_incident_resolution();

drop trigger if exists trg_incident_close_staff_only on public.incidents;
create trigger trg_incident_close_staff_only
  before update on public.incidents
  for each row
  when (new.status = 'closed' and old.status is distinct from 'closed')
  execute function public.tg_incident_close_staff_only();

drop trigger if exists trg_incident_close_staff_only_insert on public.incidents;
create trigger trg_incident_close_staff_only_insert
  before insert on public.incidents
  for each row
  when (new.status = 'closed' and not coalesce(new.is_demo_data, false))
  execute function public.tg_incident_close_staff_only();

create or replace function public.tg_incident_resolution_notice_check()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if exists (select 1 from public.regulatory_notifications rn
              where rn.incident_id = new.id and rn.status in ('pending', 'overdue')) then
    raise exception 'A regulator notification for this incident is still outstanding — lodge it (or withdraw it) before resolving'
      using errcode = 'P0001';
  end if;
  return null;
end $$;
revoke all on function public.tg_incident_resolution_notice_check() from public, anon, authenticated;
comment on function public.tg_incident_resolution_notice_check() is
  'incidents AFTER INSERT/UPDATE into resolved or closed: refuses while a regulator notification is pending or overdue, '
  'seeing notifications raised by the same write and those the caller cannot read (SEC2 F4).';

drop trigger if exists trg_incident_resolution_notice_check on public.incidents;
create trigger trg_incident_resolution_notice_check
  after update on public.incidents
  for each row
  when (new.status in ('resolved', 'closed') and old.status is distinct from new.status)
  execute function public.tg_incident_resolution_notice_check();

drop trigger if exists trg_incident_resolution_notice_check_insert on public.incidents;
create trigger trg_incident_resolution_notice_check_insert
  after insert on public.incidents
  for each row
  when (new.status in ('resolved', 'closed') and not coalesce(new.is_demo_data, false) and auth.uid() is not null)
  execute function public.tg_incident_resolution_notice_check();
