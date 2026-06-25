
ALTER TABLE public.shift_compliance_records
  ADD COLUMN IF NOT EXISTS completed_by_user_id uuid,
  ADD COLUMN IF NOT EXISTS device_user_agent text;

ALTER TABLE public.shift_notes
  ADD COLUMN IF NOT EXISTS is_ai_generated boolean NOT NULL DEFAULT false;
