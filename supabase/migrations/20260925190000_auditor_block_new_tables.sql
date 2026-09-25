-- Auditors are read-only everywhere. The tables added on 2026-09-25 grant authenticated users no
-- direct writes at all (every write goes through SECURITY DEFINER functions that already refuse
-- auditors), but the security-definer guard test requires the standard restrictive policies on
-- every RLS table, so a future grant can never open a write path for an auditor.
do $$
declare t text;
begin
  foreach t in array array['job_board_listings','job_board_offers','pm_ndia_claims','pm_ndia_claim_batches',
                           'pm_ndia_claim_events','tenant_ai_usage'] loop
    continue when to_regclass('public.' || t) is null;
    execute format('drop policy if exists auditor_no_insert on public.%I', t);
    execute format('create policy auditor_no_insert on public.%I as restrictive for insert to authenticated with check (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_update on public.%I', t);
    execute format('create policy auditor_no_update on public.%I as restrictive for update to authenticated using (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_delete on public.%I', t);
    execute format('create policy auditor_no_delete on public.%I as restrictive for delete to authenticated using (not public.current_user_is_auditor())', t);
  end loop;
end $$;
