-- G15: Data Migration → Shifts. CSV rows → client_shifts, validated on the server and committed in
-- one transaction (all rows or none).
--
-- migration_import_shifts(_rows, _commit):
--   * caller: the tenant's company admins / managers (is_tenant_staff), never auditors, own tenant only.
--   * each row names a client (external ID, NDIS number or exact name) and a worker (email, external
--     ID or exact full name), a date, a start and end time (end before start = overnight), and
--     optionally status (scheduled | cancelled), segment (ndis | aged_care) and notes.
--   * checks: client / worker found in THIS tenant and unambiguous; worker active; times valid and not
--     equal; a scheduled shift is not in the past and not more than two years out; no overlap for the
--     client or the worker, against existing shifts and against other rows in the file; and every
--     database rule on client_shifts (client double-booking, worker screening / qualifications) by
--     trying the insert inside a savepoint that is always rolled back.
--   * _commit = false (dry run): returns every row with its errors; writes nothing.
--   * _commit = true: re-runs every check; if any row has an error nothing is written and the same
--     report comes back; otherwise all rows are inserted in this transaction and one audit-log entry
--     records the import (counts and the new shift ids).
--
-- Completed / historical shifts are NOT importable: inserting a completed shift computes worker pay and
-- commits plan funding (tg_client_shift_compute_pay / tg_shift_funding_commit). Whether migrated
-- history should do that is an owner decision (PR body); until then past shifts can't be imported.

create or replace function public._shift_import_friendly(p_err text)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$
  select case
    when p_err like 'This client already has a shift at that time%' then p_err
    when p_err like 'Cannot roster this worker:%' then p_err
    when p_err ilike '%conflicting key value violates exclusion constraint%' then 'This client already has a shift at that time.'
    when p_err ilike '%qualification%' or p_err ilike '%compliance%' then 'The worker can''t be rostered: ' || p_err
    else p_err
  end;
$$;

