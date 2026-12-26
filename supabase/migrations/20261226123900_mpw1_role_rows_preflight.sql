-- Q63: lets 20261226124000_tenant_memberships.sql (MPW1) run on a database that already holds role rows.
--
-- MPW1 runs as one transaction. It renames user_roles to user_role_grants, adds tenant_id, fills it with an UPDATE
-- of every role row, and then alters the table. trg_coordinator_eligibility_roles (20260929100000) is a deferred
-- constraint trigger that fires on every UPDATE of the table, so that UPDATE leaves one pending event per role row,
-- and PostgreSQL refuses the next ALTER TABLE ("cannot ALTER TABLE "user_role_grants" because it has pending trigger
-- events"). The whole of MPW1 rolls back. A database built from empty (CI, build.sh) and production (no role rows when
-- MPW1 was applied) never hit it; a copy with data does (the shared development database, QA copies, older backups).
--
-- MPW1 itself is not changed: production applied it, and its migration history holds the file's exact text.
-- Instead, this runs before it and narrows the trigger to the columns its check reads before MPW1, user_id and role
-- (_coordinator_eligible_core reads a login's roles by user_id). MPW1's UPDATE sets only tenant_id, so it queues no
-- event, and coordinator assignments are judged exactly as before. 20261226152000 puts the trigger back as it is on
-- every database built from main, firing on every update, once MPW1 is in.
--
-- Where MPW1 has already run (user_role_grants exists: production, and any database past MPW1) this does nothing.
-- (Firing the deferred events early instead, with SET CONSTRAINTS ALL IMMEDIATE after the UPDATE, would run the
-- eligibility check in the middle of MPW1, between the rename and the user_roles view: on a database with open
-- coordinator assignments it fails on the missing user_roles.)
do $$
declare
  v_have text;
  v_was constant text := 'CREATE CONSTRAINT TRIGGER trg_coordinator_eligibility_roles AFTER INSERT OR DELETE OR UPDATE ON public.user_roles DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tg_coordinator_eligibility_changed()';
  v_want constant text := 'CREATE CONSTRAINT TRIGGER trg_coordinator_eligibility_roles AFTER INSERT OR DELETE OR UPDATE OF user_id, role ON public.user_roles DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tg_coordinator_eligibility_changed()';
begin
  -- (pg_get_triggerdef names the function as this search path sees it)
  perform set_config('search_path', 'public, pg_catalog', true);
  if to_regclass('public.user_role_grants') is not null
     or (select c.relkind from pg_class c where c.oid = to_regclass('public.user_roles')) is distinct from 'r' then
    raise notice 'Q63: user_roles is not the role table here (user_role_grants is %: MPW1 has run, or is not reached); nothing to do',
      case when to_regclass('public.user_role_grants') is null then 'missing' else 'there' end;
    return;
  end if;
  select pg_get_triggerdef(t.oid) into v_have from pg_trigger t
   where t.tgrelid = 'public.user_roles'::regclass and t.tgname = 'trg_coordinator_eligibility_roles';
  if v_have is null or v_have = v_want then
    raise notice 'Q63: nothing to narrow (the trigger is %)', case when v_have is null then 'absent' else 'already narrowed' end;
    return;
  end if;
  if v_have <> v_was then
    raise exception 'Q63: trg_coordinator_eligibility_roles is not the one this was written for: %', v_have;
  end if;
  drop trigger trg_coordinator_eligibility_roles on public.user_roles;
  create constraint trigger trg_coordinator_eligibility_roles
    after insert or delete or update of user_id, role on public.user_roles
    deferrable initially deferred
    for each row execute function public.tg_coordinator_eligibility_changed();
  select pg_get_triggerdef(t.oid) into v_have from pg_trigger t
   where t.tgrelid = 'public.user_roles'::regclass and t.tgname = 'trg_coordinator_eligibility_roles';
  if v_have is distinct from v_want then
    raise exception 'Q63: the narrowed trigger reads back as %', v_have;
  end if;
end $$;
