-- Task #12: every write a client role (anon, authenticated) can make through RLS is tied to the caller's own tenant.
--
-- The hotfix review (20261029110000) left these live: profile_change_requests and worker_referrals inserts that
-- tied nothing but the actor (BYP-3, BYP-7), the public family_verification_attempts insert that let anon lock any
-- IP out of family verification (BYP-4), entity-member branches that never tied tenant_id on pm_payment_batches,
-- pm_invoice_intake, pm_payment_batch_items and business_entity_documents (BYP-5), the qualification-documents
-- upload branch with no tenant prefix tie (BYP-9), and a catalog gate that counted any identity-function call as a
-- tie (BYP-6). The sweep added: tenants self-insert on any plan, a notifications update that could move a row to
-- another tenant, a profiles self-insert that could join another tenant after the user's own tenant was deleted,
-- and ~175 tables whose policies tie the row's tenant_id but not its references (client_id, employee_id, shift_id,
-- invoice_id, care_plan_id, ...), so an own-tenant row could point at another tenant's row - and on payments,
-- invoice_line_items, budget_ledger, client_attendance and client_shifts, definer triggers then rewrote the other
-- tenant's invoice status, invoice totals, funding-bucket balances and shift delivery.
--
-- Sections: 1 tie helpers; 2 the named findings; 3 restrictive same-tenant reference ties (generated from the gate's
-- list after section 2, written out as plain policies); 4 the pg_depend-based gate, client_write_tie_gaps(), used by
-- the self-check below and by restrictive_auditor_policies_regression R3; 5 the self-check.
--
-- Not changed here (reported, owned elsewhere): ndis_claims policies (task #10), subcontractor_shift_claims (task #4),
-- user_roles and auditor_* (task #5), help_guide_misses and platform_support_tickets (task #7); the gate lists them
-- with their owner. Same-tenant forgery of audit_logs rows (not cross-tenant) is left for its own hardening item.
-- Re-applying this migration is a no-op: functions are replaced, policies dropped and re-created, revokes repeat.

-- ---- 1. tie helpers ---------------------------------------------------------------------------------------------
-- ref_in_tenant(parent, id, tenant): false only when the parent row `id` exists and belongs to a DIFFERENT tenant
-- than `tenant` (a parent whose tenant_id is NULL - a shared row - and an id that matches no row both pass; a NULL id
-- passes). SECURITY DEFINER so the check sees the parent even where the caller's RLS hides it (another tenant's
-- row is exactly what must be found), and so a policy that calls it cannot recurse into the parent's policies.
-- It reveals no more than "this uuid is a row of another tenant", and only to a caller who already holds the uuid.
create or replace function public.ref_in_tenant(p_parent regclass, p_id uuid, p_tenant uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $f$
declare
  v_conflict boolean;
begin
  if p_id is null then
    return true;
  end if;
  execute format('select exists (select 1 from %s p where p.id = $1 and p.tenant_id is not null and p.tenant_id is distinct from $2)',
                 p_parent)
     into v_conflict using p_id, p_tenant;
  return not v_conflict;
end $f$;

-- ref_in_tenant_of(parent, id, anchor, anchor_id): the same check for a table with no tenant_id of its own (an order
-- line, a cart item): the parent row must not belong to a different tenant than the anchor row (the order, the cart).
create or replace function public.ref_in_tenant_of(p_parent regclass, p_id uuid, p_anchor regclass, p_anchor_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $f$
declare
  v_tenant uuid;
begin
  if p_id is null or p_anchor_id is null then
    return true;
  end if;
  execute format('select a.tenant_id from %s a where a.id = $1', p_anchor) into v_tenant using p_anchor_id;
  if v_tenant is null then
    return true;
  end if;
  return public.ref_in_tenant(p_parent, p_id, v_tenant);
end $f$;

revoke all on function public.ref_in_tenant(regclass, uuid, uuid) from public;
revoke all on function public.ref_in_tenant_of(regclass, uuid, regclass, uuid) from public;
-- policies run as the caller, so the client roles must be able to execute the helpers their policies call
grant execute on function public.ref_in_tenant(regclass, uuid, uuid) to anon, authenticated, service_role;
grant execute on function public.ref_in_tenant_of(regclass, uuid, regclass, uuid) to anon, authenticated, service_role;

-- ---- 2. named findings ------------------------------------------------------------------------------------------

-- BYP-3 profile_change_requests: the insert check was only requested_by = auth.uid(), so any login with no employee
-- row could queue a change (bank details included) against another tenant's employee, applied when that tenant
-- approves. The one client writer (WorkerPortal, the employee's own /worker page) sends its own tenant, its own
-- employees row and its own uid; the worker phone app goes through worker_mobile_request_profile_change (definer).
drop policy if exists "Workers create requests" on public.profile_change_requests;
create policy "Workers create requests" on public.profile_change_requests
  for insert to authenticated
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and requested_by = auth.uid()
    and employee_id in (
      select e.id from public.employees e
       where e.tenant_id = public.get_user_tenant_id(auth.uid()) and e.user_id = auth.uid()));

-- BYP-7 worker_referrals: the insert check was only submitted_by = auth.uid(), so any login could file a referral
-- into any tenant. The client writer (WorkerPortal) sends its own tenant and uid; family referrals come through
-- the family-portal-feedback edge function (service role).
drop policy if exists "Workers create referrals" on public.worker_referrals;
create policy "Workers create referrals" on public.worker_referrals
  for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid()) and submitted_by = auth.uid());

-- BYP-4 family_verification_attempts: the public insert (WITH CHECK true) let anon future-date attempted_at and
-- lock any IP out of family verification. Nothing in the app writes the table as a client: the only writer is the
-- service-role client in supabase/functions/family-verify, which this does not affect. So there is no public form
-- to keep, and the policy and the client insert grants go.
drop policy if exists "Public can insert verification attempts (rate-limited via trigg" on public.family_verification_attempts;
revoke insert on public.family_verification_attempts from anon, authenticated;

-- NEW tenants: "Users without tenant can create one" let any tenant-less login create a tenant on any plan
-- (enterprise included), around atomic-onboard's plan and segment checks. Every tenant is created by a service-role
-- client (atomic-onboard) or a definer function (provision_subcontractor_workspace), never through this policy.
drop policy if exists "Users without tenant can create one" on public.tenants;

-- NEW profiles: a login whose tenant was deleted (the profile cascades away, the auth user stays) could insert a
-- profile with any tenant_id and read that tenant. Profiles are created by handle_new_user (definer, tenant NULL);
-- no client inserts one. A self-insert may only recreate a tenant-less profile.
drop policy if exists "Users can insert their own profile" on public.profiles;
create policy "Users can insert their own profile" on public.profiles
  for insert to authenticated
  with check (id = auth.uid() and tenant_id is null);

-- NEW notifications: the update policy had no WITH CHECK, so a user could move their own notification to another
-- tenant. The client writers (NotificationCenter, the mobile portals) only set is_read; the row keeps its tenant
-- (read from the stored row, because portal logins have no tenant of their own) and stays the caller's.
drop policy if exists "Users can update own notifications" on public.notifications;
create policy "Users can update own notifications" on public.notifications
  for update to authenticated
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and not (tenant_id is distinct from (select n.tenant_id from public.notifications n where n.id = notifications.id)));

-- BYP-5 pm_payment_batches / pm_invoice_intake / pm_payment_batch_items: the entity-member branch never tied
-- tenant_id, so an owner/admin of an entity wrote batches, intake and batch items stamped with another tenant (and
-- re-pointed their own rows). No client writes these tables: the app reads them through get_pm_payment_batches /
-- get_pm_payment_batch_items and writes them through definer RPCs (create/cancel/mark_pm_payment_batch_paid,
-- create_pm_invoice_intake, attach_pm_intake_file, save_pm_intake_extraction, pm_enter_intake_invoice,
-- reject_pm_invoice_intake) and the service-role inbound-email function. The policies keep their read half only.
drop policy if exists pm_payment_batches_entity_admin on public.pm_payment_batches;
drop policy if exists pm_payment_batches_entity_admin_read on public.pm_payment_batches;
create policy pm_payment_batches_entity_admin_read on public.pm_payment_batches
  for select to authenticated
  using (
    exists (select 1 from public.business_entity_members m
             where m.entity_id = pm_payment_batches.entity_id and m.user_id = auth.uid() and m.active
               and m.role = any (array['owner', 'admin']))
    or (public.get_user_tenant_id(auth.uid()) = tenant_id
        and (public.has_role(auth.uid(), 'company_admin'::public.app_role)
             or public.has_role(auth.uid(), 'platform_admin'::public.app_role))));

