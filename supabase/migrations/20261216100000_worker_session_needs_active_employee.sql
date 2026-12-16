-- A worker app (PIN) session ends with the worker's employment.
--
-- worker_mobile_issue_session, worker_mobile_lookup_by_email and worker_mobile_session_from_login already refuse a
-- worker who is no longer an active employee (is_active false, or deleted_at set): no new session can be had.
-- worker_mobile_validate_session did not check, so a session opened before the worker was deactivated or deleted
-- kept working for the rest of its 30 days, in every worker_mobile_* function the phone calls through the data API
-- (payslips, roster, check-in, profile, messages). It now refuses such a session, as it refuses a suspended
-- worker's. A worker made active again can sign in again; their old sessions work again while they last.
--
-- Same signature, still volatile (it stamps last_seen_at), and create or replace keeps its grants (anon and
-- authenticated may call it: the phone does, with its own token).
create or replace function public.worker_mobile_validate_session(_session_token text)
returns table(session_id uuid, tenant_id uuid, employee_id uuid)
language plpgsql volatile security definer set search_path to 'public' as $$
declare _hash text;
begin
  _hash := encode(digest(_session_token, 'sha256'), 'hex');
  update public.worker_mobile_sessions wms
     set last_seen_at = now()
   where wms.session_token_hash = _hash and wms.revoked_at is null
     and (wms.last_seen_at is null or wms.last_seen_at < now() - interval '1 minute');
  return query
  select wms.id, wms.tenant_id, wms.employee_id
    from public.worker_mobile_sessions wms
    join public.employees e on e.id = wms.employee_id and e.is_active and e.deleted_at is null
   where wms.session_token_hash = _hash and wms.revoked_at is null and wms.expires_at > now()
     and not public._worker_app_suspended(wms.employee_id)
   limit 1;
end; $$;
