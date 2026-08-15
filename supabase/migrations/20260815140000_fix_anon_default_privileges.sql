-- Close a regression I introduced: every table created today handed `anon` SELECT and TRUNCATE.
--
-- 20260814180000_codify_table_grants stripped TRUNCATE / TRIGGER / REFERENCES from anon across all 343
-- tables then existing, and set ALTER DEFAULT PRIVILEGES so FUTURE tables inherit the right thing. But
-- it only revoked INSERT / UPDATE / DELETE from anon's defaults — not SELECT, TRUNCATE, TRIGGER or
-- REFERENCES. Supabase configures project-level default privileges that grant those to anon, so the
-- five tables created afterwards (locations, tenant_ai_connections, funding_periods, tenant_groups,
-- tenant_group_members) silently picked them up.
--
-- Caught by invariant P6 in plan_entitlement_regression, which pins anon's entire grant surface. That
-- is precisely the failure the invariant was written for: not a policy anyone wrote wrongly, but new
-- objects quietly inheriting a default nobody looked at.
--
-- HOW BAD. The row data was never exposed: all five tables have RLS enabled, and tenant_ai_connections
-- deliberately has NO permissive policy at all, so a SELECT returns zero rows whatever the grant says —
-- the encrypted API keys were not readable. TRUNCATE is the real problem, because TRUNCATE is not
-- row-filtered and defeats RLS outright. It is not reachable through PostgREST, which is the only
-- reason this is a latent landmine rather than an incident.

-- ---------------------------------------------------------------------------
-- 1. Strip what leaked onto the new tables
-- ---------------------------------------------------------------------------
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
revoke select, insert, update, delete on all tables in schema public from anon;

-- ---------------------------------------------------------------------------
-- 2. Re-derive anon's reads from the policy surface (the established rule)
-- ---------------------------------------------------------------------------
do $$
declare r record; v_granted int := 0;
begin
  for r in
    select distinct p.tablename
      from pg_policies p
     where p.schemaname = 'public'
       and p.permissive = 'PERMISSIVE'
       and p.cmd in ('SELECT','ALL')
       and ('anon' = any(p.roles) or 'public' = any(p.roles))
  loop
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = r.tablename and c.relkind in ('r','v','p')
    ) then continue; end if;
    execute format('grant select on public.%I to anon', r.tablename);
    v_granted := v_granted + 1;
  end loop;
  raise notice 'anon SELECT re-derived onto % relation(s)', v_granted;
end $$;

grant insert on public.demo_requests                to anon;
grant insert on public.family_verification_attempts to anon;

-- ---------------------------------------------------------------------------
-- 3. Stop it recurring — revoke ALL from anon's defaults, not just DML
-- ---------------------------------------------------------------------------
-- This is the actual fix. Without it the next table created repeats the whole thing.
alter default privileges in schema public revoke all on tables    from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke all on functions from anon;

-- authenticated keeps DML by default but must never inherit TRUNCATE, so state the grant positively
-- rather than relying on a default that includes more than intended.
alter default privileges in schema public revoke all on tables from authenticated;
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public
  grant usage, select on sequences to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Assert the surface is exactly what it should be
-- ---------------------------------------------------------------------------
do $$
declare v_anon text; v_trunc text;
begin
  select string_agg(distinct table_name || ':' || privilege_type, ', '
                    order by table_name || ':' || privilege_type)
    into v_anon
    from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'anon';

  if coalesce(v_anon, '') <> 'demo_requests:INSERT, family_verification_attempts:INSERT, '
                            || 'ndis_support_category_rules:SELECT, subscription_plans:SELECT' then
    raise exception 'anon grant surface is not the expected four entries: %', coalesce(v_anon, '(none)');
  end if;

  select string_agg(distinct grantee, ', ') into v_trunc
    from information_schema.role_table_grants
   where table_schema = 'public' and privilege_type = 'TRUNCATE'
     and grantee in ('anon', 'authenticated');
  if v_trunc is not null then
    raise exception 'TRUNCATE is still granted to a client role: %', v_trunc;
  end if;
end $$;
