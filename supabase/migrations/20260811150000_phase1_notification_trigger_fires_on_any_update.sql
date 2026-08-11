-- BUG FOUND DURING PHASE 1 VERIFICATION.
--
-- 20260811130000 declared the regulator-notification trigger as
--   after insert or update OF triage_status, program
-- but triage_status is written by the BEFORE router, not by the caller. Postgres matches
-- `UPDATE OF col` against the columns named in the STATEMENT, not the columns whose values actually
-- changed. So the realistic path — a human classifying a bridged incident with
--   update incidents set incident_type = 'serious_injury', severity = 'critical'
-- routed the row (BEFORE trigger) but never fired the AFTER trigger, so NO regulatory_notifications
-- row and therefore NO deadline was ever created. Silent, and exactly the failure mode this phase
-- exists to prevent.
--
-- Fix: fire on any insert/update. Both functions are already guarded — the notifier returns unless
-- triage_status = 'routed' and no-ops when a notification already exists; the triage notifier only
-- fires on a transition into needs_triage — so this is idempotent rather than chatty.

drop trigger if exists trg_incident_regulatory_notification on public.incidents;
create trigger trg_incident_regulatory_notification
  after insert or update on public.incidents
  for each row execute function public.tg_incident_regulatory_notification();

drop trigger if exists trg_incident_triage_notify on public.incidents;
create trigger trg_incident_triage_notify
  after insert or update on public.incidents
  for each row execute function public.tg_incident_triage_notify();
