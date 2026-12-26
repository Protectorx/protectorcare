-- Q63: trg_coordinator_eligibility_roles back as every database built from main has it, now that MPW1
-- (20261226124000_tenant_memberships.sql) has run.
--
-- 20261226123900 narrowed the trigger to updates of user_id and role on a database that reached MPW1 still holding
-- its role rows, so that MPW1's tenant_id backfill queued no deferred events. After MPW1 a role's tenant_id decides
-- where it applies, so the coordinator eligibility check must run on every update again, as it does on production
-- and on databases built from empty: AFTER INSERT OR DELETE OR UPDATE on public.user_role_grants, deferred.
-- Where the trigger is already that (production, and any database that reached MPW1 before 20261226123900) this
-- changes nothing and takes no lock. A build from empty goes through both: 20261226123900 narrows the trigger on the
-- empty table, and this puts it back.
do $$
declare
  v_was text;
  v_have text;
  v_want constant text := 'CREATE CONSTRAINT TRIGGER trg_coordinator_eligibility_roles AFTER INSERT OR DELETE OR UPDATE ON public.user_role_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tg_coordinator_eligibility_changed()';
begin
  -- (pg_get_triggerdef names the function as this search path sees it)
  perform set_config('search_path', 'public, pg_catalog', true);
  select pg_get_triggerdef(t.oid) into v_was from pg_trigger t
   where t.tgrelid = 'public.user_role_grants'::regclass and t.tgname = 'trg_coordinator_eligibility_roles';
  if v_was is not distinct from v_want then
    raise notice 'Q63: trg_coordinator_eligibility_roles is already as built from main; nothing to do';
    return;
  end if;
  drop trigger if exists trg_coordinator_eligibility_roles on public.user_role_grants;
  create constraint trigger trg_coordinator_eligibility_roles
    after insert or update or delete on public.user_role_grants
    deferrable initially deferred
    for each row execute function public.tg_coordinator_eligibility_changed();
  select pg_get_triggerdef(t.oid) into v_have from pg_trigger t
   where t.tgrelid = 'public.user_role_grants'::regclass and t.tgname = 'trg_coordinator_eligibility_roles';
  if v_have is distinct from v_want then
    raise exception 'Q63: trg_coordinator_eligibility_roles reads back as %', v_have;
  end if;
  raise notice 'Q63: trg_coordinator_eligibility_roles put back (it was %)', coalesce(v_was, 'absent');
end $$;
