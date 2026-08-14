-- Finish the job started in 20260814200000: name the real audience on READ policies too.
--
-- 11 permissive SELECT policies were declared `TO public` — every role, anon included — while none of
-- them admits anon:
--   * 7 gate on auth.uid() (6 childcare views + pm_invoice_reviews' entity-member + active-engagement
--     check). auth.uid() is NULL for anon, so each predicate yields NULL, which is not TRUE → denied.
--   * 3 gate on auth.role() = 'service_role', which an anon JWT never carries.
--   * 1 (family_verification_attempts "Service role only reads") is literally USING (false) — it denies
--     everyone. It is named for service_role because service_role reads by BYPASSING RLS, not by
--     satisfying a policy. The deny is deliberate and is preserved.
--
-- Same rationale as the write pass: this removes no access, it removes a misleading signal. A naive
-- reading of pg_policies — including the grant-derivation I wrote earlier today — treats `TO public` as
-- "anon belongs here" and hands anon privileges accordingly.
--
-- NOT TOUCHED, and deliberately so: subscription_plans.subscription_plans_read_all and
-- ndis_support_category_rules.ndis_category_rules_read. Both are declared {anon,authenticated} with
-- USING (true) — genuine public reference data (the logged-out pricing page reads subscription_plans).
-- They were already honest about their audience, which is why they are absent from the 11.
--
-- NET EFFECT ON THE GRANT SURFACE: anon's SELECT grants fall from 13 tables to exactly those 2. Every
-- other table becomes unreadable to anon at BOTH layers — no grant and no policy — instead of relying
-- on the predicate alone.

-- ---------------------------------------------------------------------------
-- 1. Tenant-scoped reads → authenticated
-- ---------------------------------------------------------------------------
drop policy if exists "view attendance" on public.childcare_attendance;
create policy "view attendance" on public.childcare_attendance
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "view bookings" on public.childcare_bookings;
create policy "view bookings" on public.childcare_bookings
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "view centres" on public.childcare_centres;
create policy "view centres" on public.childcare_centres
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "view enrolments" on public.childcare_enrolments;
create policy "view enrolments" on public.childcare_enrolments
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "view kiosks" on public.childcare_kiosk_devices;
create policy "view kiosks" on public.childcare_kiosk_devices
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "view rooms" on public.childcare_rooms;
create policy "view rooms" on public.childcare_rooms
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Plan-manager invoice reviews: readable by an active member of the entity that also holds an active
-- engagement with that participant. Expression preserved verbatim.
drop policy if exists "pmr_member_read" on public.pm_invoice_reviews;
create policy "pmr_member_read" on public.pm_invoice_reviews
  for select to authenticated
  using (
    exists (
      select 1 from public.business_entity_members m
       where m.entity_id = pm_invoice_reviews.entity_id
         and m.user_id = auth.uid()
         and m.active
    )
    and exists (
      select 1 from public.participant_engagements pe
       where pe.entity_id = pm_invoice_reviews.entity_id
         and pe.participant_id = pm_invoice_reviews.participant_id
         and pe.status = 'active'::text
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Service-role reads → service_role
-- ---------------------------------------------------------------------------
drop policy if exists "Service role can read send log" on public.email_send_log;
create policy "Service role can read send log" on public.email_send_log
  for select to service_role using (auth.role() = 'service_role'::text);

drop policy if exists "Service role can read tokens" on public.email_unsubscribe_tokens;
create policy "Service role can read tokens" on public.email_unsubscribe_tokens
  for select to service_role using (auth.role() = 'service_role'::text);

drop policy if exists "Service role can read suppressed emails" on public.suppressed_emails;
create policy "Service role can read suppressed emails" on public.suppressed_emails
  for select to service_role using (auth.role() = 'service_role'::text);

-- ---------------------------------------------------------------------------
-- 3. Deny-all read → keep denying, but say who it applies to
-- ---------------------------------------------------------------------------
-- USING (false) blocks every client role. service_role still reads by bypassing RLS entirely, which is
-- how the family-verify edge function works. Scoping to authenticated keeps the deny and stops the
-- policy advertising anon as a possible reader.
drop policy if exists "Service role only reads" on public.family_verification_attempts;
create policy "Service role only reads" on public.family_verification_attempts
  for select to authenticated using (false);

-- ---------------------------------------------------------------------------
-- 4. Re-derive anon's SELECT grants from the narrowed policy surface
-- ---------------------------------------------------------------------------
revoke select on all tables in schema public from anon;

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
  raise notice 'anon SELECT now granted on % relation(s), all policy-backed', v_granted;
end $$;

-- The two deliberate public-form INSERT grants are untouched by the SELECT revoke, but re-assert them
-- so this migration is self-contained if replayed alone.
grant insert on public.demo_requests                to anon;
grant insert on public.family_verification_attempts to anon;

-- ---------------------------------------------------------------------------
-- 5. Assert the end state: no permissive policy anywhere still says `TO public`
-- ---------------------------------------------------------------------------
do $$
declare v_bad text; v_anon_sel int;
begin
  select string_agg(tablename || '.' || policyname || ' (' || cmd || ')', ', ' order by tablename)
    into v_bad
    from pg_policies
   where schemaname = 'public' and permissive = 'PERMISSIVE' and 'public' = any(roles);
  if v_bad is not null then
    raise exception 'permissive policies still declared TO public: %', v_bad;
  end if;

  -- And anon may read only the genuine public reference tables.
  select count(*) into v_anon_sel
    from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'anon' and privilege_type = 'SELECT';
  if v_anon_sel <> 2 then
    raise exception
      'expected anon to retain SELECT on exactly 2 public reference tables (subscription_plans, ndis_support_category_rules), found %',
      v_anon_sel;
  end if;
end $$;
