-- 20261212121420_close_unused_definer_grants: SECURITY DEFINER functions with no client caller are closed to anon and
-- authenticated, and the functions the public pages, the worker app and user-JWT edge functions call stay open.
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   P  the 18 closed functions: anon, authenticated and PUBLIC hold no EXECUTE; service_role does
--   X  calling them as a client fails with insufficient_privilege: anon on the family token resolver and a retired
--      worker RPC, authenticated on the two cross-tenant readers (privacy complaints, unverified NDIS claims)
--   K  kept public by design: the Knowledge Hub feeds, the careers pages, the two policy helpers and every
--      worker_mobile_* RPC the /m app calls with the anon key stay anon-executable; the public feeds run as anon
--   E  the six RPCs edge functions call with the caller's JWT stay authenticated-executable

begin;

create temp table cu_fail (msg text) on commit drop;
create temp table cu_res (probe text) on commit drop;
grant insert, select on cu_fail, cu_res to anon, authenticated;

-- P
do $$
declare r record; n int := 0;
begin
  for r in
    select p.oid::regprocedure fn, p.oid
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.proname = any (array[
       'family_portal_user_from_token', 'worker_mobile_clock_in', 'worker_mobile_clock_out', 'worker_mobile_get_board',
       'worker_mobile_list_qualifications', 'privacy_obligations_due', 'unverified_price_claims',
       'resolve_engagement_classification', 'resolve_engagement_config', 'sah_price_cap', 'tenant_has_capability',
       'contractor_on_hold', 'resolve_invoice_provider', 'roc_version_for', 'add_business_days',
       'incident_notification_due', 'scanner_is_working', 'tenant_jurisdiction'])
  loop
    n := n + 1;
    insert into cu_res values ('P ' || r.fn);
    if has_function_privilege('anon', r.oid, 'EXECUTE') then insert into cu_fail values ('[P anon can run ' || r.fn || ']'); end if;
    if has_function_privilege('authenticated', r.oid, 'EXECUTE') then insert into cu_fail values ('[P authenticated can run ' || r.fn || ']'); end if;
    if not has_function_privilege('service_role', r.oid, 'EXECUTE') then insert into cu_fail values ('[P service_role lost ' || r.fn || ']'); end if;
    if exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = r.oid), acldefault('f', 0::oid)))
                where grantee = 0 and privilege_type = 'EXECUTE') then
      insert into cu_fail values ('[P PUBLIC can run ' || r.fn || ']');
    end if;
  end loop;
  if n <> 18 then insert into cu_fail values (format('[P expected 18 functions, found %s]', n)); end if;
end $$;

-- X: as anon
set local role anon;
do $$
begin
  begin
    perform public.family_portal_user_from_token('not-a-token');
    insert into cu_fail values ('[X anon ran family_portal_user_from_token]');
  exception when insufficient_privilege then insert into cu_res values ('X anon family token');
  end;
  begin
    perform public.worker_mobile_get_board('not-a-session');
    insert into cu_fail values ('[X anon ran worker_mobile_get_board]');
  exception when insufficient_privilege then insert into cu_res values ('X anon worker board');
  end;
end $$;
reset role;

-- X: as authenticated
set local role authenticated;
do $$
begin
  begin
    perform * from public.privacy_obligations_due('00000000-0000-0000-0000-0000000000b2'::uuid);
    insert into cu_fail values ('[X authenticated ran privacy_obligations_due]');
  exception when insufficient_privilege then insert into cu_res values ('X auth privacy obligations');
  end;
  begin
    perform * from public.unverified_price_claims('00000000-0000-0000-0000-0000000000b2'::uuid);
    insert into cu_fail values ('[X authenticated ran unverified_price_claims]');
  exception when insufficient_privilege then insert into cu_res values ('X auth unverified claims');
  end;
end $$;
reset role;

