-- Tenant Admin / PRTCAS workspace to the Desktop design.
--
--  1. is_prtcas_operator(): the ONE definition of "PRTCAS platform admin" — a platform_admin, or a
--     company_admin of the PRTCAS umbrella tenant (tenants.is_platform). Every PRTCAS-only section in
--     the design's restricted list (PRTCAS Approvals, Access & roles, Audit log, Audit reports,
--     Regulatory notices, NDIS Providers, ROI & telemetry, Monitoring, AI & automations) is served by
--     functions that check it — tenant admins cannot reach the data even with a hand-typed URL.
--  2. Platform policy: dual-factor override (second Tier 2 approver + MFA) for payment releases.
--  3. Restricted payments (tenant-visible): payees under restriction; payment batches refuse them;
--     release takes a request and a SECOND Tier 2 approver at MFA level while dual-factor is on.
--  4. Reportable incidents: create_reportable_incident() records the incident; the existing routing
--     triggers start the Commission notice clock and the regulatory-notification row.
--  5. White-label: set_tenant_branding() (name + logo); verified status from tenant_registrations.
--  6. AI & automations training register (PRTCAS-only): train / review / excluded, supervised hours,
--     the 5,000 h auto-act minimum and the +10,000 h penalty for an auto-act mistake.
--  7. Platform regulatory notices (PRTCAS-only): record, then acknowledge once actioned.
--  8. PRTCAS audit log reader, audit evidence pack, ROI & telemetry, access overview.
--  9. admin_nav_badges(): the sidebar counts.

-- ── 1. who is PRTCAS ────────────────────────────────────────────────────────────────────────────
create or replace function public.is_prtcas_operator(_uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select _uid is not null and (
    public.has_role(_uid, 'platform_admin'::app_role)
    or (public.has_role(_uid, 'company_admin'::app_role)
        and exists (select 1 from public.tenants t
                     where t.id = public.get_user_tenant_id(_uid) and t.is_platform is true)));
$$;
revoke all on function public.is_prtcas_operator(uuid) from public, anon;
grant execute on function public.is_prtcas_operator(uuid) to authenticated;

create or replace function public._require_prtcas()
returns uuid language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if not public.is_prtcas_operator(v_uid) then
    raise exception 'prtcas_only' using errcode = '42501';
  end if;
  return v_uid;
end; $$;
revoke all on function public._require_prtcas() from public, anon, authenticated;

create or replace function public._is_aal2()
returns boolean language sql stable set search_path to 'public', 'pg_catalog' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', '') = 'aal2';
$$;
revoke all on function public._is_aal2() from public, anon, authenticated;

-- ── 2. platform policies ────────────────────────────────────────────────────────────────────────
create table if not exists public.platform_policies (
  key text primary key,
  value jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.platform_policies enable row level security;
revoke all on public.platform_policies from anon, authenticated;
insert into public.platform_policies (key, value) values ('dual_factor_override', 'true'::jsonb)
  on conflict (key) do nothing;

create or replace function public._dual_factor_on()
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce((select (p.value)::text = 'true' from public.platform_policies p where p.key = 'dual_factor_override'), true);
$$;
revoke all on function public._dual_factor_on() from public, anon, authenticated;

-- Access & roles (PRTCAS-only): the policy switch, auditor seats and role headcounts.
create or replace function public.prtcas_access_overview()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._require_prtcas();
  return jsonb_build_object(
    'dual_factor', public._dual_factor_on(),
    'auditor_seats', (select count(distinct ur.user_id) from public.user_roles ur where ur.role = 'auditor'::app_role),
    'roles', coalesce((select jsonb_object_agg(x.role, x.n) from (
        select ur.role::text as role, count(distinct ur.user_id) as n from public.user_roles ur group by ur.role) x), '{}'::jsonb));
end; $$;
revoke all on function public.prtcas_access_overview() from public, anon;
grant execute on function public.prtcas_access_overview() to authenticated;

create or replace function public.prtcas_set_dual_factor(_on boolean)
returns boolean language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := public._require_prtcas();
begin
  if _on is null then raise exception 'invalid'; end if;
  -- Turning the safeguard OFF is itself a Tier 2 override: MFA level required.
  if not _on and not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  insert into public.platform_policies (key, value, updated_by, updated_at)
  values ('dual_factor_override', to_jsonb(_on), v_uid, now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  values (public.get_user_tenant_id(v_uid), v_uid, case when _on then 'dual_factor_enabled' else 'dual_factor_disabled' end,
          'platform_policies', jsonb_build_object('key', 'dual_factor_override', 'value', _on));
  return _on;
end; $$;
revoke all on function public.prtcas_set_dual_factor(boolean) from public, anon;
grant execute on function public.prtcas_set_dual_factor(boolean) to authenticated;

-- ── 3. restricted payments ──────────────────────────────────────────────────────────────────────
create table if not exists public.payment_restrictions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  payee_name text not null check (length(btrim(payee_name)) > 0),
  payee_abn text check (payee_abn is null or payee_abn ~ '^[0-9]{11}$'),
  reason text not null check (length(btrim(reason)) > 0),
  status text not null default 'restricted' check (status in ('restricted', 'release_requested', 'cleared')),
  restricted_by uuid,
  restricted_at timestamptz not null default now(),
  release_requested_by uuid,
  release_requested_at timestamptz,
  release_note text,
  cleared_by uuid,
  cleared_at timestamptz,
  updated_at timestamptz not null default now()
);
create unique index if not exists payment_restrictions_live_abn_uidx
  on public.payment_restrictions (tenant_id, payee_abn) where status <> 'cleared' and payee_abn is not null;
create index if not exists payment_restrictions_tenant_idx on public.payment_restrictions (tenant_id, status);
alter table public.payment_restrictions enable row level security;
revoke all on public.payment_restrictions from anon, authenticated;
grant select on public.payment_restrictions to authenticated;
drop policy if exists payment_restrictions_staff_read on public.payment_restrictions;
create policy payment_restrictions_staff_read on public.payment_restrictions for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));

