-- Family & Domestic Violence leave — NES statutory 10-day entitlement. Add the leave type.
-- (Separate migration: a new enum value can't be used in the same transaction that adds it.)
ALTER TYPE public.leave_type ADD VALUE IF NOT EXISTS 'fdv';
