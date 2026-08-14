-- Gate pm_invoice_reviews entity-side reads on the member's ROLE, matching its money siblings.
--
-- Found in the predicate audit of 2026-08-14. business_entity_members carries a `role` column, and the
-- two sibling plan-management money tables both require an entity owner/admin — AS OBSERVED IN
-- PRODUCTION, which is the only place they exist:
--
--   pm_invoice_intake.pm_invoice_intake_entity_admin_all  -> m.active AND m.role IN ('owner','admin')
--   pm_payment_batches.pm_payment_batches_entity_admin    -> m.active AND m.role IN ('owner','admin')
--   pm_invoice_reviews.pmr_member_read                    -> m.active            (no role gate)
--
-- Those two tables are prod-only drift: no migration on main creates them (their DDL sits on the
-- unmerged feat/plan-management-intake-payments-statements branch), so a database built from these
-- migrations has pm_invoice_reviews but neither of its siblings. The comparison above is real but
-- unverifiable from the repo — which is why the assertion at the bottom does not depend on it.
--
-- So any active member of a plan-management entity could read invoice-review records, while the same
-- person needed owner/admin to see the intake queue or a payment batch. Operator ruling: tighten the
-- review read to owner/admin so the whole money surface is gated consistently.
--
-- WHAT THIS EXCLUDES. The member-role vocabulary is wider than owner/admin: the worker-invitation
-- handshake (20260723050000) writes 'provider_worker' for support workers and 'pm_worker' / 'sc_worker'
-- for plan-management and support-coordination staff, and its `_worker_role` parameter accepts arbitrary
-- text. Those roles are now excluded from reading invoice reviews — which is exactly what intake and
-- payment batches already do, so the three tables finally agree on who may see plan-management money.
--
-- IMPACT AT APPLY TIME: none. All 5 rows in business_entity_members hold role='owner' (3 active, all
-- qualifying), and pm_invoice_reviews holds 0 rows. This changes who WILL have access once
-- pm_workers are invited, not who has access today.
--
-- NOT CHANGED: everything else in the predicate, which the audit found sound —
--   * no tenant check, correct: this is the deliberately cross-tenant entity bridge, where entity
--     membership is the authorization
--   * the engagement check is CURRENT-state, so ending an engagement revokes access to historical
--     reviews, matching the disengagement model
--   * it fails closed when participant_id is NULL (the EXISTS matches nothing)
-- The provider-side policy pmr_staff_all is untouched: tenant + manager/company_admin/platform_admin.
--
-- Deliberately NOT adding a CHECK constraint on business_entity_members.role. It would be tempting —
-- a typo'd 'Owner' silently denies access — but `_worker_role` is caller-supplied free text by design,
-- so constraining the column would break worker invitation. The trade is noted rather than made.

drop policy if exists "pmr_member_read" on public.pm_invoice_reviews;
create policy "pmr_member_read" on public.pm_invoice_reviews
  for select to authenticated
  using (
    exists (
      select 1 from public.business_entity_members m
       where m.entity_id = pm_invoice_reviews.entity_id
         and m.user_id = auth.uid()
         and m.active
         and m.role = any (array['owner'::text, 'admin'::text])
    )
    and exists (
      select 1 from public.participant_engagements pe
       where pe.entity_id = pm_invoice_reviews.entity_id
         and pe.participant_id = pm_invoice_reviews.participant_id
         and pe.status = 'active'::text
    )
  );

-- Assert what THIS migration guarantees: pmr_member_read carries the owner/admin gate.
--
-- An earlier version of this assertion also required pm_invoice_intake.pm_invoice_intake_entity_admin_all
-- and pm_payment_batches.pm_payment_batches_entity_admin to carry the same gate, and the
-- build-from-migrations gate rightly failed it: those two tables exist ONLY in production. No migration
-- on main creates them — their DDL lives on the unmerged feat/plan-management-intake-payments-statements
-- branch — so on a fresh build there is nothing to assert about. An assertion must verify what its own
-- migration establishes, not what unrelated objects happen to look like in one environment.
--
-- The sibling comparison that motivated this change is still checked, but only where those tables are
-- actually present, so it informs in production and stays silent on a fresh build.
do $$
declare v_qual text; v_sibling text;
begin
  select p.qual into v_qual
    from pg_policies p
   where p.schemaname = 'public' and p.tablename = 'pm_invoice_reviews'
     and p.policyname = 'pmr_member_read';
  if v_qual is null then
    raise exception 'pmr_member_read is missing from pm_invoice_reviews';
  end if;
  if not (v_qual ilike '%business_entity_members%'
          and v_qual ilike '%owner%' and v_qual ilike '%admin%') then
    raise exception 'pmr_member_read does not gate entity members on an owner/admin role: %', v_qual;
  end if;
  if not (v_qual ilike '%participant_engagements%' and v_qual ilike '%active%') then
    raise exception 'pmr_member_read lost its active-engagement check: %', v_qual;
  end if;

  -- Informational only: flag a sibling that is present but NOT owner/admin-gated.
  select string_agg(t.tablename || '.' || t.policyname, ', ' order by t.tablename)
    into v_sibling
    from (values ('pm_invoice_intake','pm_invoice_intake_entity_admin_all'),
                 ('pm_payment_batches','pm_payment_batches_entity_admin')) as t(tablename, policyname)
   where exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = t.tablename)
     and exists (select 1 from pg_policies p
                  where p.schemaname = 'public' and p.tablename = t.tablename
                    and p.policyname = t.policyname)
     and not exists (select 1 from pg_policies p
                      where p.schemaname = 'public' and p.tablename = t.tablename
                        and p.policyname = t.policyname
                        and p.qual ilike '%owner%' and p.qual ilike '%admin%');
  if v_sibling is not null then
    raise warning 'plan-management siblings present but not owner/admin-gated: %', v_sibling;
  end if;
end $$;
