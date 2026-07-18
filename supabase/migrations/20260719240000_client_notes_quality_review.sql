-- Supervisor note-quality review: the genuine human verdict on the AI quality score, which
-- trains the 'note_quality' learning flow (src/lib/ai-learning.ts). A supervisor sees the AI's
-- score + feedback for a note and marks whether the AI got it right (agree) or wrong (override).
ALTER TABLE public.client_notes
  ADD COLUMN IF NOT EXISTS ai_quality_score int,
  ADD COLUMN IF NOT EXISTS ai_quality_feedback text,
  ADD COLUMN IF NOT EXISTS quality_verdict text,          -- agree | override
  ADD COLUMN IF NOT EXISTS quality_reviewed_by uuid,
  ADD COLUMN IF NOT EXISTS quality_reviewed_at timestamptz;

CREATE INDEX IF NOT EXISTS client_notes_quality_unreviewed_idx
  ON public.client_notes (tenant_id, created_at DESC)
  WHERE quality_reviewed_at IS NULL;