drop policy if exists pm_invoice_intake_entity_admin_all on public.pm_invoice_intake;
drop policy if exists pm_invoice_intake_entity_admin_read on public.pm_invoice_intake;
create policy pm_invoice_intake_entity_admin_read on public.pm_invoice_intake
  for select to authenticated
  using (
    exists (select 1 from public.business_entity_members m
             where m.entity_id = pm_invoice_intake.entity_id and m.user_id = auth.uid() and m.active
               and m.role = any (array['owner', 'admin']))
    or (public.get_user_tenant_id(auth.uid()) = tenant_id
        and (public.has_role(auth.uid(), 'manager'::public.app_role)
             or public.has_role(auth.uid(), 'company_admin'::public.app_role)
             or public.has_role(auth.uid(), 'platform_admin'::public.app_role))));

drop policy if exists pm_payment_batch_items_via_batch on public.pm_payment_batch_items;
drop policy if exists pm_payment_batch_items_via_batch_read on public.pm_payment_batch_items;
create policy pm_payment_batch_items_via_batch_read on public.pm_payment_batch_items
  for select to authenticated
  using (exists (select 1 from public.pm_payment_batches b where b.id = pm_payment_batch_items.batch_id));

revoke insert, update, delete on public.pm_payment_batches from anon, authenticated;
revoke insert, update, delete on public.pm_invoice_intake from anon, authenticated;
revoke insert, update, delete on public.pm_payment_batch_items from anon, authenticated;

-- BYP-5 business_entity_documents (bed_member_rw): the member branch ties the entity, not tenant_id, so a member
-- wrote documents stamped with another tenant. It keeps its client writers (OnboardingForm inserts and updates
-- without tenant_id; tg_bed_set_defaults fills it from the entity before the check runs); the restrictive
-- same_tenant_refs_* policies in section 3 tie tenant_id to the entity's tenant.

-- BYP-9 storage qualification-documents: the employee branch of qualification_docs_write checked only that the
-- second folder is the caller's employee row, so a worker could upload under any tenant's prefix (and that
-- tenant's managers then read it). Both branches now require the first folder to be the caller's tenant, and the
-- employee row to be in that tenant. The app's only client writer is QualificationDialog (managers, staff
-- branch); workers upload through the worker-mobile-qualification-upload edge function (service role).
drop policy if exists qualification_docs_write on storage.objects;
create policy qualification_docs_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'qualification-documents'
    and ((storage.foldername(name))[1])::uuid = public.get_user_tenant_id(auth.uid())
    and (exists (select 1 from public.user_roles ur
                  where ur.user_id = auth.uid() and ur.role = any (array['company_admin'::public.app_role, 'manager'::public.app_role]))
         or ((storage.foldername(name))[2])::uuid in (
              select e.id from public.employees e
               where e.user_id = auth.uid() and e.tenant_id = public.get_user_tenant_id(auth.uid()))));

-- ---- 3. same-tenant reference ties (restrictive) --------------------------------------------------------------
-- One RESTRICTIVE policy per command on every client-writable table whose permissive policies leave a reference
-- untied (the gate's G3 list, after sections 1-2). RESTRICTIVE policies are ANDed with whatever permissive policy
-- admits the write, so every branch - tenant staff, family, entity member, operator - gets the tie, and a
-- permissive policy added later inherits it. Each tie refuses a reference to a row of ANOTHER tenant than the
-- written row's tenant_id (for a person: a login whose profile is in another tenant, unless it is the caller);
-- NULL references, shared rows (tenant_id NULL) and tenant-less portal logins pass. Updates re-check tenant
-- references only (a person's tenant can change after the row is written). Definer functions and the service
-- role bypass RLS and are not affected.

drop policy if exists same_tenant_refs_insert on public.aged_care_claims;
create policy same_tenant_refs_insert on public.aged_care_claims as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.aged_care_claims;
create policy same_tenant_refs_update on public.aged_care_claims as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_actions;
create policy same_tenant_refs_insert on public.agent_actions as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id)
        and public.ref_in_tenant('public.agent_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_approvals;
create policy same_tenant_refs_insert on public.agent_approvals as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id)
        and public.ref_in_tenant('public.agent_plans'::regclass, plan_id, tenant_id)
        and (reviewed_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, reviewed_by, tenant_id)));

drop policy if exists same_tenant_refs_update on public.agent_approvals;
create policy same_tenant_refs_update on public.agent_approvals as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id)
        and public.ref_in_tenant('public.agent_plans'::regclass, plan_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_memory;
create policy same_tenant_refs_insert on public.agent_memory as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.agent_memory;
create policy same_tenant_refs_update on public.agent_memory as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_messages;
create policy same_tenant_refs_insert on public.agent_messages as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, from_agent_id, tenant_id)
        and public.ref_in_tenant('public.agents'::regclass, to_agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_plans;
create policy same_tenant_refs_insert on public.agent_plans as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.agent_plans;
create policy same_tenant_refs_update on public.agent_plans as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_scores;
create policy same_tenant_refs_insert on public.agent_scores as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_usage_logs;
create policy same_tenant_refs_insert on public.agent_usage_logs as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agents;
create policy same_tenant_refs_insert on public.agents as restrictive for insert to anon, authenticated
  with check ((created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id)));

drop policy if exists same_tenant_refs_insert on public.applicants;
create policy same_tenant_refs_insert on public.applicants as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.job_positions'::regclass, job_position_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.applicants;
create policy same_tenant_refs_update on public.applicants as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.job_positions'::regclass, job_position_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.appraisals;
create policy same_tenant_refs_insert on public.appraisals as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.appraisals;
create policy same_tenant_refs_update on public.appraisals as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.attendances;
create policy same_tenant_refs_insert on public.attendances as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.attendances;
create policy same_tenant_refs_update on public.attendances as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.audit_results;
create policy same_tenant_refs_insert on public.audit_results as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bank_accounts;
create policy same_tenant_refs_insert on public.bank_accounts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.basiq_connections'::regclass, basiq_connection_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bank_accounts;
create policy same_tenant_refs_update on public.bank_accounts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.basiq_connections'::regclass, basiq_connection_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bank_import_logs;
create policy same_tenant_refs_insert on public.bank_import_logs as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bank_import_logs;
create policy same_tenant_refs_update on public.bank_import_logs as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bank_sync_logs;
create policy same_tenant_refs_insert on public.bank_sync_logs as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.ref_in_tenant('public.basiq_connections'::regclass, basiq_connection_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bank_sync_logs;
create policy same_tenant_refs_update on public.bank_sync_logs as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.ref_in_tenant('public.basiq_connections'::regclass, basiq_connection_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bank_transactions;
create policy same_tenant_refs_insert on public.bank_transactions as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, matched_invoice_id, tenant_id)
        and public.ref_in_tenant('public.payments'::regclass, matched_payment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bank_transactions;
create policy same_tenant_refs_update on public.bank_transactions as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, matched_invoice_id, tenant_id)
        and public.ref_in_tenant('public.payments'::regclass, matched_payment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.behaviour_support_plans;
create policy same_tenant_refs_insert on public.behaviour_support_plans as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.behaviour_support_plans;
create policy same_tenant_refs_update on public.behaviour_support_plans as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bill_of_materials;
create policy same_tenant_refs_insert on public.bill_of_materials as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bill_of_materials;
create policy same_tenant_refs_update on public.bill_of_materials as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bom_items;
create policy same_tenant_refs_insert on public.bom_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.bill_of_materials'::regclass, bom_id));

drop policy if exists same_tenant_refs_update on public.bom_items;
create policy same_tenant_refs_update on public.bom_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.bill_of_materials'::regclass, bom_id));

drop policy if exists same_tenant_refs_insert on public.bookings;
create policy same_tenant_refs_insert on public.bookings as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.appointment_types'::regclass, appointment_type_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bookings;
create policy same_tenant_refs_update on public.bookings as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.appointment_types'::regclass, appointment_type_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.budget_ledger;
create policy same_tenant_refs_insert on public.budget_ledger as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.funding_buckets'::regclass, funding_bucket_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.business_entity_documents;
create policy same_tenant_refs_insert on public.business_entity_documents as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.business_entity_documents;
create policy same_tenant_refs_update on public.business_entity_documents as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.call_logs;
create policy same_tenant_refs_insert on public.call_logs as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.call_logs;
create policy same_tenant_refs_update on public.call_logs as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.campaign_contacts;
create policy same_tenant_refs_insert on public.campaign_contacts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant_of('public.partners'::regclass, partner_id, 'public.email_campaigns'::regclass, campaign_id));

drop policy if exists same_tenant_refs_update on public.campaign_contacts;
create policy same_tenant_refs_update on public.campaign_contacts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant_of('public.partners'::regclass, partner_id, 'public.email_campaigns'::regclass, campaign_id));

