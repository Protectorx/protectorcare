-- Audit #8: business_entity_members.user_id had no FK to auth.users, so deleting an auth user left
-- a dangling ACTIVE membership pointing at nobody. Every access check is
-- `user_id = auth.uid() AND active`, and a deleted user's id can never be auth.uid() again, so the
-- risk is data integrity/hygiene rather than live access. Two orphaned TEST memberships already
-- exist (owners of 'Test Provider Co' and 'Test Plan Management Co') whose auth users were deleted.
--
-- Fix, without deleting production rows (deletion is on the autonomy stop-list):
--   1) deactivate any orphaned membership so it drops out of every `AND active` check;
--   2) add the FK ON DELETE CASCADE — future auth-user deletions cascade-clean memberships and
--      future inserts/updates are checked. Added NOT VALID so the two known-dead rows don't block
--      it; then VALIDATE opportunistically (succeeds on a clean DB e.g. fresh replay, is skipped
--      while the orphans remain).
-- Operator follow-up: delete the two orphaned rows, then
--   ALTER TABLE public.business_entity_members VALIDATE CONSTRAINT business_entity_members_user_id_fkey;

update public.business_entity_members bem
set active = false
where bem.active
  and not exists (select 1 from auth.users u where u.id = bem.user_id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'business_entity_members_user_id_fkey'
      and conrelid = 'public.business_entity_members'::regclass
  ) then
    alter table public.business_entity_members
      add constraint business_entity_members_user_id_fkey
      foreign key (user_id) references auth.users(id) on delete cascade
      not valid;
  end if;
end $$;

do $$
begin
  alter table public.business_entity_members
    validate constraint business_entity_members_user_id_fkey;
exception when others then
  raise notice 'business_entity_members_user_id_fkey left NOT VALID (orphaned rows remain): %', sqlerrm;
end $$;
