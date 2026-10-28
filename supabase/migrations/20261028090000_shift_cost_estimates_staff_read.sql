-- shift_cost_estimates: reads limited to tenant staff (and the auditor stamped to the tenant).
--
-- sce_read (20260906090000_phaseB1_shift_cost_estimates) was tenant-wide, so any signed-in member of the
-- tenant — a support worker on the worker app included — could select every row straight from the API:
-- colleagues' est_wage, pay_point, schads_level and employment_type, and est_revenue / est_margin for
-- every shift. The UI shows these only on manager routes; RLS is the boundary, so it moves here.
--
-- Who reads the table (checked 2026-10-28), and what each keeps:
--   * src/ — nobody. The app only writes it (src/lib/shift-cost-estimate.ts upsert, already staff-only via
--     sce_write); the profitability pages compute live from client_shifts. No worker-facing screen reads
--     it, so there is deliberately NO own-row clause: a worker's own row carries est_revenue / est_margin,
--     which is the provider's commercial data, not the worker's.
--   * In the database — tg_stage_subcontractor_claim (est_revenue → the claim's est_amount) and
--     run_timesheet_automation (est_wage → the timesheet-delta cost). Both are SECURITY DEFINER, so they
--     keep reading every row whoever fires them (a worker completing a shift included).
--   * Auditors — kept, deliberately. The Tier 1 auditor design is "Financials: Read-only", the actuals
--     side of this table (shift_pay, payslips, payroll_runs) is readable by the auditor stamped to the
--     tenant, and estimate-vs-actual drift is exactly what an auditor checks. The tenant predicate still
--     gates it: ending the assignment or switching the module off clears the stamp, and the auditor then
--     reads nothing. Writes stay blocked (auditor_no_* policies, trg_auditor_read_only).
--
-- ALTER rather than drop-and-create: only the USING expression changes; name, command and role stay.

alter policy sce_read on public.shift_cost_estimates
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or public.current_user_is_auditor()));

comment on policy sce_read on public.shift_cost_estimates is
  'Roster-time wage/margin estimates: tenant staff and the tenant''s stamped auditor only — never line '
  'workers (colleagues'' pay coordinates and the provider''s margin). In-database readers are SECURITY DEFINER.';

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'shift_cost_estimates'
                  and policyname = 'sce_read' and cmd = 'SELECT' and qual like '%is_tenant_staff%') then
    raise exception 'sce_read on shift_cost_estimates is not staff-gated';
  end if;
end $$;
