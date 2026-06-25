
-- Add segment and aged_care_number to clients for family portal verification
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS segment text NOT NULL DEFAULT 'ndis';
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS aged_care_number text;

-- Add verification_attempts tracking to family_portal_users
ALTER TABLE public.family_portal_users ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE public.family_portal_users ADD COLUMN IF NOT EXISTS verification_method text;

-- Rate-limiting table for family portal verification attempts
CREATE TABLE IF NOT EXISTS public.family_verification_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ip_address text NOT NULL,
  client_name text,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  success boolean NOT NULL DEFAULT false
);

-- Allow anon insert for verification attempts (rate limiting)
ALTER TABLE public.family_verification_attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can insert verification attempts" ON public.family_verification_attempts FOR INSERT WITH CHECK (true);
CREATE POLICY "Service role only reads" ON public.family_verification_attempts FOR SELECT USING (false);
