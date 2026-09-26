-- Mobile portals to the Worker design (screens "consent", "ptabs", "ftabs", "ctabs"): the same phone
-- app serves participants, their nominated family and support coordinators. Everything here is keyed
-- on the Supabase login (auth.uid()), never on an id the phone sends in:
--
--   participant  clients.user_id = auth.uid()                       (claim_client_access links it)
--   family       family_portal_users.user_id = auth.uid(), active   (claim_family_access links it)
--   coordinator  tenant staff with at least one active coordinator_assignments row
--
-- 1. Family access consent. family_portal_users.access_scope: 'care' (visits, care notes,
--    wellbeing) or 'full' (plus budget, invoices & approvals, requesting services, cancelling
--    visits). New and existing contacts start at 'care' — nothing about money is shared until the
--    participant says so on first sign-in (or staff record a paper/verbal consent). Every choice is
--    also written to client_consents (superseding the previous one) as the auditable record, and a
--    guard trigger stops a direct table write from changing the choice around that record.
-- 2. Participant / family reads: home (visits combined with requests and plan glance), care notes,
--    budget by funding route (self-managed invoices + approve/query; plan-managed without dollar
--    figures; NDIA claim batches; aged care itemised charges, never invoices), statements.
-- 3. Request a service: only services the plan funds (active funding buckets with money left) →
--    the coordinator approves → a shift is created and offered to the best eligible worker (the
--    participant's regular workers first; leave, unavailability, clashes, capacity and compliance
--    excluded). A decline — or an offer left unanswered past its expiry (15-minute sweep) —
--    re-offers to the next best match automatically.
-- 4. Cancel a visit under the tenant's CANC-01 notice window (48h default): the cancellation is
--    recorded with the notice arithmetic, the worker's cancellation pay is queued when inside the
--    window, and the provider gets an ops-inbox card to decide the short-notice charge.
-- 5. Messages with the coordinator (secure_messages, same encoding as every other thread).
-- 6. Coordinator mobile: home, caseload + case record (notes, documents), approvals (visit sign-off,
--    extra service requests, invoice queries, leave), messages, onboarding a participant, and
--    importing participants from another system's CSV export.

-- ── 1. consent columns ────────────────────────────────────────────────────────────────────────────
alter table public.family_portal_users
  add column if not exists access_scope text not null default 'care',
  add column if not exists access_scope_set_at timestamptz,
  add column if not exists access_scope_set_by uuid;
do $$ begin
  alter table public.family_portal_users add constraint family_portal_users_access_scope_check check (access_scope in ('full', 'care'));
exception when duplicate_object then null; end $$;

-- The sharing choice is consent: it changes only through mportal_set_family_access (which also
-- writes the client_consents record). A direct table write by staff can't widen a contact's access
-- or mark the choice as made without that record.
create or replace function public.tg_family_access_scope_guard() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  if coalesce(current_setting('app.mportal_scope', true), '') = 'on' then return new; end if;
  if tg_op = 'INSERT' then
    new.access_scope := 'care'; new.access_scope_set_at := null; new.access_scope_set_by := null;
  elsif new.access_scope is distinct from old.access_scope
        or new.access_scope_set_at is distinct from old.access_scope_set_at
        or new.access_scope_set_by is distinct from old.access_scope_set_by then
    raise exception 'use_mportal_set_family_access';
  end if;
  return new;
end; $$;
revoke all on function public.tg_family_access_scope_guard() from public, anon, authenticated;
drop trigger if exists family_access_scope_guard on public.family_portal_users;
create trigger family_access_scope_guard before insert or update on public.family_portal_users
  for each row execute function public.tg_family_access_scope_guard();

-- ── helpers ───────────────────────────────────────────────────────────────────────────────────────
-- Who is signed in to the portal. Participant wins over family wins over coordinator.
create or replace function public._mportal_viewer(
  out vrole text, out vtenant uuid, out vclient uuid, out vfamily uuid, out vscope text, out vname text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); c record; f record;
begin
  if v_uid is null then return; end if;
  select cl.id, cl.tenant_id, cl.name into c
    from public.clients cl
   where cl.user_id = v_uid and cl.deleted_at is null
   order by cl.created_at limit 1;
  if c.id is not null then
    vrole := 'participant'; vtenant := c.tenant_id; vclient := c.id; vscope := 'full'; vname := c.name;
    return;
  end if;
  select fu.id, fu.tenant_id, fu.client_id, fu.access_scope, fu.name into f
    from public.family_portal_users fu
   where fu.user_id = v_uid and coalesce(fu.is_active, true) and fu.revoked_at is null
     and fu.client_id is not null and coalesce(fu.approval_status, 'approved') = 'approved'
     and (fu.expires_at is null or fu.expires_at > now())
   order by fu.created_at desc limit 1;
  if f.id is not null then
    vrole := 'family'; vtenant := f.tenant_id; vclient := f.client_id; vfamily := f.id; vscope := f.access_scope; vname := f.name;
    return;
  end if;
  if public.is_tenant_staff(v_uid) and exists (
       select 1 from public.coordinator_assignments ca
        where ca.user_id = v_uid and ca.is_active and ca.tenant_id = public.get_user_tenant_id(v_uid)) then
    vrole := 'coordinator'; vtenant := public.get_user_tenant_id(v_uid); vscope := 'full';
    select p.full_name into vname from public.profiles p where p.id = v_uid;
  end if;
end; $$;
revoke all on function public._mportal_viewer() from public, anon, authenticated;

-- The participant / family viewer, or an error. _full demands full-access consent for family.
create or replace function public._mportal_subject(_full boolean default false)
returns record language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_viewer();
  if v.vrole is null or v.vrole not in ('participant', 'family') then raise exception 'not_a_portal_user'; end if;
  if _full and v.vscope <> 'full' then raise exception 'family_access_care_only'; end if;
  return v;
end; $$;
revoke all on function public._mportal_subject(boolean) from public, anon, authenticated;

-- Care notes and wellbeing reach a family contact only once the participant (or staff recording
-- their paper consent) has made the sharing choice — until then family see visits only, as before.
create or replace function public._mportal_notes_shared(_role text, _family uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select _role = 'participant'
      or exists (select 1 from public.family_portal_users f where f.id = _family and f.access_scope_set_at is not null);
$$;
revoke all on function public._mportal_notes_shared(text, uuid) from public, anon, authenticated;

create or replace function public._mportal_coordinator()
returns record language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_viewer();
  if v.vrole is distinct from 'coordinator' then raise exception 'not_a_coordinator'; end if;
  return v;
end; $$;
revoke all on function public._mportal_coordinator() from public, anon, authenticated;

create or replace function public._mportal_is_my_client(_client_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.coordinator_assignments ca
                  where ca.user_id = auth.uid() and ca.client_id = _client_id and ca.is_active
                    and ca.tenant_id = public.get_user_tenant_id(auth.uid()));
$$;
revoke all on function public._mportal_is_my_client(uuid) from public, anon, authenticated;

-- Funding route as the portal words it.
create or replace function public._mportal_funding(_client_id uuid)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select case when c.segment = 'aged_care' then 'aged_care'
              else coalesce(c.plan_management_type::text, 'unknown') end
    from public.clients c where c.id = _client_id;
$$;
revoke all on function public._mportal_funding(uuid) from public, anon, authenticated;

-- Rostered hours of a shift (strict overnight only; zero-length stays zero).
create or replace function public._mportal_hours(_start time, _end time)
returns numeric language sql immutable set search_path to 'pg_catalog' as $$
  select case when _start is null or _end is null or _end = _start then 0
              else round((extract(epoch from (_end - _start)) / 3600.0
                          + case when _end < _start then 24 else 0 end)::numeric, 2) end;
$$;

-- The tenant's CANC-01 worker-pay notice window (48h unless the organisation changed the dial).
-- Read directly: ops_policy_rule_for only answers the tenant's own staff.
create or replace function public._mportal_window(_tenant uuid)
returns numeric language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce((select (r.params->>'worker_pay_window_hours')::numeric from public.ops_policy_rules r
                    where r.tenant_id = _tenant and r.rule_id = 'CANC-01'), 48);
$$;
revoke all on function public._mportal_window(uuid) from public, anon, authenticated;

create or replace function public._mportal_brand(_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_name text; v_logo text; v_color text; v_verified boolean;
begin
  select coalesce(nullif(btrim(t.name), ''), 'ProtectorCare') into v_name from public.tenants t where t.id = _tenant;
  select nullif(btrim(s.logo_url), ''), nullif(btrim(s.brand_color), '') into v_logo, v_color
    from public.invoice_settings s where s.tenant_id = _tenant;
  v_verified := exists (select 1 from public.tenant_registrations r
                         where r.tenant_id = _tenant and r.status = 'registered' and r.verified_at is not null);
  return jsonb_build_object(
    'provider_name', case when v_verified then v_name else 'ProtectorCare' end,
    'logo_url', case when v_verified then v_logo end,
    'brand_color', case when v_verified and v_color ~ '^#[0-9a-fA-F]{6}$' then v_color end);
end; $$;
revoke all on function public._mportal_brand(uuid) from public, anon, authenticated;

-- A person's display name inside a tenant (staff profile, worker, participant or family contact).
create or replace function public._mportal_person(_uid uuid, _tenant uuid, out pname text, out prole text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare r record;
begin
  select c.name, 'Participant'::text as k into r from public.clients c where c.user_id = _uid and c.tenant_id = _tenant limit 1;
  if r.name is not null then pname := r.name; prole := r.k; return; end if;
  select f.name, 'Family · ' || split_part(coalesce(c.name, ''), ' ', 1) as k into r
    from public.family_portal_users f left join public.clients c on c.id = f.client_id
   where f.user_id = _uid and f.tenant_id = _tenant limit 1;
  if r.name is not null then pname := r.name; prole := r.k; return; end if;
  select e.full_name as name, 'Support worker'::text as k into r from public.employees e where e.user_id = _uid and e.tenant_id = _tenant limit 1;
  if r.name is not null then pname := r.name; prole := r.k; return; end if;
  select p.full_name into pname from public.profiles p where p.id = _uid;
  pname := coalesce(pname, 'Team'); prole := 'Team';
end; $$;
revoke all on function public._mportal_person(uuid, uuid) from public, anon, authenticated;

create or replace function public._mportal_coordinator_names(_client_id uuid)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select string_agg(coalesce(p.full_name, 'your coordinator'), ', ' order by ca.created_at)
    from public.coordinator_assignments ca left join public.profiles p on p.id = ca.user_id
   where ca.client_id = _client_id and ca.is_active;
$$;
revoke all on function public._mportal_coordinator_names(uuid) from public, anon, authenticated;

-- Notify the client's coordinators (or, with none assigned, the tenant's managers).
create or replace function public._mportal_notify_team(_tenant uuid, _client_id uuid, _title text, _msg text, _type text, _link text)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare r record; n int := 0;
begin
  for r in select distinct ca.user_id from public.coordinator_assignments ca
            where ca.client_id = _client_id and ca.is_active and ca.tenant_id = _tenant loop
    perform public._notify_user(_tenant, r.user_id, _title, _msg, _type, _link); n := n + 1;
  end loop;
  if n = 0 then
    for r in select distinct ur.user_id from public.user_roles ur join public.profiles p on p.id = ur.user_id
              where p.tenant_id = _tenant and ur.role in ('manager'::app_role, 'company_admin'::app_role) loop
      perform public._notify_user(_tenant, r.user_id, _title, _msg, _type, _link);
    end loop;
  end if;
end; $$;
revoke all on function public._mportal_notify_team(uuid, uuid, text, text, text, text) from public, anon, authenticated;

-- Notify the participant and their family contacts who have signed in.
create or replace function public._mportal_notify_client_side(_tenant uuid, _client_id uuid, _title text, _msg text, _type text)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare r record;
begin
  for r in select c.user_id from public.clients c where c.id = _client_id and c.user_id is not null
           union
           select f.user_id from public.family_portal_users f
            where f.client_id = _client_id and f.user_id is not null and coalesce(f.is_active, true) and f.revoked_at is null loop
    perform public._notify_user(_tenant, r.user_id, _title, _msg, _type, null);
  end loop;
end; $$;
revoke all on function public._mportal_notify_client_side(uuid, uuid, text, text, text) from public, anon, authenticated;

-- ── context (called first by every portal screen) ────────────────────────────────────────────────
create or replace function public.mportal_context()
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v record; c record; v_pending jsonb; v_fam jsonb; v_cp record;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  -- Link this login to its client / family record on first use (both are idempotent).
  if not exists (select 1 from public.clients where user_id = v_uid)
     and not exists (select 1 from public.family_portal_users where user_id = v_uid) then
    perform public.claim_client_access();
    if not exists (select 1 from public.clients where user_id = v_uid) then
      perform public.claim_family_access();
    end if;
  end if;
  select * into v from public._mportal_viewer();
  if v.vrole is null then return jsonb_build_object('role', null); end if;

  if v.vrole = 'coordinator' then
    return jsonb_build_object('role', 'coordinator', 'name', v.vname, 'brand', public._mportal_brand(v.vtenant),
      'tz', public.tenant_tz(v.vtenant));
  end if;

  select cl.id, cl.name, cl.segment, cl.preferred_name into c from public.clients cl where cl.id = v.vclient;
  select cp.plan_start_date, cp.plan_end_date, cp.hcp_level, cp.sah_classification into v_cp
    from public.care_plans cp where cp.client_id = v.vclient and cp.status = 'active'
   order by cp.plan_start_date desc nulls last limit 1;

  if v.vrole = 'participant' then
    -- Nominated contacts that still need the participant's choice (first sign-in consent).
    select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'relationship', f.relationship,
             'email', f.email, 'scope', f.access_scope, 'decided', f.access_scope_set_at is not null)
             order by f.created_at), '[]'::jsonb)
      into v_fam
      from public.family_portal_users f
     where f.client_id = v.vclient and f.revoked_at is null and coalesce(f.is_active, true)
       and coalesce(f.approval_status, 'approved') = 'approved';
    select coalesce(jsonb_agg(x) filter (where not (x->>'decided')::boolean), '[]'::jsonb) into v_pending
      from jsonb_array_elements(v_fam) x;
  end if;

  return jsonb_build_object(
    'role', v.vrole, 'name', v.vname, 'scope', v.vscope, 'notes_shared', public._mportal_notes_shared(v.vrole, v.vfamily),
    'client', jsonb_build_object('id', c.id, 'name', c.name, 'first_name', coalesce(nullif(btrim(c.preferred_name), ''), split_part(c.name, ' ', 1))),
    'funding', public._mportal_funding(v.vclient),
    'plan', jsonb_build_object('start', v_cp.plan_start_date, 'end', v_cp.plan_end_date,
                               'level', coalesce(v_cp.sah_classification, v_cp.hcp_level)),
    'coordinator', public._mportal_coordinator_names(v.vclient),
    'family', coalesce(v_fam, '[]'::jsonb),
    'consent_pending', coalesce(v_pending, '[]'::jsonb),
    'brand', public._mportal_brand(v.vtenant),
    'tz', public.tenant_tz(v.vtenant));
