-- AuditorAssignmentManager embeds profiles:auditor_user_id(full_name, avatar_url)
-- on auditor_assignments, but auditor_user_id had no FK, so PostgREST could not
-- resolve the relationship and the assignments list query failed. Add the FK so
-- the embed resolves. Table is empty with no orphaned auditor_user_id values.
alter table public.auditor_assignments
  add constraint auditor_assignments_auditor_user_id_profiles_fkey
  foreign key (auditor_user_id) references public.profiles(id) on delete cascade;