-- K
do $$
declare v text; f regprocedure;
begin
  foreach v in array array[
    'list_public_knowledge_articles', 'get_public_knowledge_article', 'knowledge_article_record_view',
    'public_careers', 'public_career_position', 'tenant_tz', 'upload_read_allowed',
    'worker_mobile_add_expense', 'worker_mobile_add_manual_timesheet', 'worker_mobile_add_qualification',
    'worker_mobile_add_unavailability', 'worker_mobile_answer_swap', 'worker_mobile_cancel_swap',
    'worker_mobile_chat_dm_mark_read', 'worker_mobile_chat_dm_send', 'worker_mobile_chat_dm_thread',
    'worker_mobile_chat_join', 'worker_mobile_chat_mark_read', 'worker_mobile_chat_messages',
    'worker_mobile_chat_overview', 'worker_mobile_chat_post', 'worker_mobile_check_in',
    'worker_mobile_complete_shift', 'worker_mobile_get_alerts', 'worker_mobile_get_brand',
    'worker_mobile_get_expenses', 'worker_mobile_get_leave', 'worker_mobile_get_leave_basis',
    'worker_mobile_get_messages', 'worker_mobile_get_offers', 'worker_mobile_get_offers_detail',
    'worker_mobile_get_pay_context', 'worker_mobile_get_pay_settings', 'worker_mobile_get_payment_summaries',
    'worker_mobile_get_payslip_detail', 'worker_mobile_get_payslips', 'worker_mobile_get_profile',
    'worker_mobile_get_readiness', 'worker_mobile_get_recent_accepts', 'worker_mobile_get_roster_week',
    'worker_mobile_get_self', 'worker_mobile_get_shift', 'worker_mobile_get_swaps',
    'worker_mobile_get_tax_declaration', 'worker_mobile_get_threads', 'worker_mobile_get_threads_detail',
    'worker_mobile_get_timesheet_week', 'worker_mobile_get_today_shifts', 'worker_mobile_get_unavailability',
    'worker_mobile_get_upcoming', 'worker_mobile_get_work_board', 'worker_mobile_invite_preview',
    'worker_mobile_kb_acknowledge', 'worker_mobile_kb_library', 'worker_mobile_request_leave',
    'worker_mobile_request_profile_change', 'worker_mobile_request_swap', 'worker_mobile_respond_offer',
    'worker_mobile_save_onboarding', 'worker_mobile_send_message', 'worker_mobile_set_voluntary_super',
    'worker_mobile_submit_onboarding', 'worker_mobile_submit_tax_declaration', 'worker_mobile_swap_colleagues',
    'worker_mobile_swap_return_options', 'worker_mobile_update_contact', 'worker_mobile_update_details',
    'worker_mobile_validate_session']
  loop
    insert into cu_res values ('K ' || v);
    select p.oid::regprocedure into f from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.proname = v limit 1;
    if f is null then
      insert into cu_fail values ('[K missing ' || v || ']');
    elsif not has_function_privilege('anon', f, 'EXECUTE') then
      insert into cu_fail values ('[K anon lost ' || v || ']');
    end if;
  end loop;
end $$;

-- K: the public feeds still run as anon (any error other than a privilege error is fine here)
set local role anon;
do $$
begin
  begin
    perform * from public.list_public_knowledge_articles(null, null, 1);
    insert into cu_res values ('K anon knowledge feed runs');
  exception when insufficient_privilege then insert into cu_fail values ('[K anon refused list_public_knowledge_articles]');
            when others then insert into cu_res values ('K anon knowledge feed runs');
  end;
  begin
    perform public.public_careers(null);
    insert into cu_res values ('K anon careers runs');
  exception when insufficient_privilege then insert into cu_fail values ('[K anon refused public_careers]');
            when others then insert into cu_res values ('K anon careers runs');
  end;
end $$;
reset role;

-- E
do $$
declare v text; f regprocedure;
begin
  foreach v in array array['_caller_delivery_entity', 'auditor_open_worker_document', 'mportal_document_access',
                           'mportal_request_statement_resend', 'refer_provider_subcontractor', 'save_pm_intake_extraction']
  loop
    insert into cu_res values ('E ' || v);
    select p.oid::regprocedure into f from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.proname = v limit 1;
    if f is null then
      insert into cu_fail values ('[E missing ' || v || ']');
    elsif not has_function_privilege('authenticated', f, 'EXECUTE') then
      insert into cu_fail values ('[E authenticated lost ' || v || ']');
    end if;
  end loop;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from cu_res;
  for r in select msg from cu_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 98 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[close_unused_definer_grants_regression.sql:165 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'close unused definer grants regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'close unused definer grants regression PASS (% probes: P, X, K, E)', v_n;
end $$;

rollback;
