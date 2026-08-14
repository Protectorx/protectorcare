-- Gate pm_invoice_reviews entity-side reads on the member's ROLE, matching its money siblings.
--
-- Found in the predicate audit of 2026-08-14. business_entity_members carries a `role` column, and the
-- two sibling plan-management money tables both require an entity owner/admin:
--
--   pm_invoice_intake.pm_invoice_intake_entity_admin_all  -> m.active AND m.role IN ('owner','admin')
--   pm_payment_batches.pm_payment_batches_entity_admin    -> m.active AND m.role IN ('owner','admin')
--   pm_invoice_reviews.pmr_member_read                    -> m.active            (no role gate)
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

-- Assert the three plan-management money tables now agree on the entity-side role gate.
do $$
declare v_missing text;
begin
  select string_agg(t.tablename || '.' || t.policyname, ', ' order by t.tablename)
    into v_missing
    from (values
            ('pm_invoice_reviews','pmr_member_read'),
            ('pm_invoice_intake','pm_invoice_intake_entity_admin_all'),
            ('pm_payment_batches','pm_payment_batches_entity_admin')
         ) as t(tablename, policyname)
   where not exists (
     select 1 from pg_policies p
      where p.schemaname = 'public'
        and p.tablename = t.tablename
        and p.policyname = t.policyname
        and p.qual ilike '%business_entity_members%'
        and p.qual ilike '%role%'
        and (p.qual ilike '%owner%' and p.qual ilike '%admin%')
   );
  if v_missing is not null then
    raise exception
      'these plan-management policies no longer gate entity members on an owner/admin role: %',
      v_missing;
  end if;
end $$;