create or replace function public.payee_is_restricted(_tenant uuid, _abn text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(nullif(regexp_replace(coalesce(_abn, ''), '\D', '', 'g'), ''), null) is not null
     and exists (select 1 from public.payment_restrictions pr
                  where pr.tenant_id = _tenant and pr.status <> 'cleared'
                    and pr.payee_abn = regexp_replace(_abn, '\D', '', 'g'));
$$;
revoke all on function public.payee_is_restricted(uuid, text) from public, anon, authenticated;

-- Nothing is paid to a restricted payee: a plan-manager payment batch refuses the line.
create or replace function public.tg_block_restricted_payee()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if not coalesce(new.cancelled, false) and public.payee_is_restricted(new.tenant_id, new.provider_abn) then
    raise exception 'payee_restricted' using errcode = '23514',
      detail = 'This payee is under payment restriction — release it in Restricted payments first.';
  end if;
  return new;
end; $$;
revoke all on function public.tg_block_restricted_payee() from public, anon, authenticated;
drop trigger if exists trg_block_restricted_payee on public.pm_payment_batch_items;
create trigger trg_block_restricted_payee before insert or update of cancelled, provider_abn
  on public.pm_payment_batch_items for each row execute function public.tg_block_restricted_payee();

create or replace function public.list_payment_restrictions()
returns table(id uuid, payee_name text, payee_abn text, reason text, status text,
              restricted_at timestamptz, restricted_by_name text,
              release_requested_at timestamptz, release_requested_by uuid, release_requested_by_name text, release_note text,
              cleared_at timestamptz, cleared_by_name text,
              held_count integer, held_value numeric, dual_factor boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  return query
  select pr.id, pr.payee_name, pr.payee_abn, pr.reason, pr.status,
         pr.restricted_at, (select p.full_name from public.profiles p where p.id = pr.restricted_by),
         pr.release_requested_at, pr.release_requested_by,
         (select p.full_name from public.profiles p where p.id = pr.release_requested_by), pr.release_note,
         pr.cleared_at, (select p.full_name from public.profiles p where p.id = pr.cleared_by),
         coalesce(h.n, 0)::int, coalesce(h.v, 0)::numeric, public._dual_factor_on()
    from public.payment_restrictions pr
    left join lateral (
      -- invoices from this payee received and not yet in a live payment batch
      select count(*) as n, sum(coalesce(i.total, 0)) as v
        from public.pm_invoice_intake i
       where pr.status <> 'cleared' and pr.payee_abn is not null
         and i.tenant_id = pr.tenant_id
         and regexp_replace(coalesce(i.provider_abn, ''), '\D', '', 'g') = pr.payee_abn
         and i.status <> 'rejected'
         and not exists (select 1 from public.pm_payment_batch_items b
                          where b.invoice_id = i.invoice_id and not coalesce(b.cancelled, false))) h on true
   where pr.tenant_id = v_tenant
   order by (pr.status = 'cleared'), pr.restricted_at desc;
end; $$;
revoke all on function public.list_payment_restrictions() from public, anon;
grant execute on function public.list_payment_restrictions() to authenticated;

create or replace function public.restrict_payee(_payee_name text, _payee_abn text, _reason text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_abn text; v_id uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  v_abn := nullif(regexp_replace(coalesce(_payee_abn, ''), '\D', '', 'g'), '');
  if v_abn is not null and length(v_abn) <> 11 then raise exception 'invalid_abn'; end if;
  if coalesce(btrim(_payee_name), '') = '' or coalesce(btrim(_reason), '') = '' then raise exception 'missing_fields'; end if;
  if v_abn is not null and exists (select 1 from public.payment_restrictions pr
                                    where pr.tenant_id = v_tenant and pr.payee_abn = v_abn and pr.status <> 'cleared') then
    raise exception 'already_restricted';
  end if;
  insert into public.payment_restrictions (tenant_id, payee_name, payee_abn, reason, restricted_by)
  values (v_tenant, btrim(_payee_name), v_abn, btrim(_reason), v_uid) returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'payment_restricted', 'payment_restrictions', v_id,
          jsonb_build_object('payee', btrim(_payee_name), 'abn', v_abn, 'reason', btrim(_reason)));
  return v_id;
end; $$;
revoke all on function public.restrict_payee(text, text, text) from public, anon;
grant execute on function public.restrict_payee(text, text, text) to authenticated;

-- Step 1 of a release. With dual-factor off, one Tier 2 approver at MFA level clears it outright.
create or replace function public.request_payment_release(_id uuid, _note text default null)
returns text language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.payment_restrictions; v_new text;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into r from public.payment_restrictions pr where pr.id = _id for update;
  if r.id is null or r.tenant_id <> public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if r.status <> 'restricted' then raise exception 'not_restricted'; end if;
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if public._dual_factor_on() then
    update public.payment_restrictions pr
       set status = 'release_requested', release_requested_by = v_uid, release_requested_at = now(),
           release_note = nullif(btrim(coalesce(_note, '')), ''), updated_at = now()
     where pr.id = r.id;
    v_new := 'release_requested';
  else
    update public.payment_restrictions pr
       set status = 'cleared', release_requested_by = v_uid, release_requested_at = now(),
           release_note = nullif(btrim(coalesce(_note, '')), ''), cleared_by = v_uid, cleared_at = now(), updated_at = now()
     where pr.id = r.id;
    v_new := 'cleared';
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, case v_new when 'cleared' then 'payment_restriction_cleared' else 'payment_release_requested' end,
          'payment_restrictions', r.id, jsonb_build_object('payee', r.payee_name, 'note', _note, 'dual_factor', public._dual_factor_on()));
  return v_new;
end; $$;
revoke all on function public.request_payment_release(uuid, text) from public, anon;
grant execute on function public.request_payment_release(uuid, text) to authenticated;

-- Step 2: a DIFFERENT Tier 2 approver, at MFA level.
create or replace function public.approve_payment_release(_id uuid)
returns text language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.payment_restrictions;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into r from public.payment_restrictions pr where pr.id = _id for update;
  if r.id is null or r.tenant_id <> public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if r.status <> 'release_requested' then raise exception 'no_release_requested'; end if;
  if r.release_requested_by = v_uid then raise exception 'second_approver_required' using errcode = '42501'; end if;
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  update public.payment_restrictions pr
     set status = 'cleared', cleared_by = v_uid, cleared_at = now(), updated_at = now()
   where pr.id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'payment_restriction_cleared', 'payment_restrictions', r.id,
          jsonb_build_object('payee', r.payee_name, 'requested_by', r.release_requested_by));
  return 'cleared';