end; $$;
revoke all on function public.mportal_context() from public, anon;
grant execute on function public.mportal_context() to authenticated;

-- ── consent ───────────────────────────────────────────────────────────────────────────────────────
create or replace function public.mportal_set_family_access(_family_id uuid, _scope text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v record; f record; v_prev uuid; v_id uuid; v_by text; v_source text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if _scope not in ('full', 'care') then raise exception 'invalid_scope'; end if;
  select * into f from public.family_portal_users where id = _family_id for update;
  if f.id is null or f.client_id is null then raise exception 'contact_not_found'; end if;
  select * into v from public._mportal_viewer();
  if v.vrole = 'participant' and v.vclient = f.client_id then
    select c.name into v_by from public.clients c where c.id = f.client_id; v_source := 'portal';
  elsif f.tenant_id = public.get_user_tenant_id(v_uid)
        and (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)) then
    -- Staff recording a consent the participant gave on paper or verbally.
    select coalesce(p.full_name, 'Staff') into v_by from public.profiles p where p.id = v_uid; v_source := 'paper';
  else
    raise exception 'not_authorised';
  end if;

  perform set_config('app.mportal_scope', 'on', true);
  update public.family_portal_users
     set access_scope = _scope, access_scope_set_at = now(), access_scope_set_by = v_uid, updated_at = now()
   where id = f.id;
  perform set_config('app.mportal_scope', 'off', true);

  select cc.id into v_prev from public.client_consents cc
   where cc.client_id = f.client_id and cc.consent_type = 'family_portal_access'
     and cc.share_with_kind = 'family' and cc.evidence_ref = f.id::text and cc.revoked_at is null
   order by cc.granted_at desc limit 1;
  if v_prev is not null then
    update public.client_consents set revoked_at = now(), revoked_by = v_uid, revocation_reason = 'superseded'
     where id = v_prev;
  end if;
  insert into public.client_consents (tenant_id, client_id, consent_type, granted_by, granted_at, share_with_kind,
                                      share_with_name, scope, purpose, source, evidence_ref, consent_text_version, supersedes)
  values (f.tenant_id, f.client_id, 'family_portal_access', v_by, now(), 'family', f.name,
          case _scope when 'full' then array['visits', 'care_notes', 'wellbeing', 'budget', 'invoices', 'approvals', 'requests', 'cancellations']
                      else array['visits', 'care_notes', 'wellbeing'] end,
          'Family access in the participant app', v_source, f.id::text, 'mobile-family-access-v1', v_prev)
  returning id into v_id;
  return jsonb_build_object('scope', _scope, 'consent_id', v_id);
end; $$;
revoke all on function public.mportal_set_family_access(uuid, text) from public, anon;
grant execute on function public.mportal_set_family_access(uuid, text) to authenticated;

-- ── requests: how far a service request has got ──────────────────────────────────────────────────
create or replace function public._mportal_request_json(_r public.portal_requests)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_shift uuid := nullif(_r.payload->>'shift_id', '')::uuid; s record; v_offer record; v_stage text; v_worker text;
        v_by text; v_declines int := 0;
begin
  -- (no shift yet → both selects find nothing and the records hold nulls)
  select cs.id, cs.employee_id, cs.status, e.full_name into s
    from public.client_shifts cs left join public.employees e on e.id = cs.employee_id where cs.id = v_shift;
  select o.status, e.full_name into v_offer
    from public.shift_offers o join public.employees e on e.id = o.offered_to_employee_id
   where o.shift_id = v_shift and o.status = 'pending' order by o.offered_at desc limit 1;
  select count(*) into v_declines from public.shift_offers o where o.shift_id = v_shift and o.status = 'declined';
  v_stage := case
    when _r.status = 'pending' then 'sent'
    when _r.status = 'rejected' then 'rejected'
    when s.id is not null and s.status = 'cancelled' then 'cancelled'
    when s.employee_id is not null then 'scheduled'
    when v_offer.status is not null then 'matched'
    else 'approved' end;
  v_worker := coalesce(s.full_name, v_offer.full_name);
  v_by := case _r.requester_role when 'family' then 'family' else 'client' end;
  return jsonb_build_object(
    'id', _r.id, 'service', _r.payload->>'service', 'date', _r.payload->>'date',
    'start', _r.payload->>'start', 'end', _r.payload->>'end', 'note', _r.message,
    'stage', v_stage, 'worker', v_worker, 'declines', v_declines, 'requested_by', v_by,
    'decision_note', _r.review_notes, 'created_at', _r.created_at, 'shift_id', v_shift);
end; $$;
revoke all on function public._mportal_request_json(public.portal_requests) from public, anon, authenticated;

