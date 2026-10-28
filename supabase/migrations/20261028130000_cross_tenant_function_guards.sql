-- Cross-organisation function guards (2026-10-28 platform audit: H1, M1, L1, M5).
--
-- Six SECURITY DEFINER functions were executable by every signed-in user and answered for any organisation's
-- ids: client_safety_flags returned another provider's client's severe allergies, interpreter need and language;
-- evaluate_change_request_gates returned another client's funding (allocated / spent / remaining) and consent
-- state. Who calls each (checked in production and the repo, 2026-10-28) decides the fix:
--
--   * Never called from src/ or an edge function; every in-database caller is SECURITY DEFINER (runs as the
--     owner, so it keeps working) — the client grant goes:
--       client_safety_flags(uuid)        no caller at all
--       resolve_shift_engagement(uuid)   _shift_billing_blocker, bill_completed_shift, bill_selected_shifts
--       upload_scan_coverage()           no caller (platform-wide scan counts)
--       get_tenant_plan(uuid)            no caller; exists in production only (not created by any migration)
--   * evaluate_change_request_gates(uuid): ChangeRequestsTab calls it. It now refuses another organisation's
--     request — the rule decide_service_change_request (its only nested caller) already applies — with the
--     same 'request not found' as a missing id, so a foreign id is not confirmed to exist.
--   * worker_compliance_gap(uuid, date): twelve SECURITY DEFINER functions call it, some about workers other
--     than the signed-in user (the shift-offer cascade, swaps, the mobile check-in), so an in-function caller
--     check would break them. The client grant goes and the schedule calls roster_compliance_gap() instead,
--     which first checks the worker belongs to the caller's organisation (or is the caller).
--
-- anon also loses has_role(uuid, app_role) and get_user_tenant_id(uuid) (L1): no policy for anon/public, no
-- anon-callable invoker function, no column default and no trigger on an anon-writable table uses them
-- (checked in production 2026-10-28); edge functions call them with the service role. Revoking from PUBLIC
-- would also strip roles that hold EXECUTE only through PUBLIC, so every kept role is granted explicitly.
--
-- Storage (M5): the buckets with no limit get one. Sizes match what the uploaders already enforce, with room
-- for documents; types are limited only where the bucket is unambiguously images (avatars: Settings accepts
-- jpeg/png/gif/webp up to 5 MB; compliance-logos: compliance-business-profile accepts png/jpeg/svg/webp up to
-- 2 MB). UPDATE, not INSERT: a bucket this database does not have is left alone.

-- ---- 1. client grant removed ------------------------------------------------------------------------------
revoke execute on function public.client_safety_flags(uuid) from public, anon, authenticated;
grant  execute on function public.client_safety_flags(uuid) to service_role;

revoke execute on function public.resolve_shift_engagement(uuid) from public, anon, authenticated;
grant  execute on function public.resolve_shift_engagement(uuid) to service_role;

revoke execute on function public.upload_scan_coverage() from public, anon, authenticated;
grant  execute on function public.upload_scan_coverage() to service_role;

revoke execute on function public.worker_compliance_gap(uuid, date) from public, anon, authenticated;
grant  execute on function public.worker_compliance_gap(uuid, date) to service_role;

do $$
begin
  if to_regprocedure('public.get_tenant_plan(uuid)') is not null then
    revoke execute on function public.get_tenant_plan(uuid) from public, anon, authenticated;
    grant  execute on function public.get_tenant_plan(uuid) to service_role;
  end if;
end $$;

-- ---- 2. the schedule's guarded entry point -----------------------------------------------------------------
create or replace function public.roster_compliance_gap(_employee uuid, _on date)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
begin
  if not exists (select 1 from public.employees e
                  where e.id = _employee
                    and (e.tenant_id = public.get_user_tenant_id(auth.uid()) or e.user_id = auth.uid())) then
    raise exception 'worker not found' using errcode = '42704';
  end if;
  return public.worker_compliance_gap(_employee, _on);
end $function$;

comment on function public.roster_compliance_gap(uuid, date) is
  'worker_compliance_gap for the UI: only for a worker in the caller''s organisation (or the caller). '
  'worker_compliance_gap itself is for SECURITY DEFINER callers only.';

revoke execute on function public.roster_compliance_gap(uuid, date) from public, anon;
grant  execute on function public.roster_compliance_gap(uuid, date) to authenticated, service_role;

