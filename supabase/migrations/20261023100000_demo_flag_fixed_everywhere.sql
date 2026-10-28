-- Security review of "Clear demo data" in production (2026-10-23).
--
-- clear_demo_data (20261021100000) deletes, as its owner, every row of the caller's tenant whose
-- is_demo_data is true, in every public table that has the column. 20261021100000 fixed the flag at
-- creation (trg_demo_flag_fixed) only on the retention-guarded tables, and of those only incidents has
-- the column. On the other 28 tables a signed-in user could set is_demo_data = true on a REAL row they
-- may update — e.g. a support coordinator who may edit a client's care plan but may not delete it
-- (clinical_plan_write_update vs the staff-only clinical_plan_write_delete) — and the next "Clear demo
-- data" by a company admin would then delete that row, and everything cascading from it. A user could
-- also insert demo-flagged rows themselves, which raises the demo banner ("Safe to delete anytime").
--
-- Fix: trg_demo_flag_fixed on EVERY public table with an is_demo_data column. The flag is set once, when
-- the row is created, and only the demo seed creates demo rows: tg_demo_flag_fixed refuses a demo-flagged
-- INSERT from the API roles (authenticated / anon) and refuses any change of the flag afterwards. Nothing
-- else writes the flag (checked 2026-10-23): no app code or edge function other than the service-role
-- seed (_shared/demo-seed.ts via atomic-onboard / seed-demo-data), no database function sets it, and every
-- one of these columns is NOT NULL DEFAULT false, so rows created by users or by triggers are real.
--
-- No row changes. Production holds demo rows today; they stay as they are (the trigger only guards writes).
-- Tables that get the column later must get the trigger too: demo_flag_guard_regression.sql fails CI when
-- a flagged table has no guard.

do $$
declare t text; n int := 0;
begin
  for t in
    select c.table_name
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
     where c.table_schema = 'public' and c.column_name = 'is_demo_data'
     order by c.table_name
  loop
    if not exists (select 1 from pg_trigger
                    where tgname = 'trg_demo_flag_fixed' and tgrelid = format('public.%I', t)::regclass) then
      execute format('create trigger trg_demo_flag_fixed before insert or update of is_demo_data on public.%I
                      for each row execute function public.tg_demo_flag_fixed()', t);
      n := n + 1;
    end if;
  end loop;
  raise notice 'trg_demo_flag_fixed added to % table(s)', n;
end $$;

comment on function public.tg_demo_flag_fixed() is
  'Every table with is_demo_data (20261023100000): the flag is set once, by the demo seed (service role), and never changed — so a real record can never be made deletable by "Clear demo data" (clear_demo_data) or by the retention guard''s demo exemption.';