-- Services the plan allows: active funding buckets with money left.
create or replace function public._mportal_services(_client_id uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(jsonb_agg(distinct fb.category_name), '[]'::jsonb)
    from public.funding_buckets fb
   where fb.client_id = _client_id and fb.is_active and coalesce(fb.review_status, 'active') = 'active'
     and (fb.effective_until is null or fb.effective_until >= current_date)
     and coalesce(fb.allocated_amount, 0) - coalesce(fb.spent_amount, 0) - coalesce(fb.committed_amount, 0) > 0
     and nullif(btrim(fb.category_name), '') is not null;
$$;
revoke all on function public._mportal_services(uuid) from public, anon, authenticated;

-- ── participant / family: home ───────────────────────────────────────────────────────────────────
create or replace function public.mportal_home()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_tz text; v_today date; v_window numeric; v_visits jsonb; v_reqs jsonb; v_buckets jsonb;
        v_funding text; v_wb jsonb; v_inc int;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_tz := public.tenant_tz(v.vtenant);
  v_today := (now() at time zone v_tz)::date;
  v_window := public._mportal_window(v.vtenant);
  v_funding := public._mportal_funding(v.vclient);

  select coalesce(jsonb_agg(x order by x->>'date', x->>'start'), '[]'::jsonb) into v_visits from (
    select jsonb_build_object(
      'id', s.id, 'date', s.shift_date, 'start', s.start_time, 'end', s.end_time,
      'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support visit'),
      'status', s.status, 'worker', e.full_name, 'worker_photo', pr.avatar_url,
      'offered_to', (select e2.full_name from public.shift_offers o join public.employees e2 on e2.id = o.offered_to_employee_id
                      where o.shift_id = s.id and o.status = 'pending' order by o.offered_at desc limit 1),
      'checked_in_at', a.check_in, 'checked_out_at', a.check_out,
      'has_note', exists (select 1 from public.client_notes n where n.shift_id = s.id and n.note_type = 'progress'),
      'notice_hours', round((extract(epoch from (((s.shift_date + coalesce(s.start_time, time '00:00')) at time zone v_tz) - now())) / 3600.0)::numeric, 1),
      -- The booked amount is money: never for plan-managed participants or care-updates-only family.
      'fee', case when s.unit_price is not null and v_funding <> 'plan_managed' and v.vscope = 'full'
                  then round(public._mportal_hours(s.start_time, s.end_time) * s.unit_price, 2) end,
      'has_incident', exists (select 1 from public.incidents i where i.shift_id = s.id),
      'cancel', (select jsonb_build_object('by', sc.cancelled_by_kind, 'late', sc.notice_hours < sc.worker_pay_window_hours)
                   from public.shift_cancellations sc where sc.shift_id = s.id),
      'from_request', exists (select 1 from public.portal_requests pr2 where pr2.client_id = s.client_id and pr2.payload->>'shift_id' = s.id::text)
    ) as x
      from public.client_shifts s
      left join public.employees e on e.id = s.employee_id
      left join public.profiles pr on pr.id = e.user_id
      left join lateral (select ca.check_in, ca.check_out from public.client_attendance ca
                          where ca.shift_id = s.id order by ca.check_in desc limit 1) a on true
     where s.client_id = v.vclient and s.tenant_id = v.vtenant
       and s.shift_date between v_today and v_today + 21
       and (s.status in ('scheduled', 'approved', 'completed')
            or (s.status = 'cancelled' and exists (select 1 from public.shift_cancellations sc2 where sc2.shift_id = s.id)))
     order by s.shift_date, s.start_time
     limit 30) q;

  select coalesce(jsonb_agg(public._mportal_request_json(r) order by r.created_at desc), '[]'::jsonb) into v_reqs
    from (select * from public.portal_requests pr
           where pr.client_id = v.vclient and pr.tenant_id = v.vtenant and pr.request_type = 'service'
             and pr.created_at > now() - interval '60 days'
           order by pr.created_at desc limit 5) r;

  -- Plan at a glance. Plan-managed participants see proportions only, never dollar figures.
  if v.vrole = 'participant' or v.vscope = 'full' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'name', fb.category_name, 'category', fb.support_category::text,
             'total', case when v_funding = 'plan_managed' then null else fb.allocated_amount end,
             'used', case when v_funding = 'plan_managed' then null else coalesce(fb.spent_amount, 0) + coalesce(fb.committed_amount, 0) end,
             'pct', case when coalesce(fb.allocated_amount, 0) > 0
                         then round(100 * (coalesce(fb.spent_amount, 0) + coalesce(fb.committed_amount, 0)) / fb.allocated_amount) end,
             'from', fb.effective_from, 'until', fb.effective_until) order by fb.allocated_amount desc nulls last), '[]'::jsonb)
      into v_buckets
      from public.funding_buckets fb
     where fb.client_id = v.vclient and fb.is_active and coalesce(fb.review_status, 'active') = 'active'
       and (fb.effective_until is null or fb.effective_until >= v_today);
  end if;

  -- Wellbeing from the workers' checks on the last five visits (family home).
  select jsonb_build_object(
           'visits', count(*),
           'mood_good', count(*) filter (where n.content ~* 'wellbeing:[^\n]*mood good'),
           'mood_recorded', count(*) filter (where n.content ~* 'wellbeing:[^\n]*mood '),
           'meals_well', count(*) filter (where n.content ~* 'wellbeing:[^\n]*meals ate well'),
           'meals_recorded', count(*) filter (where n.content ~* 'wellbeing:[^\n]*meals '))
    into v_wb
    from (select cn.content from public.client_notes cn
           where cn.client_id = v.vclient and cn.note_type = 'progress' and cn.shift_id is not null
           order by cn.created_at desc limit 5) n;
  select count(*) into v_inc from public.incidents i
   where i.client_id = v.vclient and coalesce(i.occurred_at, i.created_at) > now() - interval '30 days';

  return jsonb_build_object(
    'today', v_today, 'window_hours', v_window, 'visits', v_visits, 'requests', v_reqs,
    'buckets', coalesce(v_buckets, '[]'::jsonb),
    'services', case when v.vrole = 'participant' or v.vscope = 'full' then public._mportal_services(v.vclient) else '[]'::jsonb end,
    'wellbeing', case when public._mportal_notes_shared(v.vrole, v.vfamily) then v_wb || jsonb_build_object('incidents_30d', v_inc) end);
end; $$;
revoke all on function public.mportal_home() from public, anon;
grant execute on function public.mportal_home() to authenticated;

-- ── participant / family: care notes ─────────────────────────────────────────────────────────────
create or replace function public.mportal_notes()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if not public._mportal_notes_shared(v.vrole, v.vfamily) then return '[]'::jsonb; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
            'id', n.id, 'created_at', n.created_at, 'date', s.shift_date, 'start', s.start_time, 'end', s.end_time,
            'checked_in_at', a.check_in, 'checked_out_at', a.check_out,
            'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')),
            'worker', e.full_name, 'text', n.content) order by n.created_at desc), '[]'::jsonb)
    from (select * from public.client_notes cn
           where cn.client_id = v.vclient and cn.tenant_id = v.vtenant and cn.note_type = 'progress' and cn.shift_id is not null
           order by cn.created_at desc limit 30) n
    left join public.client_shifts s on s.id = n.shift_id
    left join public.employees e on e.id = s.employee_id
    left join lateral (select ca.check_in, ca.check_out from public.client_attendance ca
                        where ca.shift_id = s.id order by ca.check_in desc limit 1) a on true);
end; $$;
revoke all on function public.mportal_notes() from public, anon;
grant execute on function public.mportal_notes() to authenticated;

-- ── participant / family: budget by funding route ────────────────────────────────────────────────
create or replace function public.mportal_budget()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_funding text; v_tz text; v_today date; v_month date; v_buckets jsonb; v_invoices jsonb := '[]'::jsonb;
        v_pm jsonb; v_ndia jsonb; v_charges jsonb := '[]'::jsonb; v_activity jsonb := '[]'::jsonb; v_months jsonb; c record;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_funding := public._mportal_funding(v.vclient);
  v_tz := public.tenant_tz(v.vtenant);
  v_today := (now() at time zone v_tz)::date;
  v_month := date_trunc('month', v_today)::date;
  select cl.plan_manager_name, cl.name into c from public.clients cl where cl.id = v.vclient;

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', fb.category_name, 'category', fb.support_category::text,
           'total', case when v_funding = 'plan_managed' then null else fb.allocated_amount end,
           'used', case when v_funding = 'plan_managed' then null else coalesce(fb.spent_amount, 0) + coalesce(fb.committed_amount, 0) end,
           'pct', case when coalesce(fb.allocated_amount, 0) > 0
                       then round(100 * (coalesce(fb.spent_amount, 0) + coalesce(fb.committed_amount, 0)) / fb.allocated_amount) end,
           'elapsed_pct', case when fb.effective_from is not null and fb.effective_until is not null and fb.effective_until > fb.effective_from
                               then round(100 * greatest(0, least(1, (v_today - fb.effective_from)::numeric / (fb.effective_until - fb.effective_from)))) end,
           'from', fb.effective_from, 'until', fb.effective_until) order by fb.allocated_amount desc nulls last), '[]'::jsonb)
    into v_buckets
    from public.funding_buckets fb
   where fb.client_id = v.vclient and fb.is_active and coalesce(fb.review_status, 'active') = 'active'
     and (fb.effective_until is null or fb.effective_until >= v_today);

  if v_funding = 'self_managed' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', i.id, 'number', i.invoice_number, 'total', i.total, 'status', i.status, 'issued', coalesce(i.issued_date, i.created_at::date),
             'approved_at', i.approved_at,
             'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')), 'date', s.shift_date,
             'lines', (select count(*) from public.invoice_line_items li where li.invoice_id = i.id)) order by i.created_at desc), '[]'::jsonb)
      into v_invoices
      from (select * from public.invoices inv
             where inv.tenant_id = v.vtenant and inv.deleted_at is null
               and inv.status::text in ('sent', 'overdue', 'paid', 'disputed')
               and public._invoice_client(inv.source_type, inv.source_id) = v.vclient
             order by inv.created_at desc limit 12) i
      left join public.client_shifts s on i.source_type in ('client_shift', 'shift') and s.id = i.source_id;
  elsif v_funding = 'plan_managed' then
    -- Where the invoices go — never an amount.
    select jsonb_build_object('plan_manager', coalesce(nullif(btrim(c.plan_manager_name), ''),
                                (select nullif(btrim(cp.plan_manager), '') from public.care_plans cp where cp.client_id = v.vclient order by cp.plan_start_date desc nulls last limit 1)),
             'latest', (select jsonb_build_object('number', i.invoice_number, 'issued', coalesce(i.issued_date, i.created_at::date),
                                'decision', (select r.decision from public.pm_invoice_reviews r where r.invoice_id = i.id order by r.created_at desc limit 1))
                          from public.invoices i
                         where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text <> 'cancelled'
                           and public._invoice_client(i.source_type, i.source_id) = v.vclient
                         order by i.created_at desc limit 1))
      into v_pm;
  elsif v_funding = 'ndia_managed' then
    select jsonb_build_object('lines', count(*), 'submitted', max(nc.submitted_at),
             'statuses', jsonb_agg(distinct nc.status))
      into v_ndia
      from public.ndis_claims nc
     where nc.client_id = v.vclient and nc.tenant_id = v.vtenant and nc.submitted_at is not null
       and nc.submitted_at::date = (select max(x.submitted_at::date) from public.ndis_claims x
                                      where x.client_id = v.vclient and x.tenant_id = v.vtenant and x.submitted_at is not null);
  end if;

  if v_funding = 'aged_care' then
    -- Itemised charges this month — the statement lines, never presented as invoices.
    select coalesce(jsonb_agg(x order by x->>'date' desc), '[]'::jsonb) into v_charges from (
      select jsonb_build_object('what', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support') || ' · '
                                   || trim(to_char(public._mportal_hours(s.start_time, s.end_time), 'FM999990.##')) || 'h',
                                'date', s.shift_date, 'who', e.full_name, 'amt', i.total) as x
        from public.invoices i
        join public.client_shifts s on i.source_type in ('client_shift', 'shift') and s.id = i.source_id
        left join public.employees e on e.id = s.employee_id
       where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text <> 'cancelled'
         and s.client_id = v.vclient and s.shift_date >= v_month
    ) q;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'what', bl.description, 'at', bl.created_at,
             'amt', case when v_funding = 'plan_managed' then null else abs(bl.amount) end,
             'new', bl.created_at > now() - interval '48 hours') order by bl.created_at desc), '[]'::jsonb)
      into v_activity
      from (select * from public.budget_ledger b where b.client_id = v.vclient and b.tenant_id = v.vtenant
             order by b.created_at desc limit 8) bl;
  end if;

  -- Statement months: the last three months with delivered services.
  select coalesce(jsonb_agg(m order by m desc), '[]'::jsonb) into v_months from (
    select distinct date_trunc('month', s.shift_date)::date as m
      from public.client_shifts s
     where s.client_id = v.vclient and s.status = 'completed' and s.shift_date < v_month
       and s.shift_date >= (v_month - interval '12 months')::date
     order by 1 desc limit 3) q;

  return jsonb_build_object('funding', v_funding, 'buckets', v_buckets, 'invoices', v_invoices,
    'plan_managed', v_pm, 'ndia', v_ndia, 'charges', v_charges, 'activity', v_activity,
    'statement_months', v_months, 'month', v_month);
