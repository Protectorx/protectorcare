ALTER TABLE worker_referrals
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS address text,
  ADD COLUMN IF NOT EXISTS care_type text,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'worker';