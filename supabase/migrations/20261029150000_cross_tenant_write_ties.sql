-- Task #12: every write a client role can make through RLS is tied to the caller's own tenant - the row's tenant_id
-- and every reference it carries, with or without a foreign key.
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
-- Round 2 (verification V1-V10, red team RT-1..3) adds the references that carry no foreign key (a declared
-- reference map: participant_engagements.participant_id let a definer trigger copy another tenant's participant
-- into a third tenant; usign_envelopes.business_entity_id let one forge another tenant's verified agreement), the
-- logins (a notification or a message addressed to, or sent as, a login of another tenant; a client record handed
-- to another tenant's login on UPDATE), a line table whose anchor nothing tied (thread_participants: any login
-- joined any tenant's thread), and a gate that judges every uuid column and every line table's anchor.
--
-- Sections: 1 helpers (person_in_tenant_scope first: 20261029151000 calls it); 2 the named findings and the definer
-- defences; 3 the reference map; 4 restrictive same-tenant reference ties (generated from the gate's list and the
-- map, written out as plain policies); 5 the UPDATE guard triggers; 6 the pg_depend-based gate,
-- client_write_tie_gaps(), used by the self-check below and by restrictive_auditor_policies_regression R3;
-- 7 the self-check.
--
-- Not changed here (reported, owned elsewhere): ndis_claims policies (task #10), subcontractor_shift_claims (task #4),
-- user_roles and auditor_* (task #5), help_guide_misses and platform_support_tickets (task #7); the gate lists them
-- with their owner. storage.objects and audit_logs belong to 20261029151000 (this task's storage / audit part).
-- Re-applying this migration is a no-op: functions are replaced, policies and triggers dropped and re-created,
-- revokes and grants repeat.

-- ---- 1. tie helpers ---------------------------------------------------------------------------------------------
-- person_in_tenant_scope(uid, tenant): may a row of `tenant` name the login `uid`? Yes for (a) the caller, (b) a login
-- whose profile is in `tenant`, (c) a tenant-less login linked to `tenant` - a family-portal link, a client-portal
-- link (clients.user_id), an employee row, or a membership of a business entity registered or referred by `tenant`.
-- Never a login whose profile is in another tenant. A NULL uid names nobody (true); so does a uuid that is no login
-- at all (true - the column may hold an id the app does not treat as a login, and no login is named). SECURITY
-- DEFINER so it sees the profile and the links through any RLS; executable by authenticated and service_role only.
-- Shared with 20261029151000 (storage and audit_logs ties), which calls it.
create or replace function public.person_in_tenant_scope(p_uid uuid, p_tenant uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog
as $f$
declare
  v_found boolean;
  v_tenant uuid;
begin
  if p_uid is null or p_uid = auth.uid() then
    return true;
  end if;
  select true, p.tenant_id into v_found, v_tenant from public.profiles p where p.id = p_uid;
  if v_found is null then
    if not exists (select 1 from auth.users u where u.id = p_uid) then
      return true;
    end if;
  elsif v_tenant is not null then
    return coalesce(v_tenant = p_tenant, false);
  end if;
  if p_tenant is null then
    return false;
  end if;
  return exists (select 1 from public.family_portal_users f where f.user_id = p_uid and f.tenant_id = p_tenant)
      or exists (select 1 from public.clients c where c.user_id = p_uid and c.tenant_id = p_tenant)
      or exists (select 1 from public.employees e where e.user_id = p_uid and e.tenant_id = p_tenant)
      or exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                  where m.user_id = p_uid and (b.tenant_id = p_tenant or b.referred_by_tenant_id = p_tenant));
end $f$;

revoke all on function public.person_in_tenant_scope(uuid, uuid) from public, anon;
grant execute on function public.person_in_tenant_scope(uuid, uuid) to authenticated, service_role;

-- _tie_parent_ok(parent): is `parent` a parent the reference map ties to (section 4's ties and the declared map)?
-- The tie helpers refuse any other relation, so they are no tenant-of-any-row oracle.
create or replace function public._tie_parent_ok(p_parent regclass)
returns boolean
language sql
stable
set search_path = pg_catalog
as $f$
  select p_parent::text = any ('{public.aged_care_claims,public.agent_plans,public.agent_sessions,public.agents,public.appointment_types,public.approval_instances,public.bank_accounts,public.bank_transactions,public.basiq_connections,public.behaviour_support_plans,public.bill_of_materials,public.business_entities,public.cancellation_pay_items,public.care_plan_goals,public.care_plans,public.carts,public.chat_sessions,public.childcare_attendance,public.childcare_bookings,public.childcare_centres,public.childcare_enrolments,public.childcare_guardians,public.childcare_kiosk_devices,public.childcare_rooms,public.client_consents,public.client_contacts,public.client_documents,public.client_shifts,public.clients,public.compliance_checklist_items,public.compliance_checklists,public.coordinator_billing_entries,public.coordinator_sessions,public.courses,public.crm_contacts,public.crm_deals,public.data_breach_assessments,public.departments,public.dex_reports,public.document_folders,public.email_campaigns,public.employees,public.engagement_classifications,public.equipment,public.events,public.expenses,public.family_portal_feedback,public.family_portal_users,public.file_attachments,public.form_submissions,public.forum_topics,public.funding_buckets,public.incidents,public.invoices,public.job_positions,public.leads,public.locations,public.manufacturing_orders,public.medications,public.message_threads,public.ndis_claims,public.partners,public.payments,public.payroll_bank_sessions,public.payroll_entries,public.payroll_runs,public.pos_orders,public.pos_sessions,public.privacy_complaints,public.products,public.projects,public.purchase_orders,public.qfr_reports,public.report_definitions,public.restrictive_practice_authorisations,public.roster_templates,public.sales_orders,public.service_records,public.shift_compliance_records,public.sil_coverage_shifts,public.sil_houses,public.sil_reconciliations,public.sil_roc_versions,public.super_batches,public.surveys,public.tasks,public.usign_envelopes,public.usign_recipients,public.vehicles,public.warehouses,public.workflows}'::text[]);
$f$;

revoke all on function public._tie_parent_ok(regclass) from public, anon;
grant execute on function public._tie_parent_ok(regclass) to authenticated, service_role;

-- ref_in_tenant(parent, id, tenant): false only when the parent row `id` exists and belongs to a DIFFERENT tenant
-- than `tenant` (a parent whose tenant_id is NULL - a shared row - and an id that matches no row both pass; a NULL id
-- passes). SECURITY DEFINER so the check sees the parent even where the caller's RLS hides it (another tenant's
-- row is exactly what must be found), and so a policy that calls it cannot recurse into the parent's policies.
-- It refuses (raises) a parent that is not in the reference map.
create or replace function public.ref_in_tenant(p_parent regclass, p_id uuid, p_tenant uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog
as $f$
declare
  v_conflict boolean;
begin
  if not public._tie_parent_ok(p_parent) then
    raise exception 'ref_in_tenant: % is not a parent in the reference map', p_parent using errcode = '42501';
  end if;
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
set search_path = pg_catalog
as $f$
declare
  v_tenant uuid;
begin
  if not public._tie_parent_ok(p_anchor) then
    raise exception 'ref_in_tenant_of: % is not an anchor in the reference map', p_anchor using errcode = '42501';
  end if;
  if not public._tie_parent_ok(p_parent) then
    raise exception 'ref_in_tenant_of: % is not a parent in the reference map', p_parent using errcode = '42501';
  end if;
  if p_id is null or p_anchor_id is null then
    return true;
  end if;
  execute format('select a.tenant_id from %s a where a.id = $1', p_anchor) into v_tenant using p_anchor_id;
  if v_tenant is null then
    return true;
  end if;
  return public.ref_in_tenant(p_parent, p_id, v_tenant);
end $f$;

-- policies run as the caller, so authenticated must be able to execute the helpers its policies call; anon writes
-- no tied table (it holds no write privilege on one; the gate's G5 keeps it so)
revoke all on function public.ref_in_tenant(regclass, uuid, uuid) from public, anon;
revoke all on function public.ref_in_tenant_of(regclass, uuid, regclass, uuid) from public, anon;
grant execute on function public.ref_in_tenant(regclass, uuid, uuid) to authenticated, service_role;
grant execute on function public.ref_in_tenant_of(regclass, uuid, regclass, uuid) to authenticated, service_role;

-- tg_person_refs_guard: BEFORE UPDATE OF <columns> on a table whose rows name logins or links a client must not
-- re-point. Each trigger argument after the first is 'column:kind'; the first says where the row's tenant is
-- ('tenant_id'; 'id' for tenants itself; 'anchor=<table>:<column>' for a table with no tenant_id, whose row's tenant is
-- that of the anchor row the column names). Only a value that CHANGED is checked (OLD distinct from NEW), so a
-- client can still edit a historical row whose login has since moved tenant:
--   person      the new login must be in the row tenant's scope (person_in_tenant_scope)
--   actor       the new value must be the caller (or NULL)
--   pinned      a client may not change it at all (definer code sets it)
--   tenant_col  the new tenant id must be NULL, the row's own tenant or the caller's
--   ref=<rel>   the new row reference must not be another tenant's (ref_in_tenant), for references whose legacy
--               rows may legitimately point across tenants (a business entity registered by a referring tenant)
-- Only client roles are checked: definer functions (current_user is their owner), the service role and migrations
-- pass untouched. SECURITY INVOKER, so current_user is the caller's role.
create or replace function public.tg_person_refs_guard()
returns trigger
language plpgsql
set search_path = pg_catalog
as $f$
declare
  v_old jsonb;
  v_new jsonb;
  v_tenant uuid;
  i int;
  v_col text;
  v_kind text;
  v_val text;
  v_bad text;
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;
  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  if tg_argv[0] like 'anchor=%' then
    -- a table with no tenant of its own: the row's tenant is its anchor row's (read as the caller)
    execute format('select a.tenant_id from %s a where a.id = $1', split_part(substr(tg_argv[0], 8), ':', 1))
       into v_tenant using (v_new ->> split_part(tg_argv[0], ':', 2))::uuid;
  else
    v_tenant := (v_new ->> tg_argv[0])::uuid;
  end if;
  for i in 1 .. tg_nargs - 1 loop
    v_col := split_part(tg_argv[i], ':', 1);
    v_kind := substr(tg_argv[i], length(v_col) + 2);
    continue when (v_old -> v_col) is not distinct from (v_new -> v_col);
    v_val := v_new ->> v_col;
    v_bad := case
      when v_kind = 'person' and not public.person_in_tenant_scope(v_val::uuid, v_tenant)
        then 'names a login outside the row''s tenant'
      when v_kind = 'actor' and v_val is not null and v_val::uuid is distinct from auth.uid()
        then 'names someone other than the caller'
      when v_kind = 'pinned'
        then 'is set by the platform only'
      when v_kind = 'tenant_col' and v_val is not null and v_val::uuid is distinct from v_tenant
           and v_val::uuid is distinct from public.get_user_tenant_id(auth.uid())
        then 'names another tenant'
      when v_kind like 'ref=%' and not public.ref_in_tenant(substr(v_kind, 5)::regclass, v_val::uuid, v_tenant)
        then 'names another tenant''s row'
    end;
    if v_bad is not null then
      raise exception '%.% %', tg_table_name, v_col, v_bad using errcode = '42501';
    end if;
  end loop;
  return new;
end $f$;

revoke all on function public.tg_person_refs_guard() from public, anon;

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

-- E1 defence in depth for the two definer triggers that acted on an unconstrained reference (V1, V2). The
-- restrictive ties below refuse the client write itself; these refuse the effect even if a row slips through.
-- V1 participant_engagements.participant_id had no tie: a tenant-A manager engaged tenant B's client with an entity
-- whose own workspace is tenant O, and tg_sync_mirror_engagement -> ensure_mirror_client copied B's client (health
-- data included) into O. The engagement's participant must be a client of the engagement's own tenant.
create or replace function public.tg_sync_mirror_engagement()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE v_own uuid;
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.participant_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.clients c WHERE c.id = NEW.participant_id AND c.tenant_id IS DISTINCT FROM NEW.tenant_id) THEN
    RAISE EXCEPTION 'participant_engagements: participant % is not a client of tenant %', NEW.participant_id, NEW.tenant_id
      USING ERRCODE = '42501';
  END IF;
  SELECT own_tenant_id INTO v_own FROM public.business_entities WHERE id = COALESCE(NEW.entity_id, OLD.entity_id);
  IF (TG_OP = 'INSERT' OR TG_OP = 'UPDATE') AND NEW.status = 'active' THEN
    PERFORM public.ensure_mirror_client(NEW.participant_id, v_own);
  ELSIF TG_OP = 'UPDATE' AND NEW.status <> 'active' AND OLD.status = 'active' THEN
    PERFORM public.deactivate_mirror_client(NEW.participant_id, v_own);
  END IF;
  RETURN NEW;
END; $function$;

-- ensure_mirror_client copies a participant into a subcontractor's own workspace. It now refuses a participant that
-- is not linked to the entity owning that workspace through the participant's OWN tenant: an active engagement of
-- the participant's tenant with that entity, or an active NDIS provider allocation of the entity's provider (its
-- three callers - tg_sync_mirror_engagement, tg_sync_mirror_allocation, provision_subcontractor_workspace - all
-- run after such a link exists).
create or replace function public.ensure_mirror_client(_participant_id uuid, _own_tenant uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare v_src record; v_id uuid;
begin
  if _own_tenant is null or _participant_id is null then return null; end if;
  select tenant_id, name, segment, ndis_number_mask, date_of_birth, city, state, primary_disability,
         latitude, longitude, geofence_radius_meters
    into v_src from public.clients where id = _participant_id and deleted_at is null;
  if not found then return null; end if;
  if not exists (select 1 from public.participant_engagements pe join public.business_entities b on b.id = pe.entity_id
                  where pe.participant_id = _participant_id and pe.tenant_id = v_src.tenant_id and pe.status = 'active'
                    and b.own_tenant_id = _own_tenant)
     and not exists (select 1 from ndis.provider_allocations pa join public.business_entities b on b.provider_id = pa.provider_id
                      where pa.participant_id = _participant_id and pa.status = 'active' and b.own_tenant_id = _own_tenant) then
    raise exception 'ensure_mirror_client: participant % is not engaged with the entity that owns tenant %', _participant_id, _own_tenant
      using errcode = '42501';
  end if;

  insert into public.clients (tenant_id, name, segment, status, source_participant_id,
                              ndis_number_mask, date_of_birth, city, state, primary_disability,
                              latitude, longitude, geofence_radius_meters)
  values (_own_tenant, v_src.name, coalesce(v_src.segment, 'ndis'), 'active', _participant_id,
          v_src.ndis_number_mask, v_src.date_of_birth, v_src.city, v_src.state, v_src.primary_disability,
          v_src.latitude, v_src.longitude, v_src.geofence_radius_meters)
  on conflict (tenant_id, source_participant_id) where source_participant_id is not null
  do update set status = 'active', name = excluded.name, ndis_number_mask = excluded.ndis_number_mask,
                date_of_birth = excluded.date_of_birth, city = excluded.city, state = excluded.state,
                latitude = excluded.latitude, longitude = excluded.longitude,
                geofence_radius_meters = excluded.geofence_radius_meters,
                deleted_at = null, updated_at = now()
  returning id into v_id;
  return v_id;
end; $function$;

-- V2 usign_envelopes.business_entity_id had no tie: a tenant-A manager completed an envelope on tenant B's entity
-- and tg_link_esigned_agreement overwrote B's agreement document as verified (and recomputed B's onboarding). The
-- entity must belong to the envelope's tenant (start-agreement-esign stamps the envelope with the entity's tenant).
create or replace function public.tg_link_esigned_agreement()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE v_path text; v_doc uuid;
BEGIN
  IF NEW.doc_type <> 'subcontractor_agreement' OR NEW.business_entity_id IS NULL THEN RETURN NEW; END IF;
  -- Fire once the envelope is completed (and refresh once the sealed copy exists).
  IF NEW.status <> 'completed' THEN RETURN NEW; END IF;
  IF OLD.status = 'completed' AND OLD.sealed_document_path IS NOT DISTINCT FROM NEW.sealed_document_path THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.business_entities b WHERE b.id = NEW.business_entity_id AND b.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'usign_envelopes: business entity % is not an entity of tenant %', NEW.business_entity_id, NEW.tenant_id
      USING ERRCODE = '42501';
  END IF;

  v_path := COALESCE(NEW.sealed_document_path, NEW.source_document_path);
  SELECT id INTO v_doc FROM public.business_entity_documents
    WHERE entity_id = NEW.business_entity_id AND doc_type = 'subcontractor_agreement' LIMIT 1;
  IF v_doc IS NULL THEN
    INSERT INTO public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, storage_bucket, reference_no, issued_at, status, verified_at)
    VALUES (NEW.business_entity_id, NEW.tenant_id, 'subcontractor_agreement', v_path, 'files', 'E-signed via usign', current_date, 'verified', now());
  ELSE
    UPDATE public.business_entity_documents
      SET file_path = v_path, storage_bucket = 'files', reference_no = 'E-signed via usign', status = 'verified', verified_at = now(), uploaded_at = now()
      WHERE id = v_doc;
  END IF;
  PERFORM public.recompute_entity_onboarding(NEW.business_entity_id);
  RETURN NEW;
END; $function$;

-- NEW thread_participants (a line table: its tenant is its thread's): "Users see own thread participations" (FOR
-- ALL, user_id = auth.uid()) let any login add itself to any thread - another tenant's included - and re-point its
-- own participation to another thread; the participant readers (get_my_subcontractor_thread_messages,
-- _mportal_sub_threads, worker_mobile_get_messages) then show that thread. The client writers (use-secure-messaging:
-- the creator adds the participants of a thread of its own tenant, and a participant marks its thread read) need
-- neither. A new participation must name a thread of the caller's own tenant, and a client may update only
-- last_read_at (the definer RPCs, which add portal and subcontractor participants, are not affected).
drop policy if exists thread_participants_thread_of_my_tenant on public.thread_participants;
create policy thread_participants_thread_of_my_tenant on public.thread_participants
  as restrictive for insert to authenticated
  with check (exists (select 1 from public.message_threads t
                       where t.id = thread_participants.thread_id and t.tenant_id = public.get_user_tenant_id(auth.uid())));
revoke update on public.thread_participants from anon, authenticated;
grant update (last_read_at) on public.thread_participants to authenticated;

-- ---- 3. the reference map ----------------------------------------------------------------------------------------
-- Every uuid column of a client-writable table that names a row and carries no foreign key, and every login column
-- (FK or not), with its kind - tenant (a row of a tenant-scoped parent; a polymorphic pair gives one line per mapped
-- type), person / actor (a login; actor = every client writer sets it to the signed-in user), pinned (set by definer
-- code only), tenant_col (a tenant id) - or the reason it is not tied (exempt: proven from the code; not_ref: not a
-- row reference). update_mode says how an UPDATE is re-checked: static (the restrictive policy, on the new row) or
-- trigger (tg_person_refs_guard, only when the value changed). The gate (client_write_tie_gaps G3/G4) reads it;
-- generated from scratchpad/t12/fix2-refs/refmap.py and the writer map (src/ client writes).
create or replace function public._tie_reference_map()
returns table(tbl text, col text, kind text, parent text, type_col text, type_value text, update_mode text, reason text)
language sql
immutable
set search_path = pg_catalog
as $f$
  select * from (values
    ('public.accounting_connections', 'connected_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.accounting_oauth_states', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.accounting_oauth_states', 'subcontractor_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.activities', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.activities', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/ActivityTimeline.tsx:44, lib/automations/smsmarketing-crm.ts:47, lib/automations/timeoff-attendance.ts:16, lib/automations/plm-manufacturing.ts:50, lib/automations/elearning-hr.ts:18, lib/automations/incident-lifecycle.ts:47, lib/automations/appraisals-hr.ts:16'),
    ('public.activities', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = care_plan]'),
    ('public.activities', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = client]'),
    ('public.activities', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = employee]'),
    ('public.activities', 'entity_id', 'tenant', 'public.family_portal_feedback', 'entity_type', 'family_feedback', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = family_feedback]'),
    ('public.activities', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = incident]'),
    ('public.activities', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = invoice]'),
    ('public.activities', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = lead]'),
    ('public.activities', 'entity_id', 'tenant', 'public.manufacturing_orders', 'entity_type', 'manufacturing_order', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = manufacturing_order]'),
    ('public.activities', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = partner]'),
    ('public.activities', 'entity_id', 'tenant', 'public.purchase_orders', 'entity_type', 'purchase_order', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = purchase_order]'),
    ('public.activities', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = shift]'),
    ('public.adm_register', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.aged_care_claim_events', 'claim_id', 'tenant', 'public.aged_care_claims', null, null, 'static', 'names a row of public.aged_care_claims (column name, the writers and the definer readers)'),
    ('public.aged_care_claim_events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/AgedCareClaimsTab.tsx:210'),
    ('public.aged_care_claims', 'claim_batch_id', 'not_ref', null, null, null, null, 'groups the claims of one exported batch (a generated batch key; no batch table exists)'),
    ('public.aged_care_claims', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/AgedCareClaimsTab.tsx:247'),
    ('public.aged_care_claims', 'service_record_id', 'tenant', 'public.service_records', null, null, 'static', 'names a row of public.service_records (column name, the writers and the definer readers)'),
    ('public.agent_actions', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.agent_approvals', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.agent_plans', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.agent_sessions', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.agent_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.agents', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/agent-engine.ts:191'),
    ('public.ai_conversations', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ai_extraction_feedback', 'care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.ai_extraction_feedback', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.api_clients', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.app_installations', 'installed_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.applicants', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/automations/referrals-recruitment.ts:39, pages/Recruitment.tsx:103'),
    ('public.appraisals', 'reviewer_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_instances', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'approval subject (approval engine) [entity_type = care_plan]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'approval subject (approval engine) [entity_type = client]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'approval subject (approval engine) [entity_type = employee]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.family_portal_feedback', 'entity_type', 'feedback_submission', 'static', 'approval subject (approval engine) [entity_type = feedback_submission]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'approval subject (approval engine) [entity_type = incident]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'approval subject (approval engine) [entity_type = invoice]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'plan_management', 'static', 'approval subject (approval engine) [entity_type = plan_management]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'approval subject (approval engine) [entity_type = shift]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'worker', 'static', 'approval subject (approval engine) [entity_type = worker]'),
    ('public.approval_instances', 'workflow_id', 'tenant', 'public.approval_workflows', null, null, 'static', 'names a row of public.approval_workflows (column name, the writers and the definer readers)'),
    ('public.approval_requests', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = care_plan]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = client]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = employee]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = incident]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = invoice]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = shift]'),
    ('public.approval_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Approvals.tsx:48, pages/WorkerPortal.tsx:129'),
    ('public.approval_workflows', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/approvals/ApprovalWorkflowsAdmin.tsx:63'),
    ('public.audit_logs', 'entity_id', 'exempt', null, null, null, null, 'free-form audit subject; the readers display it and the definer writers stamp it; audit_logs is task #12 E5''s (20261029151000)'),
    ('public.audit_logs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/offline/sync-engine.ts:239 sets user_id = ''log.user_id || null'''),
    ('public.audit_notes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.audit_notes', 'provider_response_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.employees', 'target_type', 'employee', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = employee]'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.incidents', 'target_type', 'incident', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = incident]'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.client_shifts', 'target_type', 'shift', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = shift]'),
    ('public.audit_results', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.audit_section_reviews', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: components/auditor/AuditorShiftReview.tsx:167'),
    ('public.auditor_assignments', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.auditor_assignments', 'assigned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'confirmed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.auditor_assignments', 'result_submitted_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.automation_rules', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.bank_accounts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/BankAccountsManager.tsx:58'),
    ('public.bank_import_logs', 'imported_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.bank_transactions', 'reconciled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.behaviour_support_plans', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RpComplianceSection.tsx:112'),
    ('public.bill_of_materials', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.blog_posts', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.budget_ledger', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/funding-engine.ts:89, lib/funding-engine.ts:123'),
    ('public.budget_ledger', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.budget_ledger', 'funding_bucket_id', 'tenant', 'public.funding_buckets', null, null, 'static', 'names a row of public.funding_buckets (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'invoice_id', 'tenant', 'public.invoices', null, null, 'static', 'names a row of public.invoices (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'client_shift', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = client_shift]'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.invoices', 'source_type', 'invoice', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = invoice]'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'shift', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = shift]'),
    ('public.business_entities', 'invited_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entities', 'own_tenant_id', 'pinned', 'public.tenants', null, null, 'trigger', 'the entity''s own workspace tenant, set only by provision_subcontractor_workspace (definer); ensure_mirror_client copies participants into it (FK to tenants)'),
    ('public.business_entities', 'referred_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entities', 'referred_by_tenant_id', 'tenant_col', 'public.tenants', null, null, 'trigger', 'the referring tenant, stamped by tg_business_entities_prtcas_only as the adder''s tenant; person_in_tenant_scope trusts it as a link, so it may only be the row''s or the caller''s tenant (FK to tenants)'),
    ('public.business_entities', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entity_documents', 'uploaded_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/entities/OnboardingForm.tsx:199 omits uploaded_by (NULL)'),
    ('public.business_entity_documents', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entity_members', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a member login of a business entity; FK to auth.users; no client writer (entity invite functions) (tenant: public.business_entities via entity_id)'),
    ('public.call_logs', 'caller_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.call_logs', 'receiver_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.cancellation_pay_items', 'payroll_run_id', 'tenant', 'public.payroll_runs', null, null, 'static', 'names a row of public.payroll_runs (column name, the writers and the definer readers)'),
    ('public.care_alert_log', 'care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.care_minute_entries', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.care_plans', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/onboarding/GuidedOnboardingWizard.tsx:194 omits created_by (NULL)'),
    ('public.catalog_items', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/CatalogItemsManager.tsx:57'),
    ('public.chat_sessions', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.chat_sessions', 'family_user_id', 'tenant', 'public.family_portal_users', null, null, 'static', 'names a row of public.family_portal_users (column name, the writers and the definer readers)'),
    ('public.childcare_acecqa_assessments', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/childcare/QualityPanel.tsx:390 omits created_by (NULL)'),
    ('public.childcare_acecqa_assessments', 'report_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_ccs_claim_queue', 'attendance_id', 'tenant', 'public.childcare_attendance', null, null, 'static', 'names a row of public.childcare_attendance (column name, the writers and the definer readers)'),
    ('public.childcare_ccs_claim_queue', 'booking_id', 'tenant', 'public.childcare_bookings', null, null, 'static', 'names a row of public.childcare_bookings (column name, the writers and the definer readers)'),
    ('public.childcare_ccs_claim_queue', 'centre_id', 'tenant', 'public.childcare_centres', null, null, 'static', 'names a row of public.childcare_centres (column name, the writers and the definer readers)'),
    ('public.childcare_ccs_claim_queue', 'enrolment_id', 'tenant', 'public.childcare_enrolments', null, null, 'static', 'names a row of public.childcare_enrolments (column name, the writers and the definer readers)'),
    ('public.childcare_child_health_records', 'anaphylaxis_action_plan_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_child_health_records', 'asthma_action_plan_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_child_health_records', 'immunisation_history_statement_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_child_health_records', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.childcare_daily_reports', 'attendance_id', 'tenant', 'public.childcare_attendance', null, null, 'static', 'names a row of public.childcare_attendance (column name, the writers and the definer readers)'),
    ('public.childcare_daily_reports', 'enrolment_id', 'tenant', 'public.childcare_enrolments', null, null, 'static', 'names a row of public.childcare_enrolments (column name, the writers and the definer readers)'),
    ('public.childcare_educator_qualifications', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.childcare_educator_qualifications', 'evidence_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_family_ccs_profiles', 'enrolment_id', 'tenant', 'public.childcare_enrolments', null, null, 'static', 'names a row of public.childcare_enrolments (column name, the writers and the definer readers)'),
    ('public.childcare_family_ccs_profiles', 'guardian_id', 'tenant', 'public.childcare_guardians', null, null, 'static', 'names a row of public.childcare_guardians (column name, the writers and the definer readers)'),
    ('public.childcare_guardians', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.childcare_guardians', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.childcare_parent_dd_authorisations', 'basiq_account_id', 'exempt', null, null, null, null, 'an external Basiq account id (open-banking API), not a row here'),
    ('public.childcare_parent_dd_authorisations', 'basiq_user_id', 'exempt', null, null, null, null, 'an external Basiq user id (open-banking API), not a login here'),
    ('public.childcare_parent_dd_authorisations', 'enrolment_id', 'tenant', 'public.childcare_enrolments', null, null, 'static', 'names a row of public.childcare_enrolments (column name, the writers and the definer readers)'),
    ('public.childcare_parent_dd_authorisations', 'guardian_id', 'tenant', 'public.childcare_guardians', null, null, 'static', 'names a row of public.childcare_guardians (column name, the writers and the definer readers)'),
    ('public.childcare_qip_actions', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.childcare_qip_actions', 'evidence_attachment_ids', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_qip_actions', 'owner_employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.childcare_rostering_overrides', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.childcare_rostering_overrides', 'overridden_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.claim_gate_config', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_allergies', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_allergies', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_allergies', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_attendance', 'overrun_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_clinical_conflicts', 'proposed_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_clinical_conflicts', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_clinical_profile', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_clinical_profile', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_conditions', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_conditions', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_consents', 'revoked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_consents', 'share_with_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_documents', 'shared_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_intake_progress', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.client_intake_progress', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_notes', 'delivered_by_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_notes', 'quality_reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_shifts', 'coordinator_authorized_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_shifts', 'delivered_by_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_shifts', 'delivered_provider_id', 'exempt', null, null, null, null, 'ndis.providers id (platform directory, no tenant); task #4''s tg_client_shift_authorization_guard refuses a caller-set value and tg_client_shift_authorization_scope / tg_attendance_delivering_provider stamp it'),
    ('public.client_shifts', 'provider_authorized_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.clients', 'firewall_mode_set_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.clients', 'source_participant_id', 'pinned', null, null, null, 'trigger', 'a mirror client''s source participant in the umbrella tenant (cross-tenant by design), set only by ensure_mirror_client (definer); tg_sync_mirror_location and the portal message functions follow it'),
    ('public.clients', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.clinical_appointments', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/ClinicalBookingsTab.tsx:101 omits created_by (NULL)'),
    ('public.communications', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/communication-service.ts:161 omits created_by (NULL)'),
    ('public.communications', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'communication log subject (lib/communications) [entity_type = client]'),
    ('public.communications', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'communication log subject (lib/communications) [entity_type = employee]'),
    ('public.communications', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'communication log subject (lib/communications) [entity_type = invoice]'),
    ('public.communications', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'communication log subject (lib/communications) [entity_type = lead]'),
    ('public.communications', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'communication log subject (lib/communications) [entity_type = partner]'),
    ('public.compliance_checklists', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/compliance/ComplianceChecklistManager.tsx:59, lib/automations/client-onboard.ts:58'),
    ('public.compliance_doc_entitlements', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_doc_purchases', 'purchased_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_escalations', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_overrides', 'overridden_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_overrides', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.conflict_disclosures', 'context_ref', 'exempt', null, null, null, null, 'free context handle recorded by record_conflict_disclosure (definer) for display only'),
    ('public.conflict_disclosures', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.conflict_disclosures', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.conflict_disclosures', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant): naming any provider is by design'),
    ('public.conflict_disclosures', 'witnessed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.contractor_compliance_faults', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.contractor_compliance_faults', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant); faults are recorded by record_contractor_fault (definer)'),
    ('public.contractor_compliance_faults', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.contractor_compliance_faults', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.coordinator_assignments', 'assigned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_assignments', 'ended_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_assignments', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.coordinator_billing_entries', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.courses', 'instructor_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.crm_activities', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/automations/socialmarketing-crm.ts:73, lib/automations/bookings-crm.ts:67, lib/automations/smsmarketing-crm.ts:36, lib/automations/subscriptions-crm.ts:39, lib/automations/emailmarketing-crm.ts:63'),
    ('public.crm_contacts', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.crm_deals', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.data_breach_assessments', 'assessed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.data_breach_assessments', 'discovered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.demo_requests', 'lead_id', 'exempt', null, null, null, null, 'demo_requests has no client write policy (prtcas enquiry functions only)'),
    ('public.departments', 'manager_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.dex_report_events', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/DexReportTab.tsx:65 omits created_by (NULL)'),
    ('public.dex_report_events', 'report_id', 'tenant', 'public.dex_reports', null, null, 'static', 'names a row of public.dex_reports (column name, the writers and the definer readers)'),
    ('public.document_compliance', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.document_folders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Documents.tsx:60'),
    ('public.email_campaigns', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/SmsMarketing.tsx:59 omits created_by (NULL)'),
    ('public.email_campaigns', 'scheduled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.email_campaigns', 'sent_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.emar_records', 'administered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.employee_qualifications', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.employee_qualifications', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.employees', 'onboarding_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.employees', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory; trg_employees_provider_link_guard already restricts changes'),
    ('public.employees', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.engineering_changes', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.engineering_changes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.enrollments', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.entity_worker_invitations', 'invited_by', 'person', 'public.profiles', null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.entity_worker_invitations', 'invitee_user_id', 'person', 'public.profiles', null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.entity_worker_invitations', 'workspace_tenant_id', 'tenant_col', null, null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.equipment', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.error_logs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.expenses', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.expenses', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/worker/WorkerExpensesTab.tsx:98, lib/automations/fleet-finance.ts:24, pages/Expenses.tsx:162'),
    ('public.fairness_alerts', 'acknowledged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.fairness_alerts', 'metric_id', 'tenant', 'public.fairness_metrics', null, null, 'static', 'names a row of public.fairness_metrics (column name, the writers and the definer readers)'),
    ('public.family_portal_feedback', 'portal_user_id', 'tenant', 'public.family_portal_users', null, null, 'static', 'names a row of public.family_portal_users (column name, the writers and the definer readers)'),
    ('public.family_portal_feedback', 'portal_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'access_scope_set_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'nominated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.field_tasks', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.field_tasks', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/FieldService.tsx:32'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = care_plan]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = client]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.document_folders', 'entity_type', 'document', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = document]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = employee]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.expenses', 'entity_type', 'expense', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = expense]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = incident]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = invoice]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = shift]'),
    ('public.file_attachments', 'uploaded_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/FileUpload.tsx:63, pages/Documents.tsx:75'),
    ('public.form_submissions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.forum_replies', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.forum_topics', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.funding_periods', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.idempotency_keys', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.incidents', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.integration_status', 'updated_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.invoice_adjustments', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/InvoiceAdjustmentLog.tsx:53'),
    ('public.invoices', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.invoices', 'billing_care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.invoices', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: pages/DataMigration.tsx:324 writes an unresolved payload (dynamic: ''DataMigration CSV import: record.tenant_'')'),
    ('public.invoices', 'pm_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.invoices', 'reopened_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.invoices', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'client_shift', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = client_shift]'),
    ('public.invoices', 'source_id', 'tenant', 'public.expenses', 'source_type', 'expense', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = expense]'),
    ('public.invoices', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'shift', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = shift]'),
    ('public.ip_allowlists', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.km_reimbursements', 'payroll_run_id', 'tenant', 'public.payroll_runs', null, null, 'static', 'names a row of public.payroll_runs (column name, the writers and the definer readers)'),
    ('public.knowledge_articles', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.leads', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.leads', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/CRM.tsx:394'),
    ('public.leads', 'demo_request_id', 'exempt', null, null, null, null, 'demo_requests is the platform enquiry inbox (no tenant_id); leads.demo_request_id is set only by the prtcas enquiry functions (definer) and read for display; no definer acts on a tenant lead through it'),
    ('public.leads', 'status_changed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.leave_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.legal_holds', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.data_breach_assessments', 'entity_type', 'data_breach_assessment', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = data_breach_assessment]'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = incident]'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.privacy_complaints', 'entity_type', 'privacy_complaint', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = privacy_complaint]'),
    ('public.legal_holds', 'released_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.locations', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Locations.tsx:51 omits created_by (NULL)'),
    ('public.maintenance_requests', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.maintenance_requests', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/automations/fleet-maintenance.ts:17, lib/automations/iot-maintenance.ts:43, pages/Maintenance.tsx:47'),
    ('public.manufacturing_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.mentions', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'mention subject [entity_type = care_plan]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'mention subject [entity_type = client]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'mention subject [entity_type = employee]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'mention subject [entity_type = incident]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'mention subject [entity_type = invoice]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'mention subject [entity_type = shift]'),
    ('public.mentions', 'mentioned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.mentions', 'mentioned_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.message_threads', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: hooks/use-secure-messaging.ts:245'),
    ('public.module_sessions', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.module_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ndis_claim_events', 'claim_id', 'tenant', 'public.ndis_claims', null, null, 'static', 'names a row of public.ndis_claims (column name, the writers and the definer readers)'),
    ('public.ndis_claim_events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/ndis-claim-repo.ts:66'),
    ('public.notes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.notes', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'note subject [entity_type = client]'),
    ('public.notes', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'note subject [entity_type = employee]'),
    ('public.notes', 'entity_id', 'tenant', 'public.expenses', 'entity_type', 'expense', 'static', 'note subject [entity_type = expense]'),
    ('public.notes', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'note subject [entity_type = lead]'),
    ('public.notes', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'note subject [entity_type = partner]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'plan_management', 'static', 'note subject [entity_type = plan_management]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'provider', 'static', 'note subject [entity_type = provider]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'support_coordination', 'static', 'note subject [entity_type = support_coordination]'),
    ('public.notification_preferences', 'user_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/NotificationPreferences.tsx:56'),
    ('public.notifications', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ops_exceptions', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ops_policy_rules', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.org_deletion_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/admin/DeleteOrganisationWizard.tsx:113'),
    ('public.participant_engagements', 'chosen_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.participant_engagements', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.partners', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.payroll_bank_sessions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/payroll/PayrollBankPayments.tsx:119'),
    ('public.payroll_payment_batches', 'processed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.payroll_runs', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.payroll_runs', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/payroll-engine.ts:681'),
    ('public.portal_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: defaults to auth.uid(); every client insert leaves the default'),
    ('public.portal_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.pos_sessions', 'closed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.pos_sessions', 'opened_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.print_jobs', 'document_id', 'exempt', null, null, null, null, 'free document handle of the print audit log (no parent table; print-service writes it); nothing dereferences it'),
    ('public.print_jobs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.privacy_complaints', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.privacy_config', 'privacy_officer_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.proda_audit_log', 'acted_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.proda_claim_queue', 'invoice_id', 'tenant', 'public.invoices', null, null, 'static', 'names a row of public.invoices (column name, the writers and the definer readers)'),
    ('public.profile_change_requests', 'cancelled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.profile_change_requests', 'first_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.profile_change_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/WorkerPortal.tsx:249'),
    ('public.profile_change_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.projects', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.purchase_orders', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.qfr_report_events', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/QfrReportTab.tsx:75 omits created_by (NULL)'),
    ('public.qfr_report_events', 'report_id', 'tenant', 'public.qfr_reports', null, null, 'static', 'names a row of public.qfr_reports (column name, the writers and the definer readers)'),
    ('public.qfr_reports', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/QfrReportTab.tsx:87 omits created_by (NULL)'),
    ('public.quality_alerts', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.quality_alerts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.quality_checks', 'checked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.reconciliations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/reconciliation-engine.ts:204'),
    ('public.record_messages', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/ChatterBox.tsx:59'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'record thread subject [entity_type = care_plan]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'record thread subject [entity_type = client]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'record thread subject [entity_type = employee]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'record thread subject [entity_type = incident]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'record thread subject [entity_type = invoice]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'record thread subject [entity_type = shift]'),
    ('public.referrals', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.regulatory_escalation_log', 'notification_id', 'tenant', 'public.regulatory_notifications', null, null, 'static', 'names a row of public.regulatory_notifications (column name, the writers and the definer readers)'),
    ('public.regulatory_notifications', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.reimbursements', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.rental_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.repair_orders', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.repair_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.report_definitions', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/ReportBuilder.tsx:167 omits created_by (NULL)'),
    ('public.report_schedules', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Reporting.tsx:402 omits created_by (NULL)'),
    ('public.report_schedules', 'report_definition_id', 'tenant', 'public.report_definitions', null, null, 'static', 'names a row of public.report_definitions (column name, the writers and the definer readers)'),
    ('public.restrictive_practice_authorisations', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.restrictive_practice_authorisations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RestrictivePracticeTab.tsx:67'),
    ('public.restrictive_practice_uses', 'logged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.rn_coverage_exemptions', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.roster_fill_log', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.roster_templates', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RosteringTab.tsx:114'),
    ('public.rp_monthly_reports', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sales_orders', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.saved_dashboards', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sc_recommendations', 'audit_reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sc_recommendations', 'coordinator_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sc_recommendations', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.sc_recommendations', 'participant_selected_provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant); a participant may choose any provider'),
    ('public.schads_worker_mapping', 'confirmed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.screening_record_events', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.screening_record_events', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.screening_record_events', 'screening_record_id', 'tenant', 'public.screening_records', null, null, 'static', 'names a row of public.screening_records (column name, the writers and the definer readers)'),
    ('public.screening_records', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.secure_messages', 'sender_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: hooks/use-secure-messaging.ts:144'),
    ('public.security_logs', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.security_logs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.service_change_requests', 'decided_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.service_change_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.service_records', 'locked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_alerts', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_cancellations', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/CancellationDialog.tsx:189 omits created_by (NULL)'),
    ('public.shift_cancellations', 'pay_item_id', 'tenant', 'public.cancellation_pay_items', null, null, 'static', 'names a row of public.cancellation_pay_items (column name, the writers and the definer readers)'),
    ('public.shift_change_notifications', 'recipient_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_completion_steps', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_completion_steps', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.shift_compliance_records', 'completed_by_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_compliance_responses', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_cost_estimates', 'computed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_offers', 'offered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_pay', 'calculated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sign_requests', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_absences', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/sil/SilReconcilePanel.tsx:130'),
    ('public.sil_coverage_shifts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_handovers', 'acknowledged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_handovers', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_houses', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:120'),
    ('public.sil_reconciliations', 'claimed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_reconciliations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/sil-claims.ts:179'),
    ('public.sil_residencies', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:146'),
    ('public.sil_roc_versions', 'activated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_roc_versions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:168'),
    ('public.sleepover_periods', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/worker/SleepoverActiveLog.tsx:60 sets created_by = None'),
    ('public.social_posts', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/SocialMarketing.tsx:65 omits created_by (NULL)'),
    ('public.stock_movements', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/automations/pos-inventory.ts:17, lib/automations/rental-inventory.ts:16, lib/automations/rental-inventory.ts:41'),
    ('public.subscriptions', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Subscriptions.tsx:42 omits created_by (NULL)'),
    ('public.super_batches', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.supplier_invoices', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.surveys', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/FormBuilder.tsx:78 omits created_by (NULL)'),
    ('public.surveys', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_escalations', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_events', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.system_events', 'source_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_events_archive', 'source_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.task_comments', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.tasks', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.tasks', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/task-orchestrator.ts:24 omits created_by (NULL)'),
    ('public.tenant_capabilities', 'disabled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenant_capabilities', 'enabled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenant_ccss_credentials', 'client_id', 'exempt', null, null, null, null, 'the OAuth client id the Child Care Subsidy System issues the tenant (CcssCredentialsPanel form.client_id), not a clients row'),
    ('public.tenant_ccss_credentials', 'private_key_secret_id', 'pinned', null, null, null, 'trigger', 'a vault.secrets id, set only by ccss_set_private_key (definer); a client must not point it at another secret'),
    ('public.tenant_ccss_credentials', 'software_id', 'exempt', null, null, null, null, 'the CCSS software id issued by Services Australia (form.software_id)'),
    ('public.tenant_printer_settings', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: no client insert writer'),
    ('public.tenant_proda_credentials', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.tenant_proda_credentials', 'private_key_secret_id', 'pinned', null, null, null, 'trigger', 'a vault.secrets id, set only by proda_set_private_key (definer); a client must not point it at another secret'),
    ('public.tenant_registrations', 'umbrella_tenant_id', 'pinned', 'public.tenants', null, null, 'trigger', 'set only by the registration functions (definer) (FK to tenants)'),
    ('public.tenant_registrations', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenants', 'deletion_requested_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.thread_participants', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a participant login of a message thread (use-secure-messaging adds team members and portal logins) (tenant: public.message_threads via thread_id)'),
    ('public.tickets', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tickets', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.timesheet_automation_log', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.timesheets', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Timesheets.tsx:88'),
    ('public.upload_scans', 'submission_id', 'tenant', 'public.form_submissions', null, null, 'static', 'names a row of public.form_submissions (column name, the writers and the definer readers)'),
    ('public.user_presence', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.user_roles', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.usign_audit_events', 'envelope_id', 'tenant', 'public.usign_envelopes', null, null, 'static', 'names a row of public.usign_envelopes (column name, the writers and the definer readers)'),
    ('public.usign_audit_events', 'recipient_id', 'tenant', 'public.usign_recipients', null, null, 'static', 'names a row of public.usign_recipients (column name, the writers and the definer readers)'),
    ('public.usign_envelopes', 'business_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.usign_envelopes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/esign/EsignPrepare.tsx:56'),
    ('public.usign_signing_authority', 'private_key_secret_id', 'pinned', null, null, null, 'trigger', 'no client write policy (vault id set by definer)'),
    ('public.vehicle_costs', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Fleet.tsx:75'),
    ('public.voice_notes', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.voip_calls', 'caller_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.voip_calls', 'receiver_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.web_pages', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.webhook_endpoints', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/ApiIntegrations.tsx:141'),
    ('public.worker_exclusions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_mobile_invites', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_mobile_pin_ip_attempts', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'no client write policy (worker-mobile edge functions only)'),
    ('public.worker_referrals', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/WorkerPortal.tsx:644'),
    ('public.worker_support_tickets', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.worker_support_tickets', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_timesheets', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.workflows', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: no client insert writer'),
    ('storage.objects', 'owner', 'exempt', null, null, null, null, 'stamped by the Storage API from the uploader''s JWT; storage paths are reviewed per bucket (20261029151000)')
  ) m(tbl, col, kind, parent, type_col, type_value, update_mode, reason)
$f$;

-- ---- 4. same-tenant reference ties (restrictive) --------------------------------------------------------------
-- One RESTRICTIVE policy per command on every client-writable table whose permissive policies leave a reference
-- untied (the gate's G3 list with the reference map, written out as plain policies; generator:
-- scratchpad/t12/fix2-refs/gen2.py). RESTRICTIVE policies are ANDed with whatever permissive policy admits the
-- write, so every branch - tenant staff, family, entity member, operator - gets the tie, and a permissive policy
-- added later inherits it. A tenant reference may not name a row of ANOTHER tenant than the written row's tenant_id
-- (NULL references, shared rows - tenant_id NULL - and ids that match no row pass); a polymorphic pair is checked
-- per mapped type. A login (person) must be in the row tenant's scope (person_in_tenant_scope); an actor column must
-- be the caller; a pinned link must be left NULL; a tenant id must be NULL, the row's or the caller's tenant.
-- UPDATE re-checks tenant references on the new row; logins, pinned links, tenant ids and business-entity
-- references are re-checked on UPDATE by the guard trigger of section 5, only when their value changes. For
-- authenticated only: anon holds no write privilege on these tables (gate rule G5). Definer functions and the
-- service role bypass RLS and are not affected.

drop policy if exists same_tenant_refs_insert on public.activities;
create policy same_tenant_refs_insert on public.activities as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and created_by = auth.uid()
        and case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'family_feedback' then public.ref_in_tenant('public.family_portal_feedback'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'lead' then public.ref_in_tenant('public.leads'::regclass, entity_id, tenant_id) when 'manufacturing_order' then public.ref_in_tenant('public.manufacturing_orders'::regclass, entity_id, tenant_id) when 'partner' then public.ref_in_tenant('public.partners'::regclass, entity_id, tenant_id) when 'purchase_order' then public.ref_in_tenant('public.purchase_orders'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_update on public.activities;
create policy same_tenant_refs_update on public.activities as restrictive for update to authenticated
  with check (case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'family_feedback' then public.ref_in_tenant('public.family_portal_feedback'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'lead' then public.ref_in_tenant('public.leads'::regclass, entity_id, tenant_id) when 'manufacturing_order' then public.ref_in_tenant('public.manufacturing_orders'::regclass, entity_id, tenant_id) when 'partner' then public.ref_in_tenant('public.partners'::regclass, entity_id, tenant_id) when 'purchase_order' then public.ref_in_tenant('public.purchase_orders'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.adm_register;
create policy same_tenant_refs_insert on public.adm_register as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(updated_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.aged_care_claim_events;
create policy same_tenant_refs_insert on public.aged_care_claim_events as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.aged_care_claims'::regclass, claim_id, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.aged_care_claims;
create policy same_tenant_refs_insert on public.aged_care_claims as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.service_records'::regclass, service_record_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.aged_care_claims;
create policy same_tenant_refs_update on public.aged_care_claims as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.service_records'::regclass, service_record_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_actions;
create policy same_tenant_refs_insert on public.agent_actions as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id)
        and public.ref_in_tenant('public.agent_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_approvals;
create policy same_tenant_refs_insert on public.agent_approvals as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id)
        and public.ref_in_tenant('public.agent_plans'::regclass, plan_id, tenant_id)
        and public.person_in_tenant_scope(reviewed_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.agent_approvals;
create policy same_tenant_refs_update on public.agent_approvals as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id)
        and public.ref_in_tenant('public.agent_plans'::regclass, plan_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_memory;
create policy same_tenant_refs_insert on public.agent_memory as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.agent_memory;
create policy same_tenant_refs_update on public.agent_memory as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_messages;
create policy same_tenant_refs_insert on public.agent_messages as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, from_agent_id, tenant_id)
        and public.ref_in_tenant('public.agents'::regclass, to_agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_plans;
create policy same_tenant_refs_insert on public.agent_plans as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.agent_plans;
create policy same_tenant_refs_update on public.agent_plans as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_scores;
create policy same_tenant_refs_insert on public.agent_scores as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_sessions;
create policy same_tenant_refs_insert on public.agent_sessions as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.agent_sessions;
create policy same_tenant_refs_update on public.agent_sessions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agent_usage_logs;
create policy same_tenant_refs_insert on public.agent_usage_logs as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.agents'::regclass, agent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.agents;
create policy same_tenant_refs_insert on public.agents as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.api_clients;
create policy same_tenant_refs_insert on public.api_clients as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.app_installations;
create policy same_tenant_refs_insert on public.app_installations as restrictive for insert to authenticated
  with check (installed_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.applicants;
create policy same_tenant_refs_insert on public.applicants as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.job_positions'::regclass, job_position_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.applicants;
create policy same_tenant_refs_update on public.applicants as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.job_positions'::regclass, job_position_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.appraisals;
create policy same_tenant_refs_insert on public.appraisals as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(reviewer_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.appraisals;
create policy same_tenant_refs_update on public.appraisals as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.approval_requests;
create policy same_tenant_refs_insert on public.approval_requests as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(approved_by, tenant_id)
        and case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end
        and requested_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.approval_requests;
create policy same_tenant_refs_update on public.approval_requests as restrictive for update to authenticated
  with check (case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.approval_workflows;
create policy same_tenant_refs_insert on public.approval_workflows as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.attendances;
create policy same_tenant_refs_insert on public.attendances as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.attendances;
create policy same_tenant_refs_update on public.attendances as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.audit_results;
create policy same_tenant_refs_insert on public.audit_results as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.automation_rules;
create policy same_tenant_refs_insert on public.automation_rules as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.bank_accounts;
create policy same_tenant_refs_insert on public.bank_accounts as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.basiq_connections'::regclass, basiq_connection_id, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.bank_accounts;
create policy same_tenant_refs_update on public.bank_accounts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.basiq_connections'::regclass, basiq_connection_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bank_import_logs;
create policy same_tenant_refs_insert on public.bank_import_logs as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.person_in_tenant_scope(imported_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.bank_import_logs;
create policy same_tenant_refs_update on public.bank_import_logs as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bank_sync_logs;
create policy same_tenant_refs_insert on public.bank_sync_logs as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.ref_in_tenant('public.basiq_connections'::regclass, basiq_connection_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bank_sync_logs;
create policy same_tenant_refs_update on public.bank_sync_logs as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.ref_in_tenant('public.basiq_connections'::regclass, basiq_connection_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bank_transactions;
create policy same_tenant_refs_insert on public.bank_transactions as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, matched_invoice_id, tenant_id)
        and public.ref_in_tenant('public.payments'::regclass, matched_payment_id, tenant_id)
        and public.person_in_tenant_scope(reconciled_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.bank_transactions;
create policy same_tenant_refs_update on public.bank_transactions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.bank_accounts'::regclass, bank_account_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, matched_invoice_id, tenant_id)
        and public.ref_in_tenant('public.payments'::regclass, matched_payment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.behaviour_support_plans;
create policy same_tenant_refs_insert on public.behaviour_support_plans as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.behaviour_support_plans;
create policy same_tenant_refs_update on public.behaviour_support_plans as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.bill_of_materials;
create policy same_tenant_refs_insert on public.bill_of_materials as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bill_of_materials;
create policy same_tenant_refs_update on public.bill_of_materials as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.blog_posts;
create policy same_tenant_refs_insert on public.blog_posts as restrictive for insert to authenticated
  with check (author_id = auth.uid());

drop policy if exists same_tenant_refs_insert on public.bom_items;
create policy same_tenant_refs_insert on public.bom_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.bill_of_materials'::regclass, bom_id));

drop policy if exists same_tenant_refs_update on public.bom_items;
create policy same_tenant_refs_update on public.bom_items as restrictive for update to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.bill_of_materials'::regclass, bom_id));

drop policy if exists same_tenant_refs_insert on public.bookings;
create policy same_tenant_refs_insert on public.bookings as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.appointment_types'::regclass, appointment_type_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.bookings;
create policy same_tenant_refs_update on public.bookings as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.appointment_types'::regclass, appointment_type_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.budget_ledger;
create policy same_tenant_refs_insert on public.budget_ledger as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.funding_buckets'::regclass, funding_bucket_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and case source_type when 'client_shift' then public.ref_in_tenant('public.client_shifts'::regclass, source_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, source_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, source_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.business_entities;
create policy same_tenant_refs_insert on public.business_entities as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(invited_by, tenant_id)
        and own_tenant_id is null
        and public.person_in_tenant_scope(referred_by, tenant_id)
        and coalesce(referred_by_tenant_id = any (array[tenant_id, public.get_user_tenant_id(auth.uid())]), true)
        and public.person_in_tenant_scope(reviewed_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.business_entity_documents;
create policy same_tenant_refs_insert on public.business_entity_documents as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id)
        and public.person_in_tenant_scope(uploaded_by, tenant_id)
        and public.person_in_tenant_scope(verified_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.business_entity_documents;
create policy same_tenant_refs_update on public.business_entity_documents as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.business_entity_members;
create policy same_tenant_refs_insert on public.business_entity_members as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(user_id, (select a.tenant_id from public.business_entities a where a.id = business_entity_members.entity_id)));

drop policy if exists same_tenant_refs_insert on public.call_logs;
create policy same_tenant_refs_insert on public.call_logs as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(caller_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id)
        and public.person_in_tenant_scope(receiver_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.call_logs;
create policy same_tenant_refs_update on public.call_logs as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.campaign_contacts;
create policy same_tenant_refs_insert on public.campaign_contacts as restrictive for insert to authenticated
  with check (public.ref_in_tenant_of('public.partners'::regclass, partner_id, 'public.email_campaigns'::regclass, campaign_id));

drop policy if exists same_tenant_refs_update on public.campaign_contacts;
create policy same_tenant_refs_update on public.campaign_contacts as restrictive for update to authenticated
  with check (public.ref_in_tenant_of('public.partners'::regclass, partner_id, 'public.email_campaigns'::regclass, campaign_id));

drop policy if exists same_tenant_refs_insert on public.cancellation_pay_items;
create policy same_tenant_refs_insert on public.cancellation_pay_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, fill_shift_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.cancellation_pay_items;
create policy same_tenant_refs_update on public.cancellation_pay_items as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, fill_shift_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.care_minute_entries;
create policy same_tenant_refs_insert on public.care_minute_entries as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(recorded_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.care_minute_entries;
create policy same_tenant_refs_update on public.care_minute_entries as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.care_plan_goals;
create policy same_tenant_refs_insert on public.care_plan_goals as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.care_plan_goals;
create policy same_tenant_refs_update on public.care_plan_goals as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.care_plan_supports;
create policy same_tenant_refs_insert on public.care_plan_supports as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.care_plan_supports;
create policy same_tenant_refs_update on public.care_plan_supports as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.care_plans;
create policy same_tenant_refs_insert on public.care_plans as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(created_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.care_plans;
create policy same_tenant_refs_update on public.care_plans as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.carer_skills;
create policy same_tenant_refs_insert on public.carer_skills as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.carer_skills;
create policy same_tenant_refs_update on public.carer_skills as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.cart_items;
create policy same_tenant_refs_insert on public.cart_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.carts'::regclass, cart_id));

drop policy if exists same_tenant_refs_update on public.cart_items;
create policy same_tenant_refs_update on public.cart_items as restrictive for update to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.carts'::regclass, cart_id));

drop policy if exists same_tenant_refs_insert on public.carts;
create policy same_tenant_refs_insert on public.carts as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.carts;
create policy same_tenant_refs_update on public.carts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.catalog_items;
create policy same_tenant_refs_insert on public.catalog_items as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.chat_messages;
create policy same_tenant_refs_insert on public.chat_messages as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.chat_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.chat_messages;
create policy same_tenant_refs_update on public.chat_messages as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.chat_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.chat_sessions;
create policy same_tenant_refs_insert on public.chat_sessions as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and public.ref_in_tenant('public.family_portal_users'::regclass, family_user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.chat_sessions;
create policy same_tenant_refs_update on public.chat_sessions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.family_portal_users'::regclass, family_user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_acecqa_assessments;
create policy same_tenant_refs_insert on public.childcare_acecqa_assessments as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.file_attachments'::regclass, report_attachment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_attendance;
create policy same_tenant_refs_insert on public.childcare_attendance as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_kiosk_devices'::regclass, kiosk_device_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_attendance;
create policy same_tenant_refs_update on public.childcare_attendance as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_kiosk_devices'::regclass, kiosk_device_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_bookings;
create policy same_tenant_refs_insert on public.childcare_bookings as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_bookings;
create policy same_tenant_refs_update on public.childcare_bookings as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_ccs_claim_queue;
create policy same_tenant_refs_insert on public.childcare_ccs_claim_queue as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_attendance'::regclass, attendance_id, tenant_id)
        and public.ref_in_tenant('public.childcare_bookings'::regclass, booking_id, tenant_id)
        and public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_ccs_claim_queue;
create policy same_tenant_refs_update on public.childcare_ccs_claim_queue as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_attendance'::regclass, attendance_id, tenant_id)
        and public.ref_in_tenant('public.childcare_bookings'::regclass, booking_id, tenant_id)
        and public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_child_health_records;
create policy same_tenant_refs_insert on public.childcare_child_health_records as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.file_attachments'::regclass, anaphylaxis_action_plan_attachment_id, tenant_id)
        and public.ref_in_tenant('public.file_attachments'::regclass, asthma_action_plan_attachment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.file_attachments'::regclass, immunisation_history_statement_attachment_id, tenant_id)
        and public.person_in_tenant_scope(updated_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_child_health_records;
create policy same_tenant_refs_update on public.childcare_child_health_records as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.file_attachments'::regclass, anaphylaxis_action_plan_attachment_id, tenant_id)
        and public.ref_in_tenant('public.file_attachments'::regclass, asthma_action_plan_attachment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.file_attachments'::regclass, immunisation_history_statement_attachment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_daily_reports;
create policy same_tenant_refs_insert on public.childcare_daily_reports as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_attendance'::regclass, attendance_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_daily_reports;
create policy same_tenant_refs_update on public.childcare_daily_reports as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_attendance'::regclass, attendance_id, tenant_id)
        and public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_educator_qualifications;
create policy same_tenant_refs_insert on public.childcare_educator_qualifications as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.file_attachments'::regclass, evidence_attachment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_educator_qualifications;
create policy same_tenant_refs_update on public.childcare_educator_qualifications as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.file_attachments'::regclass, evidence_attachment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_enrolments;
create policy same_tenant_refs_insert on public.childcare_enrolments as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_enrolments;
create policy same_tenant_refs_update on public.childcare_enrolments as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.ref_in_tenant('public.childcare_rooms'::regclass, room_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_family_ccs_profiles;
create policy same_tenant_refs_insert on public.childcare_family_ccs_profiles as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_family_ccs_profiles;
create policy same_tenant_refs_update on public.childcare_family_ccs_profiles as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_guardians;
create policy same_tenant_refs_insert on public.childcare_guardians as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.childcare_guardians;
create policy same_tenant_refs_update on public.childcare_guardians as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_kiosk_devices;
create policy same_tenant_refs_insert on public.childcare_kiosk_devices as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_kiosk_devices;
create policy same_tenant_refs_update on public.childcare_kiosk_devices as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_nqf_quality_areas;
create policy same_tenant_refs_insert on public.childcare_nqf_quality_areas as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_nqf_quality_areas;
create policy same_tenant_refs_update on public.childcare_nqf_quality_areas as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_parent_dd_authorisations;
create policy same_tenant_refs_insert on public.childcare_parent_dd_authorisations as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_parent_dd_authorisations;
create policy same_tenant_refs_update on public.childcare_parent_dd_authorisations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_enrolments'::regclass, enrolment_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_qip_actions;
create policy same_tenant_refs_insert on public.childcare_qip_actions as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and public.person_in_tenant_scope(completed_by, tenant_id)
        and not exists (select 1 from unnest(evidence_attachment_ids) x(v) where not public.ref_in_tenant('public.file_attachments'::regclass, x.v, tenant_id))
        and public.ref_in_tenant('public.employees'::regclass, owner_employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_qip_actions;
create policy same_tenant_refs_update on public.childcare_qip_actions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id)
        and not exists (select 1 from unnest(evidence_attachment_ids) x(v) where not public.ref_in_tenant('public.file_attachments'::regclass, x.v, tenant_id))
        and public.ref_in_tenant('public.employees'::regclass, owner_employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_rooms;
create policy same_tenant_refs_insert on public.childcare_rooms as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.childcare_rooms;
create policy same_tenant_refs_update on public.childcare_rooms as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.childcare_centres'::regclass, centre_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.childcare_rostering_overrides;
create policy same_tenant_refs_insert on public.childcare_rostering_overrides as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(overridden_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.claim_gate_config;
create policy same_tenant_refs_insert on public.claim_gate_config as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(updated_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_allergies;
create policy same_tenant_refs_insert on public.client_allergies as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(recorded_by, tenant_id)
        and public.ref_in_tenant('public.client_documents'::regclass, source_document_id, tenant_id)
        and public.person_in_tenant_scope(verified_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_allergies;
create policy same_tenant_refs_update on public.client_allergies as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_documents'::regclass, source_document_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_assignments;
create policy same_tenant_refs_insert on public.client_assignments as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_assignments;
create policy same_tenant_refs_update on public.client_assignments as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_attendance;
create policy same_tenant_refs_insert on public.client_attendance as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(overrun_approved_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_attendance;
create policy same_tenant_refs_update on public.client_attendance as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_clinical_conflicts;
create policy same_tenant_refs_insert on public.client_clinical_conflicts as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_documents'::regclass, proposed_document_id, tenant_id)
        and public.person_in_tenant_scope(resolved_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_clinical_conflicts;
create policy same_tenant_refs_update on public.client_clinical_conflicts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_documents'::regclass, proposed_document_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_clinical_profile;
create policy same_tenant_refs_insert on public.client_clinical_profile as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_contacts'::regclass, epoa_contact_id, tenant_id)
        and public.ref_in_tenant('public.client_documents'::regclass, source_document_id, tenant_id)
        and public.person_in_tenant_scope(updated_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_clinical_profile;
create policy same_tenant_refs_update on public.client_clinical_profile as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_contacts'::regclass, epoa_contact_id, tenant_id)
        and public.ref_in_tenant('public.client_documents'::regclass, source_document_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_conditions;
create policy same_tenant_refs_insert on public.client_conditions as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(recorded_by, tenant_id)
        and public.ref_in_tenant('public.client_documents'::regclass, source_document_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_conditions;
create policy same_tenant_refs_update on public.client_conditions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_documents'::regclass, source_document_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_consents;
create policy same_tenant_refs_insert on public.client_consents as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(revoked_by, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, share_with_entity_id, tenant_id)
        and public.ref_in_tenant('public.client_consents'::regclass, supersedes, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_contacts;
create policy same_tenant_refs_insert on public.client_contacts as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_contacts;
create policy same_tenant_refs_update on public.client_contacts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_documents;
create policy same_tenant_refs_insert on public.client_documents as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(shared_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_documents;
create policy same_tenant_refs_update on public.client_documents as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_intake_progress;
create policy same_tenant_refs_insert on public.client_intake_progress as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(completed_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_intake_progress;
create policy same_tenant_refs_update on public.client_intake_progress as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_notes;
create policy same_tenant_refs_insert on public.client_notes as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, delivered_by_entity_id, tenant_id)
        and public.person_in_tenant_scope(quality_reviewed_by, tenant_id)
        and public.ref_in_tenant('public.care_plan_goals'::regclass, related_goal_id, tenant_id)
        and public.ref_in_tenant('public.coordinator_billing_entries'::regclass, sc_billing_entry_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_notes;
create policy same_tenant_refs_update on public.client_notes as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.care_plan_goals'::regclass, related_goal_id, tenant_id)
        and public.ref_in_tenant('public.coordinator_billing_entries'::regclass, sc_billing_entry_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.client_shifts;
create policy same_tenant_refs_insert on public.client_shifts as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(coordinator_authorized_by, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, delivered_by_entity_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and public.person_in_tenant_scope(provider_authorized_by, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.client_shifts;
create policy same_tenant_refs_update on public.client_shifts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.clients;
create policy same_tenant_refs_insert on public.clients as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(firewall_mode_set_by, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and source_participant_id is null
        and public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.clients;
create policy same_tenant_refs_update on public.clients as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.clinical_appointments;
create policy same_tenant_refs_insert on public.clinical_appointments as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, escort_shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.clinical_appointments;
create policy same_tenant_refs_update on public.clinical_appointments as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, escort_shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.communications;
create policy same_tenant_refs_insert on public.communications as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id)
        and case entity_type when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'lead' then public.ref_in_tenant('public.leads'::regclass, entity_id, tenant_id) when 'partner' then public.ref_in_tenant('public.partners'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_update on public.communications;
create policy same_tenant_refs_update on public.communications as restrictive for update to authenticated
  with check (case entity_type when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'lead' then public.ref_in_tenant('public.leads'::regclass, entity_id, tenant_id) when 'partner' then public.ref_in_tenant('public.partners'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.compliance_checklist_items;
create policy same_tenant_refs_insert on public.compliance_checklist_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.compliance_checklist_items;
create policy same_tenant_refs_update on public.compliance_checklist_items as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.compliance_checklists;
create policy same_tenant_refs_insert on public.compliance_checklists as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.compliance_doc_purchases;
create policy same_tenant_refs_insert on public.compliance_doc_purchases as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(purchased_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.compliance_escalations;
create policy same_tenant_refs_insert on public.compliance_escalations as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(resolved_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.compliance_escalations;
create policy same_tenant_refs_update on public.compliance_escalations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.compliance_overrides;
create policy same_tenant_refs_insert on public.compliance_overrides as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(overridden_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.compliance_overrides;
create policy same_tenant_refs_update on public.compliance_overrides as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.coordinator_assignments;
create policy same_tenant_refs_insert on public.coordinator_assignments as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_by, tenant_id)
        and public.person_in_tenant_scope(ended_by, tenant_id)
        and public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.coordinator_billing_entries;
create policy same_tenant_refs_insert on public.coordinator_billing_entries as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.coordinator_sessions'::regclass, session_id, tenant_id)
        and public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.coordinator_billing_entries;
create policy same_tenant_refs_update on public.coordinator_billing_entries as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.coordinator_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.coordinator_sessions;
create policy same_tenant_refs_insert on public.coordinator_sessions as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.coordinator_sessions;
create policy same_tenant_refs_update on public.coordinator_sessions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.courses;
create policy same_tenant_refs_insert on public.courses as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(instructor_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.crm_activities;
create policy same_tenant_refs_insert on public.crm_activities as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.crm_contacts;
create policy same_tenant_refs_insert on public.crm_contacts as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.crm_deals;
create policy same_tenant_refs_insert on public.crm_deals as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.crm_deals;
create policy same_tenant_refs_update on public.crm_deals as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.data_breach_assessments;
create policy same_tenant_refs_insert on public.data_breach_assessments as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assessed_by, tenant_id)
        and public.person_in_tenant_scope(discovered_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.departments;
create policy same_tenant_refs_insert on public.departments as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(manager_id, tenant_id)
        and public.ref_in_tenant('public.departments'::regclass, parent_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.departments;
create policy same_tenant_refs_update on public.departments as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.departments'::regclass, parent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.dex_report_events;
create policy same_tenant_refs_insert on public.dex_report_events as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.dex_reports'::regclass, report_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.document_compliance;
create policy same_tenant_refs_insert on public.document_compliance as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(verified_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.document_compliance;
create policy same_tenant_refs_update on public.document_compliance as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.document_folders;
create policy same_tenant_refs_insert on public.document_folders as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.document_folders'::regclass, parent_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.document_folders;
create policy same_tenant_refs_update on public.document_folders as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.document_folders'::regclass, parent_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.email_campaigns;
create policy same_tenant_refs_insert on public.email_campaigns as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id)
        and public.person_in_tenant_scope(scheduled_by, tenant_id)
        and public.person_in_tenant_scope(sent_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.email_logs;
create policy same_tenant_refs_insert on public.email_logs as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.email_campaigns'::regclass, campaign_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.email_logs;
create policy same_tenant_refs_update on public.email_logs as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.email_campaigns'::regclass, campaign_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.emar_records;
create policy same_tenant_refs_insert on public.emar_records as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(administered_by, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.medications'::regclass, medication_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, witness_employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.emar_records;
create policy same_tenant_refs_update on public.emar_records as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.medications'::regclass, medication_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, witness_employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.employee_qualifications;
create policy same_tenant_refs_insert on public.employee_qualifications as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(verified_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.employee_qualifications;
create policy same_tenant_refs_update on public.employee_qualifications as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.employees;
create policy same_tenant_refs_insert on public.employees as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.departments'::regclass, department_id, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and public.person_in_tenant_scope(onboarding_approved_by, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id)
        and public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.employees;
create policy same_tenant_refs_update on public.employees as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.departments'::regclass, department_id, tenant_id)
        and public.ref_in_tenant('public.locations'::regclass, location_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.engineering_changes;
create policy same_tenant_refs_insert on public.engineering_changes as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(approved_by, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.engineering_changes;
create policy same_tenant_refs_update on public.engineering_changes as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.enrollments;
create policy same_tenant_refs_insert on public.enrollments as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.courses'::regclass, course_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.enrollments;
create policy same_tenant_refs_update on public.enrollments as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.courses'::regclass, course_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.equipment;
create policy same_tenant_refs_insert on public.equipment as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id));

drop policy if exists same_tenant_refs_insert on public.error_logs;
create policy same_tenant_refs_insert on public.error_logs as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.event_registrations;
create policy same_tenant_refs_insert on public.event_registrations as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.events'::regclass, event_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.event_registrations;
create policy same_tenant_refs_update on public.event_registrations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.events'::regclass, event_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.events;
create policy same_tenant_refs_insert on public.events as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.expenses;
create policy same_tenant_refs_insert on public.expenses as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(approved_by, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.expenses;
create policy same_tenant_refs_update on public.expenses as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.family_portal_feedback;
create policy same_tenant_refs_insert on public.family_portal_feedback as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(portal_user_id, tenant_id)
        and public.ref_in_tenant('public.family_portal_users'::regclass, portal_user_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.family_portal_feedback;
create policy same_tenant_refs_update on public.family_portal_feedback as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.family_portal_users'::regclass, portal_user_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.family_portal_users;
create policy same_tenant_refs_insert on public.family_portal_users as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(access_scope_set_by, tenant_id)
        and public.person_in_tenant_scope(approved_by, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.person_in_tenant_scope(nominated_by, tenant_id)
        and public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.family_portal_users;
create policy same_tenant_refs_update on public.family_portal_users as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.field_tasks;
create policy same_tenant_refs_insert on public.field_tasks as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.field_tasks;
create policy same_tenant_refs_update on public.field_tasks as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.file_attachments;
create policy same_tenant_refs_insert on public.file_attachments as restrictive for insert to authenticated
  with check (case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'document' then public.ref_in_tenant('public.document_folders'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'expense' then public.ref_in_tenant('public.expenses'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end
        and uploaded_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.file_attachments;
create policy same_tenant_refs_update on public.file_attachments as restrictive for update to authenticated
  with check (case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'document' then public.ref_in_tenant('public.document_folders'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'expense' then public.ref_in_tenant('public.expenses'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.forum_replies;
create policy same_tenant_refs_insert on public.forum_replies as restrictive for insert to authenticated
  with check (author_id = auth.uid()
        and public.ref_in_tenant('public.forum_topics'::regclass, topic_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.forum_replies;
create policy same_tenant_refs_update on public.forum_replies as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.forum_topics'::regclass, topic_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.forum_topics;
create policy same_tenant_refs_insert on public.forum_topics as restrictive for insert to authenticated
  with check (author_id = auth.uid());

drop policy if exists same_tenant_refs_insert on public.funding_buckets;
create policy same_tenant_refs_insert on public.funding_buckets as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.funding_buckets;
create policy same_tenant_refs_update on public.funding_buckets as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.funding_periods;
create policy same_tenant_refs_insert on public.funding_periods as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.funding_periods;
create policy same_tenant_refs_update on public.funding_periods as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.geofence_violations;
create policy same_tenant_refs_insert on public.geofence_violations as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.geofence_violations;
create policy same_tenant_refs_update on public.geofence_violations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.idempotency_keys;
create policy same_tenant_refs_insert on public.idempotency_keys as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.incidents;
create policy same_tenant_refs_insert on public.incidents as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, assigned_to, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.engagement_classifications'::regclass, engagement_classification_id, tenant_id)
        and public.person_in_tenant_scope(reviewed_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, source_compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.form_submissions'::regclass, source_submission_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.incidents;
create policy same_tenant_refs_update on public.incidents as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, assigned_to, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.engagement_classifications'::regclass, engagement_classification_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, source_compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.form_submissions'::regclass, source_submission_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.invoice_adjustments;
create policy same_tenant_refs_insert on public.invoice_adjustments as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.invoice_adjustments;
create policy same_tenant_refs_update on public.invoice_adjustments as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.invoice_items;
create policy same_tenant_refs_insert on public.invoice_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.invoices'::regclass, invoice_id));

drop policy if exists same_tenant_refs_update on public.invoice_items;
create policy same_tenant_refs_update on public.invoice_items as restrictive for update to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.invoices'::regclass, invoice_id));

drop policy if exists same_tenant_refs_insert on public.invoice_line_items;
create policy same_tenant_refs_insert on public.invoice_line_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.invoice_line_items;
create policy same_tenant_refs_update on public.invoice_line_items as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.invoices;
create policy same_tenant_refs_insert on public.invoices as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(approved_by, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, billing_care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, billing_client_id, tenant_id)
        and public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.engagement_classifications'::regclass, engagement_classification_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.ref_in_tenant('public.sales_orders'::regclass, order_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, pm_entity_id, tenant_id)
        and public.person_in_tenant_scope(reopened_by, tenant_id)
        and case source_type when 'client_shift' then public.ref_in_tenant('public.client_shifts'::regclass, source_id, tenant_id) when 'expense' then public.ref_in_tenant('public.expenses'::regclass, source_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, source_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_update on public.invoices;
create policy same_tenant_refs_update on public.invoices as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, billing_care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, billing_client_id, tenant_id)
        and public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.engagement_classifications'::regclass, engagement_classification_id, tenant_id)
        and public.ref_in_tenant('public.childcare_guardians'::regclass, guardian_id, tenant_id)
        and public.ref_in_tenant('public.sales_orders'::regclass, order_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and case source_type when 'client_shift' then public.ref_in_tenant('public.client_shifts'::regclass, source_id, tenant_id) when 'expense' then public.ref_in_tenant('public.expenses'::regclass, source_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, source_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.ip_allowlists;
create policy same_tenant_refs_insert on public.ip_allowlists as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.km_reimbursements;
create policy same_tenant_refs_insert on public.km_reimbursements as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.km_reimbursements;
create policy same_tenant_refs_update on public.km_reimbursements as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.knowledge_articles;
create policy same_tenant_refs_insert on public.knowledge_articles as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.leads;
create policy same_tenant_refs_insert on public.leads as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and public.ref_in_tenant('public.crm_deals'::regclass, converted_deal_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.person_in_tenant_scope(status_changed_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.leads;
create policy same_tenant_refs_update on public.leads as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.crm_deals'::regclass, converted_deal_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.leave_requests;
create policy same_tenant_refs_insert on public.leave_requests as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(reviewed_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.leave_requests;
create policy same_tenant_refs_update on public.leave_requests as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.legal_holds;
create policy same_tenant_refs_insert on public.legal_holds as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and case entity_type when 'data_breach_assessment' then public.ref_in_tenant('public.data_breach_assessments'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'privacy_complaint' then public.ref_in_tenant('public.privacy_complaints'::regclass, entity_id, tenant_id) else true end
        and public.person_in_tenant_scope(released_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.legal_holds;
create policy same_tenant_refs_update on public.legal_holds as restrictive for update to authenticated
  with check (case entity_type when 'data_breach_assessment' then public.ref_in_tenant('public.data_breach_assessments'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'privacy_complaint' then public.ref_in_tenant('public.privacy_complaints'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.locations;
create policy same_tenant_refs_insert on public.locations as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.maintenance_requests;
create policy same_tenant_refs_insert on public.maintenance_requests as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.equipment'::regclass, equipment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.maintenance_requests;
create policy same_tenant_refs_update on public.maintenance_requests as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.equipment'::regclass, equipment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.manufacturing_orders;
create policy same_tenant_refs_insert on public.manufacturing_orders as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.bill_of_materials'::regclass, bom_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.manufacturing_orders;
create policy same_tenant_refs_update on public.manufacturing_orders as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.bill_of_materials'::regclass, bom_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.medications;
create policy same_tenant_refs_insert on public.medications as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.medications;
create policy same_tenant_refs_update on public.medications as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.mentions;
create policy same_tenant_refs_insert on public.mentions as restrictive for insert to authenticated
  with check (case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end
        and public.person_in_tenant_scope(mentioned_by, tenant_id)
        and public.person_in_tenant_scope(mentioned_user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.mentions;
create policy same_tenant_refs_update on public.mentions as restrictive for update to authenticated
  with check (case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.message_threads;
create policy same_tenant_refs_insert on public.message_threads as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.message_threads;
create policy same_tenant_refs_update on public.message_threads as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, subcontractor_entity_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.module_sessions;
create policy same_tenant_refs_insert on public.module_sessions as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.ndis_claim_events;
create policy same_tenant_refs_insert on public.ndis_claim_events as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.ndis_funding_categories;
create policy same_tenant_refs_insert on public.ndis_funding_categories as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.ndis_funding_categories;
create policy same_tenant_refs_update on public.ndis_funding_categories as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.ndis_service_bookings;
create policy same_tenant_refs_insert on public.ndis_service_bookings as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, provider_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.ndis_service_bookings;
create policy same_tenant_refs_update on public.ndis_service_bookings as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, provider_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.notes;
create policy same_tenant_refs_insert on public.notes as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and case entity_type when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'expense' then public.ref_in_tenant('public.expenses'::regclass, entity_id, tenant_id) when 'lead' then public.ref_in_tenant('public.leads'::regclass, entity_id, tenant_id) when 'partner' then public.ref_in_tenant('public.partners'::regclass, entity_id, tenant_id) when 'plan_management' then public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id) when 'provider' then public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id) when 'support_coordination' then public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_update on public.notes;
create policy same_tenant_refs_update on public.notes as restrictive for update to authenticated
  with check (case entity_type when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'expense' then public.ref_in_tenant('public.expenses'::regclass, entity_id, tenant_id) when 'lead' then public.ref_in_tenant('public.leads'::regclass, entity_id, tenant_id) when 'partner' then public.ref_in_tenant('public.partners'::regclass, entity_id, tenant_id) when 'plan_management' then public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id) when 'provider' then public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id) when 'support_coordination' then public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.notifications;
create policy same_tenant_refs_insert on public.notifications as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.ops_exceptions;
create policy same_tenant_refs_insert on public.ops_exceptions as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(resolved_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.ops_policy_rules;
create policy same_tenant_refs_insert on public.ops_policy_rules as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(updated_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.org_deletion_requests;
create policy same_tenant_refs_insert on public.org_deletion_requests as restrictive for insert to authenticated
  with check (requested_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.participant_engagements;
create policy same_tenant_refs_insert on public.participant_engagements as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(chosen_by, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, participant_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.participant_engagements;
create policy same_tenant_refs_update on public.participant_engagements as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, participant_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.partners;
create policy same_tenant_refs_insert on public.partners as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.payments;
create policy same_tenant_refs_insert on public.payments as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.payments;
create policy same_tenant_refs_update on public.payments as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.payroll_bank_sessions;
create policy same_tenant_refs_insert on public.payroll_bank_sessions as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.payroll_entries;
create policy same_tenant_refs_insert on public.payroll_entries as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.payroll_entries;
create policy same_tenant_refs_update on public.payroll_entries as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.payroll_payment_batches;
create policy same_tenant_refs_insert on public.payroll_payment_batches as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.payroll_bank_sessions'::regclass, bank_session_id, tenant_id)
        and public.person_in_tenant_scope(processed_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.payroll_payment_batches;
create policy same_tenant_refs_update on public.payroll_payment_batches as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.payroll_bank_sessions'::regclass, bank_session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.payroll_runs;
create policy same_tenant_refs_insert on public.payroll_runs as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(approved_by, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.payslips;
create policy same_tenant_refs_insert on public.payslips as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.payslips;
create policy same_tenant_refs_update on public.payslips as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.planning_slots;
create policy same_tenant_refs_insert on public.planning_slots as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.planning_slots;
create policy same_tenant_refs_update on public.planning_slots as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.portal_requests;
create policy same_tenant_refs_insert on public.portal_requests as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(reviewed_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.portal_requests;
create policy same_tenant_refs_update on public.portal_requests as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.pos_order_items;
create policy same_tenant_refs_insert on public.pos_order_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.pos_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_update on public.pos_order_items;
create policy same_tenant_refs_update on public.pos_order_items as restrictive for update to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.pos_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_insert on public.pos_orders;
create policy same_tenant_refs_insert on public.pos_orders as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.pos_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.pos_orders;
create policy same_tenant_refs_update on public.pos_orders as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.pos_sessions'::regclass, session_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.pos_sessions;
create policy same_tenant_refs_insert on public.pos_sessions as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(closed_by, tenant_id)
        and public.person_in_tenant_scope(opened_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.print_jobs;
create policy same_tenant_refs_insert on public.print_jobs as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.privacy_complaints;
create policy same_tenant_refs_insert on public.privacy_complaints as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and public.ref_in_tenant('public.data_breach_assessments'::regclass, breach_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.privacy_complaints;
create policy same_tenant_refs_update on public.privacy_complaints as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.data_breach_assessments'::regclass, breach_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.privacy_config;
create policy same_tenant_refs_insert on public.privacy_config as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(privacy_officer_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.proda_claim_queue;
create policy same_tenant_refs_insert on public.proda_claim_queue as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.proda_claim_queue;
create policy same_tenant_refs_update on public.proda_claim_queue as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.profile_change_requests;
create policy same_tenant_refs_insert on public.profile_change_requests as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(cancelled_by, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(first_approved_by, tenant_id)
        and requested_by = auth.uid()
        and public.person_in_tenant_scope(reviewed_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.profile_change_requests;
create policy same_tenant_refs_update on public.profile_change_requests as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.projects;
create policy same_tenant_refs_insert on public.projects as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.purchase_order_items;
create policy same_tenant_refs_insert on public.purchase_order_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.purchase_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_update on public.purchase_order_items;
create policy same_tenant_refs_update on public.purchase_order_items as restrictive for update to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.purchase_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_insert on public.purchase_orders;
create policy same_tenant_refs_insert on public.purchase_orders as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.purchase_orders;
create policy same_tenant_refs_update on public.purchase_orders as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.qfr_report_events;
create policy same_tenant_refs_insert on public.qfr_report_events as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.qfr_reports'::regclass, report_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.qfr_reports;
create policy same_tenant_refs_insert on public.qfr_reports as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.quality_alerts;
create policy same_tenant_refs_insert on public.quality_alerts as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.quality_alerts;
create policy same_tenant_refs_update on public.quality_alerts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.quality_checks;
create policy same_tenant_refs_insert on public.quality_checks as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(checked_by, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.quality_checks;
create policy same_tenant_refs_update on public.quality_checks as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.reconciliations;
create policy same_tenant_refs_insert on public.reconciliations as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.bank_transactions'::regclass, bank_transaction_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.invoices'::regclass, linked_invoice_id, tenant_id)
        and public.ref_in_tenant('public.payments'::regclass, linked_payment_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.reconciliations;
create policy same_tenant_refs_update on public.reconciliations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.bank_transactions'::regclass, bank_transaction_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, linked_invoice_id, tenant_id)
        and public.ref_in_tenant('public.payments'::regclass, linked_payment_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.record_messages;
create policy same_tenant_refs_insert on public.record_messages as restrictive for insert to authenticated
  with check (author_id = auth.uid()
        and case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_update on public.record_messages;
create policy same_tenant_refs_update on public.record_messages as restrictive for update to authenticated
  with check (case entity_type when 'care_plan' then public.ref_in_tenant('public.care_plans'::regclass, entity_id, tenant_id) when 'client' then public.ref_in_tenant('public.clients'::regclass, entity_id, tenant_id) when 'employee' then public.ref_in_tenant('public.employees'::regclass, entity_id, tenant_id) when 'incident' then public.ref_in_tenant('public.incidents'::regclass, entity_id, tenant_id) when 'invoice' then public.ref_in_tenant('public.invoices'::regclass, entity_id, tenant_id) when 'shift' then public.ref_in_tenant('public.client_shifts'::regclass, entity_id, tenant_id) else true end);

drop policy if exists same_tenant_refs_insert on public.referrals;
create policy same_tenant_refs_insert on public.referrals as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.job_positions'::regclass, job_position_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, referred_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.referrals;
create policy same_tenant_refs_update on public.referrals as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.job_positions'::regclass, job_position_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, referred_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.regulatory_notifications;
create policy same_tenant_refs_update on public.regulatory_notifications as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.incidents'::regclass, incident_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.rental_orders;
create policy same_tenant_refs_insert on public.rental_orders as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.rental_orders;
create policy same_tenant_refs_update on public.rental_orders as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.reorder_rules;
create policy same_tenant_refs_insert on public.reorder_rules as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, vendor_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.reorder_rules;
create policy same_tenant_refs_update on public.reorder_rules as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.products'::regclass, product_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, vendor_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.repair_orders;
create policy same_tenant_refs_insert on public.repair_orders as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.repair_orders;
create policy same_tenant_refs_update on public.repair_orders as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.report_definitions;
create policy same_tenant_refs_insert on public.report_definitions as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.report_schedules;
create policy same_tenant_refs_insert on public.report_schedules as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.report_definitions'::regclass, report_definition_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.report_schedules;
create policy same_tenant_refs_update on public.report_schedules as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.report_definitions'::regclass, report_definition_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.resident_details;
create policy same_tenant_refs_insert on public.resident_details as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.resident_details;
create policy same_tenant_refs_update on public.resident_details as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.restaurant_tables;
create policy same_tenant_refs_insert on public.restaurant_tables as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.pos_orders'::regclass, current_order_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.restaurant_tables;
create policy same_tenant_refs_update on public.restaurant_tables as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.pos_orders'::regclass, current_order_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.restrictive_practice_authorisations;
create policy same_tenant_refs_insert on public.restrictive_practice_authorisations as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.behaviour_support_plans'::regclass, bsp_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.restrictive_practice_authorisations;
create policy same_tenant_refs_update on public.restrictive_practice_authorisations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.behaviour_support_plans'::regclass, bsp_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.restrictive_practice_uses;
create policy same_tenant_refs_insert on public.restrictive_practice_uses as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.restrictive_practice_authorisations'::regclass, authorisation_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(logged_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.rn_coverage_exemptions;
create policy same_tenant_refs_insert on public.rn_coverage_exemptions as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(approved_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.roster_template_shifts;
create policy same_tenant_refs_insert on public.roster_template_shifts as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.roster_templates'::regclass, template_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.roster_template_shifts;
create policy same_tenant_refs_update on public.roster_template_shifts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.roster_templates'::regclass, template_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.roster_templates;
create policy same_tenant_refs_insert on public.roster_templates as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.sales_order_items;
create policy same_tenant_refs_insert on public.sales_order_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.sales_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_update on public.sales_order_items;
create policy same_tenant_refs_update on public.sales_order_items as restrictive for update to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.sales_orders'::regclass, order_id));

drop policy if exists same_tenant_refs_insert on public.sales_orders;
create policy same_tenant_refs_insert on public.sales_orders as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sales_orders;
create policy same_tenant_refs_update on public.sales_orders as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.crm_contacts'::regclass, contact_id, tenant_id)
        and public.ref_in_tenant('public.crm_deals'::regclass, deal_id, tenant_id)
        and public.ref_in_tenant('public.invoices'::regclass, invoice_id, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.saved_dashboards;
create policy same_tenant_refs_insert on public.saved_dashboards as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.sc_recommendations;
create policy same_tenant_refs_insert on public.sc_recommendations as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(audit_reviewed_by, tenant_id)
        and public.person_in_tenant_scope(coordinator_id, tenant_id)
        and public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, participant_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sc_recommendations;
create policy same_tenant_refs_update on public.sc_recommendations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, entity_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, participant_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.schads_worker_mapping;
create policy same_tenant_refs_insert on public.schads_worker_mapping as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(confirmed_by, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.schads_worker_mapping;
create policy same_tenant_refs_update on public.schads_worker_mapping as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.screening_records;
create policy same_tenant_refs_insert on public.screening_records as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(verified_by, tenant_id));

drop policy if exists same_tenant_refs_update on public.screening_records;
create policy same_tenant_refs_update on public.screening_records as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.secure_messages;
create policy same_tenant_refs_insert on public.secure_messages as restrictive for insert to authenticated
  with check (sender_id = auth.uid()
        and public.ref_in_tenant('public.message_threads'::regclass, thread_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.secure_messages;
create policy same_tenant_refs_update on public.secure_messages as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.message_threads'::regclass, thread_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.security_logs;
create policy same_tenant_refs_insert on public.security_logs as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.service_change_requests;
create policy same_tenant_refs_insert on public.service_change_requests as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.approval_instances'::regclass, approval_instance_id, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(decided_by, tenant_id)
        and requested_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.service_change_requests;
create policy same_tenant_refs_update on public.service_change_requests as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.approval_instances'::regclass, approval_instance_id, tenant_id)
        and public.ref_in_tenant('public.care_plans'::regclass, care_plan_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.service_records;
create policy same_tenant_refs_insert on public.service_records as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(locked_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.service_records;
create policy same_tenant_refs_update on public.service_records as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_alerts;
create policy same_tenant_refs_insert on public.shift_alerts as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.person_in_tenant_scope(resolved_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_alerts;
create policy same_tenant_refs_update on public.shift_alerts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_bids;
create policy same_tenant_refs_insert on public.shift_bids as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, bidder_employee_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, original_employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_bids;
create policy same_tenant_refs_update on public.shift_bids as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, bidder_employee_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, original_employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_cancellations;
create policy same_tenant_refs_insert on public.shift_cancellations as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, fill_shift_id, tenant_id)
        and public.ref_in_tenant('public.cancellation_pay_items'::regclass, pay_item_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_cancellations;
create policy same_tenant_refs_update on public.shift_cancellations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, fill_shift_id, tenant_id)
        and public.ref_in_tenant('public.cancellation_pay_items'::regclass, pay_item_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_change_notifications;
create policy same_tenant_refs_insert on public.shift_change_notifications as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(recipient_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_change_notifications;
create policy same_tenant_refs_update on public.shift_change_notifications as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_completion_steps;
create policy same_tenant_refs_insert on public.shift_completion_steps as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(completed_by, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_completion_steps;
create policy same_tenant_refs_update on public.shift_completion_steps as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_compliance_records;
create policy same_tenant_refs_insert on public.shift_compliance_records as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.person_in_tenant_scope(completed_by_user_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_compliance_records;
create policy same_tenant_refs_update on public.shift_compliance_records as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.compliance_checklists'::regclass, checklist_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_compliance_responses;
create policy same_tenant_refs_insert on public.shift_compliance_responses as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.compliance_checklist_items'::regclass, checklist_item_id, tenant_id)
        and public.person_in_tenant_scope(completed_by, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_compliance_responses;
create policy same_tenant_refs_update on public.shift_compliance_responses as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.compliance_checklist_items'::regclass, checklist_item_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_cost_estimates;
create policy same_tenant_refs_insert on public.shift_cost_estimates as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(computed_by, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_cost_estimates;
create policy same_tenant_refs_update on public.shift_cost_estimates as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_notes;
create policy same_tenant_refs_insert on public.shift_notes as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_notes;
create policy same_tenant_refs_update on public.shift_notes as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_offers;
create policy same_tenant_refs_insert on public.shift_offers as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(offered_by, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, offered_to_employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_offers;
create policy same_tenant_refs_update on public.shift_offers as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, offered_to_employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_pay;
create policy same_tenant_refs_insert on public.shift_pay as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(calculated_by, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_pay;
create policy same_tenant_refs_update on public.shift_pay as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.shift_service_entries;
create policy same_tenant_refs_insert on public.shift_service_entries as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.shift_service_entries;
create policy same_tenant_refs_update on public.shift_service_entries as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.shift_compliance_records'::regclass, compliance_record_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sign_requests;
create policy same_tenant_refs_insert on public.sign_requests as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.sil_absences;
create policy same_tenant_refs_insert on public.sil_absences as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_absences;
create policy same_tenant_refs_update on public.sil_absences as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_coverage_shifts;
create policy same_tenant_refs_insert on public.sil_coverage_shifts as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_coverage_shifts;
create policy same_tenant_refs_update on public.sil_coverage_shifts as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_handovers;
create policy same_tenant_refs_insert on public.sil_handovers as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(acknowledged_by, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.sil_coverage_shifts'::regclass, from_coverage_shift_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id)
        and public.ref_in_tenant('public.sil_coverage_shifts'::regclass, to_coverage_shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_handovers;
create policy same_tenant_refs_update on public.sil_handovers as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.sil_coverage_shifts'::regclass, from_coverage_shift_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id)
        and public.ref_in_tenant('public.sil_coverage_shifts'::regclass, to_coverage_shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_houses;
create policy same_tenant_refs_insert on public.sil_houses as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.sil_reconciliation_lines;
create policy same_tenant_refs_insert on public.sil_reconciliation_lines as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_reconciliations'::regclass, reconciliation_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_reconciliation_lines;
create policy same_tenant_refs_update on public.sil_reconciliation_lines as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.ndis_claims'::regclass, claim_id, tenant_id)
        and public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_reconciliations'::regclass, reconciliation_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_reconciliations;
create policy same_tenant_refs_insert on public.sil_reconciliations as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(claimed_by, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_reconciliations;
create policy same_tenant_refs_update on public.sil_reconciliations as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_residencies;
create policy same_tenant_refs_insert on public.sil_residencies as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_residencies;
create policy same_tenant_refs_update on public.sil_residencies as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_roc_blocks;
create policy same_tenant_refs_insert on public.sil_roc_blocks as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.sil_roc_versions'::regclass, roc_version_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_roc_blocks;
create policy same_tenant_refs_update on public.sil_roc_blocks as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.sil_roc_versions'::regclass, roc_version_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sil_roc_versions;
create policy same_tenant_refs_insert on public.sil_roc_versions as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(activated_by, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sil_roc_versions;
create policy same_tenant_refs_update on public.sil_roc_versions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.sil_houses'::regclass, house_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.sleepover_periods;
create policy same_tenant_refs_insert on public.sleepover_periods as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.sil_coverage_shifts'::regclass, coverage_shift_id, tenant_id)
        and public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.sleepover_periods;
create policy same_tenant_refs_update on public.sleepover_periods as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.sil_coverage_shifts'::regclass, coverage_shift_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.social_posts;
create policy same_tenant_refs_insert on public.social_posts as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.stock_movements;
create policy same_tenant_refs_insert on public.stock_movements as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.sales_orders'::regclass, order_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id)
        and public.ref_in_tenant('public.warehouses'::regclass, warehouse_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.stock_movements;
create policy same_tenant_refs_update on public.stock_movements as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.sales_orders'::regclass, order_id, tenant_id)
        and public.ref_in_tenant('public.products'::regclass, product_id, tenant_id)
        and public.ref_in_tenant('public.warehouses'::regclass, warehouse_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.subscriptions;
create policy same_tenant_refs_insert on public.subscriptions as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.subscriptions;
create policy same_tenant_refs_update on public.subscriptions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.super_batches;
create policy same_tenant_refs_insert on public.super_batches as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.super_batches;
create policy same_tenant_refs_update on public.super_batches as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.super_records;
create policy same_tenant_refs_insert on public.super_records as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.super_batches'::regclass, batch_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.payroll_entries'::regclass, payroll_entry_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.super_records;
create policy same_tenant_refs_update on public.super_records as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.super_batches'::regclass, batch_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
        and public.ref_in_tenant('public.payroll_entries'::regclass, payroll_entry_id, tenant_id)
        and public.ref_in_tenant('public.payroll_runs'::regclass, payroll_run_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.supplier_invoices;
create policy same_tenant_refs_insert on public.supplier_invoices as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.purchase_orders'::regclass, purchase_order_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.supplier_invoices;
create policy same_tenant_refs_update on public.supplier_invoices as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.purchase_orders'::regclass, purchase_order_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.survey_responses;
create policy same_tenant_refs_insert on public.survey_responses as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.surveys'::regclass, survey_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.survey_responses;
create policy same_tenant_refs_update on public.survey_responses as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.partners'::regclass, partner_id, tenant_id)
        and public.ref_in_tenant('public.surveys'::regclass, survey_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.surveys;
create policy same_tenant_refs_insert on public.surveys as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(created_by, tenant_id)
        and public.person_in_tenant_scope(reviewed_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.system_escalations;
create policy same_tenant_refs_insert on public.system_escalations as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id));

drop policy if exists same_tenant_refs_insert on public.system_events;
create policy same_tenant_refs_insert on public.system_events as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(source_user_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.task_comments;
create policy same_tenant_refs_insert on public.task_comments as restrictive for insert to authenticated
  with check (author_id = auth.uid()
        and public.ref_in_tenant('public.tasks'::regclass, task_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.task_comments;
create policy same_tenant_refs_update on public.task_comments as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.tasks'::regclass, task_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.tasks;
create policy same_tenant_refs_insert on public.tasks as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(assigned_to, tenant_id)
        and public.person_in_tenant_scope(created_by, tenant_id)
        and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.tasks;
create policy same_tenant_refs_update on public.tasks as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.tenant_capabilities;
create policy same_tenant_refs_insert on public.tenant_capabilities as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(disabled_by, tenant_id)
        and public.person_in_tenant_scope(enabled_by, tenant_id));

drop policy if exists same_tenant_refs_insert on public.tenant_ccss_credentials;
create policy same_tenant_refs_insert on public.tenant_ccss_credentials as restrictive for insert to authenticated
  with check (private_key_secret_id is null);

drop policy if exists same_tenant_refs_insert on public.tenant_printer_settings;
create policy same_tenant_refs_insert on public.tenant_printer_settings as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.tenant_proda_credentials;
create policy same_tenant_refs_insert on public.tenant_proda_credentials as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and private_key_secret_id is null);

drop policy if exists same_tenant_refs_insert on public.thread_participants;
create policy same_tenant_refs_insert on public.thread_participants as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(user_id, (select a.tenant_id from public.message_threads a where a.id = thread_participants.thread_id)));

drop policy if exists same_tenant_refs_insert on public.usign_audit_events;
create policy same_tenant_refs_insert on public.usign_audit_events as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id)
        and public.ref_in_tenant('public.usign_recipients'::regclass, recipient_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.usign_envelopes;
create policy same_tenant_refs_insert on public.usign_envelopes as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.business_entities'::regclass, business_entity_id, tenant_id)
        and created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.usign_fields;
create policy same_tenant_refs_insert on public.usign_fields as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id)
        and public.ref_in_tenant('public.usign_recipients'::regclass, recipient_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.usign_fields;
create policy same_tenant_refs_update on public.usign_fields as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id)
        and public.ref_in_tenant('public.usign_recipients'::regclass, recipient_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.usign_recipients;
create policy same_tenant_refs_insert on public.usign_recipients as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.usign_recipients;
create policy same_tenant_refs_update on public.usign_recipients as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.usign_envelopes'::regclass, envelope_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.vehicle_costs;
create policy same_tenant_refs_insert on public.vehicle_costs as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.vehicles'::regclass, vehicle_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.vehicle_costs;
create policy same_tenant_refs_update on public.vehicle_costs as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.vehicles'::regclass, vehicle_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.vehicles;
create policy same_tenant_refs_insert on public.vehicles as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, driver_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.vehicles;
create policy same_tenant_refs_update on public.vehicles as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, driver_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.voice_notes;
create policy same_tenant_refs_insert on public.voice_notes as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id)
        and public.person_in_tenant_scope(user_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.voice_notes;
create policy same_tenant_refs_update on public.voice_notes as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.client_shifts'::regclass, shift_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.voip_calls;
create policy same_tenant_refs_insert on public.voip_calls as restrictive for insert to authenticated
  with check (public.person_in_tenant_scope(caller_id, tenant_id)
        and public.person_in_tenant_scope(receiver_id, tenant_id)
        and public.ref_in_tenant('public.message_threads'::regclass, thread_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.voip_calls;
create policy same_tenant_refs_update on public.voip_calls as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.message_threads'::regclass, thread_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.web_pages;
create policy same_tenant_refs_insert on public.web_pages as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.webhook_endpoints;
create policy same_tenant_refs_insert on public.webhook_endpoints as restrictive for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists same_tenant_refs_insert on public.worker_availability;
create policy same_tenant_refs_insert on public.worker_availability as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_availability;
create policy same_tenant_refs_update on public.worker_availability as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.worker_exclusions;
create policy same_tenant_refs_insert on public.worker_exclusions as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and created_by = auth.uid()
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_exclusions;
create policy same_tenant_refs_update on public.worker_exclusions as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.clients'::regclass, client_id, tenant_id)
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.worker_mobile_invites;
create policy same_tenant_refs_insert on public.worker_mobile_invites as restrictive for insert to authenticated
  with check (created_by = auth.uid()
        and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_mobile_invites;
create policy same_tenant_refs_update on public.worker_mobile_invites as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.worker_referrals;
create policy same_tenant_refs_insert on public.worker_referrals as restrictive for insert to authenticated
  with check (submitted_by = auth.uid());

drop policy if exists same_tenant_refs_update on public.worker_support_tickets;
create policy same_tenant_refs_update on public.worker_support_tickets as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.worker_unavailability;
create policy same_tenant_refs_insert on public.worker_unavailability as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.worker_unavailability;
create policy same_tenant_refs_update on public.worker_unavailability as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.workflow_logs;
create policy same_tenant_refs_insert on public.workflow_logs as restrictive for insert to authenticated
  with check (public.ref_in_tenant('public.workflows'::regclass, workflow_id, tenant_id));

drop policy if exists same_tenant_refs_update on public.workflow_logs;
create policy same_tenant_refs_update on public.workflow_logs as restrictive for update to authenticated
  with check (public.ref_in_tenant('public.workflows'::regclass, workflow_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.workflows;
create policy same_tenant_refs_insert on public.workflows as restrictive for insert to authenticated
  with check (created_by = auth.uid());

-- ---- 5. the UPDATE guard (OLD/NEW) ----------------------------------------------------------------------------
-- One BEFORE UPDATE OF <columns> trigger per client-updatable table whose rows name logins, pinned links, tenant ids
-- or business entities that the restrictive policies cannot re-check on the new row without refusing edits of
-- historical rows (a login can move tenants after the row is written; a business entity is registered under the
-- tenant that referred it, PRTCAS for a subcontractor). tg_person_refs_guard checks only the columns whose value
-- changed, and only for client roles.

drop trigger if exists trg_person_refs_guard on public.activities;
create trigger trg_person_refs_guard before update of assigned_to, created_by on public.activities
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.adm_register;
create trigger trg_person_refs_guard before update of updated_by on public.adm_register
  for each row execute function public.tg_person_refs_guard('tenant_id', 'updated_by:person');

drop trigger if exists trg_person_refs_guard on public.aged_care_claims;
create trigger trg_person_refs_guard before update of created_by on public.aged_care_claims
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.agent_approvals;
create trigger trg_person_refs_guard before update of reviewed_by on public.agent_approvals
  for each row execute function public.tg_person_refs_guard('tenant_id', 'reviewed_by:person');

drop trigger if exists trg_person_refs_guard on public.agents;
create trigger trg_person_refs_guard before update of created_by on public.agents
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.api_clients;
create trigger trg_person_refs_guard before update of created_by on public.api_clients
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.app_installations;
create trigger trg_person_refs_guard before update of installed_by on public.app_installations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'installed_by:actor');

drop trigger if exists trg_person_refs_guard on public.applicants;
create trigger trg_person_refs_guard before update of created_by on public.applicants
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.appraisals;
create trigger trg_person_refs_guard before update of reviewer_id on public.appraisals
  for each row execute function public.tg_person_refs_guard('tenant_id', 'reviewer_id:person');

drop trigger if exists trg_person_refs_guard on public.approval_requests;
create trigger trg_person_refs_guard before update of approved_by, requested_by on public.approval_requests
  for each row execute function public.tg_person_refs_guard('tenant_id', 'approved_by:person', 'requested_by:actor');

drop trigger if exists trg_person_refs_guard on public.approval_workflows;
create trigger trg_person_refs_guard before update of created_by on public.approval_workflows
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.automation_rules;
create trigger trg_person_refs_guard before update of created_by on public.automation_rules
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.bank_accounts;
create trigger trg_person_refs_guard before update of created_by on public.bank_accounts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.bank_import_logs;
create trigger trg_person_refs_guard before update of imported_by on public.bank_import_logs
  for each row execute function public.tg_person_refs_guard('tenant_id', 'imported_by:person');

drop trigger if exists trg_person_refs_guard on public.bank_transactions;
create trigger trg_person_refs_guard before update of reconciled_by on public.bank_transactions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'reconciled_by:person');

drop trigger if exists trg_person_refs_guard on public.behaviour_support_plans;
create trigger trg_person_refs_guard before update of created_by on public.behaviour_support_plans
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.bill_of_materials;
create trigger trg_person_refs_guard before update of created_by on public.bill_of_materials
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.blog_posts;
create trigger trg_person_refs_guard before update of author_id on public.blog_posts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'author_id:actor');

drop trigger if exists trg_person_refs_guard on public.business_entities;
create trigger trg_person_refs_guard before update of invited_by, own_tenant_id, referred_by, referred_by_tenant_id, reviewed_by on public.business_entities
  for each row execute function public.tg_person_refs_guard('tenant_id', 'invited_by:person', 'own_tenant_id:pinned', 'referred_by:person', 'referred_by_tenant_id:tenant_col', 'reviewed_by:person');

drop trigger if exists trg_person_refs_guard on public.business_entity_documents;
create trigger trg_person_refs_guard before update of uploaded_by, verified_by on public.business_entity_documents
  for each row execute function public.tg_person_refs_guard('tenant_id', 'uploaded_by:person', 'verified_by:person');

drop trigger if exists trg_person_refs_guard on public.business_entity_members;
create trigger trg_person_refs_guard before update of user_id on public.business_entity_members
  for each row execute function public.tg_person_refs_guard('anchor=public.business_entities:entity_id', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.call_logs;
create trigger trg_person_refs_guard before update of caller_id, receiver_id on public.call_logs
  for each row execute function public.tg_person_refs_guard('tenant_id', 'caller_id:person', 'receiver_id:person');

drop trigger if exists trg_person_refs_guard on public.care_minute_entries;
create trigger trg_person_refs_guard before update of recorded_by on public.care_minute_entries
  for each row execute function public.tg_person_refs_guard('tenant_id', 'recorded_by:person');

drop trigger if exists trg_person_refs_guard on public.care_plans;
create trigger trg_person_refs_guard before update of created_by on public.care_plans
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.catalog_items;
create trigger trg_person_refs_guard before update of created_by on public.catalog_items
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.chat_sessions;
create trigger trg_person_refs_guard before update of assigned_to on public.chat_sessions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person');

drop trigger if exists trg_person_refs_guard on public.childcare_child_health_records;
create trigger trg_person_refs_guard before update of updated_by on public.childcare_child_health_records
  for each row execute function public.tg_person_refs_guard('tenant_id', 'updated_by:person');

drop trigger if exists trg_person_refs_guard on public.childcare_guardians;
create trigger trg_person_refs_guard before update of created_by on public.childcare_guardians
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.childcare_qip_actions;
create trigger trg_person_refs_guard before update of completed_by on public.childcare_qip_actions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'completed_by:person');

drop trigger if exists trg_person_refs_guard on public.claim_gate_config;
create trigger trg_person_refs_guard before update of updated_by on public.claim_gate_config
  for each row execute function public.tg_person_refs_guard('tenant_id', 'updated_by:person');

drop trigger if exists trg_person_refs_guard on public.client_allergies;
create trigger trg_person_refs_guard before update of recorded_by, verified_by on public.client_allergies
  for each row execute function public.tg_person_refs_guard('tenant_id', 'recorded_by:person', 'verified_by:person');

drop trigger if exists trg_person_refs_guard on public.client_attendance;
create trigger trg_person_refs_guard before update of overrun_approved_by on public.client_attendance
  for each row execute function public.tg_person_refs_guard('tenant_id', 'overrun_approved_by:person');

drop trigger if exists trg_person_refs_guard on public.client_clinical_conflicts;
create trigger trg_person_refs_guard before update of resolved_by on public.client_clinical_conflicts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'resolved_by:person');

drop trigger if exists trg_person_refs_guard on public.client_clinical_profile;
create trigger trg_person_refs_guard before update of updated_by on public.client_clinical_profile
  for each row execute function public.tg_person_refs_guard('tenant_id', 'updated_by:person');

drop trigger if exists trg_person_refs_guard on public.client_conditions;
create trigger trg_person_refs_guard before update of recorded_by on public.client_conditions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'recorded_by:person');

drop trigger if exists trg_person_refs_guard on public.client_documents;
create trigger trg_person_refs_guard before update of shared_by on public.client_documents
  for each row execute function public.tg_person_refs_guard('tenant_id', 'shared_by:person');

drop trigger if exists trg_person_refs_guard on public.client_intake_progress;
create trigger trg_person_refs_guard before update of completed_by on public.client_intake_progress
  for each row execute function public.tg_person_refs_guard('tenant_id', 'completed_by:person');

drop trigger if exists trg_person_refs_guard on public.client_notes;
create trigger trg_person_refs_guard before update of delivered_by_entity_id, quality_reviewed_by on public.client_notes
  for each row execute function public.tg_person_refs_guard('tenant_id', 'delivered_by_entity_id:ref=public.business_entities', 'quality_reviewed_by:person');

drop trigger if exists trg_person_refs_guard on public.client_shifts;
create trigger trg_person_refs_guard before update of coordinator_authorized_by, delivered_by_entity_id, provider_authorized_by on public.client_shifts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'coordinator_authorized_by:person', 'delivered_by_entity_id:ref=public.business_entities', 'provider_authorized_by:person');

drop trigger if exists trg_person_refs_guard on public.clients;
create trigger trg_person_refs_guard before update of firewall_mode_set_by, source_participant_id, user_id on public.clients
  for each row execute function public.tg_person_refs_guard('tenant_id', 'firewall_mode_set_by:person', 'source_participant_id:pinned', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.clinical_appointments;
create trigger trg_person_refs_guard before update of created_by on public.clinical_appointments
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.communications;
create trigger trg_person_refs_guard before update of created_by on public.communications
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.compliance_checklists;
create trigger trg_person_refs_guard before update of created_by on public.compliance_checklists
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.compliance_escalations;
create trigger trg_person_refs_guard before update of resolved_by on public.compliance_escalations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'resolved_by:person');

drop trigger if exists trg_person_refs_guard on public.compliance_overrides;
create trigger trg_person_refs_guard before update of overridden_by on public.compliance_overrides
  for each row execute function public.tg_person_refs_guard('tenant_id', 'overridden_by:person');

drop trigger if exists trg_person_refs_guard on public.coordinator_assignments;
create trigger trg_person_refs_guard before update of assigned_by, ended_by, user_id on public.coordinator_assignments
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_by:person', 'ended_by:person', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.coordinator_billing_entries;
create trigger trg_person_refs_guard before update of user_id on public.coordinator_billing_entries
  for each row execute function public.tg_person_refs_guard('tenant_id', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.coordinator_sessions;
create trigger trg_person_refs_guard before update of user_id on public.coordinator_sessions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.courses;
create trigger trg_person_refs_guard before update of instructor_id on public.courses
  for each row execute function public.tg_person_refs_guard('tenant_id', 'instructor_id:person');

drop trigger if exists trg_person_refs_guard on public.crm_contacts;
create trigger trg_person_refs_guard before update of created_by on public.crm_contacts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.crm_deals;
create trigger trg_person_refs_guard before update of assigned_to on public.crm_deals
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person');

drop trigger if exists trg_person_refs_guard on public.data_breach_assessments;
create trigger trg_person_refs_guard before update of assessed_by, discovered_by on public.data_breach_assessments
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assessed_by:person', 'discovered_by:person');

drop trigger if exists trg_person_refs_guard on public.departments;
create trigger trg_person_refs_guard before update of manager_id on public.departments
  for each row execute function public.tg_person_refs_guard('tenant_id', 'manager_id:person');

drop trigger if exists trg_person_refs_guard on public.document_compliance;
create trigger trg_person_refs_guard before update of verified_by on public.document_compliance
  for each row execute function public.tg_person_refs_guard('tenant_id', 'verified_by:person');

drop trigger if exists trg_person_refs_guard on public.document_folders;
create trigger trg_person_refs_guard before update of created_by on public.document_folders
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.email_campaigns;
create trigger trg_person_refs_guard before update of created_by, scheduled_by, sent_by on public.email_campaigns
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person', 'scheduled_by:person', 'sent_by:person');

drop trigger if exists trg_person_refs_guard on public.emar_records;
create trigger trg_person_refs_guard before update of administered_by on public.emar_records
  for each row execute function public.tg_person_refs_guard('tenant_id', 'administered_by:person');

drop trigger if exists trg_person_refs_guard on public.employee_qualifications;
create trigger trg_person_refs_guard before update of created_by, verified_by on public.employee_qualifications
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor', 'verified_by:person');

drop trigger if exists trg_person_refs_guard on public.employees;
create trigger trg_person_refs_guard before update of onboarding_approved_by, user_id on public.employees
  for each row execute function public.tg_person_refs_guard('tenant_id', 'onboarding_approved_by:person', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.engineering_changes;
create trigger trg_person_refs_guard before update of approved_by, created_by on public.engineering_changes
  for each row execute function public.tg_person_refs_guard('tenant_id', 'approved_by:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.enrollments;
create trigger trg_person_refs_guard before update of user_id on public.enrollments
  for each row execute function public.tg_person_refs_guard('tenant_id', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.equipment;
create trigger trg_person_refs_guard before update of assigned_to on public.equipment
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person');

drop trigger if exists trg_person_refs_guard on public.events;
create trigger trg_person_refs_guard before update of created_by on public.events
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.expenses;
create trigger trg_person_refs_guard before update of approved_by, created_by on public.expenses
  for each row execute function public.tg_person_refs_guard('tenant_id', 'approved_by:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.family_portal_feedback;
create trigger trg_person_refs_guard before update of portal_user_id on public.family_portal_feedback
  for each row execute function public.tg_person_refs_guard('tenant_id', 'portal_user_id:person');

drop trigger if exists trg_person_refs_guard on public.family_portal_users;
create trigger trg_person_refs_guard before update of access_scope_set_by, approved_by, nominated_by, user_id on public.family_portal_users
  for each row execute function public.tg_person_refs_guard('tenant_id', 'access_scope_set_by:person', 'approved_by:person', 'nominated_by:person', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.field_tasks;
create trigger trg_person_refs_guard before update of assigned_to, created_by on public.field_tasks
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.file_attachments;
create trigger trg_person_refs_guard before update of uploaded_by on public.file_attachments
  for each row execute function public.tg_person_refs_guard('tenant_id', 'uploaded_by:actor');

drop trigger if exists trg_person_refs_guard on public.forum_replies;
create trigger trg_person_refs_guard before update of author_id on public.forum_replies
  for each row execute function public.tg_person_refs_guard('tenant_id', 'author_id:actor');

drop trigger if exists trg_person_refs_guard on public.forum_topics;
create trigger trg_person_refs_guard before update of author_id on public.forum_topics
  for each row execute function public.tg_person_refs_guard('tenant_id', 'author_id:actor');

drop trigger if exists trg_person_refs_guard on public.funding_periods;
create trigger trg_person_refs_guard before update of created_by on public.funding_periods
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.idempotency_keys;
create trigger trg_person_refs_guard before update of user_id on public.idempotency_keys
  for each row execute function public.tg_person_refs_guard('tenant_id', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.incidents;
create trigger trg_person_refs_guard before update of reviewed_by on public.incidents
  for each row execute function public.tg_person_refs_guard('tenant_id', 'reviewed_by:person');

drop trigger if exists trg_person_refs_guard on public.invoice_adjustments;
create trigger trg_person_refs_guard before update of created_by on public.invoice_adjustments
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.invoices;
create trigger trg_person_refs_guard before update of approved_by, created_by, pm_entity_id, reopened_by on public.invoices
  for each row execute function public.tg_person_refs_guard('tenant_id', 'approved_by:person', 'created_by:person', 'pm_entity_id:ref=public.business_entities', 'reopened_by:person');

drop trigger if exists trg_person_refs_guard on public.ip_allowlists;
create trigger trg_person_refs_guard before update of created_by on public.ip_allowlists
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.knowledge_articles;
create trigger trg_person_refs_guard before update of created_by on public.knowledge_articles
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.leads;
create trigger trg_person_refs_guard before update of assigned_to, created_by, status_changed_by on public.leads
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person', 'created_by:actor', 'status_changed_by:person');

drop trigger if exists trg_person_refs_guard on public.leave_requests;
create trigger trg_person_refs_guard before update of reviewed_by on public.leave_requests
  for each row execute function public.tg_person_refs_guard('tenant_id', 'reviewed_by:person');

drop trigger if exists trg_person_refs_guard on public.legal_holds;
create trigger trg_person_refs_guard before update of created_by, released_by on public.legal_holds
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor', 'released_by:person');

drop trigger if exists trg_person_refs_guard on public.locations;
create trigger trg_person_refs_guard before update of created_by on public.locations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.maintenance_requests;
create trigger trg_person_refs_guard before update of assigned_to, created_by on public.maintenance_requests
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.manufacturing_orders;
create trigger trg_person_refs_guard before update of created_by on public.manufacturing_orders
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.mentions;
create trigger trg_person_refs_guard before update of mentioned_by, mentioned_user_id on public.mentions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'mentioned_by:person', 'mentioned_user_id:person');

drop trigger if exists trg_person_refs_guard on public.message_threads;
create trigger trg_person_refs_guard before update of created_by on public.message_threads
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.notes;
create trigger trg_person_refs_guard before update of created_by on public.notes
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.ops_exceptions;
create trigger trg_person_refs_guard before update of resolved_by on public.ops_exceptions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'resolved_by:person');

drop trigger if exists trg_person_refs_guard on public.ops_policy_rules;
create trigger trg_person_refs_guard before update of updated_by on public.ops_policy_rules
  for each row execute function public.tg_person_refs_guard('tenant_id', 'updated_by:person');

drop trigger if exists trg_person_refs_guard on public.org_deletion_requests;
create trigger trg_person_refs_guard before update of requested_by on public.org_deletion_requests
  for each row execute function public.tg_person_refs_guard('tenant_id', 'requested_by:actor');

drop trigger if exists trg_person_refs_guard on public.participant_engagements;
create trigger trg_person_refs_guard before update of chosen_by on public.participant_engagements
  for each row execute function public.tg_person_refs_guard('tenant_id', 'chosen_by:person');

drop trigger if exists trg_person_refs_guard on public.partners;
create trigger trg_person_refs_guard before update of created_by on public.partners
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.payroll_bank_sessions;
create trigger trg_person_refs_guard before update of created_by on public.payroll_bank_sessions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.payroll_payment_batches;
create trigger trg_person_refs_guard before update of processed_by on public.payroll_payment_batches
  for each row execute function public.tg_person_refs_guard('tenant_id', 'processed_by:person');

drop trigger if exists trg_person_refs_guard on public.payroll_runs;
create trigger trg_person_refs_guard before update of approved_by, created_by on public.payroll_runs
  for each row execute function public.tg_person_refs_guard('tenant_id', 'approved_by:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.portal_requests;
create trigger trg_person_refs_guard before update of requested_by, reviewed_by on public.portal_requests
  for each row execute function public.tg_person_refs_guard('tenant_id', 'requested_by:actor', 'reviewed_by:person');

drop trigger if exists trg_person_refs_guard on public.pos_sessions;
create trigger trg_person_refs_guard before update of closed_by, opened_by on public.pos_sessions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'closed_by:person', 'opened_by:person');

drop trigger if exists trg_person_refs_guard on public.print_jobs;
create trigger trg_person_refs_guard before update of user_id on public.print_jobs
  for each row execute function public.tg_person_refs_guard('tenant_id', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.privacy_complaints;
create trigger trg_person_refs_guard before update of assigned_to on public.privacy_complaints
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person');

drop trigger if exists trg_person_refs_guard on public.privacy_config;
create trigger trg_person_refs_guard before update of privacy_officer_id on public.privacy_config
  for each row execute function public.tg_person_refs_guard('tenant_id', 'privacy_officer_id:person');

drop trigger if exists trg_person_refs_guard on public.profile_change_requests;
create trigger trg_person_refs_guard before update of cancelled_by, first_approved_by, requested_by, reviewed_by on public.profile_change_requests
  for each row execute function public.tg_person_refs_guard('tenant_id', 'cancelled_by:person', 'first_approved_by:person', 'requested_by:actor', 'reviewed_by:person');

drop trigger if exists trg_person_refs_guard on public.projects;
create trigger trg_person_refs_guard before update of created_by on public.projects
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.purchase_orders;
create trigger trg_person_refs_guard before update of created_by on public.purchase_orders
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.qfr_reports;
create trigger trg_person_refs_guard before update of created_by on public.qfr_reports
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.quality_alerts;
create trigger trg_person_refs_guard before update of assigned_to, created_by on public.quality_alerts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.quality_checks;
create trigger trg_person_refs_guard before update of checked_by on public.quality_checks
  for each row execute function public.tg_person_refs_guard('tenant_id', 'checked_by:person');

drop trigger if exists trg_person_refs_guard on public.reconciliations;
create trigger trg_person_refs_guard before update of created_by on public.reconciliations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.record_messages;
create trigger trg_person_refs_guard before update of author_id on public.record_messages
  for each row execute function public.tg_person_refs_guard('tenant_id', 'author_id:actor');

drop trigger if exists trg_person_refs_guard on public.regulatory_notifications;
create trigger trg_person_refs_guard before update of submitted_by on public.regulatory_notifications
  for each row execute function public.tg_person_refs_guard('tenant_id', 'submitted_by:actor');

drop trigger if exists trg_person_refs_guard on public.rental_orders;
create trigger trg_person_refs_guard before update of created_by on public.rental_orders
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.repair_orders;
create trigger trg_person_refs_guard before update of assigned_to, created_by on public.repair_orders
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.report_definitions;
create trigger trg_person_refs_guard before update of created_by on public.report_definitions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.report_schedules;
create trigger trg_person_refs_guard before update of created_by on public.report_schedules
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.restrictive_practice_authorisations;
create trigger trg_person_refs_guard before update of created_by on public.restrictive_practice_authorisations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.rn_coverage_exemptions;
create trigger trg_person_refs_guard before update of approved_by on public.rn_coverage_exemptions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'approved_by:person');

drop trigger if exists trg_person_refs_guard on public.roster_templates;
create trigger trg_person_refs_guard before update of created_by on public.roster_templates
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.rp_monthly_reports;
create trigger trg_person_refs_guard before update of submitted_by on public.rp_monthly_reports
  for each row execute function public.tg_person_refs_guard('tenant_id', 'submitted_by:actor');

drop trigger if exists trg_person_refs_guard on public.sales_orders;
create trigger trg_person_refs_guard before update of created_by on public.sales_orders
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.saved_dashboards;
create trigger trg_person_refs_guard before update of created_by on public.saved_dashboards
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sc_recommendations;
create trigger trg_person_refs_guard before update of audit_reviewed_by, coordinator_id on public.sc_recommendations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'audit_reviewed_by:person', 'coordinator_id:person');

drop trigger if exists trg_person_refs_guard on public.schads_worker_mapping;
create trigger trg_person_refs_guard before update of confirmed_by on public.schads_worker_mapping
  for each row execute function public.tg_person_refs_guard('tenant_id', 'confirmed_by:person');

drop trigger if exists trg_person_refs_guard on public.screening_records;
create trigger trg_person_refs_guard before update of verified_by on public.screening_records
  for each row execute function public.tg_person_refs_guard('tenant_id', 'verified_by:person');

drop trigger if exists trg_person_refs_guard on public.secure_messages;
create trigger trg_person_refs_guard before update of sender_id on public.secure_messages
  for each row execute function public.tg_person_refs_guard('tenant_id', 'sender_id:actor');

drop trigger if exists trg_person_refs_guard on public.service_change_requests;
create trigger trg_person_refs_guard before update of decided_by, requested_by on public.service_change_requests
  for each row execute function public.tg_person_refs_guard('tenant_id', 'decided_by:person', 'requested_by:actor');

drop trigger if exists trg_person_refs_guard on public.service_records;
create trigger trg_person_refs_guard before update of locked_by on public.service_records
  for each row execute function public.tg_person_refs_guard('tenant_id', 'locked_by:person');

drop trigger if exists trg_person_refs_guard on public.shift_alerts;
create trigger trg_person_refs_guard before update of resolved_by on public.shift_alerts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'resolved_by:person');

drop trigger if exists trg_person_refs_guard on public.shift_cancellations;
create trigger trg_person_refs_guard before update of created_by on public.shift_cancellations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.shift_change_notifications;
create trigger trg_person_refs_guard before update of recipient_id on public.shift_change_notifications
  for each row execute function public.tg_person_refs_guard('tenant_id', 'recipient_id:person');

drop trigger if exists trg_person_refs_guard on public.shift_completion_steps;
create trigger trg_person_refs_guard before update of completed_by on public.shift_completion_steps
  for each row execute function public.tg_person_refs_guard('tenant_id', 'completed_by:person');

drop trigger if exists trg_person_refs_guard on public.shift_compliance_records;
create trigger trg_person_refs_guard before update of completed_by_user_id on public.shift_compliance_records
  for each row execute function public.tg_person_refs_guard('tenant_id', 'completed_by_user_id:person');

drop trigger if exists trg_person_refs_guard on public.shift_compliance_responses;
create trigger trg_person_refs_guard before update of completed_by on public.shift_compliance_responses
  for each row execute function public.tg_person_refs_guard('tenant_id', 'completed_by:person');

drop trigger if exists trg_person_refs_guard on public.shift_cost_estimates;
create trigger trg_person_refs_guard before update of computed_by on public.shift_cost_estimates
  for each row execute function public.tg_person_refs_guard('tenant_id', 'computed_by:person');

drop trigger if exists trg_person_refs_guard on public.shift_offers;
create trigger trg_person_refs_guard before update of offered_by on public.shift_offers
  for each row execute function public.tg_person_refs_guard('tenant_id', 'offered_by:person');

drop trigger if exists trg_person_refs_guard on public.shift_pay;
create trigger trg_person_refs_guard before update of calculated_by on public.shift_pay
  for each row execute function public.tg_person_refs_guard('tenant_id', 'calculated_by:person');

drop trigger if exists trg_person_refs_guard on public.sign_requests;
create trigger trg_person_refs_guard before update of created_by on public.sign_requests
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sil_absences;
create trigger trg_person_refs_guard before update of created_by on public.sil_absences
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sil_coverage_shifts;
create trigger trg_person_refs_guard before update of created_by on public.sil_coverage_shifts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sil_handovers;
create trigger trg_person_refs_guard before update of acknowledged_by, created_by on public.sil_handovers
  for each row execute function public.tg_person_refs_guard('tenant_id', 'acknowledged_by:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sil_houses;
create trigger trg_person_refs_guard before update of created_by on public.sil_houses
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sil_reconciliations;
create trigger trg_person_refs_guard before update of claimed_by, created_by on public.sil_reconciliations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'claimed_by:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sil_residencies;
create trigger trg_person_refs_guard before update of created_by on public.sil_residencies
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sil_roc_versions;
create trigger trg_person_refs_guard before update of activated_by, created_by on public.sil_roc_versions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'activated_by:person', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.sleepover_periods;
create trigger trg_person_refs_guard before update of created_by on public.sleepover_periods
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.social_posts;
create trigger trg_person_refs_guard before update of created_by on public.social_posts
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.stock_movements;
create trigger trg_person_refs_guard before update of created_by on public.stock_movements
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.subscriptions;
create trigger trg_person_refs_guard before update of created_by on public.subscriptions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.super_batches;
create trigger trg_person_refs_guard before update of created_by on public.super_batches
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.supplier_invoices;
create trigger trg_person_refs_guard before update of created_by on public.supplier_invoices
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.surveys;
create trigger trg_person_refs_guard before update of created_by, reviewed_by on public.surveys
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:person', 'reviewed_by:person');

drop trigger if exists trg_person_refs_guard on public.system_escalations;
create trigger trg_person_refs_guard before update of assigned_to on public.system_escalations
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person');

drop trigger if exists trg_person_refs_guard on public.system_events;
create trigger trg_person_refs_guard before update of source_user_id on public.system_events
  for each row execute function public.tg_person_refs_guard('tenant_id', 'source_user_id:person');

drop trigger if exists trg_person_refs_guard on public.task_comments;
create trigger trg_person_refs_guard before update of author_id on public.task_comments
  for each row execute function public.tg_person_refs_guard('tenant_id', 'author_id:actor');

drop trigger if exists trg_person_refs_guard on public.tasks;
create trigger trg_person_refs_guard before update of assigned_to, created_by on public.tasks
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person', 'created_by:person');

drop trigger if exists trg_person_refs_guard on public.tenant_capabilities;
create trigger trg_person_refs_guard before update of disabled_by, enabled_by on public.tenant_capabilities
  for each row execute function public.tg_person_refs_guard('tenant_id', 'disabled_by:person', 'enabled_by:person');

drop trigger if exists trg_person_refs_guard on public.tenant_ccss_credentials;
create trigger trg_person_refs_guard before update of private_key_secret_id on public.tenant_ccss_credentials
  for each row execute function public.tg_person_refs_guard('tenant_id', 'private_key_secret_id:pinned');

drop trigger if exists trg_person_refs_guard on public.tenant_printer_settings;
create trigger trg_person_refs_guard before update of created_by on public.tenant_printer_settings
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.tenant_proda_credentials;
create trigger trg_person_refs_guard before update of created_by, private_key_secret_id on public.tenant_proda_credentials
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor', 'private_key_secret_id:pinned');

drop trigger if exists trg_person_refs_guard on public.tenants;
create trigger trg_person_refs_guard before update of deletion_requested_by on public.tenants
  for each row execute function public.tg_person_refs_guard('id', 'deletion_requested_by:person');

drop trigger if exists trg_person_refs_guard on public.usign_envelopes;
create trigger trg_person_refs_guard before update of business_entity_id, created_by on public.usign_envelopes
  for each row execute function public.tg_person_refs_guard('tenant_id', 'business_entity_id:ref=public.business_entities', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.vehicle_costs;
create trigger trg_person_refs_guard before update of created_by on public.vehicle_costs
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.voice_notes;
create trigger trg_person_refs_guard before update of user_id on public.voice_notes
  for each row execute function public.tg_person_refs_guard('tenant_id', 'user_id:person');

drop trigger if exists trg_person_refs_guard on public.voip_calls;
create trigger trg_person_refs_guard before update of caller_id, receiver_id on public.voip_calls
  for each row execute function public.tg_person_refs_guard('tenant_id', 'caller_id:person', 'receiver_id:person');

drop trigger if exists trg_person_refs_guard on public.web_pages;
create trigger trg_person_refs_guard before update of created_by on public.web_pages
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.webhook_endpoints;
create trigger trg_person_refs_guard before update of created_by on public.webhook_endpoints
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.worker_exclusions;
create trigger trg_person_refs_guard before update of created_by on public.worker_exclusions
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.worker_mobile_invites;
create trigger trg_person_refs_guard before update of created_by on public.worker_mobile_invites
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

drop trigger if exists trg_person_refs_guard on public.worker_referrals;
create trigger trg_person_refs_guard before update of submitted_by on public.worker_referrals
  for each row execute function public.tg_person_refs_guard('tenant_id', 'submitted_by:actor');

drop trigger if exists trg_person_refs_guard on public.worker_support_tickets;
create trigger trg_person_refs_guard before update of assigned_to, submitted_by on public.worker_support_tickets
  for each row execute function public.tg_person_refs_guard('tenant_id', 'assigned_to:person', 'submitted_by:actor');

drop trigger if exists trg_person_refs_guard on public.workflows;
create trigger trg_person_refs_guard before update of created_by on public.workflows
  for each row execute function public.tg_person_refs_guard('tenant_id', 'created_by:actor');

-- ---- 6. the write-tie gate (BYP-6) ------------------------------------------------------------------------------
-- Built on pg_depend instead of text matching: every client write policy's USING and WITH CHECK is split into its
-- OR-branches (disjunctive normal form over the deparsed expression) and each branch into its AND-ed atoms; each
-- atom's dependencies (columns of the row, functions, other relations - regclass constants included) are read from
-- pg_depend through a throwaway temp view over the policy's table. A tie must sit in ONE atom (an atom that reads a
-- column and, separately, an atom that reads auth.uid() tie nothing). Rules, for PERMISSIVE policies that apply to a
-- client role (PUBLIC, anon, authenticated) on public.* and storage.*:
--   G1  every write branch (USING of UPDATE/DELETE/ALL, new-row check of INSERT/UPDATE/ALL) has an atom that reads a
--       column of the row together with an identity source (auth.uid()/auth.jwt(), a function that reads them, or
--       another RLS table), unless it is `false` or gated by a platform-operator check. Catches `true`,
--       auth.uid() IS NOT NULL, NOT current_user_is_auditor(), a bare has_role(company_admin) on a global table,
--       `id IS NOT NULL AND auth.uid() IS NOT NULL`, and any of those ORed in.
--   G2  on a table with tenant_id, every new-row branch has an atom that ties tenant_id: `tenant_id IS NULL`, or it
--       reads tenant_id with an identity function (or compares it with the table's own stored row) and is not a
--       negated comparison (<>, IS DISTINCT FROM, IS NOT NULL); or it reads, with an identity source, a reference
--       that a RESTRICTIVE policy ties to tenant_id. Catches requested_by = auth.uid() alone, an entity-member branch
--       that never constrains tenant_id, tenant_id IS NOT NULL, tenant_id tied to a parent's tenant, an inequality.
--   G3  every reference is tied: tenant references (single-column FKs to a table with tenant_id - on a line table
--       with no tenant_id of its own, its anchor too - and the declared references of public._tie_reference_map(),
--       per type for a polymorphic pair) for INSERT and UPDATE; logins
--       (FKs to auth.users / profiles and declared login columns) for INSERT - by person_in_tenant_scope, or by the
--       caller for an actor column - and for UPDATE by the guard trigger (tg_person_refs_guard) when the map says so;
--       pinned links and tenant ids likewise. Tied means a RESTRICTIVE policy for the command has, in every branch,
--       an atom reading the column with its parent and the row's tenant_id, or every permissive new-row branch has an
--       atom reading the column with its parent (a login: with auth.uid() or person_in_tenant_scope).
--   G4  every uuid column of a client-writable table is a foreign key, in the map, or in the map's exempt / not_ref
--       list with its reason. Catches "own tenant_id plus an unconstrained client_id".
--   G5  anon writes nothing: no permissive policy for anon / PUBLIC admits a write anon holds the privilege for.
-- Only commands a client can perform are judged: anon or authenticated holds the privilege, and no RESTRICTIVE
-- policy for the command is literally `false` (a retired write).
-- The gate cannot prove an expression correct (it reads which columns, functions and relations an atom uses, not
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

-- Is a deparsed atom a negated or non-equality comparison at its top level (`x <> y`, `x != y`, `x IS DISTINCT FROM
-- y`, `x IS [NOT] NULL`, `NOT ...`)? `NOT (x IS DISTINCT FROM y)` - how IS NOT DISTINCT FROM deparses - is an
-- equality and is not negated. G2 does not count a negated atom as tying tenant_id.
create or replace function public._tie_gate_negated(p text)
returns boolean
language plpgsql immutable
set search_path = pg_catalog
as $f$
declare
  v text := public._tie_gate_unwrap(regexp_replace(p, '\s+', ' ', 'g'));
  v_not boolean := false;
  n int; i int := 1; depth int := 0; ch text; flat text := '';
begin
  if v ~* '^NOT ' then
    v_not := true;
    v := public._tie_gate_unwrap(substr(v, 5));
  end if;
  -- the text outside parentheses and string literals
  n := length(v);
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
    elsif ch = ')' then depth := depth - 1;
    elsif depth = 0 then flat := flat || ch;
    end if;
    i := i + 1;
  end loop;
  if v_not then
    return not (flat ~* ' IS DISTINCT FROM ' and flat !~ '(<>|!=)');
  end if;
  return flat ~ '(<>|!=)' or flat ~* ' IS (NOT )?(DISTINCT FROM|NULL|TRUE|FALSE|UNKNOWN)\M';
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
  v_person oid := 'public.person_in_tenant_scope(uuid, uuid)'::regprocedure;
  v_uid oid := 'auth.uid()'::regprocedure;
  v_guard oid := 'public.tg_person_refs_guard()'::regprocedure;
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

  create temp table if not exists _tie_br (bid serial, relid oid, polname text, permissive boolean, cmd "char", kind text,
    roles oid[], atoms text[], cols text[], rels oid[], fns oid[], oper boolean, is_false boolean) on commit drop;
  create temp table if not exists _tie_atom (relid oid, atom text, cols text[], rels oid[], fns oid[], negated boolean) on commit drop;
  create index if not exists _tie_atom_atom on _tie_atom (atom);
  create temp table if not exists _tie_fk (relid oid, col text, parent oid, has_tenant boolean, kind text, n_fk int,
    upd text, type_col text, type_value text) on commit drop;
  create temp table if not exists _tie_rtie (relid oid, c "char", col text, parent oid) on commit drop;
  create temp table if not exists _tie_trig (relid oid, col text, kind text) on commit drop;
  create temp table if not exists _tie_open (relid oid, c "char") on commit drop;
  create temp table if not exists _tie_wr (relid oid, c "char") on commit drop;
  truncate _tie_br, _tie_atom, _tie_fk, _tie_rtie, _tie_trig, _tie_open, _tie_wr;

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
      select t.cols, t.rels, t.fns, t.negated into dep from _tie_atom t where t.atom = pol.atom limit 1;
      if found then
        insert into _tie_atom values (pol.relid, pol.atom, dep.cols, dep.rels, dep.fns, dep.negated);
        continue;
      end if;
    end if;
    select * into dep from public._tie_gate_deps(pol.relid::regclass, pol.atom);
    insert into _tie_atom values (pol.relid, pol.atom, dep.cols, dep.rels, dep.fns, public._tie_gate_negated(pol.atom));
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
  -- the client-writable (table, command) pairs: open, and a permissive client branch that is not operator-only admits it
  insert into _tie_wr
  select distinct o.relid, o.c from _tie_open o
    join _tie_br br on br.relid = o.relid and br.permissive and not br.oper and not br.is_false and br.kind = 'check'
                   and (br.cmd = o.c or br.cmd = '*')
   where o.c in ('a', 'w');
  analyze _tie_wr;

  -- References a row of a client-writable table makes:
  --   'tenant'     a single-column FK (other than tenant_id) to a table that has tenant_id, or a declared reference
  --                (public._tie_reference_map(): no FK; a polymorphic pair gives one row per mapped parent);
  --                tied for INSERT and UPDATE (UPDATE by the guard trigger where the map says so)
  --   'person'     an FK to auth.users or profiles, or a declared login column; 'actor' when every client writer
  --                sets it to the signed-in user (the map says which); tied for INSERT, and for UPDATE by the guard
  --                trigger (a changed value only)
  --   'pinned' / 'tenant_col'  declared: set by definer code only / a tenant id; INSERT and UPDATE (trigger)
  -- parent is the relation a tie must read: the referenced table (profiles for a login).
  insert into _tie_fk (relid, col, parent, has_tenant, kind, upd)
  select con.conrelid, a.attname::text,
         case when con.confrelid = 'auth.users'::regclass then 'public.profiles'::regclass::oid else con.confrelid end,
         exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'tenant_id' and not x.attisdropped),
         case when con.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass) then 'person' else 'tenant' end,
         case when con.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass) then 'trigger' else 'static' end
    from pg_constraint con
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
   where con.contype = 'f' and cardinality(con.conkey) = 1 and a.attname <> 'tenant_id'
     and con.conrelid in (select distinct relid from _tie_br)
     and not (con.conrelid = 'public.profiles'::regclass and a.attname = 'id')
     and (con.confrelid = 'auth.users'::regclass
          or exists (select 1 from pg_attribute x where x.attrelid = con.confrelid and x.attname = 'tenant_id' and not x.attisdropped));
  -- the map sets a declared login's kind (person | actor) and adds the references that carry no FK
  update _tie_fk f set kind = m.kind
    from public._tie_reference_map() m
   where to_regclass(m.tbl) = f.relid and m.col = f.col and f.kind = 'person' and m.kind in ('person', 'actor');
  insert into _tie_fk (relid, col, parent, has_tenant, kind, upd, type_col, type_value)
  select to_regclass(m.tbl), m.col,
         coalesce(to_regclass(m.parent), case when m.kind in ('person', 'actor') then 'public.profiles'::regclass end),
         exists (select 1 from pg_attribute x where x.attrelid = to_regclass(m.tbl) and x.attname = 'tenant_id' and not x.attisdropped),
         m.kind, coalesce(m.update_mode, case when m.kind = 'tenant' then 'static' else 'trigger' end), m.type_col, m.type_value
    from public._tie_reference_map() m
   where m.kind in ('tenant', 'person', 'actor', 'pinned', 'tenant_col')
     and to_regclass(m.tbl) in (select distinct relid from _tie_br)
     and not exists (select 1 from _tie_fk f where f.relid = to_regclass(m.tbl) and f.col = m.col);
  -- a table with no tenant_id of its own: a login or a pinned link is judged when the map declares it (the row's
  -- tenant is reached through another column); an FK login is not (round 1)
  delete from _tie_fk f where f.kind = 'person' and not f.has_tenant and f.relid <> 'public.tenants'::regclass
     and not exists (select 1 from public._tie_reference_map() m where to_regclass(m.tbl) = f.relid and m.col = f.col);
  update _tie_fk f set n_fk = (select count(distinct f2.col) from _tie_fk f2 where f2.relid = f.relid and f2.kind = 'tenant');
  analyze _tie_fk;

  -- an atom ties reference f when it reads the column and:
  --   tenant      its parent (and, in a RESTRICTIVE policy: on a table with tenant_id, tenant_id; on a line table,
  --               an identity source - the anchor - or ref_in_tenant_of naming it as the referenced id)
  --   person      person_in_tenant_scope (restrictive: with the row's tenant) or auth.uid() directly
  --   actor       auth.uid() directly
  --   pinned      nothing else: `col IS NULL` (a RESTRICTIVE insert check)
  --   tenant_col  tenant_id
  -- (relid, command, column, parent) tied by a RESTRICTIVE policy: every branch has such an atom
  insert into _tie_rtie
  select distinct s.relid, s.c, s.col, s.parent from (
    select br.relid, br.polname, cm.c, f.col, f.parent,
           bool_and(exists (
             select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
              where f.col = any(t.cols)
                and case f.kind
                      when 'tenant' then f.parent = any(t.rels)
                                         and case when f.has_tenant then 'tenant_id' = any(t.cols)
                                                  -- a line table (no tenant_id): its anchor is tied to the caller (an
                                                  -- identity source in the atom other than person_in_tenant_scope,
                                                  -- which reads the anchor only to find a login's tenant), any other
                                                  -- reference to the anchor (ref_in_tenant_of naming it as the id)
                                                  else exists (select 1 from unnest(t.fns) x(fn) where x.fn = any(v_ident) and x.fn <> v_person)
                                                       or t.atom ~* ('ref_in_tenant_of\(''[^'']*''::regclass, ' || f.col || ', ')
                                             end
                      when 'person' then (v_person = any(t.fns) and (not f.has_tenant or 'tenant_id' = any(t.cols)
                                                                     or f.relid = 'public.tenants'::regclass))
                                         or v_uid = any(t.fns)
                      when 'actor' then v_uid = any(t.fns)
                      when 'pinned' then t.atom ~* ('^\(?' || f.col || ' IS NULL\)?$')
                      when 'tenant_col' then 'tenant_id' = any(t.cols)
                    end)) ok
      from _tie_br br cross join (values ('a'::"char"), ('w'::"char")) cm(c)
      join _tie_fk f on f.relid = br.relid
     where not br.permissive and br.kind = 'check' and (br.cmd = cm.c or br.cmd = '*')
       and (0::oid = any(br.roles) or 'authenticated'::regrole::oid = any(br.roles))
     group by br.relid, br.polname, cm.c, f.col, f.parent) s
   where s.ok;
  analyze _tie_rtie;
  -- (relid, column, kind) re-checked on UPDATE by an enabled BEFORE UPDATE row trigger running tg_person_refs_guard
  -- with 'column:kind' among its arguments and the column among its UPDATE OF columns (or none listed)
  insert into _tie_trig
  select distinct t.tgrelid, split_part(a.arg, ':', 1), substr(a.arg, length(split_part(a.arg, ':', 1)) + 2)
    from pg_trigger t
    cross join lateral unnest((regexp_split_to_array(encode(t.tgargs, 'escape'), '\\000'))[2:t.tgnargs]) a(arg)
   where t.tgfoid = v_guard and not t.tgisinternal and t.tgenabled in ('O', 'A')
     and (t.tgtype::int & 1) = 1 and (t.tgtype::int & 2) = 2 and (t.tgtype::int & 16) = 16
     and (cardinality(t.tgattr::int2[]) = 0
          or exists (select 1 from pg_attribute x where x.attrelid = t.tgrelid and x.attname = split_part(a.arg, ':', 1)
                       and x.attnum = any(t.tgattr::int2[])));
  analyze _tie_trig;

  return query
  with g as (
    -- G1 every permissive write branch has an atom that reads a column of the row together with an identity
    -- source (an identity function, or another RLS-protected relation the row is matched against)
    select br.relid, br.polname, br.cmd, br.kind, 'G1 no row tie'::text rule, array_to_string(br.atoms, ' AND ') detail
      from _tie_br br
     where br.permissive and not br.oper and not br.is_false
       and not exists (
         select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
          where cardinality(t.cols) > 0
            and (t.fns && v_ident or exists (select 1 from pg_class rc where rc.oid = any(t.rels) and rc.relrowsecurity)))
    union all
    -- G2 on a table with tenant_id, every new-row branch has an atom that ties tenant_id: `tenant_id IS NULL` (the
    -- row names no tenant), or it reads tenant_id with an identity function (or compares it with the stored row of
    -- the table itself) and is not a negated comparison; or it reads, with an identity source, a tenant reference
    -- that a RESTRICTIVE policy ties to tenant_id
    select br.relid, br.polname, br.cmd, br.kind, 'G2 tenant_id untied', array_to_string(br.atoms, ' AND ')
      from _tie_br br
     where br.permissive and br.kind = 'check' and not br.oper and not br.is_false
       and exists (select 1 from pg_attribute x where x.attrelid = br.relid and x.attname = 'tenant_id' and not x.attisdropped)
       and not exists (
         select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
          where t.atom ~* '^\(?tenant_id IS NULL\)?$'
             or ('tenant_id' = any(t.cols) and not t.negated
                 and (t.fns && v_ident
                      or t.atom ~* ('\mFROM (public\.)?' || (select c.relname from pg_class c where c.oid = br.relid) || '\M')))
             or exists (select 1 from _tie_fk f join _tie_rtie r on r.relid = f.relid and r.col = f.col
                         where f.relid = br.relid and f.kind = 'tenant' and f.col = any(t.cols)
                           and (br.cmd = r.c or br.cmd = '*')
                           and (t.fns && v_ident or exists (select 1 from pg_class rc where rc.oid = any(t.rels) and rc.relrowsecurity))))
    union all
    -- G3 every reference is tied (see the atom rule above): by a RESTRICTIVE policy for the command, or by an atom
    -- of every permissive new-row branch; on UPDATE, a reference the guard trigger re-checks is tied by the trigger
    select n.relid, null::text, n.c, 'check', 'G3 reference untied',
           n.col || ' -> ' || coalesce(n.parent::regclass::text, '-') || case when n.kind <> 'tenant' then ' (' || n.kind || ')' else '' end
      from (select distinct br.relid, cm.c, f.col, f.parent, f.kind, f.upd
              from _tie_br br cross join (values ('a'::"char"), ('w'::"char")) cm(c)
              join _tie_fk f on f.relid = br.relid
             where br.permissive and br.kind = 'check' and not br.oper and not br.is_false
               and (br.cmd = cm.c or br.cmd = '*')
               and not exists (
                 select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
                  where f.col = any(t.cols)
                    and case f.kind
                          when 'tenant' then f.parent = any(t.rels)
                          when 'person' then v_person = any(t.fns) or v_uid = any(t.fns)
                          when 'actor' then v_uid = any(t.fns)
                          else false
                        end)) n
     where not exists (select 1 from _tie_rtie r where r.relid = n.relid and r.c = n.c and r.col = n.col
                         and r.parent is not distinct from n.parent)
       and not (n.c = 'w' and n.upd = 'trigger'
                and exists (select 1 from _tie_trig tr where tr.relid = n.relid and tr.col = n.col
                              and (tr.kind = n.kind or (n.kind = 'tenant' and tr.kind like 'ref=%' and to_regclass(substr(tr.kind, 5)) = n.parent))))
       and exists (select 1 from _tie_open o where o.relid = n.relid and o.c = n.c)
    union all
    -- G4 every uuid column of a client-writable table is a foreign key, a declared reference, or declared not to be
    -- one (public._tie_reference_map(): exempt / not_ref, each with its reason)
    select a.attrelid, null::text, w.c, 'column', 'G4 unclassified uuid column', a.attname::text
      from (select relid, min(c::text)::"char" c from _tie_wr group by relid) w
      join pg_attribute a on a.attrelid = w.relid and a.attnum > 0 and not a.attisdropped
                         and a.atttypid in ('uuid'::regtype, 'uuid[]'::regtype) and a.attname not in ('id', 'tenant_id')
     where not exists (select 1 from pg_constraint con where con.conrelid = a.attrelid and con.contype = 'f' and a.attnum = any(con.conkey))
       and not exists (select 1 from public._tie_reference_map() m where to_regclass(m.tbl) = a.attrelid and m.col = a.attname)
    union all
    -- G5 anon writes nothing: no permissive policy for anon / PUBLIC admits a write anon holds the privilege for
    -- (a public form would be listed here with its server-stamped columns; there is none)
    select br.relid, br.polname, br.cmd, br.kind, 'G5 anon write', array_to_string(br.atoms, ' AND ')
      from _tie_br br
     where br.permissive and not br.is_false and (0::oid = any(br.roles) or 'anon'::regrole::oid = any(br.roles))
       and exists (select 1 from (values ('a'::"char", 'insert'), ('w'::"char", 'update'), ('d'::"char", 'delete')) cm(c, priv)
                    where (br.cmd = cm.c or br.cmd = '*') and has_table_privilege('anon', br.relid, cm.priv))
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
           -- audit_logs and storage.objects belong to 20261029151000 (task #12 E3/E5), applied after this
           -- migration; a reference it ties is no longer listed at all. audit_logs.user_id is left open there for
           -- the coordinator: the offline sync engine replays queued rows under whichever login is signed in
           when g.relid in ('public.audit_logs'::regclass, 'storage.objects'::regclass) and g.rule like 'G3%'
             then 'task #12 E3/E5 (20261029151000) owns audit_logs and storage.objects (audit_logs.user_id: left for the coordinator, offline replay attribution)'
         end
    from g
   order by 1, 2, 3, 4, 5, 6;
end $f$;

revoke all on function public._tie_gate_split(text, text) from public, anon, authenticated;
revoke all on function public._tie_gate_unwrap(text) from public, anon, authenticated;
revoke all on function public._tie_gate_branches(text) from public, anon, authenticated;
revoke all on function public._tie_gate_deps(regclass, text) from public, anon, authenticated;
revoke all on function public._tie_gate_negated(text) from public, anon, authenticated;
revoke all on function public.client_write_tie_gaps() from public, anon, authenticated;
revoke all on function public._tie_reference_map() from public, anon, authenticated;

-- ---- 7. self-check ----------------------------------------------------------------------------------------------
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
  -- every parent a tie or a guard trigger names is one the helpers accept (else the tie would raise on use)
  select string_agg(distinct d.refobjid::regclass::text, ', ') into v
    from pg_policy p join pg_depend d on d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refclassid = 'pg_class'::regclass
   where p.polname in ('same_tenant_refs_insert', 'same_tenant_refs_update') and d.refobjid <> p.polrelid
     and exists (select 1 from pg_attribute a where a.attrelid = d.refobjid and a.attname = 'tenant_id')
     and pg_get_expr(p.polwithcheck, p.polrelid) ~ (d.refobjid::regclass::text || '''::regclass')
     and not public._tie_parent_ok(d.refobjid::regclass);
  if v is not null then
    raise exception 'cross_tenant_write_ties self-check: ties name parents the helpers refuse: %', v;
  end if;
end $$;
