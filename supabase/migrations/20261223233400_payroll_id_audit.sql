-- A worker's payroll ID (employees.external_id) decides whose pay the payroll export's hours land on in Employment
-- Hero or MYOB (PR #150). Office staff can now change it on the worker profile (P13), so every change is recorded in
-- the database, with the old and new value and who made it, whichever path made it (the profile, the data migration
-- import, or a direct call to the data API). Until now only the browser logged the profile's save, without the old
-- value, and a direct call logged nothing.
--
-- Who may change the column is unchanged (office staff of the worker's organisation; pinned by
-- supabase/tests/worker_payroll_id_regression.sql).

create or replace function public.tg_employees_payroll_id_audit()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if tg_op = 'INSERT' then
    if new.external_id is null then return new; end if;
  elsif new.external_id is not distinct from old.external_id then
    return new;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (new.tenant_id, auth.uid(), 'payroll_id_changed', 'employee', new.id,
          case when tg_op = 'UPDATE' then jsonb_build_object('external_id', old.external_id) end,
          jsonb_build_object('external_id', new.external_id, 'full_name', new.full_name));
  return new;
end; $$;
revoke all on function public.tg_employees_payroll_id_audit() from public, anon, authenticated;

drop trigger if exists employees_payroll_id_audit on public.employees;
create trigger employees_payroll_id_audit
  after insert or update of external_id on public.employees
  for each row execute function public.tg_employees_payroll_id_audit();

comment on function public.tg_employees_payroll_id_audit() is
  'Records every set or change of a worker''s payroll ID (employees.external_id) in audit_logs as payroll_id_changed, '
  'with the old and new value and the acting login, whatever path made the change.';
