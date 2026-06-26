-- ─────────────────────────────────────────────────────────────────────
-- demo_requests: per-email rate limit + minimal field validation
-- ─────────────────────────────────────────────────────────────────────
-- Supabase advisor flagged the existing INSERT policy
--   "Anyone can submit demo request" WITH CHECK (true)
-- as permissive. The form is intentionally public — we can't gate it
-- behind auth without breaking the marketing site. Add a trigger that
-- (a) caps inserts to 5 per email per hour and 30 per same-day,
-- (b) rejects obviously bogus payloads to keep the queue clean.
--
-- We do NOT rely on IP for rate-limiting here because the form is
-- typically called from a server-side proxy and the source IP isn't
-- in the row. The handful of repeat-submission attackers will burn
-- through 5/hr fast enough to be visible in Sentry.
--
-- family_verification_attempts already has an equivalent trigger
-- (enforce_family_verification_rate_limit), so this completes the
-- "permissive RLS + trigger rate-limit" pattern for both flagged
-- public-write tables.
-- ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.enforce_demo_requests_rate_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  recent_hour int;
  recent_day  int;
BEGIN
  IF NEW.email IS NULL OR NEW.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'demo_requests: invalid email' USING ERRCODE = '22000';
  END IF;
  IF NEW.name IS NULL OR length(trim(NEW.name)) < 2 THEN
    RAISE EXCEPTION 'demo_requests: invalid name' USING ERRCODE = '22000';
  END IF;
  IF NEW.message IS NOT NULL AND length(NEW.message) > 4096 THEN
    RAISE EXCEPTION 'demo_requests: message too long' USING ERRCODE = '22000';
  END IF;

  SELECT COUNT(*) INTO recent_hour
  FROM public.demo_requests
  WHERE lower(email) = lower(NEW.email)
    AND created_at > now() - interval '1 hour';
  IF recent_hour >= 5 THEN
    RAISE EXCEPTION 'demo_requests: too many submissions for this email (hour)'
      USING ERRCODE = '22000';
  END IF;

  SELECT COUNT(*) INTO recent_day
  FROM public.demo_requests
  WHERE lower(email) = lower(NEW.email)
    AND created_at > now() - interval '24 hours';
  IF recent_day >= 30 THEN
    RAISE EXCEPTION 'demo_requests: too many submissions for this email (day)'
      USING ERRCODE = '22000';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_demo_requests_rate_limit ON public.demo_requests;
CREATE TRIGGER trg_demo_requests_rate_limit
  BEFORE INSERT ON public.demo_requests
  FOR EACH ROW EXECUTE FUNCTION public.enforce_demo_requests_rate_limit();
