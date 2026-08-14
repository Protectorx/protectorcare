-- Make every write policy's STATED audience match its ACTUAL audience.
--
-- 22 permissive write policies in `public` were declared `TO public`, which in Postgres means every
-- role — anon included. None of them actually admits anon, because each gates on something anon
-- cannot satisfy:
--   * 16 gate on `tenant_id = get_user_tenant_id(auth.uid())`. For anon auth.uid() is NULL, so the
--     comparison evaluates to NULL, which is not TRUE, so the policy denies.
--   * 6 gate on `auth.role() = 'service_role'`, which an anon JWT never carries.
-- So this migration does not remove any access that exists today. It is hygiene, and specifically it
-- removes a TRAP.
--
-- WHY THE TRAP MATTERS. Earlier today, while codifying table grants, I derived anon's privileges from
-- the policy surface — reasoning that a policy naming anon indicates intent. That silently took anon
-- from INSERT on 2 tables to INSERT/UPDATE/DELETE on 20/17/15, because these `TO public` policies read
-- as "anon is allowed here" when they mean nothing of the kind. It was caught and reverted before
-- commit, but the next person (or the next script) reading `pg_policies` will draw the same wrong
-- conclusion. A policy should say who it is for.
--
-- Behaviour is preserved exactly: same command, same USING, same WITH CHECK; only the role list
-- narrows from `public` to the role that can actually satisfy the expression. For a FOR ALL policy
-- with no WITH CHECK, the omission is preserved too — Postgres then reuses USING as the check, which
-- is what these already do.
--
-- LEFT ALONE DELIBERATELY: demo_requests and family_verification_attempts, whose INSERT policies name
-- {anon,authenticated} with CHECK true. Those are the two intentional anonymous-write flows recorded
-- in 20260718120000_least_privilege_hardening.sql (public demo form + family verification, the latter
-- rate-limited by trigger), and they are the only two tables anon holds an INSERT grant on.

-- ---------------------------------------------------------------------------
-- 1. Tenant-scoped policies → authenticated
-- ---------------------------------------------------------------------------
drop policy if exists "Tenant isolation" on public.activities;
create policy "Tenant isolation" on public.activities
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "Tenant isolation" on public.file_attachments;
create policy "Tenant isolation" on public.file_attachments
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "Tenant isolation" on public.partners;
create policy "Tenant isolation" on public.partners
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "Tenant isolation" on public.record_messages;
create policy "Tenant isolation" on public.record_messages
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "Tenant members access worker mapping" on public.schads_worker_mapping;
create policy "Tenant members access worker mapping" on public.schads_worker_mapping
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

-- USING only, no WITH CHECK — preserved verbatim so FOR ALL keeps reusing USING as the check.
drop policy if exists "tenant_isolation_print_jobs" on public.print_jobs;
create policy "tenant_isolation_print_jobs" on public.print_jobs
  for all to authenticated
  using (tenant_id = (select p.tenant_id from public.profiles p where p.id = auth.uid()));

drop policy if exists "tenant_isolation_printer_settings" on public.tenant_printer_settings;
create policy "tenant_isolation_printer_settings" on public.tenant_printer_settings
  for all to authenticated
  using (tenant_id = (select p.tenant_id from public.profiles p where p.id = auth.uid()));

drop policy if exists "ssc_staff_all" on public.subcontractor_shift_claims;
create policy "ssc_staff_all" on public.subcontractor_shift_claims
  for all to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::public.app_role)
      or public.has_role(auth.uid(), 'company_admin'::public.app_role)
      or public.has_role(auth.uid(), 'platform_admin'::public.app_role))
  )
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::public.app_role)
      or public.has_role(auth.uid(), 'company_admin'::public.app_role)
      or public.has_role(auth.uid(), 'platform_admin'::public.app_role))
  );

-- ---------------------------------------------------------------------------
-- 2. Childcare tables → authenticated (role list only; scope logic untouched)
-- ---------------------------------------------------------------------------
drop policy if exists "insert attendance" on public.childcare_attendance;
create policy "insert attendance" on public.childcare_attendance
  for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "update attendance" on public.childcare_attendance;
create policy "update attendance" on public.childcare_attendance
  for update to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists "delete attendance" on public.childcare_attendance;
create policy "delete attendance" on public.childcare_attendance
  for delete to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_childcare_manager(auth.uid()));

