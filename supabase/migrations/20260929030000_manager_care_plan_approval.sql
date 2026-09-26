-- Provider managers approve care plans (product owner decision, 26 Sep 2026; Desktop design
-- "Staged for your approval" → "Approve chain & run" / "Discard" on the provider manager's screen).
--
-- approve_pending_care_plan and reject_pending_care_plan previously required company_admin or
-- platform_admin. They now also admit 'manager' of the same tenant. Every other guard (auth,
-- same-tenant, pending_review state, rejection notes, auditor write block) is unchanged, so the
-- functions are patched in place rather than restated: the role list and the error code are the
-- only edits, and the migration fails if either definition no longer contains the expected text.

do $$
declare
  f text;
  def text;
  patched text;
begin
  foreach f in array array['public.approve_pending_care_plan(uuid)', 'public.reject_pending_care_plan(uuid, text)'] loop
    def := pg_get_functiondef(f::regprocedure);
    if position($q$role in ('company_admin','platform_admin')$q$ in def) = 0 then
      raise exception 'manager_care_plan_approval: role check not found in %', f;
    end if;
    patched := replace(def, $q$role in ('company_admin','platform_admin')$q$, $q$role in ('company_admin','platform_admin','manager')$q$);
    patched := replace(patched, $q$'admin_role_required'$q$, $q$'approver_role_required'$q$);
    execute patched;
  end loop;
end $$;
