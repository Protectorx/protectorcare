
ALTER TABLE public.client_shifts 
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS is_recurring BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS recurrence_pattern TEXT,
  ALTER COLUMN employee_id DROP NOT NULL;
