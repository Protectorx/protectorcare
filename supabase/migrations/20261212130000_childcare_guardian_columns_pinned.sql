-- Follow-up to 20261212110311_childcare_schema_drop: the write-tie gate after the childcare tables went.
--
-- 20261212110311 dropped the foreign keys from invoices.guardian_id and family_portal_users.guardian_id to
-- childcare_guardians and kept the columns (all null; the deployed family-portal-data edge function and
-- resolve_family_portal_token still read family_portal_users.guardian_id). With no FK the gate (G4) reported both
-- columns as unclassified uuid columns a client can write. This migration:
--   1. declares both columns 'pinned' (no client may set them) and ties them with `guardian_id IS NULL` in the
--      RESTRICTIVE same_tenant_refs insert and update policies of each table; every row is null today, and nothing
--      in the app writes them;
--   2. re-creates public._tie_reference_map() from its live definition without the 30 rows for the dropped
--      childcare tables and tenant_ccss_credentials, and with the two rows above.
-- Safe to apply before or after the edge functions from main are deployed: no column is dropped.

-- ---- 0. preconditions -------------------------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from public.invoices where guardian_id is not null)
     or exists (select 1 from public.family_portal_users where guardian_id is not null) then
    raise exception 'childcare follow-up: a guardian_id is set; resolve it before tying the column to null';
  end if;
  if to_regclass('public.childcare_guardians') is not null then
    raise exception 'childcare follow-up: 20261212110311_childcare_schema_drop has not run';
  end if;
end $$;

-- ---- 1. the guardian_id columns stay null --------------------------------------------------------------------
drop policy if exists same_tenant_refs_insert on public.family_portal_users;
create policy same_tenant_refs_insert on public.family_portal_users
  as restrictive for insert to authenticated
  with check (
    person_in_tenant_scope(access_scope_set_by, tenant_id)
    and person_in_tenant_scope(approved_by, tenant_id)
    and ref_in_tenant('clients'::regclass, client_id, tenant_id)
    and guardian_id is null
    and person_in_tenant_scope(nominated_by, tenant_id)
    and person_in_tenant_scope(user_id, tenant_id)
  );

drop policy if exists same_tenant_refs_update on public.family_portal_users;
create policy same_tenant_refs_update on public.family_portal_users
  as restrictive for update to authenticated
  with check (
    ref_in_tenant('clients'::regclass, client_id, tenant_id)
    and guardian_id is null
  );

drop policy if exists same_tenant_refs_insert on public.invoices;
create policy same_tenant_refs_insert on public.invoices
  as restrictive for insert to authenticated
  with check (
    person_in_tenant_scope(approved_by, tenant_id)
    and ref_in_tenant('care_plans'::regclass, billing_care_plan_id, tenant_id)
    and ref_in_tenant('clients'::regclass, billing_client_id, tenant_id)
    and ref_in_tenant('crm_contacts'::regclass, contact_id, tenant_id)
    and person_in_tenant_scope(created_by, tenant_id)
    and ref_in_tenant('engagement_classifications'::regclass, engagement_classification_id, tenant_id)
    and guardian_id is null
    and ref_in_tenant('sales_orders'::regclass, order_id, tenant_id)
    and ref_in_tenant('partners'::regclass, partner_id, tenant_id)
    and ref_in_tenant('business_entities'::regclass, pm_entity_id, tenant_id)
    and person_in_tenant_scope(reopened_by, tenant_id)
    and case source_type
          when 'client_shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          when 'expense' then ref_in_tenant('expenses'::regclass, source_id, tenant_id)
          when 'shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          else true
        end
  );

drop policy if exists same_tenant_refs_update on public.invoices;
create policy same_tenant_refs_update on public.invoices
  as restrictive for update to authenticated
  with check (
    ref_in_tenant('care_plans'::regclass, billing_care_plan_id, tenant_id)
    and ref_in_tenant('clients'::regclass, billing_client_id, tenant_id)
    and ref_in_tenant('crm_contacts'::regclass, contact_id, tenant_id)
    and ref_in_tenant('engagement_classifications'::regclass, engagement_classification_id, tenant_id)
    and guardian_id is null
    and ref_in_tenant('sales_orders'::regclass, order_id, tenant_id)
    and ref_in_tenant('partners'::regclass, partner_id, tenant_id)
    and case source_type
          when 'client_shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          when 'expense' then ref_in_tenant('expenses'::regclass, source_id, tenant_id)
          when 'shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          else true
        end
  );

-- ---- 2. the reference map ------------------------------------------------------------------------------------
-- Re-created from its live definition (20261029153000) with the rows of the dropped tables removed and the two
-- pinned guardian_id rows added; every other row stays as it is.
do $m$
declare
  v_def text := pg_get_functiondef('public._tie_reference_map()'::regprocedure);
  v_new text;
begin
  v_new := regexp_replace(v_def, E'\\n[ \\t]*\\(''public\\.(childcare_[a-z_]+|tenant_ccss_credentials)'', [^\\n]*', '', 'g');
  v_new := regexp_replace(v_new, E'\\(values\\r?\\n', E'(values\n'
    || $r$    ('public.family_portal_users', 'guardian_id', 'pinned', null, null, null, 'trigger', 'childcare guardian link, unused since the childcare segment was removed (20261212110311): always null, no writer; the restrictive same_tenant_refs policies keep it null'),$r$ || E'\n'
    || $r$    ('public.invoices', 'guardian_id', 'pinned', null, null, null, 'trigger', 'childcare guardian link, unused since the childcare segment was removed (20261212110311): always null, no writer; the restrictive same_tenant_refs policies keep it null'),$r$ || E'\n');
  if v_new = v_def or v_new !~ 'family_portal_users'', ''guardian_id''' then
    raise exception 'childcare follow-up: could not rewrite public._tie_reference_map()';
  end if;
  execute v_new;
end $m$;

revoke all on function public._tie_reference_map() from public, anon, authenticated;

-- ---- 3. self-check --------------------------------------------------------------------------------------------
do $$
declare v_txt text;
begin
  select string_agg(m.tbl || '.' || m.col, ', ') into v_txt
    from public._tie_reference_map() m where m.tbl ~ 'childcare_|tenant_ccss_credentials';
  if v_txt is not null then
    raise exception 'childcare follow-up: the reference map still names %', v_txt;
  end if;
  select string_agg(tablename || ' ' || cmd || ' ' || rule || ': ' || coalesce(detail, ''), '; ') into v_txt
    from public.client_write_tie_gaps() where detail like '%guardian_id%';
  if v_txt is not null then
    raise exception 'childcare follow-up: the write-tie gate still lists %', v_txt;
  end if;
end $$;
