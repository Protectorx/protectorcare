-- Security catalogue gate: the whole-schema checks of src/test/security-definer-guard.test.ts, run on the database CI
-- builds from this branch's own migrations. That test only ever ran against the remote ci-test project, which never
-- sees a pull request's migrations (and is now paused). Everything is rolled back.
--
-- Pins:
--   A  no SECURITY DEFINER function or procedure in public (trigger functions aside) is executable by anon, unless
--      its name is on the anon_definer allowlist below
--   S  every name on that allowlist still is one (a stale entry fails: a closed function left on the list could be
--      granted back by mistake, as family_portal_user_from_token once was, and the gate would not notice)
--   R  every table in public has row level security enabled (the ensure_rls event trigger turns it on for a new table;
--      this catches a table it is later turned off on, and any table if the trigger goes)
--   W  every RLS table in public carries the auditor read-only write-block (_tables_missing_auditor_block(): the
--      trg_auditor_read_only trigger or the three RESTRICTIVE auditor_no_* policies, and no PERMISSIVE auditor-block
--      policy), unless it is on the auditor_writable allowlist below; stale entries fail. This was R4e in
--      restrictive_auditor_policies_regression.sql, which ran after its own fixture had called
--      _attach_auditor_write_block() and so put the trigger back on any table that had lost it
--   T  no PERMISSIVE INSERT / UPDATE / DELETE / ALL policy in public has a USING or WITH CHECK of `true`, unless it
--      applies to service_role alone or is on the permissive_true_write allowlist below (empty; stale entries fail)
--   C  controls, planted after the checks above and rolled back: an anon-executable definer function and procedure, a
--      table without RLS, an RLS table with no auditor block and a `true` write policy are each caught; a definer
--      trigger function, a table with RLS, a table blocked by trigger or by policies, a service_role-only `true`
--      policy and a scoped one are not (so no check can pass by being broken)
--
-- Already pinned by other suites, so not repeated here:
--   - the write-tie helpers ref_in_tenant, ref_in_tenant_of and person_in_tenant_scope are not anon-executable:
--     cross_tenant_write_ties_regression.sql C4 and C6
--   - the anon-executable functions 20261212121420 kept open stay open: close_unused_definer_grants_regression.sql K
--
-- The allowlists live in this file only. src/test/security-definer-guard.test.ts (the remote suite) reads them from
-- between the /* allowlist:<name>:begin */ and /* allowlist:<name>:end */ markers, so there is no second copy to keep
-- in step. Add an entry only with a written justification beside it; for anon_definer, record it in
-- docs/security/security-definer-triage.md as well.

begin;

create temp table cg_fail (msg text) on commit drop;
create temp table cg_res (probe text) on commit drop;
create temp table cg_allow (list text, entry text, primary key (list, entry)) on commit drop;

