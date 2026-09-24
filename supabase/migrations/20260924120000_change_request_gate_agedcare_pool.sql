-- Change Requests vs Budget Reports disagreed about the same money (QA 2026-09-24):
-- the decision modal said "No active funding bucket for SAH-PC-001 … Remaining $0.00" while
-- Budget Reports showed $9,179.75 allocated for the same participant.
--
-- Cause: evaluate_change_request_gates() matched funding_buckets.category_code against the
-- request's category_code exactly. Aged-care requests carry a SERVICE code (an SaH price-cap
-- code such as SAH-PC-001), but aged-care funding is a pooled bucket ('sah_service', or the
-- legacy 'care'), so no bucket ever matched and the gate reported nothing to fund from.
--
-- Fix: exact category first (NDIS categories still match their buckets); if nothing matches
-- and the participant is aged care, fund the request from the pooled service bucket(s).
-- Body otherwise identical to the live prod definition (copied via pg_get_functiondef).

CREATE OR REPLACE FUNCTION public.evaluate_change_request_gates(_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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
    -- Exact category match (NDIS categories map 1:1 to buckets).
    select coalesce(sum(allocated_amount),0), coalesce(sum(spent_amount),0),
           coalesce(sum(committed_amount),0), count(*) > 0
      into v_allocated, v_spent, v_committed, v_bucket_found
      from public.funding_buckets fb
     where fb.client_id = r.client_id
       and fb.is_active
       and (r.category_code is null or fb.category_code = r.category_code)
       and (fb.effective_until is null or fb.effective_until >= current_date);

    -- Aged care: a service-coded request is funded from the pooled service bucket.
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