drop policy if exists same_tenant_refs_insert on public.cancellation_pay_items;
create policy same_tenant_refs_insert on public.cancellation_pay_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, fill_shift_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.cancellation_pay_items;
create policy same_tenant_refs_update on public.cancellation_pay_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, fill_shift_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.care_minute_entries;
create policy same_tenant_refs_insert on public.care_minute_entries as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.care_minute_entries;
create policy same_tenant_refs_update on public.care_minute_entries as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.care_plan_goals;
create policy same_tenant_refs_insert on public.care_plan_goals as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.care_plan_goals;
create policy same_tenant_refs_update on public.care_plan_goals as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.care_plan_supports;
create policy same_tenant_refs_insert on public.care_plan_supports as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.care_plan_supports;
create policy same_tenant_refs_update on public.care_plan_supports as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.care_plans;
create policy same_tenant_refs_insert on public.care_plans as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.care_plans;
create policy same_tenant_refs_update on public.care_plans as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.carer_skills;
create policy same_tenant_refs_insert on public.carer_skills as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.carer_skills;
create policy same_tenant_refs_update on public.carer_skills as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.cart_items;
create policy same_tenant_refs_insert on public.cart_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.carts'::regclass, cart_id));

drop policy if exists same_tenant_refs_update on public.cart_items;
create policy same_tenant_refs_update on public.cart_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.carts'::regclass, cart_id));

drop policy if exists same_tenant_refs_insert on public.carts;
create policy same_tenant_refs_insert on public.carts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.carts;
create policy same_tenant_refs_update on public.carts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.chat_messages;
create policy same_tenant_refs_insert on public.chat_messages as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.chat_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.chat_messages;
create policy same_tenant_refs_update on public.chat_messages as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.chat_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_acecqa_assessments;
create policy same_tenant_refs_insert on public.childcare_acecqa_assessments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_attendance;
create policy same_tenant_refs_insert on public.childcare_attendance as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_kiosk_devices'::regclass, kiosk_device_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_attendance;
create policy same_tenant_refs_update on public.childcare_attendance as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_kiosk_devices'::regclass, kiosk_device_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_bookings;
create policy same_tenant_refs_insert on public.childcare_bookings as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_bookings;
create policy same_tenant_refs_update on public.childcare_bookings as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_child_health_records;
create policy same_tenant_refs_insert on public.childcare_child_health_records as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_child_health_records;
create policy same_tenant_refs_update on public.childcare_child_health_records as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_enrolments;
create policy same_tenant_refs_insert on public.childcare_enrolments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_enrolments;
create policy same_tenant_refs_update on public.childcare_enrolments as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_kiosk_devices;
create policy same_tenant_refs_insert on public.childcare_kiosk_devices as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_kiosk_devices;
create policy same_tenant_refs_update on public.childcare_kiosk_devices as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_nqf_quality_areas;
create policy same_tenant_refs_insert on public.childcare_nqf_quality_areas as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_nqf_quality_areas;
create policy same_tenant_refs_update on public.childcare_nqf_quality_areas as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_qip_actions;
create policy same_tenant_refs_insert on public.childcare_qip_actions as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_qip_actions;
create policy same_tenant_refs_update on public.childcare_qip_actions as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_rooms;
create policy same_tenant_refs_insert on public.childcare_rooms as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_rooms;
create policy same_tenant_refs_update on public.childcare_rooms as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_allergies;
create policy same_tenant_refs_insert on public.client_allergies as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_allergies;
create policy same_tenant_refs_update on public.client_allergies as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_assignments;
create policy same_tenant_refs_insert on public.client_assignments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_assignments;
create policy same_tenant_refs_update on public.client_assignments as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_attendance;
create policy same_tenant_refs_insert on public.client_attendance as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_attendance;
create policy same_tenant_refs_update on public.client_attendance as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_clinical_conflicts;
create policy same_tenant_refs_insert on public.client_clinical_conflicts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_clinical_conflicts;
create policy same_tenant_refs_update on public.client_clinical_conflicts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_clinical_profile;
create policy same_tenant_refs_insert on public.client_clinical_profile as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_contacts'::regclass, epoa_contact_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_clinical_profile;
create policy same_tenant_refs_update on public.client_clinical_profile as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_contacts'::regclass, epoa_contact_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_conditions;
create policy same_tenant_refs_insert on public.client_conditions as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_conditions;
create policy same_tenant_refs_update on public.client_conditions as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_consents;
create policy same_tenant_refs_insert on public.client_consents as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_consents'::regclass, supersedes, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_contacts;
create policy same_tenant_refs_insert on public.client_contacts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_contacts;
create policy same_tenant_refs_update on public.client_contacts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_documents;
create policy same_tenant_refs_insert on public.client_documents as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_documents;
create policy same_tenant_refs_update on public.client_documents as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_notes;
create policy same_tenant_refs_insert on public.client_notes as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.care_plan_goals'::regclass, related_goal_id, tenant_id)
        and public.ref_in_tenant('public.coordinator_billing_entries'::regclass, sc_billing_entry_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_notes;
create policy same_tenant_refs_update on public.client_notes as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.care_plan_goals'::regclass, related_goal_id, tenant_id)
        and public.ref_in_tenant('public.coordinator_billing_entries'::regclass, sc_billing_entry_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_shifts;
create policy same_tenant_refs_insert on public.client_shifts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_shifts;
create policy same_tenant_refs_update on public.client_shifts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.clients;
create policy same_tenant_refs_insert on public.clients as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and (user_id = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, user_id, tenant_id)));

drop policy if exists same_tenant_refs_update on public.clients;
create policy same_tenant_refs_update on public.clients as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.clinical_appointments;
create policy same_tenant_refs_insert on public.clinical_appointments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, escort_shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.clinical_appointments;
create policy same_tenant_refs_update on public.clinical_appointments as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, escort_shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.compliance_checklist_items;
create policy same_tenant_refs_insert on public.compliance_checklist_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.compliance_checklist_items;
create policy same_tenant_refs_update on public.compliance_checklist_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.compliance_escalations;
create policy same_tenant_refs_insert on public.compliance_escalations as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.compliance_escalations;
create policy same_tenant_refs_update on public.compliance_escalations as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.coordinator_billing_entries;
create policy same_tenant_refs_insert on public.coordinator_billing_entries as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.coordinator_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.coordinator_billing_entries;
create policy same_tenant_refs_update on public.coordinator_billing_entries as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.coordinator_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.coordinator_sessions;
create policy same_tenant_refs_insert on public.coordinator_sessions as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.coordinator_sessions;
create policy same_tenant_refs_update on public.coordinator_sessions as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.crm_activities;
create policy same_tenant_refs_insert on public.crm_activities as restrictive for insert to anon, authenticated
  with check ((created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id))
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.crm_contacts;
create policy same_tenant_refs_insert on public.crm_contacts as restrictive for insert to anon, authenticated
  with check ((created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id)));

drop policy if exists same_tenant_refs_insert on public.crm_deals;
create policy same_tenant_refs_insert on public.crm_deals as restrictive for insert to anon, authenticated
  with check ((assigned_to = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, assigned_to, tenant_id))
        and public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.crm_deals;
create policy same_tenant_refs_update on public.crm_deals as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.departments;
create policy same_tenant_refs_insert on public.departments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.departments'::regclass, parent_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.departments;
create policy same_tenant_refs_update on public.departments as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.departments'::regclass, parent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.document_compliance;
create policy same_tenant_refs_insert on public.document_compliance as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.document_compliance;
create policy same_tenant_refs_update on public.document_compliance as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.document_folders;
create policy same_tenant_refs_insert on public.document_folders as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.document_folders'::regclass, parent_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.document_folders;
create policy same_tenant_refs_update on public.document_folders as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.document_folders'::regclass, parent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.email_logs;
create policy same_tenant_refs_insert on public.email_logs as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.email_campaigns'::regclass, campaign_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.email_logs;
create policy same_tenant_refs_update on public.email_logs as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.email_campaigns'::regclass, campaign_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.emar_records;
create policy same_tenant_refs_insert on public.emar_records as restrictive for insert to anon, authenticated
  with check ((administered_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, administered_by, tenant_id))
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.medications'::regclass, medication_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, witness_employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.emar_records;
create policy same_tenant_refs_update on public.emar_records as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.medications'::regclass, medication_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, witness_employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.employee_qualifications;
create policy same_tenant_refs_insert on public.employee_qualifications as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.employee_qualifications;
create policy same_tenant_refs_update on public.employee_qualifications as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.employees;
create policy same_tenant_refs_insert on public.employees as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.departments'::regclass, department_id, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id)
        and (user_id = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, user_id, tenant_id)));

drop policy if exists same_tenant_refs_update on public.employees;
create policy same_tenant_refs_update on public.employees as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.departments'::regclass, department_id, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.engineering_changes;
create policy same_tenant_refs_insert on public.engineering_changes as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.engineering_changes;
create policy same_tenant_refs_update on public.engineering_changes as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.enrollments;
create policy same_tenant_refs_insert on public.enrollments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.courses'::regclass, course_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and (user_id = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, user_id, tenant_id)));