insert into cg_allow (list, entry)
select 'anon_definer', x from unnest(array[
  /* allowlist:anon_definer:begin */
  -- Public Knowledge Hub feeds: return only whitelisted columns of published public articles (no PII, nothing
  -- tenant-internal); the beacon counts a view of a published article, rate-limited per client IP.
  'list_public_knowledge_articles',
  'get_public_knowledge_article',
  'knowledge_article_record_view',
  -- Public careers pages: published positions only (owner decision, 20261001010000).
  'public_careers',
  'public_career_position',
  -- Policy-context helpers evaluated under whichever role reads: tenant_tz inside RLS and trigger expressions,
  -- upload_read_allowed as the storage quarantine read gate. Read-only; nothing beyond what the calling policy scopes.
  'tenant_tz',
  'upload_read_allowed',
  -- The /m worker app's RPCs: called with the anon key and a PIN session token, which each validates (directly or
  -- through _worker_mobile_space_guard). Sorted one by one in the 12 Dec 2026 advisor re-sort.
  'worker_mobile_add_expense',
  'worker_mobile_add_manual_timesheet',
  'worker_mobile_add_qualification',
  'worker_mobile_add_unavailability',
  'worker_mobile_answer_swap',
  'worker_mobile_cancel_swap',
  'worker_mobile_chat_dm_mark_read',
  'worker_mobile_chat_dm_send',
  'worker_mobile_chat_dm_thread',
  'worker_mobile_chat_join',
  'worker_mobile_chat_mark_read',
  'worker_mobile_chat_messages',
  'worker_mobile_chat_overview',
  'worker_mobile_chat_post',
  'worker_mobile_check_in',
  'worker_mobile_complete_shift',
  'worker_mobile_get_alerts',
  'worker_mobile_get_brand',
  -- Q15 (20261224152600): the current approved risk assessments of the client of a shift of the session's worker.
  'worker_mobile_get_client_risks',
  'worker_mobile_get_expenses',
  -- Forms on one of the worker's own shifts (20261223120500, board task P01): published forms of the session's
  -- organisation, and filing an answered form about that shift's client; the session token is validated first.
  'worker_mobile_get_forms',
  'worker_mobile_get_leave',
  'worker_mobile_get_leave_basis',
  'worker_mobile_get_messages',
  'worker_mobile_get_offers',
  'worker_mobile_get_offers_detail',
  'worker_mobile_get_pay_context',
  'worker_mobile_get_pay_settings',
  'worker_mobile_get_payment_summaries',
  'worker_mobile_get_payslip_detail',
  'worker_mobile_get_payslips',
  'worker_mobile_get_profile',
  'worker_mobile_get_readiness',
  'worker_mobile_get_recent_accepts',
  'worker_mobile_get_roster_week',
  'worker_mobile_get_self',
  'worker_mobile_get_shift',
  'worker_mobile_get_swaps',
  'worker_mobile_get_tax_declaration',
  'worker_mobile_get_threads',
  'worker_mobile_get_threads_detail',
  'worker_mobile_get_timesheet_week',
  'worker_mobile_get_today_shifts',
  'worker_mobile_get_unavailability',
  'worker_mobile_get_upcoming',
  'worker_mobile_get_work_board',
  'worker_mobile_get_telehealth',   -- P11: the link of one of the session worker's own shifts, read-only
  'worker_mobile_invite_preview',
  'worker_mobile_kb_acknowledge',
  'worker_mobile_kb_library',
  'worker_mobile_report_absence',   -- P06: the worker's own rostered shift only, re-checked under the row lock
  -- P03 observation charts (20261224000400): the client's active charts and last readings, and recording the shift's
  -- readings; both resolve the session's worker and allow only a shift of theirs that they are checked in to today.
  'worker_mobile_observation_chart',
  'worker_mobile_record_observations',
  'worker_mobile_request_leave',
  'worker_mobile_request_profile_change',
  'worker_mobile_request_swap',
  'worker_mobile_respond_offer',
  'worker_mobile_save_onboarding',
  'worker_mobile_send_message',
  'worker_mobile_set_voluntary_super',
  'worker_mobile_submit_form',   -- see worker_mobile_get_forms
  'worker_mobile_submit_onboarding',
  'worker_mobile_submit_tax_declaration',
  -- Q08 (20261224102400): submits the session's own worker's week; validates the PIN session first.
  'worker_mobile_submit_timesheet',
  'worker_mobile_swap_colleagues',
  'worker_mobile_swap_return_options',
  'worker_mobile_update_contact',
  'worker_mobile_update_details',
  'worker_mobile_validate_session'
  /* allowlist:anon_definer:end */
]::text[]) x;

-- Tables an auditor may write. Adding one means "an auditor may write this table": justify it.
insert into cg_allow (list, entry)
select 'auditor_writable', x from unnest(array[
  /* allowlist:auditor_writable:begin */
  'audit_logs',             -- app-wide view/action logging (logAudit runs for every user)
  'audit_results',          -- the auditor records their own audit outcome
  'audit_section_reviews',  -- the auditor's per-section findings
  'auditor_assignments'     -- assignment lifecycle (admin-managed; no permissive auditor write)
  /* allowlist:auditor_writable:end */
]::text[]) x;

-- Entries are '<table>:<policy name>', the name as pg_policies shows it (cut at 63 characters).
insert into cg_allow (list, entry)
select 'permissive_true_write', x from unnest(array[
  /* allowlist:permissive_true_write:begin */
  /* allowlist:permissive_true_write:end */
]::text[]) x;

-- The checks' queries, shared by the whole-schema checks and the controls.
-- A: SECURITY DEFINER functions and procedures in public that anon can execute (through PUBLIC as well), trigger
-- functions aside. prorettype is used rather than pg_get_function_result(), which is NULL for a procedure.
create function pg_temp.cg_anon_definer() returns table (name text) language sql stable as $f$
  select distinct p.proname::text
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.prosecdef
     and has_function_privilege('anon', p.oid, 'EXECUTE')
     and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
$f$;

-- R: tables in public (plain or partitioned) without row level security.
create function pg_temp.cg_rls_off() returns table (name text) language sql stable as $f$
  select c.relname::text
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity
$f$;

-- W: RLS tables in public without the auditor write-block, by the helper the migrations keep current (20261029110000)
-- and restrictive_auditor_policies_regression.sql R4a-R4d test.
create function pg_temp.cg_auditor_unblocked() returns table (name text) language sql stable as $f$
  select m.tablename::text from public._tables_missing_auditor_block() m
$f$;

