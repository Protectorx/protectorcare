-- Owner decision 2026-10-21 (E2E #22 follow-on): revoke the legacy plan-manager convert RPC from app roles.
--
-- public.convert_pm_intake_to_invoice (20260806100000, redefined 20260806106000) was replaced by
-- pm_enter_intake_invoice in 20260930010000. It has no callers: re-checked on 2026-10-22 with a grep of
-- src/ and supabase/functions/ (only the generated types list it) and of every migration and SQL test (no
-- SQL function calls it). It was still granted to authenticated, with its own weaker duplicate check
-- (raw ABN comparison, no provider-name rule) and no auditor check, and since 20261019110200 its payable
-- is keyed from the intake's values as they were before the function's own update.
--
-- Revoked from public, anon and authenticated. The function itself is left in place (service_role and the
-- owner keep EXECUTE), so nothing that might reference it by name breaks at deploy time.
revoke execute on function public.convert_pm_intake_to_invoice(uuid, uuid, text, text, text, date, numeric, numeric, text, date, uuid)
  from public, anon, authenticated;
comment on function public.convert_pm_intake_to_invoice(uuid, uuid, text, text, text, date, numeric, numeric, text, date, uuid) is
  'Legacy, no callers: plan-manager invoice entry goes through pm_enter_intake_invoice (20260930010000). Not executable by public/anon/authenticated since 20261021110000.';
