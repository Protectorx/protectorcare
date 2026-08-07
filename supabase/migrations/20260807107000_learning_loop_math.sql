-- Audit fix #8 (SQL half): the learning-loop maths made is_trained unearnable to lose and
-- corrections invisible.
--
-- Two defects in ai_extraction_stats:
--   * 'corrected' verdicts — the reviewer said "the AI was wrong, here is the right value" —
--     were excluded from BOTH the numerator and the denominator. 20 approvals + 100 corrections
--     scored approval_rate = 1.0 and is_trained = true. Corrections now count as non-approvals.
--   * 'auto_approved' counted in the numerator AND denominator, so once a flow crossed the
--     gate its own machine verdicts kept it above 90% forever — drift was undetectable. The
--     training gate is now computed over HUMAN verdicts only; auto_approved is reported but
--     never self-certifies.
--   * recent_corrections only surfaced 'rejected' notes; the field-level diffs recorded with
--     'corrected' (the most instructive signal) were written and never read. Both feed the
--     prompt hint now.
create or replace function public.ai_extraction_stats(_flow text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid;
  v_approved int; v_rejected int; v_corrected int; v_auto int;
  v_human int; v_rate numeric; v_corr text[];
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select
    count(*) filter (where action = 'approved'),
    count(*) filter (where action = 'rejected'),
    count(*) filter (where action = 'corrected'),
    count(*) filter (where action = 'auto_approved')
  into v_approved, v_rejected, v_corrected, v_auto
  from public.ai_extraction_feedback
  where tenant_id = v_tenant and flow = _flow;

  v_human := coalesce(v_approved,0) + coalesce(v_rejected,0) + coalesce(v_corrected,0);
  v_rate := case when v_human > 0
    then round(coalesce(v_approved,0)::numeric / v_human, 4) else null end;

  select array_agg(notes order by created_at desc)
  into v_corr
  from (
    select notes, created_at from public.ai_extraction_feedback
    where tenant_id = v_tenant and flow = _flow
      and action in ('rejected', 'corrected') and notes is not null
    order by created_at desc limit 5
  ) s;

  return jsonb_build_object(
    'flow', _flow,
    'samples', v_human + coalesce(v_auto,0),
    'human_samples', v_human,
    'approved', coalesce(v_approved,0),
    'rejected', coalesce(v_rejected,0),
    'corrected', coalesce(v_corrected,0),
    'auto_approved', coalesce(v_auto,0),
    'approval_rate', v_rate,
    -- Proven once >=20 HUMAN verdicts and >=90% approved-as-is. Corrections count against the
    -- rate (a corrected extraction was not right), and machine self-approvals never feed the
    -- gate that authorises more machine self-approvals.
    'is_trained', (v_human >= 20 and coalesce(v_rate,0) >= 0.90),
    'recent_corrections', coalesce(to_jsonb(v_corr), '[]'::jsonb)
  );
end; $$;