-- T: PERMISSIVE write policies in public with a literal `true` USING or WITH CHECK, unless for service_role alone.
create function pg_temp.cg_true_writes() returns table (entry text, cmd text) language sql stable as $f$
  select p.tablename::text || ':' || p.policyname::text, p.cmd::text
    from pg_policies p
   where p.schemaname = 'public'
     and p.permissive = 'PERMISSIVE'
     and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
     and (coalesce(p.qual, '') = 'true' or coalesce(p.with_check, '') = 'true')
     and p.roles <> '{service_role}'::name[]
$f$;

-- A, S, R, W, T over the whole schema, before anything is planted
do $$
declare
  v_txt text;
begin
  select string_agg(a.name, ', ' order by a.name) into v_txt
    from pg_temp.cg_anon_definer() a
   where not exists (select 1 from cg_allow l where l.list = 'anon_definer' and l.entry = a.name);
  insert into cg_res values ('A');
  if v_txt is not null then
    insert into cg_fail values (format('[A SECURITY DEFINER functions anon can execute, not on the allowlist: %s. Revoke EXECUTE from anon and PUBLIC, or add the name to the anon_definer allowlist with a written justification]', v_txt));
  end if;

  select string_agg(l.entry, ', ' order by l.entry) into v_txt
    from cg_allow l
   where l.list = 'anon_definer'
     and not exists (select 1 from pg_temp.cg_anon_definer() a where a.name = l.entry);
  insert into cg_res values ('S anon_definer');
  if v_txt is not null then
    insert into cg_fail values (format('[S on the anon_definer allowlist but not an anon-executable SECURITY DEFINER function: %s. Remove the stale entries]', v_txt));
  end if;

  select string_agg(r.name, ', ' order by r.name) into v_txt from pg_temp.cg_rls_off() r;
  insert into cg_res values ('R');
  if v_txt is not null then
    insert into cg_fail values (format('[R tables in public with row level security disabled: %s. Enable it and add the policies]', v_txt));
  end if;

  select string_agg(w.name, ', ' order by w.name) into v_txt
    from pg_temp.cg_auditor_unblocked() w
   where not exists (select 1 from cg_allow l where l.list = 'auditor_writable' and l.entry = w.name);
  insert into cg_res values ('W');
  if v_txt is not null then
    insert into cg_fail values (format('[W RLS tables an auditor can still write (neither the trg_auditor_read_only trigger nor the three RESTRICTIVE auditor_no_* policies, or a PERMISSIVE auditor-block policy): %s. End the migration that creates the table with select public._attach_auditor_write_block(); or add the RESTRICTIVE policies; or, if the auditor really writes it, add it to the auditor_writable allowlist with a justification]', v_txt));
  end if;

  select string_agg(l.entry, ', ' order by l.entry) into v_txt
    from cg_allow l
   where l.list = 'auditor_writable'
     and not exists (select 1 from pg_temp.cg_auditor_unblocked() w where w.name = l.entry);
  insert into cg_res values ('S auditor_writable');
  if v_txt is not null then
    insert into cg_fail values (format('[S on the auditor_writable allowlist but blocked for auditors (or gone): %s. Remove the stale entries]', v_txt));
  end if;

  select string_agg(t.entry || ' (' || t.cmd || ')', ', ' order by t.entry) into v_txt
    from pg_temp.cg_true_writes() t
   where not exists (select 1 from cg_allow l where l.list = 'permissive_true_write' and l.entry = t.entry);
  insert into cg_res values ('T');
  if v_txt is not null then
    insert into cg_fail values (format('[T PERMISSIVE write policies with USING or WITH CHECK (true): %s. Use a scoped predicate, or add <table>:<policy> to the permissive_true_write allowlist with a written justification]', v_txt));
  end if;

  select string_agg(l.entry, ', ' order by l.entry) into v_txt
    from cg_allow l
   where l.list = 'permissive_true_write'
     and not exists (select 1 from pg_temp.cg_true_writes() t where t.entry = l.entry);
  insert into cg_res values ('S permissive_true_write');
  if v_txt is not null then
    insert into cg_fail values (format('[S on the permissive_true_write allowlist but no such policy: %s. Remove the stale entries]', v_txt));
  end if;
end $$;

