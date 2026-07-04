-- Auditor access expires within 48h of FIRST sign-in (not a fixed calendar date).
-- Track first_signed_in_at; auditor_begin_session() stamps it once on first portal
-- load, computes the effective expiry (min of first_signed_in_at + 48h and any
-- admin-set expires_at), and auto-expires the assignment past that window.

ALTER TABLE public.auditor_assignments
  ADD COLUMN IF NOT EXISTS first_signed_in_at timestamptz;

CREATE OR REPLACE FUNCTION public.auditor_begin_session()
RETURNS TABLE(assignment_id uuid, first_signed_in_at timestamptz, effective_expires_at timestamptz, expired boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a public.auditor_assignments%ROWTYPE;
  eff timestamptz;
BEGIN
  SELECT * INTO a FROM public.auditor_assignments
    WHERE auditor_user_id = auth.uid() AND status = 'active'
    ORDER BY assigned_at DESC NULLS LAST
    LIMIT 1;

  IF a.id IS NULL THEN
    RETURN; -- no active assignment
  END IF;

  -- Stamp first sign-in exactly once.
  IF a.first_signed_in_at IS NULL THEN
    UPDATE public.auditor_assignments
      SET first_signed_in_at = now()
      WHERE id = a.id
      RETURNING public.auditor_assignments.first_signed_in_at INTO a.first_signed_in_at;
  END IF;

  eff := a.first_signed_in_at + interval '48 hours';
  IF a.expires_at IS NOT NULL AND a.expires_at < eff THEN
    eff := a.expires_at;
  END IF;

  -- Past the window → auto-expire so downstream access (RLS/status filters) stops.
  IF now() > eff THEN
    UPDATE public.auditor_assignments SET status = 'expired' WHERE id = a.id AND status = 'active';
  END IF;

  RETURN QUERY SELECT a.id, a.first_signed_in_at, eff, (now() > eff);
END;
$$;

REVOKE ALL ON FUNCTION public.auditor_begin_session() FROM public;
GRANT EXECUTE ON FUNCTION public.auditor_begin_session() TO authenticated;
