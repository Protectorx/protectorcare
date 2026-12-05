-- The set of tables whose changes are pushed to connected clients. Migrations add tables to this publication;
-- the backend's change feed reads it.
do $$ begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
