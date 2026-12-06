-- Redelivering a webhook switches its endpoint back on only when the circuit breaker switched it off.
--
-- redeliver_webhook re-armed the endpoint of whatever delivery it was called on, whatever the delivery's state
-- and whyever the endpoint was off. So any member of staff could switch back on an endpoint an administrator
-- had switched off on purpose, or one switched off because its address is not one a webhook may go to, simply by
-- asking for any old delivery (a delivered one included) to be sent again.
--
-- Now the endpoint is re-armed only if this call actually put a delivery back in the queue, and only if the
-- endpoint's reason for being off is the breaker's. An endpoint an administrator switched off, or one with a
-- blocked address, stays off until an administrator changes it.

create or replace function public.redeliver_webhook(_delivery uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_uid uuid := auth.uid();
  d public.webhook_deliveries;
  v_queued int;
begin
  select * into d from public.webhook_deliveries where id = _delivery;
  if d.id is null then raise exception 'delivery not found' using errcode = 'P0002'; end if;
  if v_uid is null or d.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not public.is_tenant_staff(v_uid) then
    raise exception 'not yours to redeliver' using errcode = '42501';
  end if;
  update public.webhook_deliveries
     set status = 'pending', next_attempt_at = now(), last_error = null
   where id = _delivery and status in ('failed', 'dead');
  get diagnostics v_queued = row_count;
  -- Re-arm the endpoint if the breaker tripped (and only then).
  if v_queued > 0 then
    update public.webhook_endpoints
       set is_active = true, consecutive_failures = 0, disabled_reason = null
     where id = d.endpoint_id and is_active = false
       and disabled_reason like 'circuit breaker%';
  end if;
  return jsonb_build_object('queued', v_queued > 0);
end $function$;