-- ---- 3. evaluate_change_request_gates: the caller's organisation only -------------------------------------
-- Body as in production (20260816130000_phase4_service_change_requests) plus the tenant check after the lookup.
create or replace function public.evaluate_change_request_gates(_request_id uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_catalog'
as $function$
declare
  r public.service_change_requests;
  v_client public.clients;
  v_consent boolean;
  v_allocated numeric := 0; v_spent numeric := 0; v_committed numeric := 0;
  v_remaining numeric; v_bucket_found boolean := false;
  v_pooled boolean := false;
  v_budget boolean; v_reasons text[] := '{}';
begin
  select * into r from public.service_change_requests where id = _request_id;
  if r.id is null then raise exception 'request not found' using errcode='42704'; end if;
  -- A signed-in caller sees only their own organisation's requests (no session = service role / cron).
  if auth.uid() is not null and r.tenant_id is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'request not found' using errcode='42704';
  end if;
  select * into v_client from public.clients where id = r.client_id;

  if r.requester_relationship = 'participant' then
    v_consent := true;
  elsif r.requester_relationship = 'staff' then
    v_consent := public.has_participant_consent(r.client_id);
    if not v_consent then
      v_reasons := array_append(v_reasons,
        'No consent from the participant is on record, so we cannot act on a change to their supports.');
    end if;
  else
    v_consent := public.has_active_consent(
      r.client_id, 'share_information', 'plan_and_funding', r.requester_relationship);
    if not v_consent then
      v_reasons := array_append(v_reasons, format(
        'No active consent naming a %s for plan and funding matters, so a request made on the participant''s behalf cannot be actioned.',
        replace(r.requester_relationship, '_', ' ')));
    end if;
  end if;

  if coalesce(r.estimated_cost, 0) <= 0 then
    v_budget := true;
    v_remaining := null;
  else
    select coalesce(sum(allocated_amount),0), coalesce(sum(spent_amount),0),
           coalesce(sum(committed_amount),0), count(*) > 0
      into v_allocated, v_spent, v_committed, v_bucket_found
      from public.funding_buckets fb
     where fb.client_id = r.client_id
       and fb.is_active
       and (r.category_code is null or fb.category_code = r.category_code)
       and (fb.effective_until is null or fb.effective_until >= current_date);

    if not v_bucket_found and r.category_code is not null
       and coalesce(v_client.segment, 'ndis') = 'aged_care' then
      select coalesce(sum(allocated_amount),0), coalesce(sum(spent_amount),0),
             coalesce(sum(committed_amount),0), count(*) > 0
        into v_allocated, v_spent, v_committed, v_bucket_found
        from public.funding_buckets fb
       where fb.client_id = r.client_id
         and fb.is_active
         and fb.segment = 'aged_care'
         and fb.category_code in ('sah_service', 'care')
         and (fb.effective_until is null or fb.effective_until >= current_date);
      v_pooled := v_bucket_found;
    end if;

    if not v_bucket_found then
      v_budget := false;
      v_remaining := 0;
      v_reasons := array_append(v_reasons, case
        when r.category_code is null
          then 'This person has no active funding buckets, so there is nothing to fund the change from.'
        else format('No active funding bucket for %s.', r.category_code) end);
    else
      v_remaining := v_allocated - v_spent - v_committed;
      v_budget := v_remaining >= r.estimated_cost;
      if not v_budget then
        v_reasons := array_append(v_reasons, format(
          'The change is estimated at %s but only %s remains%s.',
          to_char(r.estimated_cost, 'FM$999,999,990.00'),
          to_char(v_remaining, 'FM$999,999,990.00'),
          case when r.category_code is null or v_pooled then '' else ' in ' || r.category_code end));
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'consent_ok', v_consent,
    'budget_ok', v_budget,
    'can_approve', v_consent and v_budget,
    'requester_relationship', r.requester_relationship,
    'estimated_cost', r.estimated_cost,
    'allocated', v_allocated, 'spent', v_spent, 'committed', v_committed,
    'remaining', v_remaining,
    'funded_from_pool', v_pooled,
    'shortfall', case when v_budget or r.estimated_cost is null then 0
                      else r.estimated_cost - coalesce(v_remaining, 0) end,
    'reasons', to_jsonb(v_reasons),
    'evaluated_at', now()
  );
end $function$;

-- ---- 4. anon: no RLS helper surface ------------------------------------------------------------------------
revoke execute on function public.has_role(uuid, public.app_role) from public, anon;
grant  execute on function public.has_role(uuid, public.app_role) to authenticated, service_role;

revoke execute on function public.get_user_tenant_id(uuid) from public, anon;
grant  execute on function public.get_user_tenant_id(uuid) to authenticated, service_role;

-- ---- 5. storage limits -------------------------------------------------------------------------------------
update storage.buckets set file_size_limit = 5242880,
                           allowed_mime_types = array['image/jpeg', 'image/png', 'image/gif', 'image/webp']
 where id = 'avatars';
update storage.buckets set file_size_limit = 2097152,
                           allowed_mime_types = array['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp']
 where id = 'compliance-logos';
update storage.buckets set file_size_limit = 26214400
 where id in ('compliance-docs', 'files', 'pm-invoices', 'pm-onboarding', 'sub-onboarding', 'subcontractor-docs')
   and file_size_limit is null;

-- ---- checks ------------------------------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array['public.client_safety_flags(uuid)', 'public.resolve_shift_engagement(uuid)',
                           'public.upload_scan_coverage()', 'public.worker_compliance_gap(uuid,date)'] loop
    if has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute') then
      raise exception '% is still executable by a client role', f;
    end if;
  end loop;
  if not has_function_privilege('authenticated', 'public.roster_compliance_gap(uuid,date)', 'execute') then
    raise exception 'roster_compliance_gap is not executable by authenticated';
  end if;
  foreach f in array array['public.has_role(uuid,public.app_role)', 'public.get_user_tenant_id(uuid)'] loop
    if has_function_privilege('anon', f, 'execute') then raise exception '% is still executable by anon', f; end if;
    if not has_function_privilege('authenticated', f, 'execute') then
      raise exception '% lost its authenticated grant', f;
    end if;
  end loop;
end $$;
