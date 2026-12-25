-- Q31: no table may make PostgREST embeds ambiguous. Runs in CI against a database built from migrations; it only reads
-- the catalogue.
--
-- PostgREST takes a table for a many-to-many junction between two tables when its primary key holds foreign keys to
-- both (checked against PostgREST on a side database, 25 Dec 2026: a unique constraint or index on the same columns
-- does not make a junction). If those two tables already have a direct relationship, every request that embeds one
-- from the other without naming the relationship fails with PGRST201 ("more than one relationship was found"). That
-- is how missed_checkin_log (P06, primary key (shift_id, employee_id)) broke every client_shifts query embedding
-- employees(...) in production; it now has a surrogate key (20261225092300).
--
-- Pins:
--   J  no table in public is such a junction, apart from the listed ones (each with why it is safe)
--   K  missed_checkin_log: its primary key is its own id, and (shift_id, employee_id) stays unique (the sweep relies on it)

\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v text;
begin
  with fk as (
    select c.conrelid as j, c.confrelid as target, c.conkey as cols, c.conname
      from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace
     where c.contype = 'f' and n.nspname = 'public'),
  pk as (select conrelid as j, conkey as cols from pg_constraint where contype = 'p'),
  junction as (
    select a.j, a.target as ta, b.target as tb
      from fk a join fk b on a.j = b.j and a.conname < b.conname
      join pk on pk.j = a.j
     where a.cols <@ pk.cols and b.cols <@ pk.cols)
  select string_agg(j::regclass::text || ' (' || ta::regclass::text || ', ' || tb::regclass::text || ')', '; '
                    order by j::regclass::text) into v
    from junction
   where exists (select 1 from pg_constraint d where d.contype = 'f'
                  and ((d.conrelid = ta and d.confrelid = tb) or (d.conrelid = tb and d.confrelid = ta)))
     and j::regclass::text not in (
       -- since August 2026; nothing embeds tenants with tenant_groups (or back) without naming the relationship
       'tenant_group_members');
  fails := fails || coalesce(case when v is null then '' else format('[J a table makes PostgREST embeds ambiguous: %s] ', v) end,
                             '[postgrest_embed_ambiguity_regression.sql J failure (message had a NULL part)]');

  select coalesce(string_agg(a.attname, ',' order by a.attnum), '-') into v
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
   where c.conrelid = 'public.missed_checkin_log'::regclass and c.contype = 'p';
  fails := fails || coalesce(case when v = 'id' then '' else format('[K missed_checkin_log''s primary key is its id: got %s] ', v) end,
                             '[postgrest_embed_ambiguity_regression.sql K failure (message had a NULL part)]');
  select coalesce(string_agg(indexrelid::regclass::text, ','), '-') into v
    from pg_index i
   where i.indrelid = 'public.missed_checkin_log'::regclass and i.indisunique and not i.indisprimary
     and (select array_agg(a.attname::text order by a.attname)
            from pg_attribute a where a.attrelid = i.indrelid and a.attnum = any (i.indkey)) = array['employee_id', 'shift_id'];
  fails := fails || coalesce(case when v <> '-' then '' else '[K2 (shift_id, employee_id) stays unique in missed_checkin_log] ' end,
                             '[postgrest_embed_ambiguity_regression.sql K2 failure (message had a NULL part)]');

  if fails is distinct from '' then
    raise exception 'postgrest embed ambiguity regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'postgrest embed ambiguity regression: all checks passed';
end $$;

rollback;
