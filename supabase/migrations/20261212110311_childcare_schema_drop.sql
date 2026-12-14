-- Record of a migration that production ran on 12 Dec 2026, kept so this repository's migration history matches
-- production's (supabase_migrations.schema_migrations, version 20261212110311).
--
-- On production it dropped the childcare segment's tables, their functions and the foreign keys into them, ahead of
-- 20261207100000_childcare_schema_removed. On any database built from these migrations, 20261207100000 runs first
-- and removes all of that and more, so there is nothing left for this version to do. Its original text is in pull
-- request #121 (commit e22ddc0).
do $$
begin
  if to_regclass('public.childcare_guardians') is not null then
    raise exception '20261212110311: run 20261207100000_childcare_schema_removed first';
  end if;
end $$;
