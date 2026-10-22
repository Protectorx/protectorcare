-- Owner decision 2026-10-21 (E2E #3 follow-on): "Clear demo data" must really empty the demo workspace.
--
-- Before this, seed-demo-data's clear action deleted the seeded tables one by one through the API, and the
-- workspace could never be emptied:
--   * incidents are guarded by tg_retention_no_delete (statutory 7-year retention), and deleting a demo
--     client cascades into its incidents, so both were refused ("cannot be deleted interactively");
--   * the completed demo shifts get server-side shift_pay rows (#56), and shift_pay_shift_id_fkey /
--     shift_pay_employee_id_fkey (NO ACTION) then refused deleting the demo shifts and workers.
--
-- 1. tg_retention_no_delete (only definition: 20260910090000) lets a row through when its is_demo_data is
--    true. Demo rows are sample data written by the demo seed; they record no real person or event. The
--    exemption applies to that flag ONLY: every other row is refused exactly as before, and a table without
--    the column never qualifies. The scheduled sweep's app.retention_destruction door is unchanged.
-- 2. So that the exemption cannot be used to delete a real record, is_demo_data is fixed when a row of a
--    retention-guarded table is created (tg_demo_flag_fixed): an UPDATE may not change it, and a signed-in
--    user (authenticated / anon) may not create a row flagged as demo. Only the demo seed (service role)
--    writes the flag; no client code sets it (checked: src/ only reads it).
-- 3. public.clear_demo_data(tenant, actor, notification titles) — service_role only, called by
--    seed-demo-data's "clear" action. One transaction, all or nothing:
--      a. If any record NOT flagged as demo is linked to a demo row (any single-column foreign key between
--         two tables that carry is_demo_data — e.g. a real shift for a demo client), nothing is deleted and
--         the links are returned, so a real record is never removed with the demo data.
--      b. Deletes in dependency order: the demo budget-ledger rows first (attendance changes re-run
--         _reconcile_shift_charges, which is a no-op once no shift debits are left), completion steps and
--         attendance, then the shift_pay rows of demo shifts / demo workers (derived rows with no flag of
--         their own), then every seeded table, children before parents. Rows that cascade from a demo row
--         and carry no flag of their own (demo workers' qualifications and SCHADS mappings, demo plans'
--         engagement classifications) go with it.
--      c. Removes the seed's sample notifications by their exact titles (notifications carry no flag) and
--         the recorded seed outcome (tenant_settings.settings.demo_seed).
--      d. Counts what is left in EVERY table that carries is_demo_data. Anything left, or any refusal on
--         the way, rolls the whole clear back and is returned with the table and the database's reason —
--         never a success over a workspace that still holds demo rows.
--      e. Writes one audit_logs row (demo_data_cleared) with the per-table counts.

-- ── 1. retention guard: demo rows are exempt, nothing else changes ──────────────────────────────────
create or replace function public.tg_retention_no_delete()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if coalesce(current_setting('app.retention_destruction', true), '') = 'on' then
    return old;
  end if;
  -- Demo sample rows (is_demo_data = true, written only by the demo seed) record no real person or event,
  -- so they carry no retention period: "Clear demo data" removes them. tg_demo_flag_fixed keeps the flag
  -- from being set on a real record. A table without the column never matches.
  if (to_jsonb(old) ->> 'is_demo_data') = 'true' then
    return old;
  end if;
  raise exception 'this record class carries a statutory retention period — it cannot be deleted interactively. Destruction happens only via the scheduled, legal-hold-aware retention job.'
    using errcode = '42501';
end $$;

-- ── 2. the demo flag is fixed at creation on retention-guarded tables ────────────────────────────────
create or replace function public.tg_demo_flag_fixed()
returns trigger
language plpgsql
volatile
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'UPDATE' then
    if new.is_demo_data is distinct from old.is_demo_data then
      raise exception 'is_demo_data is fixed when a record is created — a % record cannot be turned into demo data or back', tg_table_name
        using errcode = '42501';
    end if;
    return new;
  end if;
  -- INSERT: only the demo seed (service role) creates demo rows. current_user is the caller's API role
  -- here (this function is SECURITY INVOKER).
  if coalesce(new.is_demo_data, false) and current_user in ('authenticated', 'anon') then
    raise exception 'only the demo workspace seed can create demo % records', tg_table_name
      using errcode = '42501';
  end if;
  return new;
end $$;
comment on function public.tg_demo_flag_fixed() is
  'Retention-guarded tables: is_demo_data is set once, by the demo seed (service role), and never changed — so the demo exemption in tg_retention_no_delete cannot be used to delete a real record.';
revoke all on function public.tg_demo_flag_fixed() from public, anon, authenticated;

do $$
declare t text;
begin
  for t in
    select distinct c.relname
      from pg_trigger tr
      join pg_class c on c.oid = tr.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and not tr.tgisinternal
       and tr.tgfoid = 'public.tg_retention_no_delete()'::regprocedure
       and exists (select 1 from information_schema.columns ic
                    where ic.table_schema = 'public' and ic.table_name = c.relname and ic.column_name = 'is_demo_data')
  loop
    execute format('drop trigger if exists trg_demo_flag_fixed on public.%I', t);
    execute format('create trigger trg_demo_flag_fixed before insert or update of is_demo_data on public.%I
                    for each row execute function public.tg_demo_flag_fixed()', t);
  end loop;
end $$;

-- ── 3. clear_demo_data ──────────────────────────────────────────────────────────────────────────────
create or replace function public.clear_demo_data(
  _tenant uuid,
  _actor uuid default null,
  _notification_titles text[] default '{}'::text[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  -- Children before parents. Every table the demo seed writes (supabase/functions/_shared/demo-seed.ts)
  -- plus the other tables that carry the flag (client_documents, invoice_line_items, payroll_entries,
  -- payroll_runs, proda_claim_queue). employee_qualifications, schads_worker_mapping and
  -- engagement_classifications carry no flag and cascade from their demo worker / demo plan.
  v_order constant text[] := array[
    'budget_ledger', 'shift_completion_steps', 'client_attendance',
    '#shift_pay',
    'invoice_line_items', 'invoices', 'proda_claim_queue', 'payroll_entries', 'payroll_runs',
    'client_notes', 'client_shifts', 'incidents', 'tasks', 'projects',
    'funding_buckets', 'care_plan_supports', 'care_plan_goals', 'care_plans',
    'client_intake_progress', 'referrals', 'client_documents', 'client_contacts', 'client_consents',
    'products', 'employees', 'clients', 'crm_deals', 'crm_contacts', 'partners', 'knowledge_articles'
  ];
  t text; n bigint; r record;
  v_step text := null;
  v_deleted jsonb := '{}'::jsonb;
  v_links jsonb := '[]'::jsonb;
  v_left jsonb := '{}'::jsonb;
begin
  if _tenant is null then
    raise exception 'tenant_required' using errcode = '22023';
  end if;

  -- a. a real record linked to a demo row stops the clear before anything is deleted
  for r in
    select c.conname, s.relname as child, a.attname as child_col, d.relname as parent, b.attname as parent_col
      from pg_constraint c
      join pg_class s on s.oid = c.conrelid join pg_namespace sn on sn.oid = s.relnamespace
      join pg_class d on d.oid = c.confrelid join pg_namespace dn on dn.oid = d.relnamespace
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      join pg_attribute b on b.attrelid = c.confrelid and b.attnum = c.confkey[1]
     where c.contype = 'f' and array_length(c.conkey, 1) = 1
       and sn.nspname = 'public' and dn.nspname = 'public'
       and exists (select 1 from information_schema.columns x where x.table_schema = 'public' and x.table_name = s.relname and x.column_name = 'is_demo_data')
       and exists (select 1 from information_schema.columns x where x.table_schema = 'public' and x.table_name = s.relname and x.column_name = 'tenant_id')
       and exists (select 1 from information_schema.columns x where x.table_schema = 'public' and x.table_name = d.relname and x.column_name = 'is_demo_data')
       and exists (select 1 from information_schema.columns x where x.table_schema = 'public' and x.table_name = d.relname and x.column_name = 'tenant_id')
  loop
    execute format(
      'select count(*) from public.%I ch where ch.tenant_id = $1 and ch.is_demo_data is not true
          and ch.%I in (select p.%I from public.%I p where p.tenant_id = $1 and p.is_demo_data)',
      r.child, r.child_col, r.parent_col, r.parent) using _tenant into n;
    if n > 0 then
      v_links := v_links || jsonb_build_object('table', r.child, 'column', r.child_col, 'references', r.parent, 'rows', n);
    end if;
  end loop;
  if jsonb_array_length(v_links) > 0 then
    return jsonb_build_object('success', false, 'reason', 'real_records_linked', 'links', v_links, 'deleted', '{}'::jsonb);
  end if;

  begin
    -- b. dependency-ordered deletes
    foreach t in array v_order loop
      v_step := ltrim(t, '#');
      if t = '#shift_pay' then
        -- Pay derived from the demo shifts and demo workers (no is_demo_data of its own). Only rows of
        -- demo shifts or demo workers: a.) above has already refused a real shift worked by a demo worker.
        delete from public.shift_pay sp
         where sp.tenant_id = _tenant
           and (sp.shift_id in (select cs.id from public.client_shifts cs where cs.tenant_id = _tenant and cs.is_demo_data)
             or sp.employee_id in (select e.id from public.employees e where e.tenant_id = _tenant and e.is_demo_data));
        get diagnostics n = row_count;
      elsif to_regclass('public.' || t) is null then
        continue;
      else
        execute format('delete from public.%I where tenant_id = $1 and is_demo_data', t) using _tenant;
        get diagnostics n = row_count;
      end if;
      v_deleted := v_deleted || jsonb_build_object(v_step, n);
    end loop;

    -- c. the seed's sample notifications (by exact title) and its recorded outcome
    v_step := 'notifications';
    delete from public.notifications nt
     where nt.tenant_id = _tenant and nt.title = any(coalesce(_notification_titles, '{}'::text[]));
    get diagnostics n = row_count;
    v_deleted := v_deleted || jsonb_build_object('notifications', n);

    v_step := 'tenant_settings';
    update public.tenant_settings ts
       set settings = ts.settings - 'demo_seed', updated_at = now()
     where ts.tenant_id = _tenant and ts.settings ? 'demo_seed';

    -- d. nothing flagged as demo may be left anywhere
    v_step := 'verify';
    for t in
      select c.table_name from information_schema.columns c
       where c.table_schema = 'public' and c.column_name = 'is_demo_data'
         and exists (select 1 from information_schema.columns x where x.table_schema = 'public'
                      and x.table_name = c.table_name and x.column_name = 'tenant_id')
         and exists (select 1 from information_schema.tables y where y.table_schema = 'public'
                      and y.table_name = c.table_name and y.table_type = 'BASE TABLE')
       order by 1
    loop
      execute format('select count(*) from public.%I where tenant_id = $1 and is_demo_data', t) using _tenant into n;
      if n > 0 then v_left := v_left || jsonb_build_object(t, n); end if;
    end loop;
    if v_left <> '{}'::jsonb then
      raise exception 'demo rows are still there after the clear: %', v_left::text using errcode = 'P0001';
    end if;

    -- e. audit
    v_step := 'audit';
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (_tenant, _actor, 'demo_data_cleared', 'tenant', _tenant, jsonb_build_object('deleted', v_deleted));
  exception when others then
    -- Everything in this block is rolled back: nothing was cleared.
    return jsonb_build_object('success', false, 'reason', case when v_left <> '{}'::jsonb then 'rows_left' else 'delete_refused' end,
                              'step', v_step, 'error', sqlerrm, 'sqlstate', sqlstate,
                              'left', v_left, 'deleted', '{}'::jsonb);
  end;

  return jsonb_build_object('success', true, 'deleted', v_deleted);
end $$;
comment on function public.clear_demo_data(uuid, uuid, text[]) is
  'seed-demo-data "clear" (service role): removes every demo-flagged row of the tenant, the shift_pay of demo shifts/workers and the seed''s sample notifications, in one transaction. Refuses (deleting nothing) when a record not flagged as demo is linked to a demo row; any refusal or leftover demo row rolls the whole clear back and is returned.';
revoke all on function public.clear_demo_data(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.clear_demo_data(uuid, uuid, text[]) to service_role;