create or replace function public.migration_import_shifts(_rows jsonb, _commit boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_today date;
  r jsonb; i int := 0; v_total int;
  v_client text; v_worker text; v_errs text[];
  v_client_id uuid; v_client_name text; v_employee_id uuid; v_worker_name text; v_cnt int;
  v_date date; v_start time; v_end time; v_status text; v_segment text; v_notes text; v_row_no int;
  x record; v_ids uuid[] := '{}'; v_id uuid; v_bad int; v_ndis_lookups int := 0;
begin
  if v_uid is null or v_tenant is null or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'not_authorised: only your organisation''s admins and managers can import shifts' using errcode = '42501';
  end if;
  if jsonb_typeof(_rows) is distinct from 'array' or jsonb_array_length(_rows) = 0 then
    raise exception 'no_rows: the file has no shifts to import' using errcode = '22023';
  end if;
  v_total := jsonb_array_length(_rows);
  if v_total > 2000 then raise exception 'too_many_rows: % rows (the limit is 2,000 per import — split the file)', v_total using errcode = '22023'; end if;
  v_today := (now() at time zone public.tenant_tz(v_tenant))::date;

  drop table if exists pg_temp._shift_import;
  create temp table _shift_import (
    n int primary key, row_no int, client_id uuid, client_name text, employee_id uuid, worker_name text,
    shift_date date, start_time time, end_time time, status text, segment text, notes text, errors text[] not null default '{}'
  ) on commit drop;

  -- ── pass 1: parse and resolve each row ──
  for r in select value from jsonb_array_elements(_rows) loop
    i := i + 1;
    v_errs := '{}'; v_client_id := null; v_client_name := null; v_employee_id := null; v_worker_name := null;
    v_date := null; v_start := null; v_end := null;
    v_row_no := case when (r->>'row') ~ '^\d{1,7}$' then (r->>'row')::int else i end;
    v_client := nullif(btrim(coalesce(r->>'client', '')), '');
    v_worker := nullif(btrim(coalesce(r->>'worker', '')), '');

    if v_client is null then v_errs := v_errs || 'Client is required.'::text;
    else
      select count(*), min(c.id::text)::uuid, min(c.name) into v_cnt, v_client_id, v_client_name
        from public.clients c
       where c.tenant_id = v_tenant and c.deleted_at is null
         and c.external_id = v_client;
      -- NDIS numbers are stored encrypted: the shared resolver decrypts within this tenant.
      if v_cnt = 0 and public.normalize_ndis(v_client) is not null then
        v_client_id := public._resolve_client_by_ndis(v_tenant, v_client);
        if v_client_id is not null then
          v_cnt := 1; v_ndis_lookups := v_ndis_lookups + 1;
          select c.name into v_client_name from public.clients c where c.id = v_client_id;
        end if;
      end if;
      if v_cnt = 0 then
        select count(*), min(c.id::text)::uuid, min(c.name) into v_cnt, v_client_id, v_client_name
          from public.clients c
         where c.tenant_id = v_tenant and c.deleted_at is null and lower(btrim(c.name)) = lower(v_client);
      end if;
      if v_cnt = 0 then v_errs := v_errs || format('Client "%s" not found — import or create the client first, or use their NDIS number or external ID.', v_client);
        v_client_id := null;
      elsif v_cnt > 1 then v_errs := v_errs || format('%s clients match "%s" — use their NDIS number or external ID.', v_cnt, v_client);
        v_client_id := null;
      end if;
    end if;

    if v_worker is null then v_errs := v_errs || 'Worker is required.'::text;
    else
      select count(*), min(e.id::text)::uuid, min(e.full_name) into v_cnt, v_employee_id, v_worker_name
        from public.employees e
       where e.tenant_id = v_tenant and e.deleted_at is null
         and (lower(e.email) = lower(v_worker) or e.external_id = v_worker);
      if v_cnt = 0 then
        select count(*), min(e.id::text)::uuid, min(e.full_name) into v_cnt, v_employee_id, v_worker_name
          from public.employees e
         where e.tenant_id = v_tenant and e.deleted_at is null and lower(btrim(e.full_name)) = lower(v_worker);
      end if;
      if v_cnt = 0 then v_errs := v_errs || format('Worker "%s" not found — import the worker first, or use their email or external ID.', v_worker);
        v_employee_id := null;
      elsif v_cnt > 1 then v_errs := v_errs || format('%s workers match "%s" — use their email or external ID.', v_cnt, v_worker);
        v_employee_id := null;
      elsif not exists (select 1 from public.employees e where e.id = v_employee_id and coalesce(e.is_active, true)) then
        v_errs := v_errs || format('Worker "%s" is inactive.', v_worker_name);
      end if;
    end if;

    begin
      if (r->>'shift_date') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'bad'; end if;
      v_date := (r->>'shift_date')::date;
    exception when others then v_errs := v_errs || format('Date "%s" isn''t valid — use DD/MM/YYYY.', coalesce(r->>'shift_date', '')); v_date := null; end;
    begin
      if (r->>'start_time') !~ '^\d{2}:\d{2}$' then raise exception 'bad'; end if;
      v_start := (r->>'start_time')::time;
    exception when others then v_errs := v_errs || format('Start time "%s" isn''t valid — use 24-hour HH:MM.', coalesce(r->>'start_time', '')); v_start := null; end;
    begin
      if (r->>'end_time') !~ '^\d{2}:\d{2}$' then raise exception 'bad'; end if;
      v_end := (r->>'end_time')::time;
    exception when others then v_errs := v_errs || format('End time "%s" isn''t valid — use 24-hour HH:MM.', coalesce(r->>'end_time', '')); v_end := null; end;
    if v_start is not null and v_end is not null and v_start = v_end then
      v_errs := v_errs || 'Start and end time are the same.'::text;
    end if;

    v_status := lower(coalesce(nullif(btrim(r->>'status'), ''), 'scheduled'));
    if v_status not in ('scheduled', 'cancelled') then
      v_errs := v_errs || format('Status "%s" can''t be imported — use scheduled or cancelled (completed history is not importable yet).', r->>'status');
    end if;
    v_segment := lower(coalesce(nullif(btrim(r->>'segment'), ''), ''));
    if v_segment = '' then
      select coalesce(nullif(c.segment, ''), 'ndis') into v_segment from public.clients c where c.id = v_client_id;
      v_segment := coalesce(v_segment, 'ndis');
    elsif v_segment not in ('ndis', 'aged_care') then
      v_errs := v_errs || format('Segment "%s" isn''t valid — use ndis or aged_care.', r->>'segment');
    end if;
    v_notes := nullif(btrim(coalesce(r->>'notes', '')), '');
    if length(v_notes) > 2000 then v_errs := v_errs || 'Notes are longer than 2,000 characters.'::text; end if;

    if v_date is not null and v_status = 'scheduled' then
      if v_date < v_today then
        v_errs := v_errs || 'A scheduled shift can''t be in the past (past shifts aren''t importable yet).'::text;
      elsif v_date > v_today + 730 then
        v_errs := v_errs || 'The date is more than two years away.'::text;
      end if;
    end if;

    insert into _shift_import values (i, v_row_no, v_client_id, v_client_name, v_employee_id, v_worker_name,
                                      v_date, v_start, v_end, v_status, v_segment, v_notes, v_errs);
  end loop;

  -- ── pass 2: overlaps inside the file (non-cancelled rows) ──
  for x in
    select a.n, b.row_no as other, case when a.client_id = b.client_id then 'client' else 'worker' end as who
      from _shift_import a join _shift_import b on b.n < a.n
     where a.status <> 'cancelled' and b.status <> 'cancelled'
       and a.shift_date is not null and a.start_time is not null and a.end_time is not null
       and b.shift_date is not null and b.start_time is not null and b.end_time is not null
       and (a.client_id = b.client_id or a.employee_id = b.employee_id)
       and public.shift_span(a.shift_date, a.start_time, a.end_time) && public.shift_span(b.shift_date, b.start_time, b.end_time)
  loop
    update _shift_import set errors = errors || format('Overlaps row %s for the same %s.', x.other, x.who) where n = x.n;
  end loop;

  -- ── pass 3: the worker's existing shifts (the table's own rule covers the client) ──
  for x in
    select s.n, s.worker_name, cs.shift_date, cs.start_time, cs.end_time
      from _shift_import s
      cross join lateral (
        select c2.shift_date, c2.start_time, c2.end_time from public.client_shifts c2
         where c2.employee_id = s.employee_id and c2.status <> 'cancelled' and not coalesce(c2.is_demo_data, false)
           and public.shift_span(c2.shift_date, c2.start_time, c2.end_time) && public.shift_span(s.shift_date, s.start_time, s.end_time)
         limit 1) cs
     where s.status <> 'cancelled' and s.employee_id is not null and s.shift_date is not null and s.start_time is not null and s.end_time is not null
  loop
    update _shift_import set errors = errors || format('%s already has a shift then (%s %s–%s).', x.worker_name, x.shift_date,
                                                      to_char(x.start_time, 'HH24:MI'), to_char(x.end_time, 'HH24:MI'))
     where n = x.n;
  end loop;

  -- ── pass 4: every database rule, by a trial insert that is always rolled back ──
  for x in select * from _shift_import where cardinality(errors) = 0 order by n loop
    begin
      insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, notes, created_by)
      values (v_tenant, x.client_id, x.employee_id, x.shift_date, x.start_time, x.end_time, x.status, x.segment, x.notes, v_uid::text);
      raise exception using message = '__shift_import_trial__';
    exception when others then
      if sqlerrm <> '__shift_import_trial__' then
        update _shift_import set errors = errors || public._shift_import_friendly(sqlerrm) where n = x.n;
      end if;
    end;
  end loop;

  select count(*) into v_bad from _shift_import where cardinality(errors) > 0;

  if _commit and v_bad = 0 then
    for x in select * from _shift_import order by n loop
      insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, notes, created_by)
      values (v_tenant, x.client_id, x.employee_id, x.shift_date, x.start_time, x.end_time, x.status, x.segment, x.notes, v_uid::text)
      returning id into v_id;
      v_ids := v_ids || v_id;
    end loop;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'data_import', 'client_shifts', null,
            jsonb_build_object('entity_type', 'shifts', 'total', v_total, 'created', cardinality(v_ids),
                               'shift_ids', to_jsonb(v_ids[1:500]), 'ids_truncated', cardinality(v_ids) > 500,
                               'ndis_lookups', v_ndis_lookups));
  end if;

  return jsonb_build_object(
    'committed', _commit and v_bad = 0,
    'total', v_total,
    'valid', v_total - v_bad,
    'invalid', v_bad,
    'created', cardinality(v_ids),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
                'row', s.row_no, 'client_id', s.client_id, 'client_name', s.client_name,
                'employee_id', s.employee_id, 'worker_name', s.worker_name,
                'shift_date', s.shift_date, 'start_time', to_char(s.start_time, 'HH24:MI'), 'end_time', to_char(s.end_time, 'HH24:MI'),
                'status', s.status, 'segment', s.segment, 'errors', to_jsonb(s.errors)) order by s.n), '[]'::jsonb)
             from _shift_import s));
end $$;
revoke all on function public.migration_import_shifts(jsonb, boolean) from public, anon;
grant execute on function public.migration_import_shifts(jsonb, boolean) to authenticated;
