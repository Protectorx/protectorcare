-- Q31: missed_checkin_log (20261223140000, P06) had foreign keys to client_shifts and to employees and a primary key on
-- (shift_id, employee_id). PostgREST takes such a table for a many-to-many junction between client_shifts and
-- employees, which already have a direct relationship (client_shifts.employee_id), so every request that embeds
-- employees(...) from client_shifts without naming the relationship failed with PGRST201 ("more than one
-- relationship was found"): the Manager Dashboard, the compliance dashboard, the worker's offline shift cache and
-- others.
--
-- The table gets a surrogate primary key, and (shift_id, employee_id) stays unique through a unique index, not a
-- constraint: PostgREST builds junctions from primary keys (checked against PostgREST on a side database: the embed
-- resolves with the surrogate key and either form of uniqueness; the index is used so no PostgREST version can read it
-- as a key). The sweep's "on conflict (shift_id, employee_id) do nothing" uses the index. Nothing else changes:
-- the same columns, foreign keys, cascades, grants and triggers.
--
-- In this order, so the pair is unique at every step: the index first, then the new key.

create unique index if not exists missed_checkin_log_shift_employee_key
  on public.missed_checkin_log (shift_id, employee_id);

alter table public.missed_checkin_log add column if not exists id uuid not null default gen_random_uuid();

do $$
begin
  if exists (select 1 from pg_constraint
              where conrelid = 'public.missed_checkin_log'::regclass and contype = 'p'
                and conkey <> array[(select attnum from pg_attribute
                                      where attrelid = 'public.missed_checkin_log'::regclass and attname = 'id')]) then
    alter table public.missed_checkin_log drop constraint missed_checkin_log_pkey;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.missed_checkin_log'::regclass and contype = 'p') then
    alter table public.missed_checkin_log add constraint missed_checkin_log_pkey primary key (id);
  end if;
end $$;

-- PostgREST reloads its schema cache on DDL where an event trigger is installed; this covers the rest
notify pgrst, 'reload schema';