end; $$;
revoke all on function public.mportal_budget() from public, anon;
grant execute on function public.mportal_budget() to authenticated;

-- One month's statement lines (downloaded as a file on the phone).
create or replace function public.mportal_statement(_month date)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_funding text; v_from date := date_trunc('month', _month)::date; v_rows jsonb;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_funding := public._mportal_funding(v.vclient);
  select coalesce(jsonb_agg(jsonb_build_object(
           'date', s.shift_date, 'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support'),
           'worker', e.full_name, 'hours', public._mportal_hours(s.start_time, s.end_time),
           'amount', case when v_funding = 'plan_managed' then null else
                       (select i.total from public.invoices i where i.source_type in ('client_shift', 'shift') and i.source_id = s.id
                           and i.deleted_at is null and i.status::text <> 'cancelled' limit 1) end)
           order by s.shift_date, s.start_time), '[]'::jsonb)
    into v_rows
    from public.client_shifts s left join public.employees e on e.id = s.employee_id
   where s.client_id = v.vclient and s.tenant_id = v.vtenant and s.status = 'completed'
     and s.shift_date >= v_from and s.shift_date < (v_from + interval '1 month')::date;
  return jsonb_build_object('month', v_from, 'funding', v_funding, 'rows', v_rows);
end; $$;
revoke all on function public.mportal_statement(date) from public, anon;
grant execute on function public.mportal_statement(date) to authenticated;

-- Self-managed: approve an invoice, or query it (the invoice goes on hold and the coordinator hears).
create or replace function public.mportal_invoice_action(_invoice_id uuid, _action text, _note text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; i public.invoices;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if _action not in ('approve', 'query') then raise exception 'invalid_action'; end if;
  if public._mportal_funding(v.vclient) <> 'self_managed' then raise exception 'not_self_managed'; end if;
  select * into i from public.invoices where id = _invoice_id for update;
  if i.id is null or i.tenant_id <> v.vtenant or i.deleted_at is not null
     or public._invoice_client(i.source_type, i.source_id) is distinct from v.vclient then
    raise exception 'invoice_not_found';
  end if;
  if i.status::text not in ('sent', 'overdue') or i.approved_at is not null then raise exception 'invoice_not_awaiting_approval'; end if;
  if _action = 'approve' then
    update public.invoices set approved_at = now(), approved_by = auth.uid(), updated_at = now() where id = i.id;
    perform public._mportal_notify_team(v.vtenant, v.vclient, 'Invoice approved — ' || i.invoice_number,
      coalesce(v.vname, 'The client') || ' approved ' || i.invoice_number || ' for payment.', 'success', '/finance');
  else
    update public.invoices set status = 'disputed',
           notes = concat_ws(e'\n', notes, 'Queried in the app by ' || coalesce(v.vname, 'the client') || coalesce(': ' || nullif(btrim(_note), ''), '')),
           updated_at = now()
     where id = i.id;
    perform public._mportal_notify_team(v.vtenant, v.vclient, 'Invoice queried — ' || i.invoice_number,
      coalesce(v.vname, 'The client') || ' queried ' || i.invoice_number || coalesce(': ' || nullif(btrim(_note), ''), '') || '. It is on hold.',
      'warning', '/finance');
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.vtenant, auth.uid(), 'mportal_invoice_' || _action, 'invoice', i.id, jsonb_build_object('role', v.vrole, 'note', _note));
  return jsonb_build_object('status', case _action when 'approve' then 'approved' else 'queried' end);
end; $$;
revoke all on function public.mportal_invoice_action(uuid, text, text) from public, anon;
grant execute on function public.mportal_invoice_action(uuid, text, text) to authenticated;

-- ── request a service ────────────────────────────────────────────────────────────────────────────
create or replace function public.mportal_request_service(_service text, _date date, _start time, _end time, _note text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_id uuid; v_today date; r public.portal_requests; c record;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if nullif(btrim(_service), '') is null then raise exception 'service_required'; end if;
  if not (public._mportal_services(v.vclient) ? btrim(_service)) then raise exception 'service_not_in_plan'; end if;
  v_today := (now() at time zone public.tenant_tz(v.vtenant))::date;
  if _date is null or _date <= v_today then raise exception 'date_must_be_future'; end if;
  if _start is null or _end is null or _end <= _start then raise exception 'invalid_times'; end if;
  if length(coalesce(_note, '')) > 1000 then raise exception 'note_too_long'; end if;
  select cl.name into c from public.clients cl where cl.id = v.vclient;

  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload, message)
  values (v.vtenant, v.vclient, auth.uid(), case v.vrole when 'family' then 'family' else 'client' end, 'service',
          jsonb_build_object('service', btrim(_service), 'date', _date, 'start', to_char(_start, 'HH24:MI'), 'end', to_char(_end, 'HH24:MI'),
                             'source', 'mobile_portal'),
          nullif(btrim(_note), ''))
  returning * into r;
  v_id := r.id;
  perform public._mportal_notify_team(v.vtenant, v.vclient, 'Extra service request — ' || c.name,
    btrim(_service) || ' · ' || to_char(_date, 'Dy DD Mon') || ' ' || to_char(_start, 'HH24:MI') || '–' || to_char(_end, 'HH24:MI')
      || ' · requested by ' || case v.vrole when 'family' then coalesce(v.vname, 'family') || ' (family)' else 'the client' end,
    'info', '/portals');
  return public._mportal_request_json(r);
end; $$;
revoke all on function public.mportal_request_service(text, date, time, time, text) from public, anon;
grant execute on function public.mportal_request_service(text, date, time, time, text) to authenticated;

-- Offer a shift to the best eligible worker not yet asked. Returns the employee offered, or null.
create or replace function public._mportal_offer_next(_shift_id uuid, _by uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare s record; v_hrs numeric; v_emp uuid; v_user uuid; v_start timestamptz;
begin
  select cs.*, c.name as client_name into s from public.client_shifts cs left join public.clients c on c.id = cs.client_id
   where cs.id = _shift_id;
  if s.id is null or s.employee_id is not null or s.status not in ('scheduled', 'approved') then return null; end if;
  if exists (select 1 from public.shift_offers o where o.shift_id = s.id and o.status = 'pending') then return null; end if;
  v_hrs := public._mportal_hours(s.start_time, s.end_time);
  select e.id, e.user_id into v_emp, v_user
    from public.employees e
   where e.tenant_id = s.tenant_id and e.is_active and e.deleted_at is null
     and coalesce(e.onboarding_status, 'approved') = 'approved'
     and public.worker_compliance_gap(e.id, s.shift_date) is null
     and not exists (select 1 from public.shift_offers o where o.shift_id = s.id and o.offered_to_employee_id = e.id)
     and not exists (select 1 from public.leave_requests l
                      where l.employee_id = e.id and l.status = 'approved' and s.shift_date between l.start_date and l.end_date)
     and not exists (select 1 from public.worker_unavailability wu
                      where wu.employee_id = e.id
                        and ((wu.is_recurring and wu.day_of_week = extract(dow from s.shift_date)::int)
                             or (not wu.is_recurring and s.shift_date between wu.start_date and coalesce(wu.end_date, wu.start_date)))
                        and (wu.start_time is null or wu.end_time is null or (wu.start_time < s.end_time and wu.end_time > s.start_time)))
     and not exists (select 1 from public.client_shifts x
                      where x.employee_id = e.id and x.shift_date = s.shift_date and x.id <> s.id
                        and x.status not in ('cancelled', 'sick')
                        and x.start_time < s.end_time and x.end_time > s.start_time)
     and public._worker_capacity(e) - public._worker_week_hours(e.id, s.shift_date) >= v_hrs
   order by (select count(*) from public.client_shifts p
              where p.employee_id = e.id and p.client_id = s.client_id and p.status = 'completed'
                and p.shift_date > s.shift_date - 90) desc,
            public._worker_capacity(e) - public._worker_week_hours(e.id, s.shift_date) desc,
            e.full_name
   limit 1;
  if v_emp is null then
    perform public._mportal_notify_team(s.tenant_id, s.client_id, 'No worker available — ' || coalesce(s.client_name, 'client'),
      'Nobody eligible is free for ' || to_char(s.shift_date, 'Dy DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI')
        || '. Arrange cover or offer it on the job board.', 'warning', '/client-management');
    return null;
  end if;
  v_start := (s.shift_date + s.start_time) at time zone public.tenant_tz(s.tenant_id);
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, offered_by, status, expires_at, note)
  values (s.tenant_id, s.id, v_emp, _by, 'pending', least(now() + interval '24 hours', v_start), 'Requested by the client — matched on availability');
  perform public._notify_user(s.tenant_id, v_user, 'New shift offer',
    coalesce(s.client_name, 'A client') || ' · ' || to_char(s.shift_date, 'Dy DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI')
      || '–' || to_char(s.end_time, 'HH24:MI'), 'info', '/m/work');
  return v_emp;
end; $$;
revoke all on function public._mportal_offer_next(uuid, uuid) from public, anon, authenticated;

-- A declined (or lapsed) offer on a request-created shift moves straight to the next best match.
-- Accepting expires the other offers and cancelling closes the shift; _mportal_offer_next then finds
-- the shift filled / cancelled and offers nothing.
create or replace function public.tg_mportal_reoffer() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.status in ('declined', 'expired') and old.status = 'pending'
     and exists (select 1 from public.portal_requests pr where pr.payload->>'shift_id' = new.shift_id::text and pr.status = 'approved') then
    perform public._mportal_offer_next(new.shift_id, new.offered_by);
  end if;
  return new;