end; $$;
revoke all on function public.approve_payment_release(uuid) from public, anon;
grant execute on function public.approve_payment_release(uuid) to authenticated;

-- ── 4. reportable incidents ─────────────────────────────────────────────────────────────────────
create or replace function public.create_reportable_incident(
  _client_id uuid, _category text, _description text,
  _immediate_actions text default null, _became_aware_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_cat public.incident_categories; v_id uuid; i public.incidents; n record;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant) then
    raise exception 'client_not_found';
  end if;
  select * into v_cat from public.incident_categories ic
   where ic.program = 'ndis' and ic.code = _category and ic.is_active and ic.is_reportable;
  if v_cat.id is null then raise exception 'unknown_category'; end if;
  if coalesce(btrim(_description), '') = '' then raise exception 'description_required'; end if;
  if _became_aware_at is not null and _became_aware_at > now() + interval '5 minutes' then
    raise exception 'aware_in_future';
  end if;

  insert into public.incidents (tenant_id, client_id, program, incident_type, category_code, severity, description,
                                immediate_action_taken, reported_at, became_aware_at, notifier_name, source, status)
  values (v_tenant, _client_id, 'ndis', v_cat.code, v_cat.code,
          case when v_cat.priority = 1 then 'critical' else 'high' end,
          btrim(_description), nullif(btrim(coalesce(_immediate_actions, '')), ''), now(),
          coalesce(_became_aware_at, now()),
          (select p.full_name from public.profiles p where p.id = v_uid), 'reportable_incident_builder', 'open')
  returning id into v_id;

  select * into i from public.incidents x where x.id = v_id;
  select rn.id, rn.due_at, rn.notify_within, rn.status into n
    from public.regulatory_notifications rn where rn.incident_id = v_id and rn.kind = 'notify' limit 1;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'reportable_incident_recorded', 'incidents', v_id,
          jsonb_build_object('category', v_cat.code, 'client_id', _client_id, 'notification_id', n.id));
  return jsonb_build_object('incident_id', v_id, 'triage_status', i.triage_status,
    'notification_due_at', coalesce(n.due_at, i.notification_due_at), 'notification_id', n.id,
    'notify_within', n.notify_within, 'priority', v_cat.priority);
end; $$;
revoke all on function public.create_reportable_incident(uuid, text, text, text, timestamptz) from public, anon;
grant execute on function public.create_reportable_incident(uuid, text, text, text, timestamptz) to authenticated;

