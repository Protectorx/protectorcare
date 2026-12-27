-- Q38: a participant's budget ledger, invoices and invoice lines are read by office staff and office readers only
-- (20261227131900_budget-ledger-scope). Runs in CI against a database built from migrations; everything is rolled back.
--
-- One organisation with participant P1 (a budget debit, an invoice and an invoice line) and another with P2 (its own
-- debit and invoice). Pins:
--   S1 a manager, a company_admin and a viewer (an office reader) read P1's budget debit, invoice and line; the other
--      organisation's manager reads none of them
--   S2 a worker not rostered with P1 reads none; a worker rostered with P1 still reads none (workers see none of the
--      money tables); a viewer who also has an employee record is not an office reader and reads none
--   S3 the participant's own portal login reads none directly, and its mportal_budget() RPC still returns the budget
--      (the portals' security-definer path is untouched)
--   S4 the rule is in one place: each of the three tables has a restrictive select policy whose test is
--      _reads_every_client(), and the tenant-wide permissive select policies are unchanged
--   S5 writes are as before: a manager still inserts a budget ledger entry

\set ON_ERROR_STOP on
begin;

create temp table bl_fail (msg text) on commit drop;
create temp table bl_res (probe text) on commit drop;
create temp table bl_ids (k text primary key, v uuid) on commit drop;
grant select on bl_ids to authenticated;

create function pg_temp.bl(k text) returns uuid language sql stable as $f$ select v from bl_ids where bl_ids.k = $1 $f$;

-- the labels (P1, P2) or fixed texts the login `p_user` sees in `p_table` ('budget_ledger', 'invoices',
-- 'invoice_line_items'), or 'error: ...'
-- invoice_items: the legacy mirror table, labelled by its description like the structured lines
create function pg_temp.bl_seen(p_user text, p_table text) returns text
language plpgsql as $f$
declare v text; expr text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.bl('u_' || p_user), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  expr := case p_table
    when 'budget_ledger' then $q$select coalesce(string_agg(distinct k.k, ',' order by k.k), '-')
                                  from public.budget_ledger x join bl_ids k on k.v = x.client_id and k.k in ('P1', 'P2')$q$
    when 'invoices' then $q$select coalesce(string_agg(distinct x.invoice_number, ',' order by x.invoice_number), '-')
                              from public.invoices x where x.invoice_number in ('SC-INV-1', 'SC-INV-2')$q$
    when 'invoice_items' then $q$select coalesce(string_agg(distinct x.description, ',' order by x.description), '-')
                                from public.invoice_items x where x.description like 'SC line%'$q$
    else $q$select coalesce(string_agg(distinct x.description, ',' order by x.description), '-')
              from public.invoice_line_items x where x.description like 'SC line%'$q$
  end;
  begin
    execute expr into v;
  exception when others then
    v := 'error: ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $f$;

do $$
declare v_t uuid; v_t2 uuid; v_id uuid; u text;
begin
  insert into public.tenants (name, slug, plan) values ('BL org', 'bl-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('BL other', 'bl2-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_t2;
  insert into bl_ids values ('t', v_t), ('t2', v_t2);
  foreach u in array array['mgr', 'cadm', 'viewer', 'vemp', 'emp_w', 'emp_r', 'portal', 'mgr2'] loop
    insert into bl_ids values ('u_' || u, gen_random_uuid());
    insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
    values (pg_temp.bl('u_' || u), 'bl-' || u || '-' || substr(md5(random()::text), 1, 8) || '@example.test', crypt('x', gen_salt('bf')),
            now(), '{}', '{}', 'authenticated', 'authenticated');
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.bl('u_' || u), case when u = 'mgr2' then v_t2 else v_t end, 'BL ' || u)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.bl('u_mgr'), 'manager'), (pg_temp.bl('u_cadm'), 'company_admin'), (pg_temp.bl('u_viewer'), 'viewer'),
    (pg_temp.bl('u_vemp'), 'viewer'), (pg_temp.bl('u_emp_w'), 'employee'), (pg_temp.bl('u_emp_r'), 'employee'),
    (pg_temp.bl('u_portal'), 'client'), (pg_temp.bl('u_mgr2'), 'manager')
  on conflict do nothing;
  foreach u in array array['vemp', 'emp_w', 'emp_r'] loop
    insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id)
    values (v_t, 'BL ' || u, true, current_date - 400, pg_temp.bl('u_' || u)) returning id into v_id;
    insert into bl_ids values ('e_' || u, v_id);
  end loop;
  insert into public.clients (tenant_id, name, segment, status, user_id) values (v_t, 'BL P1', 'ndis', 'active', pg_temp.bl('u_portal')) returning id into v_id;
  insert into bl_ids values ('P1', v_id);
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'BL P2', 'ndis', 'active') returning id into v_id;
  insert into bl_ids values ('P2', v_id);
  insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date)
  values (v_t, pg_temp.bl('P1'), 'ndis', 'active', current_date - 60, current_date + 300);
  -- the care relationship that must NOT open the money tables: emp_r rostered on P1
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, pg_temp.bl('P1'), pg_temp.bl('e_emp_r'), current_date + 1, '09:00', '11:00', 'scheduled');
  -- P1's money rows: a budget debit and an invoice with one line (the pair that reveals the means-test class)
  insert into public.budget_ledger (tenant_id, client_id, entry_type, amount, is_demo_data)
  values (v_t, pg_temp.bl('P1'), 'debit', 115.50, false);
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, issued_date, invoice_type, is_demo_data)
  values (v_t, 'SC-INV-1', 'draft', 140.00, 0, 140.00, current_date, 'standard', false) returning id into v_id;
  insert into bl_ids values ('inv1', v_id);
  insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, tax_rate, is_demo_data)
  values (v_id, v_t, 'SC line P1', 2, 70, 0, false);
  -- and the legacy mirror row the billing paths write next to it
  insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)
  values (v_id, 'SC line P1', 2, 70, 140);
  -- P2's money rows in the other organisation
  insert into public.budget_ledger (tenant_id, client_id, entry_type, amount, is_demo_data)
  values (v_t2, pg_temp.bl('P2'), 'debit', 90.00, false);
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, issued_date, invoice_type, is_demo_data)
  values (v_t2, 'SC-INV-2', 'draft', 100.00, 0, 100.00, current_date, 'standard', false) returning id into v_id;
  insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, tax_rate, is_demo_data)
  values (v_id, v_t2, 'SC line P2', 1, 100, 0, false);
  insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)
  values (v_id, 'SC line P2', 1, 100, 100);