end; $$;
revoke all on function public.tg_mportal_reoffer() from public, anon, authenticated;
drop trigger if exists mportal_reoffer on public.shift_offers;
create trigger mportal_reoffer after update of status on public.shift_offers
  for each row execute function public.tg_mportal_reoffer();

-- An offer nobody answers would hold a requested visit at "awaiting confirmation" forever: lapse
-- pending offers past their expiry on request-created shifts, which re-offers through the trigger.
create or replace function public.mportal_lapse_stale_offers()
returns integer language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare n int;
begin
  update public.shift_offers o set status = 'expired', responded_at = now()
   where o.status = 'pending' and o.expires_at is not null and o.expires_at <= now()
     and exists (select 1 from public.portal_requests pr
                  where pr.payload->>'shift_id' = o.shift_id::text and pr.status = 'approved');
  get diagnostics n = row_count;
  return n;
end; $$;
revoke all on function public.mportal_lapse_stale_offers() from public, anon, authenticated;
grant execute on function public.mportal_lapse_stale_offers() to service_role;
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('mportal-lapse-stale-offers', '*/15 * * * *', 'select public.mportal_lapse_stale_offers();')
     where not exists (select 1 from cron.job where jobname = 'mportal-lapse-stale-offers');
  end if;
end $$;

-- ── cancel a visit (48h policy) ───────────────────────────────────────────────────────────────────
create or replace function public._mportal_cancel(_shift_id uuid, _kind text, _uid uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare s record; v_tz text; v_start timestamptz; v_notice numeric; v_window numeric; v_late boolean; v_today date;
        v_hours numeric; v_payable boolean; v_cx uuid; v_item uuid; v_fee numeric; v_worker_user uuid; v_clear int; v_bus int;
begin
  select cs.*, c.name as client_name, c.segment as client_segment into s
    from public.client_shifts cs join public.clients c on c.id = cs.client_id
   where cs.id = _shift_id for update of cs;
  if s.id is null then raise exception 'visit_not_found'; end if;
  if s.status not in ('scheduled', 'approved') then raise exception 'visit_not_cancellable'; end if;
  v_tz := public.tenant_tz(s.tenant_id);
  v_start := (s.shift_date + coalesce(s.start_time, time '00:00')) at time zone v_tz;
  if v_start <= now() then raise exception 'visit_already_started'; end if;
  if exists (select 1 from public.client_attendance a where a.shift_id = s.id) then raise exception 'visit_already_started'; end if;

  v_notice := extract(epoch from (v_start - now())) / 3600.0;
  v_window := public._mportal_window(s.tenant_id);
  v_late := v_notice < v_window;
  v_today := (now() at time zone v_tz)::date;
  v_clear := greatest(0, s.shift_date - v_today - 1);
  select count(*) into v_bus from generate_series(v_today + 1, s.shift_date - 1, interval '1 day') d
   where extract(isodow from d) < 6;
  v_hours := public._mportal_hours(s.start_time, s.end_time);
  v_payable := v_late and s.employee_id is not null;
  v_fee := case when s.unit_price is not null then round(v_hours * s.unit_price, 2) end;

  insert into public.shift_cancellations (tenant_id, shift_id, cancelled_by_kind, reason, notice_hours, clear_days, clear_business_days,
                                          worker_pay_outcome, worker_pay_window_hours, claim_rule, claim_outcome,
                                          worker_had_to_be_paid, created_by)
  values (s.tenant_id, s.id, _kind, 'Cancelled in the app', round(v_notice, 1), v_clear, v_bus,
          case when v_payable then 'payable' else 'not_payable' end, v_window::int,
          case when coalesce(s.client_segment, 'ndis') = 'aged_care' then null
               when coalesce(s.ndis_support_item_number, '') like '01\_%' then '7_clear_days' else '2_clear_business_days' end,
          'not_claimable', v_payable, _uid)
  returning id into v_cx;

  if v_payable then
    insert into public.cancellation_pay_items (tenant_id, employee_id, shift_id, shift_date, window_start, window_end, hours)
    values (s.tenant_id, s.employee_id, s.id, s.shift_date, s.start_time, s.end_time,
            case when v_hours > 0 then greatest(v_hours, 2) else 0 end)
    returning id into v_item;
    update public.shift_cancellations set pay_item_id = v_item where id = v_cx;
  end if;
  if v_late then
    -- The provider decides the short-notice charge (and any fill) from the ops inbox.
    insert into public.ops_exceptions (tenant_id, type, severity, cause, source_table, source_id, entities, impact, actions, rule_id, rule_version)
    values (s.tenant_id, 'cancellation_payable', 'money',
            format('%s cancelled %s''s visit on %s at %sh notice (inside the %sh window).%s Decide the short-notice charge under the service agreement.',
                   initcap(_kind), s.client_name, to_char(s.shift_date, 'Dy DD Mon'), round(v_notice, 1), v_window::int,
                   case when v_payable then ' Worker cancellation pay queued.' else '' end),
            'shift_cancellations', v_cx::text,
            jsonb_build_array(jsonb_build_object('kind', 'shift', 'id', s.id), jsonb_build_object('kind', 'client', 'id', s.client_id)),
            case when v_fee is not null then jsonb_build_object('revenue', v_fee) else '{}'::jsonb end,
            jsonb_build_array(jsonb_build_object('key', 'offer_fill', 'label', 'Offer a fill shift for the freed window', 'suggested', true),
                              jsonb_build_object('key', 'accept_cost', 'label', 'Accept the pay item', 'suggested', false)),
            'CANC-01', 1)
    on conflict (tenant_id, type, source_table, source_id) where status = 'open' do nothing;
  end if;

  update public.client_shifts set status = 'cancelled', updated_at = now() where id = s.id;
  update public.shift_offers set status = 'expired', responded_at = now() where shift_id = s.id and status = 'pending';

  select e.user_id into v_worker_user from public.employees e where e.id = s.employee_id;
  perform public._notify_user(s.tenant_id, v_worker_user, 'Shift cancelled',
    coalesce(s.client_name, 'A client') || ' · ' || to_char(s.shift_date, 'Dy DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI')
      || case when v_payable then ' — under ' || v_window::int || 'h notice, so the booked time is paid.' else '.' end,
    'roster', '/m/work');
  if _kind <> 'provider' then
    perform public._mportal_notify_team(s.tenant_id, s.client_id, 'Visit cancelled — ' || coalesce(s.client_name, 'client'),
      to_char(s.shift_date, 'Dy DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI') || ' cancelled by the ' || _kind
        || case when v_late then ' at ' || round(v_notice, 1) || 'h notice (short notice).' else '.' end,
      case when v_late then 'warning' else 'info' end, '/ops-inbox');
  else
    perform public._mportal_notify_client_side(s.tenant_id, s.client_id, 'Visit cancelled',
      to_char(s.shift_date, 'Dy DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI') || ' was cancelled by your coordinator.', 'info');
  end if;
  return jsonb_build_object('late', v_late, 'notice_hours', round(v_notice, 1), 'window_hours', v_window::int,
                            'fee', case when v_late and public._mportal_funding(s.client_id) <> 'plan_managed' then v_fee end,
                            'worker_paid', v_payable);
end; $$;
revoke all on function public._mportal_cancel(uuid, text, uuid) from public, anon, authenticated;

create or replace function public.mportal_cancel_visit(_shift_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if not exists (select 1 from public.client_shifts s where s.id = _shift_id and s.client_id = v.vclient and s.tenant_id = v.vtenant) then
    raise exception 'visit_not_found';
  end if;
  return public._mportal_cancel(_shift_id, case v.vrole when 'family' then 'family' else 'participant' end, auth.uid());
end; $$;
revoke all on function public.mportal_cancel_visit(uuid) from public, anon;
grant execute on function public.mportal_cancel_visit(uuid) to authenticated;

-- ── messages ─────────────────────────────────────────────────────────────────────────────────────
-- The participant's / family member's thread with the coordinator (null thread = none yet).
create or replace function public._mportal_my_thread(_uid uuid, _client_id uuid)
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select t.id from public.message_threads t
   where t.client_id = _client_id and t.created_by = _uid and t.thread_type = 'direct'
     and exists (select 1 from public.thread_participants p where p.thread_id = t.id and p.user_id = _uid)
   order by t.created_at limit 1;
$$;
revoke all on function public._mportal_my_thread(uuid, uuid) from public, anon, authenticated;

create or replace function public._mportal_thread_messages(_thread uuid, _uid uuid, _tenant uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.sender_id = _uid,
           'sender', (public._mportal_person(m.sender_id, _tenant)).pname,
           'body', public._msg_decode(m.encrypted_content), 'at', m.created_at) order by m.created_at), '[]'::jsonb)
    from (select * from public.secure_messages sm where sm.thread_id = _thread order by sm.created_at desc limit 200) m;
