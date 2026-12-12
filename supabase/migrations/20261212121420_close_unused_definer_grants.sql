-- Close client access to SECURITY DEFINER functions that no client calls.
--
-- Source: the prod security advisors (anon_security_definer_function_executable,
-- authenticated_security_definer_function_executable) re-reviewed on 12 Dec 2026 against every caller in the repo:
-- src/ (supabase.rpc names), every edge function (and whether it calls with the user's JWT or the service role),
-- RLS policy expressions, and the bodies of non-definer functions (a definer helper called from invoker code keeps
-- its client grant). Full sort: docs/security/security-definer-triage.md, "Advisor re-sort (12 Dec 2026)".
--
-- Every function below has NO client caller. Most read by a caller-supplied id with no check on who is asking, so
-- the grant is not only dead, it is a cross-tenant read:
--   privacy_obligations_due(_tenant)   another tenant's open privacy complaints and breach descriptions
--   unverified_price_claims(_tenant)   another tenant's unverified NDIS claim lines and amounts
--   resolve_engagement_classification / resolve_engagement_config(_care_plan_id)   any care plan's classification
--   sah_price_cap, tenant_has_capability, contractor_on_hold, resolve_invoice_provider, roc_version_for
--
-- family_portal_user_from_token is called only by the family-portal-chat / -data / -feedback edge functions with the
-- service-role client. 20260718150000 revoked it from anon and authenticated; 20260930020100 re-created it and
-- granted both back. This revokes them again.
--
-- worker_mobile_clock_in / clock_out / get_board / list_qualifications: the worker app (/m) moved to
-- worker_mobile_check_in, worker_mobile_complete_shift, worker_mobile_get_work_board and the profile RPCs; nothing
-- calls these four. Their bodies still validate the session token, so this is surface reduction, not a fix.
--
-- Server code is unaffected: other SECURITY DEFINER functions run as their owner, cron runs as postgres, and the
-- edge functions that use these call with the service role, which keeps EXECUTE.
-- Idempotent: revokes and grants are re-stated; the closing block asserts the end state.

revoke all on function public.family_portal_user_from_token(text)                                   from public, anon, authenticated;
revoke all on function public.worker_mobile_clock_in(text, uuid, double precision, double precision) from public, anon, authenticated;
revoke all on function public.worker_mobile_clock_out(text, uuid, double precision, double precision, text) from public, anon, authenticated;
revoke all on function public.worker_mobile_get_board(text)                                         from public, anon, authenticated;
revoke all on function public.worker_mobile_list_qualifications(text)                               from public, anon, authenticated;

revoke all on function public.privacy_obligations_due(uuid)                                         from public, anon, authenticated;
revoke all on function public.unverified_price_claims(uuid)                                         from public, anon, authenticated;
revoke all on function public.resolve_engagement_classification(uuid, date)                        from public, anon, authenticated;
revoke all on function public.resolve_engagement_config(uuid, date)                                 from public, anon, authenticated;
revoke all on function public.sah_price_cap(uuid, text, date)                                       from public, anon, authenticated;
revoke all on function public.tenant_has_capability(uuid, text)                                     from public, anon, authenticated;
revoke all on function public.contractor_on_hold(uuid)                                              from public, anon, authenticated;
revoke all on function public.resolve_invoice_provider(uuid)                                        from public, anon, authenticated;
revoke all on function public.roc_version_for(uuid, date)                                           from public, anon, authenticated;
revoke all on function public.add_business_days(timestamptz, integer, text)                         from public, anon, authenticated;
revoke all on function public.incident_notification_due(timestamptz, uuid, text, smallint)          from public, anon, authenticated;
revoke all on function public.scanner_is_working(text, interval)                                    from public, anon, authenticated;
revoke all on function public.tenant_jurisdiction(uuid)                                             from public, anon, authenticated;

grant execute on function public.family_portal_user_from_token(text)                                   to service_role;
grant execute on function public.worker_mobile_clock_in(text, uuid, double precision, double precision) to service_role;
grant execute on function public.worker_mobile_clock_out(text, uuid, double precision, double precision, text) to service_role;
grant execute on function public.worker_mobile_get_board(text)                                         to service_role;
grant execute on function public.worker_mobile_list_qualifications(text)                               to service_role;
grant execute on function public.privacy_obligations_due(uuid)                                         to service_role;
grant execute on function public.unverified_price_claims(uuid)                                         to service_role;
grant execute on function public.resolve_engagement_classification(uuid, date)                        to service_role;
grant execute on function public.resolve_engagement_config(uuid, date)                                 to service_role;
grant execute on function public.sah_price_cap(uuid, text, date)                                       to service_role;
grant execute on function public.tenant_has_capability(uuid, text)                                     to service_role;
grant execute on function public.contractor_on_hold(uuid)                                              to service_role;
grant execute on function public.resolve_invoice_provider(uuid)                                        to service_role;
grant execute on function public.roc_version_for(uuid, date)                                           to service_role;
grant execute on function public.add_business_days(timestamptz, integer, text)                         to service_role;
grant execute on function public.incident_notification_due(timestamptz, uuid, text, smallint)          to service_role;
grant execute on function public.scanner_is_working(text, interval)                                    to service_role;
grant execute on function public.tenant_jurisdiction(uuid)                                             to service_role;

do $$
declare
  r record;
  bad text := '';
  n int := 0;
begin
  for r in
    select p.oid::regprocedure as fn,
           has_function_privilege('anon', p.oid, 'EXECUTE')          as a,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') as u,
           has_function_privilege('service_role', p.oid, 'EXECUTE')  as s
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = any (array[
         'family_portal_user_from_token', 'worker_mobile_clock_in', 'worker_mobile_clock_out', 'worker_mobile_get_board',
         'worker_mobile_list_qualifications', 'privacy_obligations_due', 'unverified_price_claims',
         'resolve_engagement_classification', 'resolve_engagement_config', 'sah_price_cap', 'tenant_has_capability',
         'contractor_on_hold', 'resolve_invoice_provider', 'roc_version_for', 'add_business_days',
         'incident_notification_due', 'scanner_is_working', 'tenant_jurisdiction'])
  loop
    n := n + 1;
    if r.a or r.u or not r.s then
      bad := bad || format('%s (anon=%s authenticated=%s service_role=%s); ', r.fn, r.a, r.u, r.s);
    end if;
  end loop;
  if n <> 18 then
    bad := bad || format('expected 18 functions, found %s; ', n);
  end if;
  if bad <> '' then
    raise exception 'close_unused_definer_grants: still client-executable or missing service_role: %', bad;
  end if;
end $$;
