-- L2 / L5 (pentest 2026-07-03): per-IP throttle store for worker-mobile-pin-verify.
-- The DB-level worker_mobile_verify_pin enforces a per-EMPLOYEE 5-try/15-min
-- lockout, but the edge function had no per-IP ceiling: a caller with employee
-- UUIDs could (a) distribute brute-force across employees and (b) deliberately
-- lock workers out (DoS). This table backs an IP rate limit in the edge function.
CREATE TABLE IF NOT EXISTS public.worker_mobile_pin_ip_attempts (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip_address   text NOT NULL,
  employee_id  uuid,
  success      boolean NOT NULL DEFAULT false,
  attempted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_worker_pin_ip_attempts_ip_time
  ON public.worker_mobile_pin_ip_attempts (ip_address, attempted_at DESC);

-- Service-role-only: the pin-verify function (service role) is the sole writer/
-- reader. RLS enabled with no policy denies anon/authenticated entirely; strip
-- default grants too so the table is never reachable via PostgREST.
ALTER TABLE public.worker_mobile_pin_ip_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.worker_mobile_pin_ip_attempts FROM anon, authenticated;

-- Assert the isolation held.
DO $$
BEGIN
  IF NOT (
    SELECT relrowsecurity FROM pg_class
    WHERE oid = 'public.worker_mobile_pin_ip_attempts'::regclass
  ) THEN
    RAISE EXCEPTION 'worker_mobile_pin_ip_attempts must have RLS enabled';
  END IF;
END $$;