$$;
revoke all on function public._mportal_thread_messages(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public.mportal_messages()
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_thread uuid;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_thread := public._mportal_my_thread(auth.uid(), v.vclient);
  if v_thread is not null then
    update public.thread_participants set last_read_at = now() where thread_id = v_thread and user_id = auth.uid();
  end if;
  return jsonb_build_object('thread_id', v_thread, 'coordinator', public._mportal_coordinator_names(v.vclient),
    'messages', case when v_thread is null then '[]'::jsonb else public._mportal_thread_messages(v_thread, auth.uid(), v.vtenant) end);
end; $$;
revoke all on function public.mportal_messages() from public, anon;
grant execute on function public.mportal_messages() to authenticated;

-- Send: participants/family into their coordinator thread (created on first message); coordinators
-- into any thread they belong to.
create or replace function public.mportal_send_message(_body text, _thread_id uuid default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v record; v_thread uuid; c record; r record; n int := 0;
begin
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select * into v from public._mportal_viewer();
  if v.vrole is null then raise exception 'not_a_portal_user'; end if;
  if v.vrole = 'coordinator' then
    v_thread := _thread_id;
    if v_thread is null or not exists (select 1 from public.thread_participants p join public.message_threads t on t.id = p.thread_id
                                        where p.thread_id = v_thread and p.user_id = v_uid and t.tenant_id = v.vtenant) then
      raise exception 'not_a_participant';
    end if;
  else
    v_thread := public._mportal_my_thread(v_uid, v.vclient);
    if v_thread is null then
      select cl.name into c from public.clients cl where cl.id = v.vclient;
      insert into public.message_threads (tenant_id, thread_type, title, client_id, created_by)
      values (v.vtenant, 'direct', coalesce(v.vname, c.name) || case v.vrole when 'family' then ' (family of ' || c.name || ')' else '' end
                                   || ' — coordinator', v.vclient, v_uid)
      returning id into v_thread;
      insert into public.thread_participants (thread_id, user_id, role) values (v_thread, v_uid, 'owner');
      for r in select distinct ca.user_id from public.coordinator_assignments ca
                where ca.client_id = v.vclient and ca.is_active and ca.tenant_id = v.vtenant and ca.user_id <> v_uid loop
        insert into public.thread_participants (thread_id, user_id, role) values (v_thread, r.user_id, 'member'); n := n + 1;
      end loop;
      if n = 0 then
        insert into public.thread_participants (thread_id, user_id, role)
        select distinct v_thread, ur.user_id, 'member'
          from public.user_roles ur join public.profiles p on p.id = ur.user_id
         where p.tenant_id = v.vtenant and ur.role in ('manager'::app_role, 'company_admin'::app_role) and ur.user_id <> v_uid;
      end if;
    end if;
  end if;
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type)
  values (v.vtenant, v_thread, v_uid, public._msg_encode(btrim(_body)), 'text');
  update public.message_threads set updated_at = now() where id = v_thread;
  update public.thread_participants set last_read_at = now() where thread_id = v_thread and user_id = v_uid;
  for r in select p.user_id from public.thread_participants p where p.thread_id = v_thread and p.user_id <> v_uid loop
    perform public._notify_user(v.vtenant, r.user_id, 'New message from ' || coalesce(v.vname, 'the app'),
      left(btrim(_body), 140), 'info', case when v.vrole = 'coordinator' then null else '/m/c' end);
  end loop;
  return v_thread;
end; $$;
revoke all on function public.mportal_send_message(text, uuid) from public, anon;
grant execute on function public.mportal_send_message(text, uuid) to authenticated;

-- ── coordinator mobile ───────────────────────────────────────────────────────────────────────────
create or replace function public._mportal_caseload(_uid uuid)
returns setof uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select distinct ca.client_id from public.coordinator_assignments ca join public.clients c on c.id = ca.client_id
   where ca.user_id = _uid and ca.is_active and c.deleted_at is null
     and ca.tenant_id = public.get_user_tenant_id(_uid);
$$;
revoke all on function public._mportal_caseload(uuid) from public, anon, authenticated;

-- Completed visits in the caseload whose progress note hasn't been signed off.
create or replace function public._mportal_reviews(_uid uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'shift_id', s.id, 'note_id', n.id, 'client', c.name, 'client_id', c.id,
           'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support'),
           'date', s.shift_date, 'start', s.start_time, 'end', s.end_time, 'worker', e.full_name,
           'worked_hours', (select a.worked_hours from public.client_attendance a where a.shift_id = s.id order by a.check_in desc limit 1),
           'km', s.mileage_km, 'route', public._billing_route(s.client_id),
           'invoice', (select i.invoice_number from public.invoices i where i.source_type in ('client_shift', 'shift') and i.source_id = s.id and i.deleted_at is null limit 1),
           'claim', exists (select 1 from public.ndis_claims nc where nc.shift_id = s.id))
           order by s.shift_date desc, s.start_time desc), '[]'::jsonb)
    from public.client_shifts s
    join public.clients c on c.id = s.client_id
    join lateral (select cn.id from public.client_notes cn
                   where cn.shift_id = s.id and cn.note_type = 'progress' and cn.quality_reviewed_at is null
                   order by cn.created_at desc limit 1) n on true
    left join public.employees e on e.id = s.employee_id
   where s.client_id in (select public._mportal_caseload(_uid)) and s.status = 'completed'
     and s.shift_date > current_date - 14;
$$;
revoke all on function public._mportal_reviews(uuid) from public, anon, authenticated;

create or replace function public.mportal_coord_home()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_uid uuid := auth.uid(); v_tz text; v_today date; v_window numeric; v_reqs jsonb; v_att jsonb := '[]'::jsonb;
        v_today_rows jsonb; v_reviews jsonb; n_part int; n_today int; n_req int; n_inv int; n_leave int;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_tz := public.tenant_tz(v.vtenant);
  v_today := (now() at time zone v_tz)::date;
  v_window := public._mportal_window(v.vtenant);
  select count(*) into n_part from public._mportal_caseload(v_uid);

  select coalesce(jsonb_agg(public._mportal_request_json(r) || jsonb_build_object('client', c.name) order by (r.status = 'pending') desc, r.created_at desc), '[]'::jsonb)
    into v_reqs
    from public.portal_requests r join public.clients c on c.id = r.client_id
   where r.client_id in (select public._mportal_caseload(v_uid)) and r.request_type = 'service'
     and (r.status = 'pending' or r.reviewed_at > now() - interval '7 days');
  select count(*) into n_req from public.portal_requests r
   where r.client_id in (select public._mportal_caseload(v_uid)) and r.request_type = 'service' and r.status = 'pending';

  select count(*) into n_inv from public.invoices i
   where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text = 'disputed'
     and public._invoice_client(i.source_type, i.source_id) in (select public._mportal_caseload(v_uid));
  select count(*) into n_leave from public.leave_requests l
   where l.tenant_id = v.vtenant and l.status = 'pending'
     and exists (select 1 from public.client_shifts s where s.employee_id = l.employee_id
                  and s.client_id in (select public._mportal_caseload(v_uid)) and s.shift_date between v_today - 30 and v_today + 30);
  v_reviews := public._mportal_reviews(v_uid);

  -- Needs your attention: queried invoices, leave, visits to sign off, expiring documents, unfilled visits.
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_att from (
    select jsonb_build_object('kind', 'invoice', 'title', 'Invoice queried — ' || c.name,
             'sub', i.invoice_number || ' on hold pending your response', 'tag', 'Respond', 'accent', true) as x
      from public.invoices i join public.clients c on c.id = public._invoice_client(i.source_type, i.source_id)
     where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text = 'disputed'
       and c.id in (select public._mportal_caseload(v_uid))
    union all
    select jsonb_build_object('kind', 'leave', 'title', 'Leave request — ' || e.full_name,
             'sub', initcap(l.type::text) || ' · ' || to_char(l.start_date, 'DD Mon') || ' – ' || to_char(l.end_date, 'DD Mon'), 'tag', 'Review', 'accent', false)
      from public.leave_requests l join public.employees e on e.id = l.employee_id
     where l.tenant_id = v.vtenant and l.status = 'pending'
       and exists (select 1 from public.client_shifts s where s.employee_id = l.employee_id
                    and s.client_id in (select public._mportal_caseload(v_uid)) and s.shift_date between v_today - 30 and v_today + 30)
    union all
    select jsonb_build_object('kind', 'reviews', 'title', 'Visits waiting for sign-off',
             'sub', jsonb_array_length(v_reviews) || ' completed ' || case when jsonb_array_length(v_reviews) = 1 then 'visit' else 'visits' end || ' to review', 'tag', 'Review', 'accent', true)
     where jsonb_array_length(v_reviews) > 0
    union all
    select jsonb_build_object('kind', 'document', 'title', d.document_name || ' expiring — ' || e.full_name,
             'sub', 'Expires ' || to_char(d.expiry_date, 'DD Mon'), 'tag', (d.expiry_date - v_today) || ' days', 'accent', false)
      from public.document_compliance d join public.employees e on e.id = d.employee_id
     where d.tenant_id = v.vtenant and d.expiry_date between v_today and v_today + 30
       and exists (select 1 from public.client_shifts s where s.employee_id = d.employee_id
                    and s.client_id in (select public._mportal_caseload(v_uid)) and s.shift_date between v_today and v_today + 14
                    and s.status in ('scheduled', 'approved'))
    union all
    select jsonb_build_object('kind', 'unfilled', 'title', 'Unfilled visit — ' || to_char(s.shift_date, 'Dy DD Mon'),
             'sub', c.name || ' · ' || coalesce(nullif(btrim(s.service_type), ''), 'Support')
                    || case when exists (select 1 from public.shift_offers o where o.shift_id = s.id and o.status = 'pending')
                            then ' · offered, awaiting the worker' else ' · no worker yet' end,
             'tag', case when exists (select 1 from public.shift_offers o where o.shift_id = s.id and o.status = 'pending') then 'Matching' else 'Unfilled' end,
             'accent', false, 'client_id', c.id)
      from public.client_shifts s join public.clients c on c.id = s.client_id
     where s.client_id in (select public._mportal_caseload(v_uid)) and s.employee_id is null
       and s.status in ('scheduled', 'approved') and s.shift_date between v_today and v_today + 7
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'client', c.name, 'worker', e.full_name,
           'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support'),
           'start', s.start_time, 'end', s.end_time, 'status', s.status,
           'checked_in', exists (select 1 from public.client_attendance a where a.shift_id = s.id and a.check_out is null),
           'notice_hours', round((extract(epoch from (((s.shift_date + coalesce(s.start_time, time '00:00')) at time zone v_tz) - now())) / 3600.0)::numeric, 1))
           order by s.start_time), '[]'::jsonb)
    into v_today_rows
    from public.client_shifts s join public.clients c on c.id = s.client_id
    left join public.employees e on e.id = s.employee_id
   where s.client_id in (select public._mportal_caseload(v_uid)) and s.shift_date = v_today
     and s.status in ('scheduled', 'approved', 'completed', 'cancelled');
  select count(*) into n_today from jsonb_array_elements(v_today_rows) x where x->>'status' <> 'cancelled';

  return jsonb_build_object('today', v_today, 'window_hours', v_window,
    'stats', jsonb_build_object('participants', n_part, 'shifts_today', n_today,
                                'open_items', n_req + n_inv + n_leave + jsonb_array_length(v_reviews)),
    'requests', v_reqs, 'attention', v_att, 'today_rows', v_today_rows);
end; $$;
revoke all on function public.mportal_coord_home() from public, anon;
grant execute on function public.mportal_coord_home() to authenticated;

