-- family_portal_feedback.shift_id must be nullable: the family portal supports
-- general (not shift-specific) feedback. The edge function inserts
-- `shift_id: shift_id || null` and the issue-activity summary explicitly handles
-- the "general" (no shift) case, but the column was NOT NULL, so every general
-- feedback submission failed with a not-null violation. Allow NULL.
alter table public.family_portal_feedback alter column shift_id drop not null;