drop policy if exists same_tenant_refs_update on public.enrollments;
create policy same_tenant_refs_update on public.enrollments as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.courses'::regclass, course_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.error_logs;
create policy same_tenant_refs_insert on public.error_logs as restrictive for insert to anon, authenticated
  with check ((user_id = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, user_id, tenant_id)));

drop policy if exists same_tenant_refs_insert on public.event_registrations;
create policy same_tenant_refs_insert on public.event_registrations as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.events'::regclass, event_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.event_registrations;
create policy same_tenant_refs_update on public.event_registrations as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.events'::regclass, event_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.expenses;
create policy same_tenant_refs_insert on public.expenses as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.expenses;
create policy same_tenant_refs_update on public.expenses as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.family_portal_feedback;
create policy same_tenant_refs_insert on public.family_portal_feedback as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.family_portal_feedback;
create policy same_tenant_refs_update on public.family_portal_feedback as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.family_portal_users;
create policy same_tenant_refs_insert on public.family_portal_users as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and (user_id = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, user_id, tenant_id)));

drop policy if exists same_tenant_refs_update on public.family_portal_users;
create policy same_tenant_refs_update on public.family_portal_users as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.field_tasks;
create policy same_tenant_refs_insert on public.field_tasks as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.field_tasks;
create policy same_tenant_refs_update on public.field_tasks as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.forum_replies;
create policy same_tenant_refs_insert on public.forum_replies as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.forum_topics'::regclass, topic_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.forum_replies;
create policy same_tenant_refs_update on public.forum_replies as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.forum_topics'::regclass, topic_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.funding_buckets;
create policy same_tenant_refs_insert on public.funding_buckets as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.funding_buckets;
create policy same_tenant_refs_update on public.funding_buckets as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.funding_periods;
create policy same_tenant_refs_insert on public.funding_periods as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.funding_periods;
create policy same_tenant_refs_update on public.funding_periods as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.geofence_violations;
create policy same_tenant_refs_insert on public.geofence_violations as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.geofence_violations;
create policy same_tenant_refs_update on public.geofence_violations as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.incidents;
create policy same_tenant_refs_insert on public.incidents as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, assigned_to, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.engagement_classifications'::regclass, engagement_classification_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, source_compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.form_submissions'::regclass, source_submission_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.incidents;
create policy same_tenant_refs_update on public.incidents as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, assigned_to, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.engagement_classifications'::regclass, engagement_classification_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, source_compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.form_submissions'::regclass, source_submission_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.invoice_adjustments;
create policy same_tenant_refs_insert on public.invoice_adjustments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.invoice_adjustments;
create policy same_tenant_refs_update on public.invoice_adjustments as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.invoice_items;
create policy same_tenant_refs_insert on public.invoice_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.invoices'::regclass, invoice_id));

drop policy if exists same_tenant_refs_update on public.invoice_items;
create policy same_tenant_refs_update on public.invoice_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.invoices'::regclass, invoice_id));

drop policy if exists same_tenant_refs_insert on public.invoice_line_items;
create policy same_tenant_refs_insert on public.invoice_line_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.invoice_line_items;
create policy same_tenant_refs_update on public.invoice_line_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.invoices;
create policy same_tenant_refs_insert on public.invoices as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, billing_client_id, tenant_id)
        and public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and (created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id))
        and public.ref_in_tenant('public.engagement_classifications'::regclass, engagement_classification_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.ref_in_tenant('public.sales_orders'::regclass, order_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.invoices;
create policy same_tenant_refs_update on public.invoices as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, billing_client_id, tenant_id)
        and public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.engagement_classifications'::regclass, engagement_classification_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.ref_in_tenant('public.sales_orders'::regclass, order_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.km_reimbursements;
create policy same_tenant_refs_insert on public.km_reimbursements as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.km_reimbursements;
create policy same_tenant_refs_update on public.km_reimbursements as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.leads;
create policy same_tenant_refs_insert on public.leads as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.crm_deals'::regclass, converted_deal_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.leads;
create policy same_tenant_refs_update on public.leads as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.crm_deals'::regclass, converted_deal_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.leave_requests;
create policy same_tenant_refs_insert on public.leave_requests as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and (reviewed_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, reviewed_by, tenant_id)));

drop policy if exists same_tenant_refs_update on public.leave_requests;
create policy same_tenant_refs_update on public.leave_requests as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.maintenance_requests;
create policy same_tenant_refs_insert on public.maintenance_requests as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.equipment'::regclass, equipment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.maintenance_requests;
create policy same_tenant_refs_update on public.maintenance_requests as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.equipment'::regclass, equipment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.manufacturing_orders;
create policy same_tenant_refs_insert on public.manufacturing_orders as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.bill_of_materials'::regclass, bom_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.manufacturing_orders;
create policy same_tenant_refs_update on public.manufacturing_orders as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.bill_of_materials'::regclass, bom_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.medications;
create policy same_tenant_refs_insert on public.medications as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.medications;
create policy same_tenant_refs_update on public.medications as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.message_threads;
create policy same_tenant_refs_insert on public.message_threads as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.message_threads;
create policy same_tenant_refs_update on public.message_threads as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.ndis_funding_categories;
create policy same_tenant_refs_insert on public.ndis_funding_categories as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.ndis_funding_categories;
create policy same_tenant_refs_update on public.ndis_funding_categories as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.ndis_service_bookings;
create policy same_tenant_refs_insert on public.ndis_service_bookings as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, provider_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.ndis_service_bookings;
create policy same_tenant_refs_update on public.ndis_service_bookings as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, provider_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.participant_engagements;
create policy same_tenant_refs_insert on public.participant_engagements as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.participant_engagements;
create policy same_tenant_refs_update on public.participant_engagements as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.payments;
create policy same_tenant_refs_insert on public.payments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.payments;
create policy same_tenant_refs_update on public.payments as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.payroll_entries;
create policy same_tenant_refs_insert on public.payroll_entries as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.payroll_entries;
create policy same_tenant_refs_update on public.payroll_entries as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.payroll_payment_batches;
create policy same_tenant_refs_insert on public.payroll_payment_batches as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.payroll_bank_sessions'::regclass, bank_session_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.payroll_payment_batches;
create policy same_tenant_refs_update on public.payroll_payment_batches as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.payroll_bank_sessions'::regclass, bank_session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.payslips;
create policy same_tenant_refs_insert on public.payslips as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.payslips;
create policy same_tenant_refs_update on public.payslips as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.planning_slots;
create policy same_tenant_refs_insert on public.planning_slots as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.planning_slots;
create policy same_tenant_refs_update on public.planning_slots as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.portal_requests;
create policy same_tenant_refs_insert on public.portal_requests as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.portal_requests;
create policy same_tenant_refs_update on public.portal_requests as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.pos_order_items;
create policy same_tenant_refs_insert on public.pos_order_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.pos_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_update on public.pos_order_items;
create policy same_tenant_refs_update on public.pos_order_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.pos_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_insert on public.pos_orders;
create policy same_tenant_refs_insert on public.pos_orders as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.pos_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.pos_orders;
create policy same_tenant_refs_update on public.pos_orders as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.pos_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.print_jobs;
create policy same_tenant_refs_insert on public.print_jobs as restrictive for insert to anon, authenticated
  with check ((user_id = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, user_id, tenant_id)));

drop policy if exists same_tenant_refs_insert on public.privacy_complaints;
create policy same_tenant_refs_insert on public.privacy_complaints as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.data_breach_assessments'::regclass, breach_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.privacy_complaints;
create policy same_tenant_refs_update on public.privacy_complaints as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.data_breach_assessments'::regclass, breach_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.profile_change_requests;
create policy same_tenant_refs_insert on public.profile_change_requests as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.profile_change_requests;
create policy same_tenant_refs_update on public.profile_change_requests as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.projects;
create policy same_tenant_refs_insert on public.projects as restrictive for insert to anon, authenticated
  with check ((created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id)));

