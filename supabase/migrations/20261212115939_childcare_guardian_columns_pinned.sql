-- Record of a migration that production ran on 12 Dec 2026, kept so this repository's migration history matches
-- production's (supabase_migrations.schema_migrations, version 20261212115939).
--
-- On production it kept invoices.guardian_id and family_portal_users.guardian_id null (restrictive same_tenant_refs
-- policies, 'pinned' rows in public._tie_reference_map()) and removed the dropped childcare tables from that map,
-- until 20261207100000_childcare_schema_removed drops both columns and restates the map and the policies. On any
-- database built from these migrations, 20261207100000 runs first, so there is nothing left for this version to do.
-- Its original text is in pull request #121 (commit e22ddc0).
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name in ('invoices', 'family_portal_users')
               and column_name = 'guardian_id') then
    raise exception '20261212115939: run 20261207100000_childcare_schema_removed first';
  end if;
end $$;
