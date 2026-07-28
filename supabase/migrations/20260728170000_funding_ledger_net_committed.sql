-- Budget accounting fix. budget_ledger is the source of truth; the recompute trigger derives
-- funding_buckets.spent/committed from it. Change: a 'debit' now RELEASES its roster 'commit', so a
-- shift that is committed-at-roster then debited-at-invoice is counted ONCE (available = allocated -
-- spent - committed nets correctly), instead of double-subtracting. GREATEST(0,..) guards a debit with
-- no prior commit. Combined with routing commit/debit through the ledger with idempotency keys
-- (funding-engine.ts commitFunding/spendFunding), this makes the debit reliable + double-debit-proof.
CREATE OR REPLACE FUNCTION public.recompute_funding_bucket_balance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _bucket_id uuid;
  _spent numeric := 0;
  _committed numeric := 0;
BEGIN
  _bucket_id := COALESCE(NEW.funding_bucket_id, OLD.funding_bucket_id);
  IF _bucket_id IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;

  SELECT COALESCE(SUM(amount), 0) INTO _spent
  FROM public.budget_ledger WHERE funding_bucket_id = _bucket_id AND entry_type = 'debit';

  SELECT COALESCE(SUM(amount), 0) INTO _committed
  FROM public.budget_ledger WHERE funding_bucket_id = _bucket_id AND entry_type = 'commit';

  UPDATE public.funding_buckets
     SET spent_amount     = _spent,
         committed_amount = GREATEST(0, _committed - _spent),  -- a debit releases its earlier commit
         updated_at = now()
   WHERE id = _bucket_id;

  RETURN COALESCE(NEW, OLD);
END;
$function$;

-- Two identical recompute triggers existed on budget_ledger — keep one.
DROP TRIGGER IF EXISTS trg_recompute_bucket_balance ON public.budget_ledger;