drop policy if exists same_tenant_refs_insert on public.purchase_order_items;
create policy same_tenant_refs_insert on public.purchase_order_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.purchase_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_update on public.purchase_order_items;
create policy same_tenant_refs_update on public.purchase_order_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.purchase_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_insert on public.purchase_orders;
create policy same_tenant_refs_insert on public.purchase_orders as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.purchase_orders;
create policy same_tenant_refs_update on public.purchase_orders as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.quality_alerts;
create policy same_tenant_refs_insert on public.quality_alerts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.quality_alerts;
create policy same_tenant_refs_update on public.quality_alerts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.quality_checks;
create policy same_tenant_refs_insert on public.quality_checks as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.quality_checks;
create policy same_tenant_refs_update on public.quality_checks as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.reconciliations;
create policy same_tenant_refs_insert on public.reconciliations as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.bank_transactions'::regclass, bank_transaction_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, linked_invoice_id, tenant_id)
        and public.ref_in_tenant('public.payments'::regclass, linked_payment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.reconciliations;
create policy same_tenant_refs_update on public.reconciliations as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.bank_transactions'::regclass, bank_transaction_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, linked_invoice_id, tenant_id)
        and public.ref_in_tenant('public.payments'::regclass, linked_payment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.referrals;
create policy same_tenant_refs_insert on public.referrals as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.job_positions'::regclass, job_position_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, referred_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.referrals;
create policy same_tenant_refs_update on public.referrals as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.job_positions'::regclass, job_position_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, referred_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.regulatory_notifications;
create policy same_tenant_refs_update on public.regulatory_notifications as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.incidents'::regclass, incident_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.rental_orders;
create policy same_tenant_refs_insert on public.rental_orders as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.rental_orders;
create policy same_tenant_refs_update on public.rental_orders as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.reorder_rules;
create policy same_tenant_refs_insert on public.reorder_rules as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, vendor_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.reorder_rules;
create policy same_tenant_refs_update on public.reorder_rules as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, vendor_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.repair_orders;
create policy same_tenant_refs_insert on public.repair_orders as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.repair_orders;
create policy same_tenant_refs_update on public.repair_orders as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.resident_details;
create policy same_tenant_refs_insert on public.resident_details as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.resident_details;
create policy same_tenant_refs_update on public.resident_details as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.restaurant_tables;
create policy same_tenant_refs_insert on public.restaurant_tables as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.pos_orders'::regclass, current_order_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.restaurant_tables;
create policy same_tenant_refs_update on public.restaurant_tables as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.pos_orders'::regclass, current_order_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.restrictive_practice_authorisations;
create policy same_tenant_refs_insert on public.restrictive_practice_authorisations as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.behaviour_support_plans'::regclass, bsp_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.restrictive_practice_authorisations;
create policy same_tenant_refs_update on public.restrictive_practice_authorisations as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.behaviour_support_plans'::regclass, bsp_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.restrictive_practice_uses;
create policy same_tenant_refs_insert on public.restrictive_practice_uses as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.restrictive_practice_authorisations'::regclass, authorisation_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.roster_template_shifts;
create policy same_tenant_refs_insert on public.roster_template_shifts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.roster_templates'::regclass, template_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.roster_template_shifts;
create policy same_tenant_refs_update on public.roster_template_shifts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.roster_templates'::regclass, template_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sales_order_items;
create policy same_tenant_refs_insert on public.sales_order_items as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.sales_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_update on public.sales_order_items;
create policy same_tenant_refs_update on public.sales_order_items as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.sales_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_insert on public.sales_orders;
create policy same_tenant_refs_insert on public.sales_orders as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and (created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id))
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sales_orders;
create policy same_tenant_refs_update on public.sales_orders as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sc_recommendations;
create policy same_tenant_refs_insert on public.sc_recommendations as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sc_recommendations;
create policy same_tenant_refs_update on public.sc_recommendations as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.schads_worker_mapping;
create policy same_tenant_refs_insert on public.schads_worker_mapping as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.schads_worker_mapping;
create policy same_tenant_refs_update on public.schads_worker_mapping as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.screening_records;
create policy same_tenant_refs_insert on public.screening_records as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.screening_records;
create policy same_tenant_refs_update on public.screening_records as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.secure_messages;
create policy same_tenant_refs_insert on public.secure_messages as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.message_threads'::regclass, thread_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.secure_messages;
create policy same_tenant_refs_update on public.secure_messages as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.message_threads'::regclass, thread_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.service_change_requests;
create policy same_tenant_refs_insert on public.service_change_requests as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.approval_instances'::regclass, approval_instance_id, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.service_change_requests;
create policy same_tenant_refs_update on public.service_change_requests as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.approval_instances'::regclass, approval_instance_id, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.service_records;
create policy same_tenant_refs_insert on public.service_records as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.service_records;
create policy same_tenant_refs_update on public.service_records as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_alerts;
create policy same_tenant_refs_insert on public.shift_alerts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_alerts;
create policy same_tenant_refs_update on public.shift_alerts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_bids;
create policy same_tenant_refs_insert on public.shift_bids as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, bidder_employee_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, original_employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_bids;
create policy same_tenant_refs_update on public.shift_bids as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, bidder_employee_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, original_employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_cancellations;
create policy same_tenant_refs_insert on public.shift_cancellations as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, fill_shift_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_cancellations;
create policy same_tenant_refs_update on public.shift_cancellations as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, fill_shift_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_change_notifications;
create policy same_tenant_refs_insert on public.shift_change_notifications as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_change_notifications;
create policy same_tenant_refs_update on public.shift_change_notifications as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_compliance_records;
create policy same_tenant_refs_insert on public.shift_compliance_records as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_compliance_records;
create policy same_tenant_refs_update on public.shift_compliance_records as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_compliance_responses;
create policy same_tenant_refs_insert on public.shift_compliance_responses as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.compliance_checklist_items'::regclass, checklist_item_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_compliance_responses;
create policy same_tenant_refs_update on public.shift_compliance_responses as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.compliance_checklist_items'::regclass, checklist_item_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_cost_estimates;
create policy same_tenant_refs_insert on public.shift_cost_estimates as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_cost_estimates;
create policy same_tenant_refs_update on public.shift_cost_estimates as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_notes;
create policy same_tenant_refs_insert on public.shift_notes as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_notes;
create policy same_tenant_refs_update on public.shift_notes as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_offers;
create policy same_tenant_refs_insert on public.shift_offers as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, offered_to_employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_offers;
create policy same_tenant_refs_update on public.shift_offers as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, offered_to_employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_pay;
create policy same_tenant_refs_insert on public.shift_pay as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_pay;
create policy same_tenant_refs_update on public.shift_pay as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_service_entries;
create policy same_tenant_refs_insert on public.shift_service_entries as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_service_entries;
create policy same_tenant_refs_update on public.shift_service_entries as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_absences;
create policy same_tenant_refs_insert on public.sil_absences as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_absences;
create policy same_tenant_refs_update on public.sil_absences as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_coverage_shifts;
create policy same_tenant_refs_insert on public.sil_coverage_shifts as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_coverage_shifts;
create policy same_tenant_refs_update on public.sil_coverage_shifts as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_handovers;
create policy same_tenant_refs_insert on public.sil_handovers as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.sil_coverage_shifts'::regclass, from_coverage_shift_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id)
        and public.ref_in_tenant('public.sil_coverage_shifts'::regclass, to_coverage_shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_handovers;
create policy same_tenant_refs_update on public.sil_handovers as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.sil_coverage_shifts'::regclass, from_coverage_shift_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id)
        and public.ref_in_tenant('public.sil_coverage_shifts'::regclass, to_coverage_shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_reconciliation_lines;
create policy same_tenant_refs_insert on public.sil_reconciliation_lines as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_reconciliations'::regclass, reconciliation_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_reconciliation_lines;
create policy same_tenant_refs_update on public.sil_reconciliation_lines as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_reconciliations'::regclass, reconciliation_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_reconciliations;
create policy same_tenant_refs_insert on public.sil_reconciliations as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_reconciliations;
create policy same_tenant_refs_update on public.sil_reconciliations as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_residencies;
create policy same_tenant_refs_insert on public.sil_residencies as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_residencies;
create policy same_tenant_refs_update on public.sil_residencies as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_roc_blocks;
create policy same_tenant_refs_insert on public.sil_roc_blocks as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.sil_roc_versions'::regclass, roc_version_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_roc_blocks;
create policy same_tenant_refs_update on public.sil_roc_blocks as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.sil_roc_versions'::regclass, roc_version_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_roc_versions;
create policy same_tenant_refs_insert on public.sil_roc_versions as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_roc_versions;
create policy same_tenant_refs_update on public.sil_roc_versions as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sleepover_periods;
create policy same_tenant_refs_insert on public.sleepover_periods as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.sil_coverage_shifts'::regclass, coverage_shift_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sleepover_periods;
create policy same_tenant_refs_update on public.sleepover_periods as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.sil_coverage_shifts'::regclass, coverage_shift_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.stock_movements;
create policy same_tenant_refs_insert on public.stock_movements as restrictive for insert to anon, authenticated
  with check ((created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id))
        and public.ref_in_tenant('public.sales_orders'::regclass, order_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id)
        and public.ref_in_tenant('public.warehouses'::regclass, warehouse_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.stock_movements;
create policy same_tenant_refs_update on public.stock_movements as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.sales_orders'::regclass, order_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id)
        and public.ref_in_tenant('public.warehouses'::regclass, warehouse_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.subscriptions;
create policy same_tenant_refs_insert on public.subscriptions as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.subscriptions;
create policy same_tenant_refs_update on public.subscriptions as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.super_batches;
create policy same_tenant_refs_insert on public.super_batches as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.super_batches;
create policy same_tenant_refs_update on public.super_batches as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.super_records;
create policy same_tenant_refs_insert on public.super_records as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.super_batches'::regclass, batch_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.payroll_entries'::regclass, payroll_entry_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.super_records;
create policy same_tenant_refs_update on public.super_records as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.super_batches'::regclass, batch_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.payroll_entries'::regclass, payroll_entry_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.supplier_invoices;
create policy same_tenant_refs_insert on public.supplier_invoices as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.purchase_orders'::regclass, purchase_order_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.supplier_invoices;
create policy same_tenant_refs_update on public.supplier_invoices as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.purchase_orders'::regclass, purchase_order_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.survey_responses;
create policy same_tenant_refs_insert on public.survey_responses as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.surveys'::regclass, survey_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.survey_responses;
create policy same_tenant_refs_update on public.survey_responses as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.surveys'::regclass, survey_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.task_comments;
create policy same_tenant_refs_insert on public.task_comments as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.tasks'::regclass, task_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.task_comments;
create policy same_tenant_refs_update on public.task_comments as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.tasks'::regclass, task_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.tasks;
create policy same_tenant_refs_insert on public.tasks as restrictive for insert to anon, authenticated
  with check ((assigned_to = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, assigned_to, tenant_id))
        and (created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id))
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.tasks;
create policy same_tenant_refs_update on public.tasks as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.tenant_printer_settings;
create policy same_tenant_refs_insert on public.tenant_printer_settings as restrictive for insert to anon, authenticated
  with check ((created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id)));

drop policy if exists same_tenant_refs_insert on public.usign_fields;
create policy same_tenant_refs_insert on public.usign_fields as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id)
        and public.ref_in_tenant('public.usign_recipients'::regclass, recipient_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.usign_fields;
create policy same_tenant_refs_update on public.usign_fields as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id)
        and public.ref_in_tenant('public.usign_recipients'::regclass, recipient_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.usign_recipients;
create policy same_tenant_refs_insert on public.usign_recipients as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.usign_recipients;
create policy same_tenant_refs_update on public.usign_recipients as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.vehicle_costs;
create policy same_tenant_refs_insert on public.vehicle_costs as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.vehicles'::regclass, vehicle_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.vehicle_costs;
create policy same_tenant_refs_update on public.vehicle_costs as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.vehicles'::regclass, vehicle_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.vehicles;
create policy same_tenant_refs_insert on public.vehicles as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, driver_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.vehicles;
create policy same_tenant_refs_update on public.vehicles as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, driver_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.voice_notes;
create policy same_tenant_refs_insert on public.voice_notes as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.voice_notes;
create policy same_tenant_refs_update on public.voice_notes as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.voip_calls;
create policy same_tenant_refs_insert on public.voip_calls as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.message_threads'::regclass, thread_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.voip_calls;
create policy same_tenant_refs_update on public.voip_calls as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.message_threads'::regclass, thread_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.worker_availability;
create policy same_tenant_refs_insert on public.worker_availability as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_availability;
create policy same_tenant_refs_update on public.worker_availability as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.worker_exclusions;
create policy same_tenant_refs_insert on public.worker_exclusions as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_exclusions;
create policy same_tenant_refs_update on public.worker_exclusions as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.worker_mobile_invites;
create policy same_tenant_refs_insert on public.worker_mobile_invites as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_mobile_invites;
create policy same_tenant_refs_update on public.worker_mobile_invites as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_support_tickets;
create policy same_tenant_refs_update on public.worker_support_tickets as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.worker_unavailability;
create policy same_tenant_refs_insert on public.worker_unavailability as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_unavailability;
create policy same_tenant_refs_update on public.worker_unavailability as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.workflow_logs;
create policy same_tenant_refs_insert on public.workflow_logs as restrictive for insert to anon, authenticated
  with check (public.ref_in_tenant('public.workflows'::regclass, workflow_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.workflow_logs;
create policy same_tenant_refs_update on public.workflow_logs as restrictive for update to anon, authenticated
  with check (public.ref_in_tenant('public.workflows'::regclass, workflow_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.workflows;
create policy same_tenant_refs_insert on public.workflows as restrictive for insert to anon, authenticated
  with check ((created_by = auth.uid() or public.ref_in_tenant('public.profiles'::regclass, created_by, tenant_id)));

-- ---- 4. the write-tie gate (BYP-6) ------------------------------------------------------------------------------
-- Built on pg_depend instead of text matching: every client write policy's USING and WITH CHECK is split into its
-- OR-branches (disjunctive normal form over the deparsed expression), and each branch's dependencies (columns of the
-- row, functions, other relations - regclass constants included) are read from pg_depend through a throwaway temp
-- view over the policy's table. Rules, for PERMISSIVE policies that apply to a client role (PUBLIC, anon,
-- authenticated) on public.* and storage.*:
--   G1  every write branch (USING of UPDATE/DELETE/ALL, new-row check of INSERT/UPDATE/ALL) reads a column of the
--       row AND an identity source (auth.uid()/auth.jwt(), a function that reads them, or another RLS table), unless
--       it is `false` or is gated by a platform-operator check (is_prtcas_operator(auth.uid()) or
--       has_role(auth.uid(), 'platform_admin')). Catches `true`, auth.uid() IS NOT NULL, NOT
--       current_user_is_auditor(), a bare has_role(company_admin) on a global table, and any of those ORed in.
--   G2  on a table with tenant_id, every new-row branch reads tenant_id itself, or reads a tenant reference that a
--       RESTRICTIVE policy ties to the row's tenant_id. Catches a check of only requested_by = auth.uid(), an
--       entity-member branch that never constrains tenant_id, and an item whose only check is that its parent batch
--       is visible (the item's own tenant_id stays free).
--   G3  every reference is tied: a RESTRICTIVE policy for the command reads the column, its parent and the row's
--       tenant_id in every branch, or every permissive new-row branch reads the column and its parent (a person
--       reference: or auth.uid()). Tenant references - single-column FKs to a table with tenant_id, plus
--       budget_ledger's unconstrained ledger links - for INSERT and UPDATE; person references (FKs to auth.users
--       or profiles) for INSERT. Tables without tenant_id: only when they have two or more tenant references (the
--       anchor is tied by the branch that reads it). Catches "own tenant_id plus another tenant's care_plan_id".
-- Only commands a client can perform are judged: anon or authenticated holds the privilege, and no RESTRICTIVE
-- policy for the command is literally `false` (a retired write).
-- The gate cannot prove an expression correct (it reads which columns, functions and relations a branch uses, not
-- how); the executed per-persona pins in cross_tenant_write_ties_regression.sql do that.

-- Split a deparsed boolean expression at the top-level occurrences of AND or OR (outside parentheses, string
-- literals, quoted identifiers and CASE ... END).
create or replace function public._tie_gate_split(p text, p_kw text)
returns text[]
language plpgsql immutable
set search_path = pg_catalog
as $f$
declare
  n int := length(p); i int := 1; depth int := 0; cdepth int := 0; ch text; start int := 1; w text;
  parts text[] := '{}';
begin
  while i <= n loop
    ch := substr(p, i, 1);
    if ch = '''' then
      i := i + 1;
      while i <= n loop
        if substr(p, i, 1) = '''' then
          if substr(p, i + 1, 1) = '''' then i := i + 2; continue; end if;
          exit;
        end if;
        i := i + 1;
      end loop;
    elsif ch = '"' then
      i := i + 1;
      while i <= n and substr(p, i, 1) <> '"' loop i := i + 1; end loop;
    elsif ch = '(' then depth := depth + 1;
    elsif ch = ')' then depth := depth - 1;
    elsif depth = 0 and ch ~ '[A-Za-z_]' and (i = 1 or substr(p, i - 1, 1) !~ '[A-Za-z0-9_.]') then
      w := upper(substring(substr(p, i) from '^[A-Za-z_][A-Za-z0-9_]*'));
      if w = 'CASE' then cdepth := cdepth + 1;
      elsif w = 'END' then cdepth := cdepth - 1;
      elsif w = p_kw and cdepth = 0 and substr(p, i - 1, 1) = ' ' and substr(p, i + length(w), 1) = ' ' then
        parts := parts || btrim(substr(p, start, i - 1 - start));
        start := i + length(w) + 1;
      end if;
      i := i + length(w) - 1;
    end if;
    i := i + 1;
  end loop;
  return parts || btrim(substr(p, start));
end $f$;

-- Remove parentheses that wrap the whole expression.
create or replace function public._tie_gate_unwrap(p text)
returns text
language plpgsql immutable
set search_path = pg_catalog
as $f$
declare v text := btrim(p); n int; i int; depth int; ch text; closed_at int;
begin
  loop
    n := length(v);
    exit when n < 2 or substr(v, 1, 1) <> '(' or substr(v, n, 1) <> ')';
    depth := 0; closed_at := null; i := 1;
    while i <= n loop
      ch := substr(v, i, 1);
      if ch = '''' then
        i := i + 1;
        while i <= n loop
          if substr(v, i, 1) = '''' then
            if substr(v, i + 1, 1) = '''' then i := i + 2; continue; end if;
            exit;
          end if;
          i := i + 1;
        end loop;
      elsif ch = '(' then depth := depth + 1;
      elsif ch = ')' then
        depth := depth - 1;
        if depth = 0 then closed_at := i; exit; end if;
      end if;
      i := i + 1;
    end loop;
    exit when closed_at is distinct from n;
    v := btrim(substr(v, 2, n - 2));
  end loop;
  return v;
end $f$;

-- The OR-branches of a deparsed boolean expression, each as the array of its AND-ed atoms (DNF).
create or replace function public._tie_gate_branches(p text)
returns setof text[]
language plpgsql immutable
set search_path = pg_catalog
as $f$
declare
  v text := public._tie_gate_unwrap(regexp_replace(p, '\s+', ' ', 'g'));
  parts text[]; part text; acc jsonb := '[[]]'; nxt jsonb; a jsonb; b text[];
begin
  parts := public._tie_gate_split(v, 'OR');
  if cardinality(parts) > 1 then
    foreach part in array parts loop
      return query select * from public._tie_gate_branches(part);
    end loop;
    return;
  end if;
  parts := public._tie_gate_split(v, 'AND');
  if cardinality(parts) > 1 then
    foreach part in array parts loop
      nxt := '[]';
      for a in select * from jsonb_array_elements(acc) loop
        for b in select * from public._tie_gate_branches(part) loop
          nxt := nxt || jsonb_build_array(a || to_jsonb(b));
        end loop;
      end loop;
      acc := nxt;
      if jsonb_array_length(acc) > 512 then
        raise exception '_tie_gate_branches: more than 512 branches in %', left(p, 200);
      end if;
    end loop;
    return query select array(select jsonb_array_elements_text(x)) from jsonb_array_elements(acc) x;
    return;
  end if;
  return next array[v];
end $f$;

-- What one boolean expression over a relation depends on, read from pg_depend through a throwaway temp view.
-- regclass constants are taken from the text and replaced by NULL::regclass before the view is built: a constant
-- naming the view's own table would otherwise be recorded as a whole-table dependency that absorbs the column ones.
create or replace function public._tie_gate_deps(p_rel regclass, p_expr text,
  out cols text[], out rels oid[], out fns oid[])
language plpgsql volatile
set search_path = public, pg_catalog
as $f$
declare
  v_rule oid;
  v_consts oid[];
begin
  select coalesce(array_agg(distinct to_regclass(m[1])::oid) filter (where to_regclass(m[1]) is not null), '{}')
    into v_consts
    from regexp_matches(p_expr, $re$'([^']+)'::regclass$re$, 'g') m;
  execute format('create temp view _tie_gate_v as select (%s)::boolean as x from %s',
                 regexp_replace(p_expr, $re$'[^']+'::regclass$re$, 'NULL::regclass', 'g'), p_rel);
  select r.oid into v_rule from pg_rewrite r where r.ev_class = 'pg_temp._tie_gate_v'::regclass;
  select coalesce(array_agg(distinct a.attname::text) filter (where d.refobjid = p_rel and d.refobjsubid > 0), '{}'),
         coalesce(array_agg(distinct d.refobjid) filter (where d.refclassid = 'pg_class'::regclass and d.refobjid <> p_rel), '{}'),
         coalesce(array_agg(distinct d.refobjid) filter (where d.refclassid = 'pg_proc'::regclass), '{}')
    into cols, rels, fns
    from pg_depend d
    left join pg_attribute a
      on d.refclassid = 'pg_class'::regclass and a.attrelid = d.refobjid and a.attnum = d.refobjsubid
   where d.classid = 'pg_rewrite'::regclass and d.objid = v_rule and d.deptype = 'n';
  rels := array(select distinct x from unnest(rels || v_consts) x);
  execute 'drop view pg_temp._tie_gate_v';
end $f$;

-- The gate. One row per finding; allowed_reason is set for the documented exceptions (objects other in-flight
-- tasks own), and a caller fails on every row whose allowed_reason is null.
create or replace function public.client_write_tie_gaps()
returns table(tablename text, policyname text, cmd text, kind text, rule text, detail text, allowed_reason text)
language plpgsql volatile
set search_path = public, pg_catalog
as $f$
declare
  v_ident oid[];
  v_new oid[];
  pol record; dep record; v_expr text; v_kind text;
begin
  -- identity sources: auth.uid()/auth.jwt() and every public function that (transitively) reads them, found one
  -- call level at a time (one pass over the public function bodies per level)
  select array_agg(p.oid) into v_ident
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where (n.nspname = 'auth' and p.proname in ('uid', 'jwt'))
      or (n.nspname = 'public' and p.prosrc ~* 'auth\.(uid|jwt)\(\)|request\.jwt');
  v_new := v_ident;
  loop
    select array_agg(p.oid) into v_new
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and not (p.oid = any(v_ident))
       and p.prosrc ~* ('\m(' || (select string_agg(distinct q.proname, '|') from pg_proc q where q.oid = any(v_new)) || ')\s*\(');
    exit when v_new is null;
    v_ident := v_ident || v_new;
  end loop;

  create temp table if not exists _tie_br (relid oid, polname text, permissive boolean, cmd "char", kind text,
    roles oid[], atoms text[], cols text[], rels oid[], fns oid[], oper boolean, is_false boolean) on commit drop;
  create temp table if not exists _tie_atom (relid oid, atom text, cols text[], rels oid[], fns oid[]) on commit drop;
  create index if not exists _tie_atom_atom on _tie_atom (atom);
  create temp table if not exists _tie_fk (relid oid, col text, parent oid, has_tenant boolean, kind text, n_fk int) on commit drop;
  create temp table if not exists _tie_rtie (relid oid, c "char", col text) on commit drop;
  create temp table if not exists _tie_open (relid oid, c "char") on commit drop;
  truncate _tie_br, _tie_atom, _tie_fk, _tie_rtie, _tie_open;

  for pol in
    select pl.polrelid, pl.polname::text polname, pl.polpermissive, pl.polcmd, pl.polroles, pl.polqual, pl.polwithcheck
      from pg_policy pl join pg_class cl on cl.oid = pl.polrelid join pg_namespace n on n.oid = cl.relnamespace
     where n.nspname in ('public', 'storage') and pl.polcmd in ('a', 'w', 'd', '*')
       and pl.polroles && array[0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid]
  loop
    foreach v_kind in array array['using', 'check'] loop
      v_expr := case
        when v_kind = 'using' and pol.polcmd in ('w', 'd', '*') then pg_get_expr(pol.polqual, pol.polrelid)
        when v_kind = 'check' and pol.polcmd = 'a' then pg_get_expr(pol.polwithcheck, pol.polrelid)
        when v_kind = 'check' and pol.polcmd in ('w', '*') then pg_get_expr(coalesce(pol.polwithcheck, pol.polqual), pol.polrelid)
      end;
      continue when v_expr is null;
      insert into _tie_br (relid, polname, permissive, cmd, kind, roles, atoms, oper, is_false)
      select pol.polrelid, pol.polname, pol.polpermissive, pol.polcmd, v_kind, pol.polroles, br.atoms,
             exists (select 1 from unnest(br.atoms) a(x)
                      where x ~* ('^(public\.)?is_prtcas_operator\((auth\.uid\(\)|\( ?SELECT auth\.uid\(\) AS uid\))\)$'
                                  || '|^(public\.)?has_role\((auth\.uid\(\)|\( ?SELECT auth\.uid\(\) AS uid\)), ''platform_admin''::(public\.)?app_role\)$')),
             cardinality(br.atoms) = 1 and br.atoms[1] ~* '^false$'
        from public._tie_gate_branches(v_expr) br(atoms);
    end loop;
  end loop;

  -- An atom with no subquery reads the same columns (by name), functions and regclass constants whichever table it
  -- is evaluated on, so it is analysed once and reused; an atom with a subquery is analysed per table.
  for pol in select distinct br.relid, x.atom from _tie_br br cross join lateral unnest(br.atoms) x(atom) loop
    if pol.atom !~* '\mSELECT\M' then
      select t.cols, t.rels, t.fns into dep from _tie_atom t where t.atom = pol.atom limit 1;
      if found then
        insert into _tie_atom values (pol.relid, pol.atom, dep.cols, dep.rels, dep.fns);
        continue;
      end if;
    end if;
    select * into dep from public._tie_gate_deps(pol.relid::regclass, pol.atom);
    insert into _tie_atom values (pol.relid, pol.atom, dep.cols, dep.rels, dep.fns);
  end loop;
  analyze _tie_atom;
  update _tie_br br set
    cols = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.cols) u(v)), '{}'),
    rels = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.rels) u(v)), '{}'),
    fns  = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.fns) u(v)), '{}');
  analyze _tie_br;
  -- the (table, command) pairs a client can actually perform: anon or authenticated holds the privilege and no
  -- RESTRICTIVE policy for the command is literally false (a retired write); the rules only judge those
  insert into _tie_open
  select r.relid, cm.c
    from (select distinct relid from _tie_br) r
    cross join (values ('a'::"char", 'insert'), ('w'::"char", 'update'), ('d'::"char", 'delete')) cm(c, priv)
   where (has_table_privilege('anon', r.relid, cm.priv) or has_table_privilege('authenticated', r.relid, cm.priv))
     and not exists (select 1 from _tie_br f
                      where f.relid = r.relid and not f.permissive and f.is_false
                        and (f.cmd = cm.c or f.cmd = '*')
                        and (0::oid = any(f.roles) or 'authenticated'::regrole::oid = any(f.roles)));
  analyze _tie_open;
  -- a branch is judged when one of the commands it governs is open
  delete from _tie_br br
   where br.permissive
     and not exists (select 1 from _tie_open o
                      where o.relid = br.relid
                        and (o.c = br.cmd
                             or (br.cmd = '*' and br.kind = 'using' and o.c in ('w', 'd'))
                             or (br.cmd = '*' and br.kind = 'check' and o.c in ('a', 'w'))));

  -- References a row of a client-writable table makes:
  --   'tenant' a single-column FK (other than tenant_id) to a table that has tenant_id, plus the declared references
  --            that carry no FK constraint (budget_ledger's ledger links); tied for INSERT and UPDATE
  --   'person' an FK to auth.users or to profiles, on a table with tenant_id; tied for INSERT (a person's tenant can
  --            change after the row is written, so an UPDATE of an old row is not re-checked against it)
  -- parent is the relation a tie must read: the referenced table, or profiles for a person.
  insert into _tie_fk (relid, col, parent, has_tenant, kind)
  select con.conrelid, a.attname::text,
         case when con.confrelid = 'auth.users'::regclass then 'public.profiles'::regclass::oid else con.confrelid end,
         exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'tenant_id' and not x.attisdropped),
         case when con.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass) then 'person' else 'tenant' end
    from pg_constraint con
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
   where con.contype = 'f' and cardinality(con.conkey) = 1 and a.attname <> 'tenant_id'
     and con.conrelid in (select distinct relid from _tie_br)
     and (con.confrelid = 'auth.users'::regclass
          or exists (select 1 from pg_attribute x where x.attrelid = con.confrelid and x.attname = 'tenant_id' and not x.attisdropped))
  union
  select d.relid, d.col, d.parent, true, 'tenant'
    from (values ('public.budget_ledger'::regclass::oid, 'client_id', 'public.clients'::regclass::oid),
                 ('public.budget_ledger'::regclass::oid, 'funding_bucket_id', 'public.funding_buckets'::regclass::oid),
                 ('public.budget_ledger'::regclass::oid, 'shift_id', 'public.client_shifts'::regclass::oid),
                 ('public.budget_ledger'::regclass::oid, 'invoice_id', 'public.invoices'::regclass::oid)) d(relid, col, parent)
   where d.relid in (select distinct relid from _tie_br);
  delete from _tie_fk f where f.kind = 'person' and not f.has_tenant;
  update _tie_fk f set n_fk = (select count(*) from _tie_fk f2 where f2.relid = f.relid and f2.kind = 'tenant');
  analyze _tie_fk;
  -- (relid, command, column) tied by a RESTRICTIVE policy: every branch of its new-row check reads the column, its
  -- parent and (on a table with tenant_id) tenant_id - or, for a person, the column and auth.uid()
  insert into _tie_rtie
  select distinct s.relid, s.c, s.col from (
    select br.relid, br.polname, cm.c, f.col,
           bool_and(f.col = any(br.cols)
                    and ((f.parent = any(br.rels) and (not f.has_tenant or 'tenant_id' = any(br.cols)))
                         or (f.kind = 'person' and 'auth.uid'::regproc::oid = any(br.fns)))) ok
      from _tie_br br cross join (values ('a'::"char"), ('w'::"char")) cm(c)
      join _tie_fk f on f.relid = br.relid
     where not br.permissive and br.kind = 'check' and (br.cmd = cm.c or br.cmd = '*')
       and (0::oid = any(br.roles) or 'authenticated'::regrole::oid = any(br.roles))
     group by br.relid, br.polname, cm.c, f.col) s
   where s.ok;
  analyze _tie_rtie;

  return query
  with g as (
    -- G1
    select br.relid, br.polname, br.cmd, br.kind, 'G1 no row tie'::text rule, array_to_string(br.atoms, ' AND ') detail
      from _tie_br br
     where br.permissive and not br.oper and not br.is_false
       and (cardinality(br.cols) = 0
            or not (br.fns && v_ident
                    or exists (select 1 from pg_class rc where rc.oid = any(br.rels) and rc.relrowsecurity)))
    union all
    -- G2
    select br.relid, br.polname, br.cmd, br.kind, 'G2 tenant_id untied', array_to_string(br.atoms, ' AND ')
      from _tie_br br
     where br.permissive and br.kind = 'check' and not br.oper and not br.is_false
       and exists (select 1 from pg_attribute x where x.attrelid = br.relid and x.attname = 'tenant_id' and not x.attisdropped)
       and not ('tenant_id' = any(br.cols))
       and not exists (
         select 1 from _tie_fk f join _tie_rtie r on r.relid = f.relid and r.col = f.col
          where f.relid = br.relid and f.kind = 'tenant' and f.col = any(br.cols) and (br.cmd = r.c or br.cmd = '*'))
    union all
    -- G3
    select n.relid, null::text, n.c, 'check', 'G3 reference untied', n.col || ' -> ' || n.parent::regclass::text
      from (select distinct br.relid, cm.c, f.col, f.parent
              from _tie_br br cross join (values ('a'::"char"), ('w'::"char")) cm(c)
              join _tie_fk f on f.relid = br.relid
             where br.permissive and br.kind = 'check' and not br.oper and not br.is_false
               and (br.cmd = cm.c or br.cmd = '*')
               and (f.kind = 'tenant' or cm.c = 'a')
               and (f.has_tenant or f.n_fk >= 2)
               -- a branch ties the column itself when it reads it with its parent (or, for a person, with
               -- auth.uid() directly: created_by = auth.uid())
               and not (f.col = any(br.cols)
                        and (f.parent = any(br.rels) or (f.kind = 'person' and 'auth.uid'::regproc::oid = any(br.fns))))) n
     where not exists (select 1 from _tie_rtie r where r.relid = n.relid and r.c = n.c and r.col = n.col)
       and exists (select 1 from _tie_open o where o.relid = n.relid and o.c = n.c)
  )
  select g.relid::regclass::text, g.polname,
         case g.cmd when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end,
         g.kind, g.rule, g.detail,
         case
           when g.relid = 'public.ndis_claims'::regclass
             then 'task #10 owns the ndis_claims policies (reported in #12, fixed there)'
           when g.relid::regclass::text in ('subcontractor_shift_claims', 'shift_authorized_amounts')
             then 'task #4 owns the subcontractor claim tables'
           when g.relid::regclass::text in ('user_roles', 'user_role_history', 'auditor_accounts')
             or g.relid::regclass::text like 'auditor\_%' or g.relid::regclass::text like 'audit\_section\_reviews'
             then 'task #5 owns user_roles and the auditor_* surface'
           when g.relid::regclass::text in ('help_guide_misses', 'platform_support_tickets')
             then 'task #7 owns the helpdesk tables'
         end
    from g
   order by 1, 2, 3, 4, 5, 6;
