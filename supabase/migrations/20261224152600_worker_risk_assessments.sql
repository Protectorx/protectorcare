-- Q15: a rostered worker sees the client's current risk assessments on the phone. (The web worker portal reads them
-- directly: client_risk_assessments_read lets a worker read a current approved version, and its hazards, of a client
-- is_my_client answers for, which has no look-back and is wider than this phone function's 30 days.)
--
-- worker_mobile_get_client_risks(_session_token, _shift_id): for a shift of the session's worker (not cancelled, dated
-- within the last 30 days or later, of a client that is not deleted), the client's current approved assessments, the
-- worst overall rating first and then the most recently approved, each with its hazards in order: what the hazard is,
-- who is at risk, the rating after controls, the controls and who is responsible.
-- Drafts, superseded and archived versions are never returned. Anon-executable like the other worker_mobile_*
-- functions (the phone has a PIN session token, not a login).

create or replace function public.worker_mobile_get_client_risks(_session_token text, _shift_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_session record; v_client uuid; v_tenant uuid; v_out jsonb;
begin
  select * into v_session from public.worker_mobile_validate_session(_session_token) limit 1;
  if v_session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select s.client_id, s.tenant_id into v_client, v_tenant
    from public.client_shifts s join public.clients c on c.id = s.client_id and c.deleted_at is null
   where s.id = _shift_id and s.tenant_id = v_session.tenant_id and s.employee_id = v_session.employee_id
     and coalesce(s.status, '') <> 'cancelled'
     -- the same look-back as the shift alerts: an old shift does not keep the client's file open
     and s.shift_date >= (now() at time zone coalesce(public.tenant_tz(s.tenant_id), 'Australia/Sydney'))::date - 30;
  if v_client is null then raise exception 'Shift not found for this worker'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'title', a.title, 'assessment_type', a.assessment_type, 'summary', a.summary,
           'overall_rating', a.overall_rating, 'assessed_on', a.assessed_on, 'next_review_due', a.next_review_due,
           'hazards', coalesce((select jsonb_agg(jsonb_build_object(
                         'hazard', h.hazard, 'category', h.category, 'at_risk', to_jsonb(h.at_risk),
                         'residual_rating', h.residual_rating, 'controls', h.controls, 'responsible', h.responsible)
                         order by h.position, h.id)
                        from public.client_risk_hazards h where h.assessment_id = a.id), '[]'::jsonb))
         order by public.risk_rating_rank(a.overall_rating) desc nulls last, a.approved_at desc, a.id), '[]'::jsonb)
    into v_out
    from public.client_risk_assessments a
   where a.client_id = v_client and a.tenant_id = v_tenant and a.status = 'approved';
  return v_out;
end $$;
revoke all on function public.worker_mobile_get_client_risks(text, uuid) from public;
grant execute on function public.worker_mobile_get_client_risks(text, uuid) to anon, authenticated;
comment on function public.worker_mobile_get_client_risks(text, uuid) is
  'Phone: the current approved risk assessments (with hazards and controls) of the client of a shift of the session''s worker.';

-- the migration checks its own claims
do $$
begin
  if not has_function_privilege('anon', 'public.worker_mobile_get_client_risks(text, uuid)', 'execute') then
    raise exception 'Q15: the phone cannot call worker_mobile_get_client_risks';
  end if;
  if not exists (select 1 from pg_proc p where p.oid = 'public.worker_mobile_get_client_risks(text, uuid)'::regprocedure
                    and p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')) then
    raise exception 'Q15: worker_mobile_get_client_risks is not a definer function with a pinned search_path';
  end if;
end $$;
