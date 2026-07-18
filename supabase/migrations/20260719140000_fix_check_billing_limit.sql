-- Hotfixes applied to prod during the Ollama live-check: check_billing_limit was blocking
-- ALL AI (edge functions read its error as "rate limited") for any tenant without a
-- subscriptions row. Three stacked bugs:
--   1) declared STABLE but INSERTs/UPDATEs the auto-provisioned subscription → runtime error;
--   2) subscriptions.name is NOT NULL with no default → the minimal auto-insert 23502'd;
--   3) the function referenced sub.plan, a column that no longer exists on subscriptions.
-- Captured here so repo == prod.

ALTER TABLE public.subscriptions ALTER COLUMN name SET DEFAULT 'Subscription';

CREATE OR REPLACE FUNCTION public.check_billing_limit(_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  sub record;
  usage_pct float;
BEGIN
  SELECT * INTO sub FROM public.subscriptions WHERE tenant_id = _tenant_id;
  IF NOT FOUND THEN
    INSERT INTO public.subscriptions (tenant_id) VALUES (_tenant_id)
    RETURNING * INTO sub;
  END IF;
  IF sub.billing_cycle_start < date_trunc('month', now()) THEN
    UPDATE public.subscriptions
    SET current_usage = 0, billing_cycle_start = date_trunc('month', now()), status = 'active', updated_at = now()
    WHERE tenant_id = _tenant_id
    RETURNING * INTO sub;
  END IF;
  usage_pct := CASE WHEN sub.monthly_limit > 0 THEN (sub.current_usage / sub.monthly_limit) * 100 ELSE 0 END;
  RETURN jsonb_build_object(
    'allowed', sub.status != 'blocked' AND sub.current_usage < sub.monthly_limit,
    'status', sub.status,
    'current_usage', sub.current_usage,
    'monthly_limit', sub.monthly_limit,
    'usage_percent', round(usage_pct::numeric, 1)
  );
END;
$function$;