create or replace function public.list_reportable_incidents(_limit integer default 50)
returns table(incident_id uuid, client_name text, category text, created_at timestamptz,
              notification_id uuid, notification_status text, due_at timestamptz, reference_number text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then return; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  return query
  select x.id, c.name, coalesce(x.category_code, x.incident_type), x.created_at,
         rn.id, rn.status, rn.due_at, rn.reference_number
    from public.incidents x
    join public.clients c on c.id = x.client_id
    left join lateral (select r.id, r.status, r.due_at, r.reference_number from public.regulatory_notifications r
                        where r.incident_id = x.id and r.kind = 'notify' order by r.created_at limit 1) rn on true
   where x.tenant_id = v_tenant and x.program = 'ndis' and x.triage_status <> 'not_required'
   order by x.created_at desc
   limit greatest(1, least(coalesce(_limit, 50), 200));
end; $$;
revoke all on function public.list_reportable_incidents(integer) from public, anon;
grant execute on function public.list_reportable_incidents(integer) to authenticated;

-- ── 5. white-label ──────────────────────────────────────────────────────────────────────────────
create or replace function public.get_tenant_branding()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  return (select jsonb_build_object(
      'name', t.name, 'legal_name', t.legal_name,
      'registration_number', (select r.registration_number from public.tenant_registrations r
                               where r.tenant_id = t.id and r.registration_number is not null
                               order by (r.program = 'ndis') desc, r.created_at limit 1),
      'logo_url', (select nullif(btrim(s.logo_url), '') from public.invoice_settings s where s.tenant_id = t.id),
      'brand_color', (select nullif(btrim(s.brand_color), '') from public.invoice_settings s where s.tenant_id = t.id),
      'verified', exists (select 1 from public.tenant_registrations r
                           where r.tenant_id = t.id and r.status = 'registered' and r.verified_at is not null)
                  or coalesce(t.is_platform, false))
    from public.tenants t where t.id = v_tenant);
end; $$;
revoke all on function public.get_tenant_branding() from public, anon;
grant execute on function public.get_tenant_branding() to authenticated;

create or replace function public.set_tenant_branding(_name text, _logo_url text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_name text := btrim(coalesce(_name, ''));
begin
  if v_uid is null or not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no_tenant'; end if;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'invalid_name'; end if;
  if _logo_url is not null and btrim(_logo_url) <> '' and btrim(_logo_url) !~ '^https://' then raise exception 'invalid_logo_url'; end if;
  update public.tenants t set name = v_name, updated_at = now() where t.id = v_tenant;
  insert into public.invoice_settings (tenant_id, logo_url, company_name)
  values (v_tenant, nullif(btrim(coalesce(_logo_url, '')), ''), v_name)
  on conflict (tenant_id) do update set logo_url = excluded.logo_url, updated_at = now();
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'branding_updated', 'tenants', v_tenant,
          jsonb_build_object('name', v_name, 'logo', nullif(btrim(coalesce(_logo_url, '')), '') is not null));
  return public.get_tenant_branding();
end; $$;
revoke all on function public.set_tenant_branding(text, text) from public, anon;
grant execute on function public.set_tenant_branding(text, text) to authenticated;

-- ── 6. AI & automations training register (PRTCAS-only) ─────────────────────────────────────────
create table if not exists public.ai_automation_register (
  key text primary key,
  name text not null,
  tier text not null check (tier in ('train', 'review', 'excluded')),
  feedback_flow text,               -- ai_extraction_feedback.flow that measures it, when one exists
  sort integer not null default 0,
  supervised_hours numeric(10,1) not null default 0 check (supervised_hours >= 0),
  required_hours numeric(10,1) not null default 5000 check (required_hours >= 5000),
  mistakes integer not null default 0,
  last_mistake_at timestamptz,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  check (tier <> 'excluded' or supervised_hours = 0)
);
alter table public.ai_automation_register enable row level security;
revoke all on public.ai_automation_register from anon, authenticated;

create table if not exists public.ai_supervision_log (
  id uuid primary key default gen_random_uuid(),
  automation_key text not null references public.ai_automation_register(key),
  kind text not null check (kind in ('hours', 'mistake')),
  hours numeric(10,1),
  note text,
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table public.ai_supervision_log enable row level security;
revoke all on public.ai_supervision_log from anon, authenticated;

insert into public.ai_automation_register (key, name, tier, feedback_flow, sort) values
  ('claims_validation', 'Claims validation (price caps, bookings)', 'train', null, 10),
  ('invoice_ocr', 'Invoice OCR & extraction', 'train', null, 20),
  ('note_drafting', 'Progress-note drafting & wellbeing prefill', 'train', 'note_quality', 30),
  ('case_updates', 'Case-record updates from services', 'train', null, 40),
  ('shift_matching', 'Shift allocation & matching', 'train', null, 50),
  ('roster_schads', 'Roster SCHADS validation', 'train', null, 60),
  ('care_plan_intake', 'Care-plan intake & automation chain', 'train', 'care_plan_extraction', 70),
  ('document_watch', 'Document watch & expiry filing', 'train', 'compliance_mapping', 80),
  ('invoice_generation', 'Invoice generation & billing runs', 'train', null, 90),
  ('cancellation_payroll', 'Cancellation & payroll rules (48 h, SCHADS)', 'train', null, 100),
  ('workforce_insights', 'Workforce insights (declines & cancellations)', 'train', null, 110),
  ('billing_intelligence', 'Billing intelligence (anomalies & revenue gaps)', 'train', null, 120),
  ('onboarding_extraction', 'Onboarding extraction (care plans & summaries)', 'train', 'onboarding_client', 130),
  ('handover_summaries', 'Client handover summaries', 'train', null, 140),
  ('care_signals', 'Care signals (form scanning & note completeness)', 'train', null, 150),
  ('reminder_generation', 'Reminder generation (email & SMS)', 'train', null, 160),
  ('form_generation', 'Custom form generation', 'train', null, 170),
  ('crm', 'CRM & referral pipeline', 'review', null, 210),
  ('projects', 'Projects', 'review', null, 220),
  ('fleet', 'Fleet', 'review', null, 230),
  ('supplies', 'Supplies & inventory', 'review', null, 240),
  ('campaigns', 'Email, SMS & social campaigns', 'review', null, 250),
  ('team_chat', 'Team chat', 'review', null, 260),
  ('sales_agent', 'Sales agent', 'review', 'sales_agent', 270),
  ('bank_payroll_accounts', 'Bank details & payroll accounts', 'excluded', null, 310),
  ('mfa_profile_changes', 'MFA & profile changes', 'excluded', null, 320),
  ('restricted_payments', 'Restricted payments', 'excluded', null, 330),
  ('api_keys', 'API keys', 'excluded', null, 340),
  ('webhooks_config', 'Webhooks configuration', 'excluded', null, 350),
  ('sso', 'SSO configuration', 'excluded', null, 360),
  ('access_roles', 'Access roles', 'excluded', null, 370),
  ('auditor_views', 'Tier 1 auditor views', 'excluded', null, 380),
  ('audit_log', 'Audit log', 'excluded', null, 390)
on conflict (key) do nothing;

-- Confidence is measured, never typed in: the approval rate of human verdicts on the flow's
-- suggestions across the network. No verdicts → null ("not measured yet").
create or replace function public.prtcas_ai_register()
returns table(key text, name text, tier text, sort integer, supervised_hours numeric, required_hours numeric,
              mistakes integer, last_mistake_at timestamptz, samples bigint, confidence numeric,
              auto_act_eligible boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._require_prtcas();
  return query
  select r.key, r.name, r.tier, r.sort, r.supervised_hours, r.required_hours, r.mistakes, r.last_mistake_at,
         coalesce(f.n, 0), f.conf,
         (r.tier = 'train' and r.supervised_hours >= r.required_hours and f.conf = 100) as auto_act_eligible
    from public.ai_automation_register r
    left join lateral (
      select count(*) as n,
             case when count(*) > 0 then round(100.0 * count(*) filter (where fb.action in ('approved', 'auto_approved')) / count(*), 1) end as conf
        from public.ai_extraction_feedback fb
       where r.feedback_flow is not null and fb.flow = r.feedback_flow
         and fb.action in ('approved', 'auto_approved', 'rejected', 'corrected')) f on true
   order by r.sort;
end; $$;
revoke all on function public.prtcas_ai_register() from public, anon;
grant execute on function public.prtcas_ai_register() to authenticated;

create or replace function public.prtcas_ai_log_supervised_hours(_key text, _hours numeric, _note text default null)
returns numeric language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := public._require_prtcas(); r public.ai_automation_register; v_total numeric;
begin
  select * into r from public.ai_automation_register a where a.key = _key for update;
  if r.key is null then raise exception 'unknown_automation'; end if;
  if r.tier = 'excluded' then raise exception 'excluded_from_training'; end if;
  if _hours is null or _hours <= 0 or _hours > 1000 then raise exception 'invalid_hours'; end if;
  update public.ai_automation_register a
     set supervised_hours = a.supervised_hours + round(_hours, 1), updated_by = v_uid, updated_at = now()
   where a.key = r.key returning a.supervised_hours into v_total;
  insert into public.ai_supervision_log (automation_key, kind, hours, note, created_by)
  values (r.key, 'hours', round(_hours, 1), nullif(btrim(coalesce(_note, '')), ''), v_uid);
  return v_total;
end; $$;
revoke all on function public.prtcas_ai_log_supervised_hours(text, numeric, text) from public, anon;
grant execute on function public.prtcas_ai_log_supervised_hours(text, numeric, text) to authenticated;

-- An auto-act mistake sends the automation back to act-with-approval for a further 10,000 h.
create or replace function public.prtcas_ai_record_mistake(_key text, _note text)
returns numeric language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := public._require_prtcas(); r public.ai_automation_register; v_req numeric;
begin
  select * into r from public.ai_automation_register a where a.key = _key for update;
  if r.key is null then raise exception 'unknown_automation'; end if;
  if r.tier <> 'train' then raise exception 'not_a_trained_automation'; end if;
  if coalesce(btrim(_note), '') = '' then raise exception 'note_required'; end if;
  update public.ai_automation_register a
     set required_hours = greatest(a.required_hours, a.supervised_hours + 10000), mistakes = a.mistakes + 1,
         last_mistake_at = now(), updated_by = v_uid, updated_at = now()
   where a.key = r.key returning a.required_hours into v_req;
  insert into public.ai_supervision_log (automation_key, kind, note, created_by)
  values (r.key, 'mistake', btrim(_note), v_uid);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  values (public.get_user_tenant_id(v_uid), v_uid, 'ai_auto_act_mistake', 'ai_automation_register',
          jsonb_build_object('key', r.key, 'required_hours', v_req, 'note', btrim(_note)));
  return v_req;
end; $$;
revoke all on function public.prtcas_ai_record_mistake(text, text) from public, anon;
grant execute on function public.prtcas_ai_record_mistake(text, text) to authenticated;

-- What is staged for a human right now, network-wide (reviewed in each tenant, not here).
create or replace function public.prtcas_ai_staged_overview()
returns table(kind text, pending bigint, oldest timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._require_prtcas();
  return query
  select 'care_plan_review'::text, count(*), min(cp.created_at) from public.care_plans cp where cp.review_status = 'pending_review'
  union all
  select 'invoice_extraction'::text, count(*), min(i.created_at) from public.pm_invoice_intake i where i.status = 'extracted';
end; $$;
revoke all on function public.prtcas_ai_staged_overview() from public, anon;
grant execute on function public.prtcas_ai_staged_overview() to authenticated;

-- ── 7. platform regulatory notices (PRTCAS-only) ────────────────────────────────────────────────
create table if not exists public.platform_regulatory_notices (
  id uuid primary key default gen_random_uuid(),
  source text not null check (length(btrim(source)) > 0),
  effective_on date,
  title text not null check (length(btrim(title)) > 0),
  detail text,
  status text not null default 'open' check (status in ('open', 'in_progress', 'acknowledged')),
  created_by uuid,
  created_at timestamptz not null default now(),
  acknowledged_by uuid,
  acknowledged_at timestamptz
);
alter table public.platform_regulatory_notices enable row level security;
revoke all on public.platform_regulatory_notices from anon, authenticated;
grant select on public.platform_regulatory_notices to authenticated;
drop policy if exists platform_regulatory_notices_prtcas on public.platform_regulatory_notices;
create policy platform_regulatory_notices_prtcas on public.platform_regulatory_notices for select to authenticated
  using (public.is_prtcas_operator(auth.uid()));

create or replace function public.prtcas_add_regulatory_notice(_source text, _effective_on date, _title text, _detail text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := public._require_prtcas(); v_id uuid;
begin
  if coalesce(btrim(_source), '') = '' or coalesce(btrim(_title), '') = '' then raise exception 'missing_fields'; end if;
  insert into public.platform_regulatory_notices (source, effective_on, title, detail, created_by)
  values (btrim(_source), _effective_on, btrim(_title), nullif(btrim(coalesce(_detail, '')), ''), v_uid) returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.prtcas_add_regulatory_notice(text, date, text, text) from public, anon;
grant execute on function public.prtcas_add_regulatory_notice(text, date, text, text) to authenticated;

create or replace function public.prtcas_set_regulatory_notice_status(_id uuid, _status text)
returns text language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := public._require_prtcas(); r public.platform_regulatory_notices;
begin
  if _status not in ('in_progress', 'acknowledged') then raise exception 'invalid_status'; end if;
  select * into r from public.platform_regulatory_notices n where n.id = _id for update;
  if r.id is null then raise exception 'not_found'; end if;
  if r.status = 'acknowledged' then raise exception 'already_acknowledged'; end if;
  update public.platform_regulatory_notices n
     set status = _status,
         acknowledged_by = case when _status = 'acknowledged' then v_uid end,
         acknowledged_at = case when _status = 'acknowledged' then now() end
   where n.id = r.id;
  if _status = 'acknowledged' then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (public.get_user_tenant_id(v_uid), v_uid, 'regulatory_notice_acknowledged', 'platform_regulatory_notices', r.id,
            jsonb_build_object('title', r.title, 'source', r.source));
  end if;
  return _status;
end; $$;
revoke all on function public.prtcas_set_regulatory_notice_status(uuid, text) from public, anon;
grant execute on function public.prtcas_set_regulatory_notice_status(uuid, text) to authenticated;

-- ── 8. audit log, evidence pack, telemetry ──────────────────────────────────────────────────────
create or replace function public.prtcas_tenants()
returns table(id uuid, name text, plan text, is_platform boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._require_prtcas();
  return query select t.id, t.name, t.plan::text, coalesce(t.is_platform, false) from public.tenants t
    where coalesce(t.org_status, 'active') <> 'pending_deletion' order by t.is_platform desc, t.name;
end; $$;
revoke all on function public.prtcas_tenants() from public, anon;
grant execute on function public.prtcas_tenants() to authenticated;

create or replace function public.prtcas_audit_log(_tenant uuid, _limit integer default 200)
returns table(id uuid, created_at timestamptz, actor text, action text, entity_type text,
              chain_seq bigint, entry_hash text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._require_prtcas();
  return query
  select a.id, a.created_at,
         coalesce((select p.full_name from public.profiles p where p.id = a.user_id), case when a.user_id is null then 'system' else 'user' end),
         a.action, a.entity_type, a.chain_seq, a.entry_hash
    from public.audit_logs a
   where a.tenant_id = _tenant
   order by a.created_at desc, a.chain_seq desc nulls last
   limit greatest(1, least(coalesce(_limit, 200), 500));
end; $$;
revoke all on function public.prtcas_audit_log(uuid, integer) from public, anon;
grant execute on function public.prtcas_audit_log(uuid, integer) to authenticated;

-- Audit reports: an evidence pack for one tenant and period, computed from records.
create or replace function public.prtcas_audit_pack(_tenant uuid, _from date, _to date)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_shifts int; v_noted int; v_open_inc int; v_workers int; v_current int; v_expiring int; v_chain jsonb;
begin
  perform public._require_prtcas();
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  select count(*), count(*) filter (where coalesce(btrim(s.notes), '') <> '' or exists (
           select 1 from public.shift_notes sn where sn.shift_id = s.id))
    into v_shifts, v_noted
    from public.client_shifts s
   where s.tenant_id = _tenant and s.status = 'completed' and s.shift_date between _from and _to;
  select count(*) into v_open_inc from public.incidents x
   where x.tenant_id = _tenant and x.created_at::date <= _to and coalesce(x.status, 'open') not in ('closed', 'resolved');
  select count(*), count(*) filter (where not exists (
           select 1 from public.employee_qualifications q
            where q.employee_id = e.id and q.deleted_at is null and q.expiry_date < current_date))
    into v_workers, v_current
    from public.employees e where e.tenant_id = _tenant and coalesce(e.is_active, true) and e.deleted_at is null;
  select count(*) into v_expiring from public.employee_qualifications q
   join public.employees e on e.id = q.employee_id
   where e.tenant_id = _tenant and coalesce(e.is_active, true) and e.deleted_at is null and q.deleted_at is null
     and q.expiry_date between current_date and current_date + 60;
  select jsonb_build_object('verified_ok', a.verified_ok, 'anchored_at', a.anchored_at, 'hashed_entries', a.hashed_entries)
    into v_chain from public.audit_chain_anchors a where a.tenant_id = _tenant order by a.anchored_at desc limit 1;
  return jsonb_build_object('shifts', v_shifts, 'shifts_with_notes', v_noted, 'open_incidents', v_open_inc,
    'active_workers', v_workers, 'workers_current', v_current, 'qualifications_expiring_60d', v_expiring, 'chain', v_chain,
    'from', _from, 'to', _to);
end; $$;
revoke all on function public.prtcas_audit_pack(uuid, date, date) from public, anon;
grant execute on function public.prtcas_audit_pack(uuid, date, date) to authenticated;

-- Random completed-shift sample for the audit pack export.
create or replace function public.prtcas_shift_sample(_tenant uuid, _from date, _to date, _n integer default 50)
returns table(shift_id uuid, shift_date date, client_name text, worker_name text,
              has_note boolean, checked_in boolean, in_geofence boolean, billed boolean)
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._require_prtcas();
  return query
  select s.id, s.shift_date, c.name, e.full_name,
         (coalesce(btrim(s.notes), '') <> '' or exists (select 1 from public.shift_notes sn where sn.shift_id = s.id)),
         exists (select 1 from public.client_attendance ca where ca.shift_id = s.id and ca.check_in is not null),
         exists (select 1 from public.client_attendance ca where ca.shift_id = s.id and ca.is_within_geofence),
         exists (select 1 from public.invoices i where i.source_type = 'client_shift' and i.source_id = s.id)
           or exists (select 1 from public.ndis_claims nc where nc.shift_id = s.id)
    from public.client_shifts s
    left join public.clients c on c.id = s.client_id
    left join public.employees e on e.id = s.employee_id
   where s.tenant_id = _tenant and s.status = 'completed' and s.shift_date between _from and _to
   order by random()
   limit greatest(1, least(coalesce(_n, 50), 200));
end; $$;
revoke all on function public.prtcas_shift_sample(uuid, date, date, integer) from public, anon;
grant execute on function public.prtcas_shift_sample(uuid, date, date, integer) to authenticated;

-- ROI & telemetry: only what the platform measures.
create or replace function public.prtcas_roi_telemetry()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_claims int; v_first_pass int;
begin
  perform public._require_prtcas();
  select count(*), count(*) filter (where nc.reject_code is null and coalesce(nc.status, '') <> 'rejected')
    into v_claims, v_first_pass
    from public.ndis_claims nc where nc.submitted_at >= now() - interval '90 days';
  return jsonb_build_object(
    'tenants', (select count(*) from public.tenants t where not coalesce(t.is_platform, false) and coalesce(t.org_status, 'active') = 'active'),
    'tenants_by_plan', coalesce((select jsonb_object_agg(x.plan, x.n) from (
        select t.plan::text as plan, count(*) as n from public.tenants t
         where not coalesce(t.is_platform, false) and coalesce(t.org_status, 'active') = 'active' group by t.plan) x), '{}'::jsonb),
    'active_workers', (select count(*) from public.employees e where coalesce(e.is_active, true)),
    'modules_enabled', (select count(*) from public.tenant_modules tm where tm.is_enabled),
    'ai_connected_tenants', (select count(distinct c.tenant_id) from public.tenant_ai_connections c where c.is_active),
    'ai_usage_this_cycle', (select coalesce(sum(u.current_usage), 0) from public.tenant_ai_usage u),
    'claims_90d', v_claims, 'claims_first_pass', v_first_pass,
    'shifts_completed_30d', (select count(*) from public.client_shifts s where s.status = 'completed' and s.shift_date >= current_date - 30),
    'supervised_hours', (select coalesce(sum(r.supervised_hours), 0) from public.ai_automation_register r),
    'automations_past_minimum', (select count(*) from public.ai_automation_register r where r.tier = 'train' and r.supervised_hours >= r.required_hours),
    'automations_trained', (select count(*) from public.ai_automation_register r where r.tier = 'train'),
    'auto_act_mistakes', (select coalesce(sum(r.mistakes), 0) from public.ai_automation_register r));
end; $$;
revoke all on function public.prtcas_roi_telemetry() from public, anon;
grant execute on function public.prtcas_roi_telemetry() to authenticated;

-- NDIS Providers → Registered: every provider tenant with its registration and plan.
create or replace function public.prtcas_registered_providers()
returns table(tenant_id uuid, tenant_name text, plan text, is_platform boolean, trial_ends_at timestamptz,
              modules_enabled bigint, registration_number text, programs text, registration_status text, verified boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._require_prtcas();
  return query
  select t.id, t.name, t.plan::text, coalesce(t.is_platform, false), t.trial_ends_at,
         (select count(*) from public.tenant_modules tm where tm.tenant_id = t.id and tm.is_enabled),
         (select string_agg(distinct r.registration_number, ', ') from public.tenant_registrations r where r.tenant_id = t.id and r.registration_number is not null),
         (select string_agg(distinct r.program, ' · ') from public.tenant_registrations r where r.tenant_id = t.id),
         coalesce((select case when bool_or(r.status = 'registered' and r.verified_at is not null) then 'registered'
                               else max(r.status) end
                     from public.tenant_registrations r where r.tenant_id = t.id), 'none'),
         exists (select 1 from public.tenant_registrations r where r.tenant_id = t.id and r.status = 'registered' and r.verified_at is not null)
    from public.tenants t
   where coalesce(t.org_status, 'active') <> 'pending_deletion'
     and (coalesce(t.is_platform, false)
          or exists (select 1 from public.tenant_registrations r where r.tenant_id = t.id and r.umbrella_tenant_id is null))
   order by coalesce(t.is_platform, false) desc, t.name;
end; $$;
revoke all on function public.prtcas_registered_providers() from public, anon;
grant execute on function public.prtcas_registered_providers() to authenticated;

-- ── 9. sidebar badges ───────────────────────────────────────────────────────────────────────────
create or replace function public.admin_nav_badges()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_prtcas boolean;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then return '{}'::jsonb; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  v_prtcas := public.is_prtcas_operator(v_uid);
  return jsonb_strip_nulls(jsonb_build_object(
    'timesheet_approvals', (select count(*) from public.worker_timesheets w where w.tenant_id = v_tenant and w.status = 'submitted'),
    'profile_change_approvals', (select count(*) from public.profile_change_requests r where r.tenant_id = v_tenant and r.status = 'pending'),
    'subcontractor_claims', (select count(*) from public.subcontractor_shift_claims c where c.tenant_id = v_tenant and c.status = 'pending_review'),
    'restricted_payments', (select count(*) from public.payment_restrictions p where p.tenant_id = v_tenant and p.status <> 'cleared'),
    -- Portals → Portal Requests: portal requests plus worker-access requests still pending.
    'portal_requests',
        (select count(*) from public.portal_requests pr where pr.tenant_id = v_tenant and pr.status = 'pending')
      + (select count(*) from public.approval_requests ar where ar.tenant_id = v_tenant and ar.request_type = 'worker_access' and ar.status = 'pending'),
    'prtcas_approvals', case when v_prtcas then
        (select count(*) from public.approval_instances i join public.approval_workflows w on w.id = i.workflow_id
          where i.tenant_id = v_tenant and i.status = 'pending'
            and (public.has_role(v_uid, 'platform_admin'::app_role)
                 or exists (select 1 from public.user_roles ur where ur.user_id = v_uid
                             and ur.role::text = (coalesce(i.steps, w.steps) -> i.current_step ->> 'approver_role'))))
      + (select count(*) from public.business_entities b where b.tenant_id = v_tenant and b.onboarding_status in ('submitted', 'changes_requested'))
      + (select count(*) from public.employees e where e.tenant_id = v_tenant and e.onboarding_status = 'submitted')
      + (select count(*) from public.care_plans cp where cp.tenant_id = v_tenant and cp.review_status = 'pending_review') end,
    'regulatory_notices', case when v_prtcas then
        (select count(*) from public.platform_regulatory_notices n where n.status <> 'acknowledged') end,
    'ai_staged', case when v_prtcas then
        (select count(*) from public.care_plans cp where cp.review_status = 'pending_review')
      + (select count(*) from public.pm_invoice_intake i where i.status = 'extracted') end));
end; $$;
revoke all on function public.admin_nav_badges() from public, anon;
grant execute on function public.admin_nav_badges() to authenticated;

-- ── 10. review follow-ups ───────────────────────────────────────────────────────────────────────
-- PRTCAS Approvals: every multi-level approval pending in the umbrella tenant, not only the caller's
-- step — the design shows who raised it, the level as "n of m", and whether it is awaiting the
-- caller or still with another approver role.
create or replace function public.prtcas_approval_queue()
returns table(id uuid, entity_type text, subject text, raised_by text, step_no integer, step_total integer,
              step_label text, approver_role text, awaiting_me boolean, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := public._require_prtcas(); v_tenant uuid;
begin
  v_tenant := public.get_user_tenant_id(v_uid);
  return query
  select i.id, i.entity_type::text, i.subject::text,
         coalesce((select p.full_name from public.profiles p where p.id = i.created_by), 'Approval workflow')::text,
         (i.current_step + 1)::integer,
         jsonb_array_length(coalesce(i.steps, w.steps))::integer,
         (coalesce(i.steps, w.steps) -> i.current_step ->> 'label')::text,
         (coalesce(i.steps, w.steps) -> i.current_step ->> 'approver_role')::text,
         (public.has_role(v_uid, 'platform_admin'::app_role)
          or exists (select 1 from public.user_roles ur where ur.user_id = v_uid
                      and ur.role::text = (coalesce(i.steps, w.steps) -> i.current_step ->> 'approver_role'))),
         i.created_at
    from public.approval_instances i
    join public.approval_workflows w on w.id = i.workflow_id
   where i.tenant_id = v_tenant and i.status = 'pending'
   order by i.sla_deadline nulls last, i.created_at;
end; $$;
revoke all on function public.prtcas_approval_queue() from public, anon;
grant execute on function public.prtcas_approval_queue() to authenticated;

-- Audit Reports → Screening & qualification audit: one row per active worker's qualification.
create or replace function public.prtcas_screening_audit(_tenant uuid)
returns table(worker_name text, qualification_type text, qualification_number text,
              expiry_date date, verified boolean, standing text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._require_prtcas();
  return query
  select e.full_name::text, q.qualification_type::text, q.qualification_number::text, q.expiry_date::date, q.verified_at is not null,
         case when q.id is null then 'no qualifications recorded'
              when q.expiry_date is null then 'no expiry'
              when q.expiry_date < current_date then 'expired'
              when q.expiry_date <= current_date + 60 then 'expiring within 60 days'
              else 'current' end::text
    from public.employees e
    left join public.employee_qualifications q on q.employee_id = e.id and q.deleted_at is null
   where e.tenant_id = _tenant and coalesce(e.is_active, true) and e.deleted_at is null
   order by e.full_name, q.expiry_date nulls last;
end; $$;
revoke all on function public.prtcas_screening_audit(uuid) from public, anon;
grant execute on function public.prtcas_screening_audit(uuid) to authenticated;

-- Restricted payments → the invoices a restriction is holding (the evidence behind the held value).
create or replace function public.list_restricted_held_invoices(_restriction_id uuid)
returns table(intake_id uuid, invoice_number text, invoice_date date, participant_name text, total numeric, status text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.payment_restrictions;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into r from public.payment_restrictions pr where pr.id = _restriction_id;
  if r.id is null or r.tenant_id <> public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if r.payee_abn is null or r.status = 'cleared' then return; end if;
  return query
  select i.id, i.invoice_number::text, i.invoice_date::date, c.name::text, i.total::numeric, i.status::text
    from public.pm_invoice_intake i
    left join public.clients c on c.id = i.participant_id
   where i.tenant_id = r.tenant_id
     and regexp_replace(coalesce(i.provider_abn, ''), '\D', '', 'g') = r.payee_abn
     and i.status <> 'rejected'
     and not exists (select 1 from public.pm_payment_batch_items b
                      where b.invoice_id = i.invoice_id and not coalesce(b.cancelled, false))
   order by i.invoice_date nulls last, i.created_at;
end; $$;
revoke all on function public.list_restricted_held_invoices(uuid) from public, anon;
grant execute on function public.list_restricted_held_invoices(uuid) to authenticated;

-- Audit log: a PRTCAS operator (not only a platform_admin) may verify any tenant's chain — same
-- body as before, only the gate follows is_prtcas_operator().
create or replace function public.verify_audit_chain(_tenant uuid, _last_n integer default 1000)
returns jsonb
language plpgsql stable
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  r record;
  v_prev text := null;
  v_first_seq bigint := null;
  v_break bigint := null;
  v_checked int := 0;
  v_unhashed bigint;
begin
  if v_uid is not null
     and not public.is_prtcas_operator(v_uid)
     and _tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not your audit chain' using errcode = '42501';
  end if;
  select min(seq) into v_first_seq from (
    select chain_seq as seq from public.audit_logs
     where tenant_id = _tenant and chain_seq is not null
     order by chain_seq desc limit _last_n) tail;
  if v_first_seq is null then
    return jsonb_build_object('checked', 0, 'ok', true, 'note', 'no hashed entries yet');
  end if;

  for r in
    select chain_seq, prev_hash, entry_hash, tenant_id, action, entity_type, entity_id, new_data, created_at
      from public.audit_logs
     where tenant_id = _tenant and chain_seq >= v_first_seq
     order by chain_seq
  loop
    if v_checked = 0 then
      v_prev := r.prev_hash;
    elsif r.prev_hash is distinct from v_prev then
      v_break := r.chain_seq; exit;
    end if;
    if r.entry_hash is distinct from public.audit_entry_hash(
         r.prev_hash, r.tenant_id, r.action, r.entity_type, r.entity_id, r.new_data, r.created_at) then
      v_break := r.chain_seq; exit;
    end if;
    v_prev := r.entry_hash;
    v_checked := v_checked + 1;
  end loop;

  select count(*) into v_unhashed from public.audit_logs
   where tenant_id = _tenant and chain_seq is null
     and created_at > (select min(created_at) from public.audit_logs
                        where tenant_id = _tenant and chain_seq is not null);

  return jsonb_build_object('checked', v_checked, 'ok', v_break is null,
                            'first_break_seq', v_break, 'unhashed_after_genesis', v_unhashed);
end $$;

-- ── auditor write block on the new tables (RLS-enabled; writes go through the RPCs above) ─────────
do $$
declare t text;
begin
  foreach t in array array['platform_policies', 'payment_restrictions', 'ai_automation_register',
                           'ai_supervision_log', 'platform_regulatory_notices'] loop
    begin
      execute format('create policy auditor_no_insert on public.%I as restrictive for insert to authenticated with check (not public.current_user_is_auditor())', t);
    exception when duplicate_object then null; end;
    begin
      execute format('create policy auditor_no_update on public.%I as restrictive for update to authenticated using (not public.current_user_is_auditor())', t);
    exception when duplicate_object then null; end;
    begin
      execute format('create policy auditor_no_delete on public.%I as restrictive for delete to authenticated using (not public.current_user_is_auditor())', t);
    exception when duplicate_object then null; end;
  end loop;
end $$;