end $$;

do $$
declare r record; v_bl text; v_inv text; v_line text; v_items text; v_rpc jsonb;
begin
  for r in select * from (values
      ('S1', 'mgr', 'P1', 'SC-INV-1', 'SC line P1', 'SC line P1'), ('S1', 'cadm', 'P1', 'SC-INV-1', 'SC line P1', 'SC line P1'),
      ('S1', 'viewer', 'P1', 'SC-INV-1', 'SC line P1', 'SC line P1'),
      ('S1', 'mgr2', 'P2', 'SC-INV-2', 'SC line P2', 'SC line P2'),
      ('S2', 'emp_w', '-', '-', '-', '-'), ('S2', 'emp_r', '-', '-', '-', '-'), ('S2', 'vemp', '-', '-', '-', '-')
    ) t(probe, who, want_bl, want_inv, want_line, want_items)
  loop
    v_bl := pg_temp.bl_seen(r.who, 'budget_ledger');
    v_inv := pg_temp.bl_seen(r.who, 'invoices');
    v_line := pg_temp.bl_seen(r.who, 'invoice_line_items');
    v_items := pg_temp.bl_seen(r.who, 'invoice_items');
    insert into bl_res values (r.probe || ' ' || r.who);
    if v_bl is distinct from r.want_bl or v_inv is distinct from r.want_inv or v_line is distinct from r.want_line
       or v_items is distinct from r.want_items then
      insert into bl_fail values (coalesce(format('[%s %s reads budget of %s, invoices of %s, lines of %s, mirror of %s, wanted %s, %s, %s and %s]',
                                                  r.probe, r.who, v_bl, v_inv, v_line, v_items, r.want_bl, r.want_inv, r.want_line, r.want_items),
                                           '[budget_invoice_lines_scope_regression.sql: an S1/S2 message had a NULL part]'));
    end if;
  end loop;
  -- S3: the participant portal login reads nothing directly, and its RPC still returns the budget
  v_bl := pg_temp.bl_seen('portal', 'budget_ledger');
  v_inv := pg_temp.bl_seen('portal', 'invoices');
  v_line := pg_temp.bl_seen('portal', 'invoice_line_items');
  v_items := pg_temp.bl_seen('portal', 'invoice_items');
  insert into bl_res values ('S3 portal');
  if v_bl is distinct from '-' or v_inv is distinct from '-' or v_line is distinct from '-' or v_items is distinct from '-' then
    insert into bl_fail values (coalesce(format('[S3 the participant portal login read budget of %s, invoices of %s, lines of %s, mirror of %s directly]', v_bl, v_inv, v_line, v_items),
                                         '[budget_invoice_lines_scope_regression.sql: the S3 message had a NULL part]'));
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.bl('u_portal'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    select public.mportal_budget() into v_rpc;
  exception when others then
    v_rpc := null;
    insert into bl_fail values ('[S3 the participant portal budget RPC raised: ' || sqlerrm || ']');
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  insert into bl_res values ('S3 rpc');
  if v_rpc is null then
    insert into bl_fail values ('[S3 the participant portal budget RPC returned NULL where the budget has a debit]');
  end if;
end $$;

-- S4: the restrictive policy is Q72's office-readers test on each table; the tenant-wide permissive selects are unchanged
-- (invoice_items' permissive runs the same tenant test through _invoice_in_my_tenant, so it is checked by name)
do $$
declare v_bad text; v_n int;
begin
  select string_agg(t.relname, ', ') into v_bad
    from (values ('budget_ledger'), ('invoices'), ('invoice_line_items'), ('invoice_items')) t(relname)
    left join pg_policy p on p.polrelid = ('public.' || t.relname)::regclass
                         and not p.polpermissive and p.polcmd = 'r'
                         and pg_get_expr(p.polqual, p.polrelid) like '%_reads_every_client()%'
   where p.polname is null;
  select count(*) into v_n
    from pg_policy p join pg_class c on c.oid = p.polrelid
   where c.relnamespace = 'public'::regnamespace and p.polpermissive and p.polcmd in ('r', '*')
     and c.relname in ('budget_ledger', 'invoices', 'invoice_line_items')
     and not pg_get_expr(p.polqual, p.polrelid) like '%get_user_tenant_id%';
  insert into bl_res values ('S4');
  if v_bad is not null or v_n is distinct from 0
     or not exists (select 1 from pg_policy where polrelid = 'public.invoice_items'::regclass and polpermissive
                    and coalesce(pg_get_expr(polqual, polrelid), '') like '%_invoice_in_my_tenant%') then
    insert into bl_fail values (coalesce(format('[S4 %s lack the restrictive office-readers select policy, or %s permissive selects lost the tenant test, or invoice_items lost its definer tenant test]',
                                                coalesce(v_bad, '-'), coalesce(v_n, 0)),
                                         '[budget_invoice_lines_scope_regression.sql: the S4 message had a NULL part]'));
  end if;
end $$;

-- S5: a manager still writes the ledger
do $$
declare v_s text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.bl('u_mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    with i as (insert into public.budget_ledger (tenant_id, client_id, entry_type, amount, is_demo_data, created_by)
               values (pg_temp.bl('t'), pg_temp.bl('P1'), 'credit', 10, false, pg_temp.bl('u_mgr')) returning 1)
    select count(*)::text into v_s from i;
  exception when others then v_s := 'error: ' || sqlerrm; end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  insert into bl_res values ('S5');
  if v_s is distinct from '1' then
    insert into bl_fail values (coalesce('[S5 the manager inserted ' || v_s || ' ledger entries, wanted 1: maybe the write policies changed]',
                                         '[budget_invoice_lines_scope_regression.sql: the S5 message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from bl_res;
  for r in select msg from bl_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 11 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)),
                               '[budget_invoice_lines_scope_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'budget invoice lines scope regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'budget invoice lines scope regression PASS (% probes: S1-S5)', v_n;
end $$;

rollback;