end $f$;

revoke all on function public._tie_gate_split(text, text) from public, anon, authenticated;
revoke all on function public._tie_gate_unwrap(text) from public, anon, authenticated;
revoke all on function public._tie_gate_branches(text) from public, anon, authenticated;
revoke all on function public._tie_gate_deps(regclass, text) from public, anon, authenticated;
revoke all on function public.client_write_tie_gaps() from public, anon, authenticated;

-- ---- 5. self-check ----------------------------------------------------------------------------------------------
do $$
declare
  v text;
begin
  select string_agg(format('%s.%s %s/%s %s: %s', g.tablename, coalesce(g.policyname, '*'), g.cmd, g.kind, g.rule, g.detail),
                    E'\n' order by g.tablename, g.policyname, g.rule)
    into v
    from public.client_write_tie_gaps() g
   where g.allowed_reason is null;
  if v is not null then
    raise exception 'cross_tenant_write_ties self-check: the write-tie gate found client writes not tied to the caller:%', E'\n' || v;
  end if;
  if has_table_privilege('anon', 'public.family_verification_attempts', 'insert')
     or has_table_privilege('authenticated', 'public.family_verification_attempts', 'insert') then
    raise exception 'cross_tenant_write_ties self-check: a client role can still insert into family_verification_attempts';
  end if;
  if exists (select 1 from pg_policy where polrelid = 'public.tenants'::regclass and polcmd in ('a', '*') and polpermissive) then
    raise exception 'cross_tenant_write_ties self-check: a permissive insert policy is back on tenants';
  end if;
end $$;
