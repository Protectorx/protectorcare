-- Q72: an employee reads a participant's client notes and care plans only where they may read that participant.
--
-- WHY: client_notes_select and "Tenant isolation for care_plans" checked only the organisation, so any member of an
-- organisation, a support worker included, read every participant's notes and care plans through the data API, even
-- those of participants they do not support. Since Q23 (20261224204700) the same worker reads a participant's client
-- record only where public._can_read_client lets them.
-- WHAT: reading a note or a care plan now needs the same rule as reading the participant: public._can_read_client
-- (the organisation's staff, office readers and auditors, the participant's coordinator, a worker who cares for them),
-- and the row in the caller's organisation. The function itself is used, not a second copy of its terms.
--   Unchanged:
--   * office roles (company_admin, manager, platform_admin; viewers and auditors as office readers) still read every
--     note and care plan of the organisation;
--   * the client portal's own policy ("Client reads own care plans");
--   * writes: client_notes' insert, update and delete policies are untouched; care plans' one every-command policy
--     becomes one policy per command, the three write policies holding exactly its organisation check (the restrictive
--     clinical_plan_write_* policies still decide who writes a plan);
--   * the phone app, the portals and server jobs, which read through SECURITY DEFINER functions or the service role.
-- supabase/tests/participant_notes_care_plans_scope_regression.sql pins it.
-- HOW: policies dropped and created again (a second run changes nothing).

drop policy if exists "client_notes_select" on public.client_notes;
create policy "client_notes_select" on public.client_notes for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid())) and public._can_read_client(client_id));
comment on policy "client_notes_select" on public.client_notes is
  'Q72: a note is read by whoever may read its participant (public._can_read_client, as clients_select), in the caller''s organisation.';

drop policy if exists "Tenant isolation for care_plans" on public.care_plans;
drop policy if exists "care_plans_select" on public.care_plans;
drop policy if exists "care_plans_insert" on public.care_plans;
drop policy if exists "care_plans_update" on public.care_plans;
drop policy if exists "care_plans_delete" on public.care_plans;
create policy "care_plans_select" on public.care_plans for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid())) and public._can_read_client(client_id));
create policy "care_plans_insert" on public.care_plans for insert to authenticated
  with check (tenant_id = get_user_tenant_id(auth.uid()));
create policy "care_plans_update" on public.care_plans for update to authenticated
  using (tenant_id = get_user_tenant_id(auth.uid())) with check (tenant_id = get_user_tenant_id(auth.uid()));
create policy "care_plans_delete" on public.care_plans for delete to authenticated
  using (tenant_id = get_user_tenant_id(auth.uid()));
comment on policy "care_plans_select" on public.care_plans is
  'Q72: a care plan is read by whoever may read its participant (public._can_read_client, as clients_select), in the caller''s organisation; the client portal has its own policy.';
comment on policy "care_plans_insert" on public.care_plans is
  'Q72: the organisation check of the old "Tenant isolation for care_plans", for writes; clinical_plan_write_insert decides who.';
comment on policy "care_plans_update" on public.care_plans is
  'Q72: the organisation check of the old "Tenant isolation for care_plans", for writes; clinical_plan_write_update decides who.';
comment on policy "care_plans_delete" on public.care_plans is
  'Q72: the organisation check of the old "Tenant isolation for care_plans", for writes; clinical_plan_write_delete decides who.';