-- C: controls. Planted after the whole-schema checks, so they never show up there; rolled back with the suite.
create function public.cg_probe_definer() returns int language sql security definer set search_path = '' as $f$ select 1 $f$;
create procedure public.cg_probe_definer_proc() language plpgsql security definer set search_path = '' as $f$ begin null; end $f$;
create function public.cg_probe_definer_trg() returns trigger language plpgsql security definer set search_path = '' as $f$ begin return new; end $f$;
grant execute on function public.cg_probe_definer(), public.cg_probe_definer_trg() to anon;
grant execute on procedure public.cg_probe_definer_proc() to anon;
create table public.cg_probe_no_rls (id int primary key);
-- the ensure_rls event trigger (20260718149000) has just turned RLS on, as for every new table: switch it off
alter table public.cg_probe_no_rls disable row level security;
create table public.cg_probe_rls (id int primary key);
alter table public.cg_probe_rls enable row level security;
create policy cg_probe_true_insert on public.cg_probe_rls for insert to authenticated with check (true);
create policy cg_probe_true_service on public.cg_probe_rls for update to service_role using (true) with check (true);
create policy cg_probe_scoped on public.cg_probe_rls for delete to authenticated using (id > 0);
create table public.cg_probe_trg (id int primary key);
create trigger trg_auditor_read_only before insert or update or delete or truncate on public.cg_probe_trg
  for each statement execute function public.tg_block_auditor_writes();
create table public.cg_probe_pol (id int primary key);
create policy auditor_no_insert on public.cg_probe_pol as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.cg_probe_pol as restrictive for update to authenticated using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.cg_probe_pol as restrictive for delete to authenticated using (not public.current_user_is_auditor());

do $$
begin
  insert into cg_res values ('C definer');
  if not exists (select 1 from pg_temp.cg_anon_definer() a where a.name = 'cg_probe_definer') then
    insert into cg_fail values ('[C an anon-executable SECURITY DEFINER function was not caught]');
  end if;
  insert into cg_res values ('C procedure');
  if not exists (select 1 from pg_temp.cg_anon_definer() a where a.name = 'cg_probe_definer_proc') then
    insert into cg_fail values ('[C an anon-executable SECURITY DEFINER procedure was not caught]');
  end if;
  insert into cg_res values ('C trigger');
  if exists (select 1 from pg_temp.cg_anon_definer() a where a.name = 'cg_probe_definer_trg') then
    insert into cg_fail values ('[C a SECURITY DEFINER trigger function was reported]');
  end if;
  revoke execute on function public.cg_probe_definer() from anon, public;
  insert into cg_res values ('C revoked');
  if exists (select 1 from pg_temp.cg_anon_definer() a where a.name = 'cg_probe_definer') then
    insert into cg_fail values ('[C a definer function anon cannot execute was reported]');
  end if;

  insert into cg_res values ('C no rls');
  if not exists (select 1 from pg_temp.cg_rls_off() r where r.name = 'cg_probe_no_rls') then
    insert into cg_fail values ('[C a table without row level security was not caught]');
  end if;
  insert into cg_res values ('C rls');
  if exists (select 1 from pg_temp.cg_rls_off() r where r.name = 'cg_probe_rls') then
    insert into cg_fail values ('[C a table with row level security was reported]');
  end if;

  insert into cg_res values ('C unblocked');
  if not exists (select 1 from pg_temp.cg_auditor_unblocked() w where w.name = 'cg_probe_rls') then
    insert into cg_fail values ('[C an RLS table with no auditor write-block was not caught]');
  end if;
  insert into cg_res values ('C blocked by trigger');
  if exists (select 1 from pg_temp.cg_auditor_unblocked() w where w.name = 'cg_probe_trg') then
    insert into cg_fail values ('[C a table with the trg_auditor_read_only trigger was reported]');
  end if;
  insert into cg_res values ('C blocked by policies');
  if exists (select 1 from pg_temp.cg_auditor_unblocked() w where w.name = 'cg_probe_pol') then
    insert into cg_fail values ('[C a table with the three RESTRICTIVE auditor_no_* policies was reported]');
  end if;

  insert into cg_res values ('C true insert');
  if not exists (select 1 from pg_temp.cg_true_writes() t where t.entry = 'cg_probe_rls:cg_probe_true_insert') then
    insert into cg_fail values ('[C a PERMISSIVE insert policy WITH CHECK (true) was not caught]');
  end if;
  insert into cg_res values ('C true service');
  if exists (select 1 from pg_temp.cg_true_writes() t where t.entry = 'cg_probe_rls:cg_probe_true_service') then
    insert into cg_fail values ('[C a service_role-only true policy was reported]');
  end if;
  insert into cg_res values ('C scoped');
  if exists (select 1 from pg_temp.cg_true_writes() t where t.entry = 'cg_probe_rls:cg_probe_scoped') then
    insert into cg_fail values ('[C a scoped write policy was reported]');
  end if;
end $$;

-- report: every failure recorded above, through one NULL-safe accumulator
do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from cg_res;
  for r in select msg from cg_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[security_catalogue_gate_regression.sql:322 failure (message had a NULL part)]');
  end loop;
  if v_n is null or v_n < 19 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[security_catalogue_gate_regression.sql:325 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'security catalogue gate regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'security catalogue gate regression PASS (% probes: A, S, R, W, T, C)', v_n;
end $$;

rollback;
