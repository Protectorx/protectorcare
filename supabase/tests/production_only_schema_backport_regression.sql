-- Schema production had and no migration created (20261028140000_backport_production_only_schema). Runs in
-- CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   B1 client_shifts.authorization_status refuses NULL; CHECK client_shifts_authorization_status_chk refuses
--      a value outside pending/authorized/rejected and accepts the three it names
--   B2 client_shifts.subcontractor_liability refuses NULL
--   B3 provider_remittances has FORCE ROW LEVEL SECURITY
--   B4 employees_provider_id_idx is the partial index on provider_id
--   B5 the comments on employees.provider_id and tg_remove_infected_public_object() are set

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_def text;
  fails text := '';
begin
  -- B1
  if not (select attnotnull from pg_attribute
           where attrelid = 'public.client_shifts'::regclass and attname = 'authorization_status') then
    fails := fails || ' B1:authorization_status nullable';
  end if;
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.client_shifts'::regclass and conname = 'client_shifts_authorization_status_chk';
  if v_def is null then
    fails := fails || ' B1:check missing';
  elsif v_def <> 'CHECK ((authorization_status = ANY (ARRAY[''pending''::text, ''authorized''::text, ''rejected''::text])))' then
    fails := fails || ' B1:check is ' || v_def;
  end if;

  -- B2
  if not (select attnotnull from pg_attribute
           where attrelid = 'public.client_shifts'::regclass and attname = 'subcontractor_liability') then
    fails := fails || ' B2:subcontractor_liability nullable';
  end if;

  -- B3
  if not (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.provider_remittances'::regclass) then
    fails := fails || ' B3:provider_remittances RLS not forced';
  end if;

  -- B4
  select pg_get_indexdef(i.indexrelid) into v_def from pg_index i
   where i.indexrelid = to_regclass('public.employees_provider_id_idx');
  if v_def is distinct from 'CREATE INDEX employees_provider_id_idx ON public.employees USING btree (provider_id) WHERE (provider_id IS NOT NULL)' then
    fails := fails || ' B4:index is ' || coalesce(v_def, 'missing');
  end if;

  -- B5
  if coalesce(col_description('public.employees'::regclass,
                              (select attnum from pg_attribute where attrelid = 'public.employees'::regclass
                                  and attname = 'provider_id')), '') not like 'Subcontractor/umbrella provider%' then
    fails := fails || ' B5:employees.provider_id comment';
  end if;
  if coalesce(obj_description('public.tg_remove_infected_public_object()'::regprocedure, 'pg_proc'), '')
       not like 'Deletes an infected object from a PUBLIC bucket.%' then
    fails := fails || ' B5:tg_remove_infected_public_object comment';
  end if;

  if fails <> '' then raise exception 'FAIL:%', fails; end if;
end $$;

-- B1/B2 behaviour: the rules refuse what production refuses. Exercised on a temp copy of client_shifts with
-- the same defaults, NOT NULLs and CHECKs, so no shift fixtures or triggers are involved.
do $$
declare
  fails text := '';
begin
  create temp table b_shift (like public.client_shifts including defaults including constraints) on commit drop;
  begin
    insert into b_shift (id, tenant_id, client_id, shift_date, start_time, end_time, authorization_status)
    values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), current_date, '09:00', '10:00', null);
    fails := fails || ' B1:NULL authorization_status accepted';
  exception when not_null_violation then null;
  end;
  begin
    insert into b_shift (id, tenant_id, client_id, shift_date, start_time, end_time, authorization_status)
    values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), current_date, '09:00', '10:00', 'approved');
    fails := fails || ' B1:authorization_status ''approved'' accepted';
  exception when check_violation then null;
  end;
  insert into b_shift (id, tenant_id, client_id, shift_date, start_time, end_time, authorization_status)
  select gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), current_date, '09:00', '10:00', s
    from unnest(array['pending', 'authorized', 'rejected']) s;
  begin
    insert into b_shift (id, tenant_id, client_id, shift_date, start_time, end_time, subcontractor_liability)
    values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), current_date, '09:00', '10:00', null);
    fails := fails || ' B2:NULL subcontractor_liability accepted';
  exception when not_null_violation then null;
  end;

  if fails <> '' then raise exception 'FAIL:%', fails; end if;
  raise notice 'PASS production_only_schema_backport_regression (B1-B5)';
end $$;

rollback;