create or replace function public.mportal_coord_cancel_shift(_shift_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_client uuid;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  select s.client_id into v_client from public.client_shifts s where s.id = _shift_id and s.tenant_id = v.vtenant;
  if v_client is null or not public._mportal_is_my_client(v_client) then raise exception 'visit_not_found'; end if;
  return public._mportal_cancel(_shift_id, 'provider', auth.uid());
end; $$;
revoke all on function public.mportal_coord_cancel_shift(uuid) from public, anon;
grant execute on function public.mportal_coord_cancel_shift(uuid) to authenticated;

create or replace function public.mportal_coord_caseload()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_uid uuid := auth.uid(); v_today date;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_today := (now() at time zone public.tenant_tz(v.vtenant))::date;
  return (select coalesce(jsonb_agg(x order by x->>'next_date' nulls last, x->>'next_start', x->>'name'), '[]'::jsonb) from (
    select jsonb_build_object(
      'id', c.id, 'name', c.name, 'segment', c.segment, 'funding', public._mportal_funding(c.id),
      'next_date', nx.shift_date, 'next_start', nx.start_time, 'next_worker', nx.full_name,
      'plan_end', (select cp.plan_end_date from public.care_plans cp where cp.client_id = c.id and cp.status = 'active' order by cp.plan_start_date desc nulls last limit 1),
      'onboarding', not exists (select 1 from public.service_agreements sa where sa.client_id = c.id and sa.signed_at is not null),
      'has_update', exists (select 1 from public.client_notes cn where cn.client_id = c.id and cn.note_type = 'progress'
                              and cn.shift_id is not null and cn.quality_reviewed_at is null and cn.created_at > now() - interval '14 days')) as x
      from public.clients c
      left join lateral (select s.shift_date, s.start_time, e.full_name from public.client_shifts s
                           left join public.employees e on e.id = s.employee_id
                          where s.client_id = c.id and s.shift_date >= v_today and s.status in ('scheduled', 'approved')
                          order by s.shift_date, s.start_time limit 1) nx on true
     where c.id in (select public._mportal_caseload(v_uid))) q);
end; $$;
revoke all on function public.mportal_coord_caseload() from public, anon;
grant execute on function public.mportal_coord_caseload() to authenticated;

create or replace function public.mportal_coord_case(_client_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; c record; v_update jsonb; v_notes jsonb; v_docs jsonb;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if not public._mportal_is_my_client(_client_id) then raise exception 'not_in_caseload'; end if;
  select cl.id, cl.name, cl.segment, cl.date_of_birth, cl.primary_disability, cl.ndis_number_mask, cl.aged_care_number_mask, cl.city
    into c from public.clients cl where cl.id = _client_id;
  -- The latest visit note not yet reviewed: shown as a suggested update from services provided.
  select jsonb_build_object('note_id', n.id, 'date', s.shift_date, 'service', coalesce(nullif(btrim(s.service_type), ''), 'Support'),
                            'worker', e.full_name, 'text', n.content)
    into v_update
    from public.client_notes n left join public.client_shifts s on s.id = n.shift_id left join public.employees e on e.id = s.employee_id
   where n.client_id = _client_id and n.note_type = 'progress' and n.shift_id is not null and n.quality_reviewed_at is null
     and n.created_at > now() - interval '14 days'
   order by n.created_at desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'text', n.content, 'at', n.created_at, 'type', n.note_type,
                                               'mine', n.author_id = auth.uid()::text) order by n.created_at desc), '[]'::jsonb)
    into v_notes
    from (select * from public.client_notes cn
           where cn.client_id = _client_id and cn.note_type <> 'progress' order by cn.created_at desc limit 30) n;
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.file_name, 'path', d.file_path, 'at', d.created_at,
                                               'by', case when d.uploaded_by ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                                          then (public._mportal_person(d.uploaded_by::uuid, v.vtenant)).pname end,
                                               'type', d.document_type) order by d.created_at desc), '[]'::jsonb)
    into v_docs
    from (select * from public.client_documents cd
           where cd.client_id = _client_id and cd.status <> 'requested' order by cd.created_at desc limit 30) d;
  return jsonb_build_object('id', c.id, 'name', c.name, 'segment', c.segment, 'funding', public._mportal_funding(c.id),
    'age', case when c.date_of_birth is not null then extract(year from age(c.date_of_birth))::int end,
    'disability', c.primary_disability, 'number', coalesce(c.ndis_number_mask, c.aged_care_number_mask), 'city', c.city,
    'update', v_update, 'notes', v_notes, 'documents', v_docs);
end; $$;
revoke all on function public.mportal_coord_case(uuid) from public, anon;
grant execute on function public.mportal_coord_case(uuid) to authenticated;

create or replace function public.mportal_coord_add_note(_client_id uuid, _text text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_id uuid;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if not public._mportal_is_my_client(_client_id) then raise exception 'not_in_caseload'; end if;
  if length(btrim(coalesce(_text, ''))) = 0 then raise exception 'empty_note'; end if;
  if length(_text) > 4000 then raise exception 'note_too_long'; end if;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content)
  values (v.vtenant, _client_id, auth.uid()::text, 'general', btrim(_text)) returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.mportal_coord_add_note(uuid, text) from public, anon;
grant execute on function public.mportal_coord_add_note(uuid, text) to authenticated;

-- Only the coordinator's own case notes can be deleted from the phone.
create or replace function public.mportal_coord_delete_note(_note_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; n record;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  select * into n from public.client_notes where id = _note_id;
  if n.id is null or not public._mportal_is_my_client(n.client_id) then raise exception 'note_not_found'; end if;
  if n.author_id is distinct from auth.uid()::text or n.note_type = 'progress' then raise exception 'not_your_note'; end if;
  delete from public.client_notes where id = _note_id;
end; $$;
revoke all on function public.mportal_coord_delete_note(uuid) from public, anon;
grant execute on function public.mportal_coord_delete_note(uuid) to authenticated;

-- Sign off a visit note: 'satisfied' (optionally copying it into the case record) or 'dismissed'.
create or replace function public.mportal_coord_review_note(_note_id uuid, _verdict text, _save_to_record boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; n record; v_new uuid;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if _verdict not in ('satisfied', 'dismissed') then raise exception 'invalid_verdict'; end if;
  select cn.*, s.shift_date, s.service_type into n from public.client_notes cn left join public.client_shifts s on s.id = cn.shift_id
   where cn.id = _note_id;
  if n.id is null or n.note_type <> 'progress' or not public._mportal_is_my_client(n.client_id) then raise exception 'note_not_found'; end if;
  if n.quality_reviewed_at is not null then raise exception 'already_reviewed'; end if;
  update public.client_notes set quality_verdict = _verdict, quality_reviewed_by = auth.uid(), quality_reviewed_at = now()
   where id = _note_id;
  if _save_to_record and _verdict = 'satisfied' then
    insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, shift_id)
    values (n.tenant_id, n.client_id, auth.uid()::text, 'general',
            'From services provided (' || coalesce(n.service_type, 'visit') || ', ' || to_char(n.shift_date, 'DD Mon') || ', reviewed): '
              || left(split_part(n.content, e'\n\nWellbeing:', 1), 600), n.shift_id)
    returning id into v_new;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.vtenant, auth.uid(), 'mportal_note_' || _verdict, 'client_note', _note_id, jsonb_build_object('saved_note', v_new));
  return jsonb_build_object('verdict', _verdict, 'saved_note', v_new);
end; $$;
revoke all on function public.mportal_coord_review_note(uuid, text, boolean) from public, anon;
grant execute on function public.mportal_coord_review_note(uuid, text, boolean) to authenticated;

-- File a document (uploaded to storage by the phone) against a participant in the caseload.
create or replace function public.mportal_coord_file_document(_client_id uuid, _file_name text, _path text, _size integer, _mime text, _type text default 'general')
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_id uuid;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if not public._mportal_is_my_client(_client_id) then raise exception 'not_in_caseload'; end if;
  if _path is null or _path not like 'client-docs/' || v.vtenant::text || '/' || _client_id::text || '/%' then raise exception 'invalid_path'; end if;
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, file_size, mime_type, document_type, status, uploaded_by)
  values (v.vtenant, _client_id, left(coalesce(nullif(btrim(_file_name), ''), 'Document'), 200), _path, _size, _mime,
          coalesce(nullif(btrim(_type), ''), 'general'), 'uploaded', auth.uid()::text)
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.mportal_coord_file_document(uuid, text, text, integer, text, text) from public, anon;
grant execute on function public.mportal_coord_file_document(uuid, text, text, integer, text, text) to authenticated;

create or replace function public.mportal_coord_approvals()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_uid uuid := auth.uid(); v_today date; v_pending jsonb; v_done jsonb;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_today := (now() at time zone public.tenant_tz(v.vtenant))::date;
  select jsonb_build_object(
    'reviews', public._mportal_reviews(v_uid),
    'requests', (select coalesce(jsonb_agg(public._mportal_request_json(r) || jsonb_build_object('client', c.name,
                          'funds_left', (select round(sum(coalesce(fb.allocated_amount, 0) - coalesce(fb.spent_amount, 0) - coalesce(fb.committed_amount, 0)), 2)
                                           from public.funding_buckets fb where fb.client_id = r.client_id and fb.is_active
                                            and fb.category_name = r.payload->>'service'))
                          order by r.created_at), '[]'::jsonb)
                   from public.portal_requests r join public.clients c on c.id = r.client_id
                  where r.client_id in (select public._mportal_caseload(v_uid)) and r.request_type = 'service' and r.status = 'pending'),
    'invoices', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'number', i.invoice_number, 'client', c.name, 'total', i.total,
                          'notes', i.notes) order by i.updated_at), '[]'::jsonb)
                   from public.invoices i join public.clients c on c.id = public._invoice_client(i.source_type, i.source_id)
                  where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text = 'disputed'
                    and c.id in (select public._mportal_caseload(v_uid))),
    'leave', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'worker', e.full_name, 'type', l.type::text,
                        'start', l.start_date, 'end', l.end_date, 'reason', l.reason) order by l.start_date), '[]'::jsonb)
                from public.leave_requests l join public.employees e on e.id = l.employee_id
               where l.tenant_id = v.vtenant and l.status = 'pending'
                 and exists (select 1 from public.client_shifts s where s.employee_id = l.employee_id
                              and s.client_id in (select public._mportal_caseload(v_uid)) and s.shift_date between v_today - 30 and v_today + 30)))
    into v_pending;

  select coalesce(jsonb_agg(x order by x->>'at' desc), '[]'::jsonb) into v_done from (
    select jsonb_build_object('kind', 'review', 'title', 'Visit — ' || c.name || ' · ' || coalesce(nullif(btrim(s.service_type), ''), 'Support'),
             'sub', to_char(s.shift_date, 'Dy DD Mon') || ' · note ' || n.quality_verdict, 'tag', initcap(n.quality_verdict),
             'route', public._billing_route(s.client_id), 'at', n.quality_reviewed_at) as x
      from public.client_notes n join public.client_shifts s on s.id = n.shift_id join public.clients c on c.id = n.client_id
     where n.quality_reviewed_by = v_uid and n.quality_reviewed_at > now() - interval '7 days' and n.note_type = 'progress'
    union all
    select jsonb_build_object('kind', 'request', 'title', 'Extra service — ' || c.name,
             'sub', coalesce(r.payload->>'service', 'Service') || ' · ' || coalesce(to_char((r.payload->>'date')::date, 'Dy DD Mon'), ''),
             'tag', case r.status when 'rejected' then 'Declined' else 'Approved' end, 'at', r.reviewed_at)
      from public.portal_requests r join public.clients c on c.id = r.client_id
     where r.reviewed_by = v_uid and r.reviewed_at > now() - interval '7 days' and r.request_type = 'service'
    union all
    select jsonb_build_object('kind', 'leave', 'title', 'Leave — ' || e.full_name,
             'sub', initcap(l.type::text) || ' · ' || to_char(l.start_date, 'DD Mon') || ' – ' || to_char(l.end_date, 'DD Mon'),
             'tag', initcap(l.status::text), 'at', l.updated_at)
      from public.leave_requests l join public.employees e on e.id = l.employee_id
     where l.reviewed_by = v_uid and l.updated_at > now() - interval '7 days' and l.status in ('approved', 'rejected')
    union all
    select jsonb_build_object('kind', 'invoice', 'title', 'Invoice ' || i.invoice_number || ' — query resolved',
             'sub', 'Released for payment', 'tag', 'Released', 'at', al.created_at)
      from public.audit_logs al join public.invoices i on i.id = al.entity_id
     where al.user_id = v_uid and al.action = 'mportal_invoice_resolved' and al.created_at > now() - interval '7 days'
  ) q;
  return v_pending || jsonb_build_object('done', v_done);