drop policy if exists "manage bookings" on public.childcare_bookings;
create policy "manage bookings" on public.childcare_bookings
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_childcare_manager(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and public.is_childcare_manager(auth.uid()));

drop policy if exists "manage centres" on public.childcare_centres;
create policy "manage centres" on public.childcare_centres
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_childcare_manager(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and public.is_childcare_manager(auth.uid()));

drop policy if exists "manage enrolments" on public.childcare_enrolments;
create policy "manage enrolments" on public.childcare_enrolments
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_childcare_manager(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and public.is_childcare_manager(auth.uid()));

drop policy if exists "manage kiosks" on public.childcare_kiosk_devices;
create policy "manage kiosks" on public.childcare_kiosk_devices
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_childcare_manager(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and public.is_childcare_manager(auth.uid()));

drop policy if exists "manage rooms" on public.childcare_rooms;
create policy "manage rooms" on public.childcare_rooms
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_childcare_manager(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and public.is_childcare_manager(auth.uid()));

-- ---------------------------------------------------------------------------
-- 3. Service-role-only policies → service_role
-- ---------------------------------------------------------------------------
-- These already tested `auth.role() = 'service_role'`, so no other role ever passed them. Naming the
-- role makes that self-evident instead of implying every role may try. The original expression is
-- KEPT rather than collapsed to `true`: narrowing the role list and preserving the predicate is
-- provably behaviour-neutral, whereas replacing the predicate would rely on my assumption that
-- PostgREST's DB role and the JWT's `role` claim can never diverge.
drop policy if exists "Service role can insert send log" on public.email_send_log;
create policy "Service role can insert send log" on public.email_send_log
  for insert to service_role with check (auth.role() = 'service_role'::text);

drop policy if exists "Service role can update send log" on public.email_send_log;
create policy "Service role can update send log" on public.email_send_log
  for update to service_role
  using (auth.role() = 'service_role'::text)
  with check (auth.role() = 'service_role'::text);

drop policy if exists "Service role can manage send state" on public.email_send_state;
create policy "Service role can manage send state" on public.email_send_state
  for all to service_role
  using (auth.role() = 'service_role'::text)
  with check (auth.role() = 'service_role'::text);

drop policy if exists "Service role can insert tokens" on public.email_unsubscribe_tokens;
create policy "Service role can insert tokens" on public.email_unsubscribe_tokens
  for insert to service_role with check (auth.role() = 'service_role'::text);

drop policy if exists "Service role can mark tokens as used" on public.email_unsubscribe_tokens;
create policy "Service role can mark tokens as used" on public.email_unsubscribe_tokens
  for update to service_role
  using (auth.role() = 'service_role'::text)
  with check (auth.role() = 'service_role'::text);

drop policy if exists "Service role can insert suppressed emails" on public.suppressed_emails;
create policy "Service role can insert suppressed emails" on public.suppressed_emails
  for insert to service_role with check (auth.role() = 'service_role'::text);

-- ---------------------------------------------------------------------------
-- 4. Re-derive anon's SELECT grants from the narrowed policy surface
-- ---------------------------------------------------------------------------
-- 20260814180000 set anon's read grants by deriving them from policies naming anon/`public`. Those
-- `TO public` policies are exactly what section 1-3 just narrowed, so ~18 of anon's 22 SELECT grants
-- no longer have a policy behind them. They are harmless (RLS denies anyway) but they would leave the
-- grant surface out of step with the policy surface, which is the confusion this whole pass removes.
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

-- The two deliberate public-form INSERT grants are unaffected by the SELECT revoke above, but
-- re-assert them so this migration is self-contained if replayed independently.
grant insert on public.demo_requests                to anon;
grant insert on public.family_verification_attempts to anon;

-- ---------------------------------------------------------------------------
-- 5. Assert the invariant this migration establishes
-- ---------------------------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(tablename || '.' || policyname || ' (' || cmd || ')', ', ' order by tablename)
    into v_bad
    from pg_policies
   where schemaname = 'public'
     and permissive = 'PERMISSIVE'
     and cmd in ('INSERT','UPDATE','DELETE','ALL')
     and ('anon' = any(roles) or 'public' = any(roles))
     -- the two deliberate anonymous-write flows
     and tablename not in ('demo_requests','family_verification_attempts');
  if v_bad is not null then
    raise exception
      'a permissive write policy still targets anon/public outside the two intended public-form tables: %',
      v_bad;
  end if;
end $$;
