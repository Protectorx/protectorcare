-- ============================================================
-- Migration 1 (corrected): Lock down internal RPCs + harden family verification
-- Rate limit is per ip_address (matches actual table schema).
-- ============================================================

-- ---------- PART A: Revoke internal queue functions from public roles ----------
REVOKE EXECUTE ON FUNCTION public.delete_email(text, bigint)        FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.move_to_dlq(text, text, bigint, jsonb) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.enqueue_email(text, jsonb)        FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.read_email_batch(text, integer, integer) FROM anon, authenticated, public;

-- ---------- PART B: Harden family_verification_attempts ----------

-- 1. Drop permissive policy
DROP POLICY IF EXISTS "Anyone can insert verification attempts" ON public.family_verification_attempts;

-- 2. New INSERT policy — still allows anon (verification happens pre-auth)
--    but trigger enforces rate limit
CREATE POLICY "Public can insert verification attempts (rate-limited via trigger)"
  ON public.family_verification_attempts
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

-- 3. Brute-force guard: max 5 attempts per IP in any rolling 60-minute window
CREATE OR REPLACE FUNCTION public.enforce_family_verification_rate_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  recent_attempts int;
BEGIN
  IF NEW.ip_address IS NULL OR length(trim(NEW.ip_address)) = 0 THEN
    RAISE EXCEPTION 'ip_address is required for verification attempts';
  END IF;

  SELECT COUNT(*) INTO recent_attempts
  FROM public.family_verification_attempts
  WHERE ip_address = NEW.ip_address
    AND attempted_at > now() - interval '1 hour';

  IF recent_attempts >= 5 THEN
    RAISE EXCEPTION 'RATE_LIMIT_EXCEEDED: Too many verification attempts from this IP. Try again later.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- 4. Lock trigger function
REVOKE EXECUTE ON FUNCTION public.enforce_family_verification_rate_limit() FROM anon, authenticated, public;

-- 5. Attach trigger
DROP TRIGGER IF EXISTS trg_family_verification_rate_limit ON public.family_verification_attempts;
CREATE TRIGGER trg_family_verification_rate_limit
  BEFORE INSERT ON public.family_verification_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_family_verification_rate_limit();

-- 6. Supporting index
CREATE INDEX IF NOT EXISTS idx_family_verif_ip_attempted_at
  ON public.family_verification_attempts (ip_address, attempted_at DESC);