end; $$;
revoke all on function public.mportal_coord_approvals() from public, anon;
grant execute on function public.mportal_coord_approvals() to authenticated;

-- Approve (→ a shift is created and offered to the best match) or decline an extra service request.
create or replace function public.mportal_coord_decide_request(_request_id uuid, _approve boolean, _note text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; r public.portal_requests; v_shift uuid; v_emp uuid; v_worker text; c record;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  select * into r from public.portal_requests where id = _request_id for update;
  if r.id is null or r.request_type <> 'service' or not public._mportal_is_my_client(r.client_id) then raise exception 'request_not_found'; end if;
  if r.status <> 'pending' then raise exception 'request_closed'; end if;
  select cl.name, cl.segment into c from public.clients cl where cl.id = r.client_id;
  if not _approve then
    if length(btrim(coalesce(_note, ''))) = 0 then raise exception 'note_required'; end if;
    update public.portal_requests set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), review_notes = btrim(_note)
     where id = r.id;
    perform public._mportal_notify_client_side(r.tenant_id, r.client_id, 'Your request was not approved',
      coalesce(r.payload->>'service', 'Your request') || ' — ' || btrim(_note), 'warning');
    select * into r from public.portal_requests where id = _request_id;
    return public._mportal_request_json(r);
  end if;
  if (r.payload->>'date')::date <= (now() at time zone public.tenant_tz(r.tenant_id))::date then raise exception 'request_date_passed'; end if;

  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, service_type, segment, title, created_by)
  values (r.tenant_id, r.client_id, (r.payload->>'date')::date, (r.payload->>'start')::time, (r.payload->>'end')::time,
          'scheduled', r.payload->>'service', coalesce(c.segment, 'ndis'), r.payload->>'service', auth.uid()::text)
  returning id into v_shift;
  update public.portal_requests
     set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(), review_notes = nullif(btrim(_note), ''),
         payload = payload || jsonb_build_object('shift_id', v_shift)
   where id = r.id;
  v_emp := public._mportal_offer_next(v_shift, auth.uid());
  select e.full_name into v_worker from public.employees e where e.id = v_emp;
  perform public._mportal_notify_client_side(r.tenant_id, r.client_id, 'Your request was approved',
    coalesce(r.payload->>'service', 'Your request') || case when v_worker is not null then ' — offered to ' || v_worker || ', awaiting their confirmation.'
                                                             else ' — we are finding a worker.' end, 'success');
  select * into r from public.portal_requests where id = _request_id;
  return public._mportal_request_json(r);
end; $$;
revoke all on function public.mportal_coord_decide_request(uuid, boolean, text) from public, anon;
grant execute on function public.mportal_coord_decide_request(uuid, boolean, text) to authenticated;

-- A queried invoice: resolve the query and release it (back to sent).
create or replace function public.mportal_coord_resolve_invoice(_invoice_id uuid, _note text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; i public.invoices; v_client uuid;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  select * into i from public.invoices where id = _invoice_id for update;
  v_client := public._invoice_client(i.source_type, i.source_id);
  if i.id is null or i.tenant_id <> v.vtenant or v_client is null or not public._mportal_is_my_client(v_client) then raise exception 'invoice_not_found'; end if;
  if i.status::text <> 'disputed' then raise exception 'invoice_not_queried'; end if;
  update public.invoices set status = 'sent',
         notes = concat_ws(e'\n', notes, 'Query resolved by ' || coalesce(v.vname, 'the coordinator') || coalesce(': ' || nullif(btrim(_note), ''), '')),
         updated_at = now()
   where id = i.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.vtenant, auth.uid(), 'mportal_invoice_resolved', 'invoice', i.id, jsonb_build_object('note', _note));
  perform public._mportal_notify_client_side(v.vtenant, v_client, 'Invoice query resolved',
    i.invoice_number || coalesce(' — ' || nullif(btrim(_note), ''), '') || '. It is ready for your approval again.', 'info');
  return jsonb_build_object('status', 'sent');
end; $$;
revoke all on function public.mportal_coord_resolve_invoice(uuid, text) from public, anon;
grant execute on function public.mportal_coord_resolve_invoice(uuid, text) to authenticated;

create or replace function public.mportal_coord_threads()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_uid uuid := auth.uid();
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  return (select coalesce(jsonb_agg(x order by x->>'at' desc), '[]'::jsonb) from (
    select jsonb_build_object('id', t.id, 'title', t.title,
             'name', (public._mportal_person(o.user_id, v.vtenant)).pname, 'role', (public._mportal_person(o.user_id, v.vtenant)).prole,
             'last', (select public._msg_decode(m.encrypted_content) from public.secure_messages m where m.thread_id = t.id order by m.created_at desc limit 1),
             'at', coalesce((select max(m.created_at) from public.secure_messages m where m.thread_id = t.id), t.created_at),
             'unread', (select count(*) from public.secure_messages m where m.thread_id = t.id and m.sender_id <> v_uid
                          and m.created_at > coalesce(p.last_read_at, 'epoch'::timestamptz))) as x
      from public.thread_participants p
      join public.message_threads t on t.id = p.thread_id and t.tenant_id = v.vtenant
      left join lateral (select p2.user_id from public.thread_participants p2 where p2.thread_id = t.id and p2.user_id <> v_uid
                          order by (p2.user_id = t.created_by) desc, p2.joined_at limit 1) o on true
     where p.user_id = v_uid
     order by coalesce((select max(m.created_at) from public.secure_messages m where m.thread_id = t.id), t.created_at) desc
     limit 50) q);
end; $$;
revoke all on function public.mportal_coord_threads() from public, anon;
grant execute on function public.mportal_coord_threads() to authenticated;

create or replace function public.mportal_coord_thread(_thread_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if not exists (select 1 from public.thread_participants p join public.message_threads t on t.id = p.thread_id
                  where p.thread_id = _thread_id and p.user_id = auth.uid() and t.tenant_id = v.vtenant) then
    raise exception 'not_a_participant';
  end if;
  update public.thread_participants set last_read_at = now() where thread_id = _thread_id and user_id = auth.uid();
  return jsonb_build_object('thread_id', _thread_id, 'messages', public._mportal_thread_messages(_thread_id, auth.uid(), v.vtenant));
end; $$;
revoke all on function public.mportal_coord_thread(uuid) from public, anon;
grant execute on function public.mportal_coord_thread(uuid) to authenticated;

-- Onboard a participant from the phone: the record is created in the coordinator's organisation
-- and placed on their caseload; the service agreement and consents follow in the workspace.
create or replace function public.mportal_coord_onboard(_name text, _funding text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_id uuid;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if _funding not in ('NDIS', 'Support at Home', 'CHSP') then raise exception 'invalid_funding'; end if;
  if length(btrim(coalesce(_name, ''))) < 2 then raise exception 'name_required'; end if;
  insert into public.clients (tenant_id, name, segment, status, created_by, metadata)
  values (v.vtenant, btrim(_name), case _funding when 'NDIS' then 'ndis' else 'aged_care' end, 'active', auth.uid()::text,
          jsonb_build_object('program', _funding, 'onboarded_via', 'coordinator_mobile'))
  returning id into v_id;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v.vtenant, auth.uid(), v_id, true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.vtenant, auth.uid(), 'mportal_client_onboarded', 'client', v_id, jsonb_build_object('funding', _funding));
  return v_id;
end; $$;
revoke all on function public.mportal_coord_onboard(text, text) from public, anon;
grant execute on function public.mportal_coord_onboard(text, text) to authenticated;

-- Import participants from another system's export (a CSV the phone parses into name + funding
-- rows). Each new name is onboarded like mportal_coord_onboard; a name already in the coordinator's
-- organisation is skipped rather than duplicated. Returns what happened to every row.
create or replace function public.mportal_coord_import(_rows jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; r jsonb; v_name text; v_funding text; v_id uuid; v_added int := 0; v_skipped jsonb := '[]'::jsonb;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if _rows is null or jsonb_typeof(_rows) <> 'array' or jsonb_array_length(_rows) = 0 then raise exception 'nothing_to_import'; end if;
  if jsonb_array_length(_rows) > 200 then raise exception 'too_many_rows'; end if;
  for r in select * from jsonb_array_elements(_rows) loop
    v_name := btrim(coalesce(r->>'name', ''));
    v_funding := coalesce(nullif(btrim(r->>'funding'), ''), 'NDIS');
    if length(v_name) < 2 then
      v_skipped := v_skipped || jsonb_build_object('name', v_name, 'reason', 'name_required'); continue;
    end if;
    if v_funding not in ('NDIS', 'Support at Home', 'CHSP') then
      v_skipped := v_skipped || jsonb_build_object('name', v_name, 'reason', 'invalid_funding'); continue;
    end if;
    if exists (select 1 from public.clients cl where cl.tenant_id = v.vtenant and cl.deleted_at is null
                and lower(btrim(cl.name)) = lower(v_name)) then
      v_skipped := v_skipped || jsonb_build_object('name', v_name, 'reason', 'already_exists'); continue;
    end if;
    insert into public.clients (tenant_id, name, segment, status, created_by, metadata)
    values (v.vtenant, v_name, case v_funding when 'NDIS' then 'ndis' else 'aged_care' end, 'active', auth.uid()::text,
            jsonb_build_object('program', v_funding, 'onboarded_via', 'coordinator_mobile_import'))
    returning id into v_id;
    insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v.vtenant, auth.uid(), v_id, true);
    v_added := v_added + 1;
  end loop;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.vtenant, auth.uid(), 'mportal_caseload_imported', 'client', null,
          jsonb_build_object('added', v_added, 'skipped', jsonb_array_length(v_skipped)));
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end; $$;
revoke all on function public.mportal_coord_import(jsonb) from public, anon;
grant execute on function public.mportal_coord_import(jsonb) to authenticated;
