-- HOTFIX: the auditor write-block policies on five tables were created PERMISSIVE, so they let every login
-- write. Postgres ORs permissive policies: a permissive `NOT current_user_is_auditor()` policy is true for
-- every non-auditor, so any authenticated login (a new self-signup with no organisation and no role, a
-- family-portal login, a worker) could INSERT, UPDATE and DELETE every row of these tables, whatever the
-- table's other policies said:
--   ai_field_corrections        AI review corrections; the rows feed the help-answer prompt hint
--   classification_configs      platform-wide claim routing and price-cap config
--   engagement_classifications  per-plan claimability
--   incident_categories         reportable-incident categories
--   regulator_rules             reportable-incident notification timing
-- The 20260804100000 re-sweep only added the policies where the NAME was missing, and the CI gate helper
-- accepted the trg_auditor_read_only trigger in place of the policies, so neither noticed.
--
-- What this migration does:
--   1. Re-creates auditor_no_insert / auditor_no_update / auditor_no_delete on the five tables AS RESTRICTIVE,
--      with the same name, command, role and expression as before. (Postgres cannot ALTER a policy between
--      permissive and restrictive, so each one is dropped and created again.)
--   2. Decides each table's client write path from who actually writes it (src/, supabase/functions/, and
--      every function in the database):
--      * ai_field_corrections: the only writer is record_ai_field_review() (SECURITY DEFINER, so RLS does not
--        apply to it). Nothing writes the table directly. The table never had a permissive write policy of its
--        own, so none is added, and the client write grants are revoked.
--      * classification_configs, incident_categories, regulator_rules: written only by migrations (postgres)
--        and the service role. Nothing in src/ or supabase/functions/ writes them, and incident_categories is
--        only read (IncidentsTab). So there are no client writes at all: the platform_admin write policies
--        (cc_admin_write, rr_admin_write) are dropped and the client write grants are revoked. Changes to
--        claim routing, price caps and incident timing are made by a reviewed migration.
--      * engagement_classifications: the writers are set_engagement_classification() (which checks that the
--        caller is staff of the care plan's own tenant) and _sync_engagement_classification(), reached from
--        the care-plan activation trigger and approve_pending_care_plan(). Both are SECURITY DEFINER, and
--        deleting a care plan removes its rows by ON DELETE CASCADE; RLS and table grants apply to none of
--        these. Nothing in src/ or supabase/functions/ writes the table directly. The direct staff policy
--        ec_staff_write checked only the row's tenant_id, never that care_plan_id/client_id belong to that
--        tenant, so staff of tenant A could insert a row (tenant A, tenant B's care plan) with a higher
--        version, or re-point one of A's rows at B's plan, and B's shifts on that plan would then bill on A's
--        claim route and price cap (resolve_engagement_classification picks the highest version for the
--        plan). Direct writes also skipped set_engagement_classification's versioning. So ec_staff_write is
--        dropped and the client write grants are revoked. Reads (ec_tenant_read) are unchanged.
--      * subcontractor_requirements: the platform-wide list of documents a subcontractor must hold. Nothing
--        in src/ (SubcontractorReviewDialog only reads it), supabase/functions/ or any database function
--        writes it; it is seeded by migrations. Its policy screq_admin allowed has_role(company_admin) OR
--        has_role(platform_admin) with no tie to any tenant, and every self-signup becomes company_admin of
--        a fresh organisation through atomic-onboard, so any login could mark police_check or
--        ndis_worker_check not required, and recompute_entity_onboarding would then pass subcontractors
--        without them. There is no client writer to keep, so screq_admin is dropped (not narrowed) and the
--        client write grants are revoked. Requirement changes are made by a reviewed migration. Reads
--        (screq_read) are unchanged.
--   3. Hardens the CI gate helper _tables_missing_auditor_block(): it now also lists a table that carries a
--      PERMISSIVE auditor-block policy, even when the trigger is present.
--
-- The catalog sweep (2026-10-29, database built from main) found 18 PERMISSIVE write policies whose
-- expression is only `NOT current_user_is_auditor()`, `true`, or empty. 15 are the five tables above. The
-- other three are left as they are:
--   * compliance_business_profiles "Service role manages business profiles" and compliance_doc_entitlements
--     "Service role manages entitlements": TO service_role only. The service role bypasses RLS anyway, so no
--     client can use these policies.
--   * family_verification_attempts "Public can insert verification attempts ...": INSERT only, for anon and
--     authenticated, WITH CHECK (true). This is a documented, risk-accepted public insert, rate-limited by
--     trigger (docs/security/security-definer-triage.md, HIGH 4). plan_entitlement_regression P6 pins anon's
--     INSERT grant on it. There is no UPDATE or DELETE policy, and the restrictive auditor policies are
--     already in place.

-- ---- 1. auditor write-block policies: RESTRICTIVE ---------------------------------------------------------
drop policy if exists auditor_no_insert on public.ai_field_corrections;
create policy auditor_no_insert on public.ai_field_corrections
  as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.ai_field_corrections;
create policy auditor_no_update on public.ai_field_corrections
  as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.ai_field_corrections;
create policy auditor_no_delete on public.ai_field_corrections
  as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

drop policy if exists auditor_no_insert on public.classification_configs;
create policy auditor_no_insert on public.classification_configs
  as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.classification_configs;
create policy auditor_no_update on public.classification_configs
  as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.classification_configs;
create policy auditor_no_delete on public.classification_configs
  as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

drop policy if exists auditor_no_insert on public.engagement_classifications;
create policy auditor_no_insert on public.engagement_classifications
  as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.engagement_classifications;
create policy auditor_no_update on public.engagement_classifications
  as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.engagement_classifications;
create policy auditor_no_delete on public.engagement_classifications
  as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

drop policy if exists auditor_no_insert on public.incident_categories;
create policy auditor_no_insert on public.incident_categories
  as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.incident_categories;
create policy auditor_no_update on public.incident_categories
  as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.incident_categories;
create policy auditor_no_delete on public.incident_categories
  as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

drop policy if exists auditor_no_insert on public.regulator_rules;
create policy auditor_no_insert on public.regulator_rules
  as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.regulator_rules;
create policy auditor_no_update on public.regulator_rules
  as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.regulator_rules;
create policy auditor_no_delete on public.regulator_rules
  as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

-- ---- 2. client write paths ---------------------------------------------------------------------------------
-- ai_field_corrections: record_ai_field_review() is the only writer. Reads (afc_tenant_read) are unchanged.
revoke insert, update, delete on public.ai_field_corrections from public, anon, authenticated;

-- Platform config: no client writes. Reads (cc_read, rr_read) are unchanged.
drop policy if exists cc_admin_write on public.classification_configs;
drop policy if exists rr_admin_write on public.incident_categories;
drop policy if exists rr_admin_write on public.regulator_rules;
revoke insert, update, delete on public.classification_configs from public, anon, authenticated;
revoke insert, update, delete on public.incident_categories from public, anon, authenticated;
revoke insert, update, delete on public.regulator_rules from public, anon, authenticated;

-- engagement_classifications: written only through set_engagement_classification() and
-- _sync_engagement_classification() (SECURITY DEFINER) and the care_plans cascade.
drop policy if exists ec_staff_write on public.engagement_classifications;
revoke insert, update, delete on public.engagement_classifications from public, anon, authenticated;

-- subcontractor_requirements: platform config with no client writer.
drop policy if exists screq_admin on public.subcontractor_requirements;
revoke insert, update, delete on public.subcontractor_requirements from public, anon, authenticated;

-- ---- 3. CI gate helper: a PERMISSIVE auditor-block policy is not protection ---------------------------------
create or replace function public._tables_missing_auditor_block()
returns table(tablename text)
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  -- An RLS table is auditor-protected by EITHER the three RESTRICTIVE auditor_no_* policies OR the
  -- enabled statement-level trigger trg_auditor_read_only (tg_block_auditor_writes) that
  -- _attach_auditor_write_block() installs for INSERT, UPDATE and DELETE. Tables with neither are listed.
  -- A table is ALSO listed, whatever else protects it, when it carries an auditor-block policy (named
  -- [<prefix>_]auditor_no_insert/update/delete, or whose only expression is NOT current_user_is_auditor())
  -- that is PERMISSIVE: permissive policies are ORed, so such a policy lets every non-auditor write every
  -- row (20261029110000_restrictive_auditor_policies).
  select c.relname::text
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relrowsecurity = true
    and (
      (
        (
          select count(*)
          from pg_policies p
          where p.schemaname = 'public'
            and p.tablename = c.relname
            and p.permissive = 'RESTRICTIVE'
            and p.policyname in ('auditor_no_insert', 'auditor_no_update', 'auditor_no_delete')
        ) < 3
        and not exists (
          select 1
          from pg_trigger t
          where t.tgrelid = c.oid
            and t.tgname = 'trg_auditor_read_only'
            and t.tgenabled <> 'D'
            and t.tgfoid = 'public.tg_block_auditor_writes()'::regprocedure
            and (t.tgtype & 2) = 2      -- BEFORE
            and (t.tgtype & 4) = 4      -- INSERT
            and (t.tgtype & 8) = 8      -- DELETE
            and (t.tgtype & 16) = 16    -- UPDATE
        )
      )
      or exists (
        select 1
        from pg_policies p
        where p.schemaname = 'public'
          and p.tablename = c.relname
          and p.permissive = 'PERMISSIVE'
          and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
          and (
            p.policyname ~ '(^|_)auditor_no_(insert|update|delete)$'
            or (
              coalesce(p.qual, p.with_check) is not null
              and (p.qual is null
                   or regexp_replace(p.qual, '\s+', ' ', 'g') ~* '^\(?NOT (public\.)?current_user_is_auditor\(\)\)?$')
              and (p.with_check is null
                   or regexp_replace(p.with_check, '\s+', ' ', 'g') ~* '^\(?NOT (public\.)?current_user_is_auditor\(\)\)?$')
            )
          )
      )
    )
  order by 1;
$function$;
revoke all on function public._tables_missing_auditor_block() from public, anon, authenticated;
grant execute on function public._tables_missing_auditor_block() to service_role;

-- ---- checks ------------------------------------------------------------------------------------------------
-- pg_policies deparses an expression relative to the session's search_path: with public on the path the
-- auditor check reads (NOT current_user_is_auditor()), without it (search_path '' or pg_catalog, as some apply
-- tools set) it reads (NOT public.current_user_is_auditor()). Both are the same stored expression, so the
-- text match below accepts either, and the checks hold whatever search_path the migration is applied under.
do $$
declare
  v_bad text;
  t text;
  c_auditor constant text := '^\(NOT (public\.)?current_user_is_auditor\(\)\)$';
begin
  -- No auditor-block policy in public is PERMISSIVE any more.
  select string_agg(p.tablename || '.' || p.policyname, ', ' order by p.tablename, p.policyname) into v_bad
    from pg_policies p
   where p.schemaname = 'public' and p.permissive = 'PERMISSIVE'
     and p.policyname ~ '(^|_)auditor_no_(insert|update|delete)$';
  if v_bad is not null then
    raise exception 'auditor-block policies still PERMISSIVE: %', v_bad;
  end if;

  foreach t in array array['ai_field_corrections', 'classification_configs', 'engagement_classifications',
                           'incident_categories', 'regulator_rules'] loop
    if (select count(*) from pg_policies p
         where p.schemaname = 'public' and p.tablename = t and p.permissive = 'RESTRICTIVE'
           and p.roles = '{authenticated}'::name[]
           and ((p.policyname = 'auditor_no_insert' and p.cmd = 'INSERT' and p.qual is null
                 and p.with_check ~ c_auditor)
             or (p.policyname = 'auditor_no_update' and p.cmd = 'UPDATE' and p.with_check is null
                 and p.qual ~ c_auditor)
             or (p.policyname = 'auditor_no_delete' and p.cmd = 'DELETE' and p.with_check is null
                 and p.qual ~ c_auditor))) <> 3 then
      raise exception '%: the three RESTRICTIVE auditor_no_* policies are not all in place', t;
    end if;
  end loop;

  -- No direct client write path on any of the six tables (none has a client writer).
  foreach t in array array['ai_field_corrections', 'classification_configs', 'engagement_classifications',
                           'incident_categories', 'regulator_rules', 'subcontractor_requirements'] loop
    if exists (select 1 from pg_policies p
                where p.schemaname = 'public' and p.tablename = t and p.permissive = 'PERMISSIVE'
                  and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
                  and p.roles && array['public', 'anon', 'authenticated']::name[]) then
      raise exception '%: a PERMISSIVE client write policy is still present', t;
    end if;
    if has_table_privilege('authenticated', 'public.' || t, 'insert')
       or has_table_privilege('authenticated', 'public.' || t, 'update')
       or has_table_privilege('authenticated', 'public.' || t, 'delete')
       or has_table_privilege('anon', 'public.' || t, 'insert')
       or has_table_privilege('anon', 'public.' || t, 'update')
       or has_table_privilege('anon', 'public.' || t, 'delete') then
      raise exception '%: a client role still holds a write grant', t;
    end if;
  end loop;

  -- The hardened gate no longer reports any of the five tables. (Scoped to them on purpose: unrelated drift in
  -- another table must not stop this hotfix from applying. The CI suites check the whole schema.)
  select string_agg(m.tablename, ', ' order by m.tablename) into v_bad
    from public._tables_missing_auditor_block() m
   where m.tablename = any(array['ai_field_corrections', 'classification_configs', 'engagement_classifications',
                                 'incident_categories', 'regulator_rules']);
  if v_bad is not null then
    raise exception '_tables_missing_auditor_block() still reports: %', v_bad;
  end if;
end $$;
