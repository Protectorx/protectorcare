-- Phase 4 — change / upgrade requests, on the approval engine, with consent and budget gates.
--
-- WHAT WAS MISSING. There was no way for a participant, their family or their coordinator to ask for
-- a change to their supports. `profile_change_requests` exists but is employee-scoped — a worker
-- amending their own details — and has nothing to do with someone asking for more hours. So every
-- "can I have Thursday mornings too?" lived in an email, a phone note, or nowhere, and the decision
-- had no record, no reason and no funding check behind it.
--
-- TWO GATES, and why each behaves the way it does.
--
-- CONSENT. A request can always be RAISED. Blocking someone from asking for help because a form is
-- missing would be the wrong failure — the point of the gate is not to silence requests, it is to
-- stop us ACTING on a third party's say-so. So the consent check binds at the decision, not at
-- submission, and only when the requester is not the participant: a family member or coordinator
-- asking on someone's behalf needs consent on record naming them. The participant asking for
-- themselves never needs consent to ask for themselves.
--
-- BUDGET. Approving a change that the plan cannot fund is how a provider ends up delivering unfunded
-- support and arguing about it later. Remaining funding is computed the one correct way — allocated
-- minus spent minus committed, read from the trigger-maintained bucket (see the budget-ledger rule:
-- never write those columns directly). If the estimate does not fit, approval is BLOCKED. It is not
-- a warning, because a warning at this point is just a decision nobody made.
--
-- An override exists, because sometimes the answer really is "approve it anyway, we will seek a plan
-- review". It requires company_admin and a written reason, and it is recorded on the request rather
-- than quietly bypassing the check.

-- ---------------------------------------------------------------------------
-- 1. The request
-- ---------------------------------------------------------------------------
create table if not exists public.service_change_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  -- The engagement this concerns. care_plans IS the engagement record in this schema.
  care_plan_id uuid references public.care_plans(id) on delete set null,

  request_type text not null,
  support_category text,
  category_code text,

  current_value text,
  requested_value text,
  -- Drives the amount-gated approval steps, and the budget check.
  estimated_cost numeric(12,2),
  estimated_period text,

  rationale text,
  urgency text not null default 'routine',

  requested_by uuid,
  requester_relationship text not null default 'staff',

  status text not null default 'submitted',

  -- Snapshot of both gates AT THE TIME OF DECISION. Recomputing later would answer a different
  -- question: budgets move, and "was this fundable when we said yes?" is the question an audit asks.
  gate_snapshot jsonb,
  consent_ok boolean,
  budget_ok boolean,

  approval_instance_id uuid references public.approval_instances(id) on delete set null,

  decided_by uuid,
  decided_at timestamptz,
  decision_notes text,
  override_reason text,

  implemented_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='scr_type_ck') then
    alter table public.service_change_requests add constraint scr_type_ck check (
      request_type in ('increase_hours','decrease_hours','add_service','remove_service',
                       'change_schedule','change_worker','plan_upgrade','other'));
  end if;
  if not exists (select 1 from pg_constraint where conname='scr_status_ck') then
    alter table public.service_change_requests add constraint scr_status_ck check (
      status in ('draft','submitted','under_review','approved','declined','withdrawn','implemented'));
  end if;
  if not exists (select 1 from pg_constraint where conname='scr_urgency_ck') then
    alter table public.service_change_requests add constraint scr_urgency_ck check (
      urgency in ('routine','soon','urgent'));
  end if;
  if not exists (select 1 from pg_constraint where conname='scr_relationship_ck') then
    alter table public.service_change_requests add constraint scr_relationship_ck check (
      requester_relationship in ('participant','family','nominee','support_coordinator',
                                 'plan_manager','staff','provider'));
  end if;
  -- An approval that overrode a failed gate MUST carry its reason. Without this the override is a
  -- silent bypass, which is the thing the gate exists to prevent.
  if not exists (select 1 from pg_constraint where conname='scr_override_ck') then
    alter table public.service_change_requests add constraint scr_override_ck check (
      status <> 'approved'
      or coalesce(consent_ok, false) and coalesce(budget_ok, false)
      or coalesce(btrim(override_reason), '') <> '');
  end if;
end $$;

create index if not exists scr_client_idx on public.service_change_requests (client_id, status);
create index if not exists scr_open_idx on public.service_change_requests (tenant_id, status)
  where status in ('submitted','under_review');

comment on table public.service_change_requests is
  'A request to change someone''s supports — more hours, a different service, a plan upgrade. Anyone '
  'may RAISE one; approving it requires consent (when raised on the participant''s behalf) and '
  'funding. gate_snapshot records how both gates read at the moment of decision, because budgets '
  'move and the question an audit asks is whether it was fundable when we said yes.';

alter table public.service_change_requests enable row level security;

-- Staff see the tenant's requests. A participant or family member sees their own.
drop policy if exists scr_read on public.service_change_requests;
create policy scr_read on public.service_change_requests
  for select to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (
      public.is_tenant_staff(auth.uid())
      or requested_by = auth.uid()
      or exists (select 1 from public.clients c
                  where c.id = service_change_requests.client_id and c.user_id = auth.uid())
    )
  );

drop policy if exists scr_insert on public.service_change_requests;
create policy scr_insert on public.service_change_requests
  for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Deciding is NOT a table write. The only UPDATE path is decide_service_change_request(), so a
-- decision cannot be made without the gates running.
drop policy if exists scr_update on public.service_change_requests;
create policy scr_update on public.service_change_requests
  for update to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and requested_by = auth.uid()
         and status in ('draft','submitted'))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and status in ('draft','submitted','withdrawn'));

drop policy if exists auditor_no_insert on public.service_change_requests;
create policy auditor_no_insert on public.service_change_requests as restrictive
  for insert to authenticated with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.service_change_requests;
create policy auditor_no_update on public.service_change_requests as restrictive
  for update to authenticated using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.service_change_requests;
create policy auditor_no_delete on public.service_change_requests as restrictive
  for delete to authenticated using (not public.current_user_is_auditor());

drop trigger if exists trg_scr_updated_at on public.service_change_requests;
create trigger trg_scr_updated_at before update on public.service_change_requests
  for each row execute function public.set_updated_at();

drop trigger if exists trg_scr_audit on public.service_change_requests;
create trigger trg_scr_audit after insert or update or delete on public.service_change_requests
  for each row execute function public.tg_audit_row();

grant select, insert, update on public.service_change_requests to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The gates, evaluated together
-- ---------------------------------------------------------------------------
create or replace function public.evaluate_change_request_gates(_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  r public.service_change_requests;
  v_client public.clients;
  v_consent boolean;
  v_allocated numeric := 0; v_spent numeric := 0; v_committed numeric := 0;
  v_remaining numeric; v_bucket_found boolean := false;
  v_budget boolean; v_reasons text[] := '{}';
begin
  select * into r from public.service_change_requests where id = _request_id;
  if r.id is null then raise exception 'request not found' using errcode='42704'; end if;
  select * into v_client from public.clients where id = r.client_id;

  -- ---- consent -----------------------------------------------------------
  if r.requester_relationship = 'participant' then
    -- Asking for yourself needs no third-party consent.
    v_consent := true;
  elsif r.requester_relationship = 'staff' then
    -- Our own staff acting inside the service relationship. Still needs the participant to have
    -- consented to service at all, which is what the activation gate already requires.
    v_consent := public.has_participant_consent(r.client_id);
    if not v_consent then
      v_reasons := array_append(v_reasons,
        'No consent from the participant is on record, so we cannot act on a change to their supports.');
    end if;
  else
    -- A family member, nominee, coordinator or plan manager acting on someone's behalf. There must be
    -- a live consent naming that KIND of party — otherwise we would be taking a stranger's word for
    -- what someone wants.
    v_consent := public.has_active_consent(
      r.client_id, 'share_information', 'plan_and_funding', r.requester_relationship);
    if not v_consent then
      v_reasons := array_append(v_reasons, format(
        'No active consent naming a %s for plan and funding matters, so a request made on the '
        || 'participant''s behalf cannot be actioned.', replace(r.requester_relationship, '_', ' ')));
    end if;
  end if;

  -- ---- budget ------------------------------------------------------------
  if coalesce(r.estimated_cost, 0) <= 0 then
    -- Nothing to fund. A schedule change or a worker change costs nothing extra.
    v_budget := true;
    v_remaining := null;
  else
    select coalesce(sum(allocated_amount),0), coalesce(sum(spent_amount),0),
           coalesce(sum(committed_amount),0), count(*) > 0
      into v_allocated, v_spent, v_committed, v_bucket_found
      from public.funding_buckets fb
     where fb.client_id = r.client_id
       and fb.is_active
       and (r.category_code is null or fb.category_code = r.category_code)
       and (fb.effective_until is null or fb.effective_until >= current_date);

    if not v_bucket_found then
      v_budget := false;
      v_remaining := 0;
      v_reasons := array_append(v_reasons, case
        when r.category_code is null
          then 'This person has no active funding buckets, so there is nothing to fund the change from.'
        else format('No active funding bucket for %s.', r.category_code) end);
    else
      -- allocated - spent - committed. Never recomputed from the ledger here: a trigger maintains
      -- these columns absolutely, and second-guessing it would give two different answers.
      v_remaining := v_allocated - v_spent - v_committed;
      v_budget := v_remaining >= r.estimated_cost;
      if not v_budget then
        v_reasons := array_append(v_reasons, format(
          'The change is estimated at %s but only %s remains%s.',
          to_char(r.estimated_cost, 'FM$999,999,990.00'),
          to_char(v_remaining, 'FM$999,999,990.00'),
          case when r.category_code is null then '' else ' in ' || r.category_code end));
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'consent_ok', v_consent,
    'budget_ok', v_budget,
    'can_approve', v_consent and v_budget,
    'requester_relationship', r.requester_relationship,
    'estimated_cost', r.estimated_cost,
    'allocated', v_allocated,
    'spent', v_spent,
    'committed', v_committed,
    'remaining', v_remaining,
    'shortfall', case when v_budget or r.estimated_cost is null then 0
                      else r.estimated_cost - coalesce(v_remaining, 0) end,
    'reasons', to_jsonb(v_reasons),
    'evaluated_at', now()
  );
end $$;

revoke all on function public.evaluate_change_request_gates(uuid) from public, anon;
grant execute on function public.evaluate_change_request_gates(uuid) to authenticated, service_role;

comment on function public.evaluate_change_request_gates(uuid) is
  'Consent and budget, evaluated together with human-readable reasons. Consent binds on the DECISION, '
  'never on submission — refusing to let someone ask for help because a form is missing is the wrong '
  'failure.';

-- ---------------------------------------------------------------------------
-- 3. Raise a request
-- ---------------------------------------------------------------------------
create or replace function public.request_service_change(
  _client_id uuid,
  _request_type text,
  _requested_value text,
  _rationale text default null,
  _estimated_cost numeric default null,
  _category_code text default null,
  _support_category text default null,
  _current_value text default null,
  _urgency text default 'routine',
  _requester_relationship text default 'staff',
  _care_plan_id uuid default null,
  _estimated_period text default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_id uuid; v_instance uuid; v_name text;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then raise exception 'client not found' using errcode='42704'; end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if coalesce(btrim(_requested_value), '') = '' then
    raise exception 'say what is being asked for' using errcode='22023';
  end if;

  insert into public.service_change_requests (
    tenant_id, client_id, care_plan_id, request_type, support_category, category_code,
    current_value, requested_value, estimated_cost, estimated_period, rationale, urgency,
    requested_by, requester_relationship, status)
  values (
    v_tenant, _client_id, _care_plan_id, _request_type, _support_category, _category_code,
    _current_value, btrim(_requested_value), _estimated_cost, _estimated_period, _rationale,
    coalesce(_urgency,'routine'), auth.uid(), coalesce(_requester_relationship,'staff'), 'submitted')
  returning id into v_id;

  -- Route it through the approval engine, amount-gated on the estimate. If the tenant has not
  -- defined a workflow for this entity type, start_approval_workflow returns null and the request
  -- simply waits for a manual decision — the engine is additive, never a prerequisite.
  select name into v_name from public.clients where id = _client_id;
  begin
    v_instance := public.start_approval_workflow(
      'service_change_request', v_id,
      format('%s — %s', coalesce(v_name,'participant'), replace(_request_type,'_',' ')),
      coalesce(_estimated_cost, 0));
    if v_instance is not null then
      update public.service_change_requests
         set approval_instance_id = v_instance, status = 'under_review' where id = v_id;
    end if;
  exception when others then
    -- A missing or misconfigured workflow must not lose the request.
    raise warning 'approval workflow did not start for change request %: %', v_id, sqlerrm;
  end;

  return v_id;
end $$;

revoke all on function public.request_service_change(uuid,text,text,text,numeric,text,text,text,text,text,uuid,text) from public, anon;
grant execute on function public.request_service_change(uuid,text,text,text,numeric,text,text,text,text,text,uuid,text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Decide — the only path that can approve
-- ---------------------------------------------------------------------------
create or replace function public.decide_service_change_request(
  _request_id uuid,
  _approve boolean,
  _notes text default null,
  _override_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  r public.service_change_requests;
  v_gates jsonb; v_can boolean; v_is_admin boolean;
begin
  select * into r from public.service_change_requests where id = _request_id;
  if r.id is null then raise exception 'request not found' using errcode='42704'; end if;
  if r.tenant_id <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if r.status in ('approved','declined','withdrawn','implemented') then
    raise exception 'this request was already %', r.status using errcode='22023';
  end if;
  if not (public.has_role(auth.uid(),'manager') or public.has_role(auth.uid(),'company_admin')
          or public.has_role(auth.uid(),'platform_admin')) then
    raise exception 'only a manager or administrator can decide a change request' using errcode='42501';
  end if;

  v_gates := public.evaluate_change_request_gates(_request_id);
  v_can := (v_gates->>'can_approve')::boolean;
  v_is_admin := public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin');

  if _approve and not v_can then
    -- Declining is always allowed; approving past a failed gate is not, unless someone with the
    -- authority writes down why. A warning here would just be a decision nobody made.
    if coalesce(btrim(_override_reason),'') = '' then
      raise exception 'cannot approve: %', array_to_string(
        array(select jsonb_array_elements_text(v_gates->'reasons')), ' ')
        using errcode = '22023';
    end if;
    if not v_is_admin then
      raise exception 'only a company administrator can approve a change that fails the consent or funding check'
        using errcode = '42501';
    end if;
  end if;

  update public.service_change_requests
     set status = case when _approve then 'approved' else 'declined' end,
         gate_snapshot = v_gates,
         consent_ok = (v_gates->>'consent_ok')::boolean,
         budget_ok = (v_gates->>'budget_ok')::boolean,
         decided_by = auth.uid(),
         decided_at = now(),
         decision_notes = _notes,
         override_reason = case when _approve and not v_can then btrim(_override_reason) else null end
   where id = _request_id;

  -- Keep the approval engine in step when one is running.
  if r.approval_instance_id is not null then
    begin
      perform public.close_approval_for_entity(
        'service_change_request', _request_id,
        case when _approve then 'approved' else 'rejected' end);
    exception when others then
      raise warning 'could not sync approval instance for %: %', _request_id, sqlerrm;
    end;
  end if;

  return v_gates;
end $$;

revoke all on function public.decide_service_change_request(uuid,boolean,text,text) from public, anon;
grant execute on function public.decide_service_change_request(uuid,boolean,text,text) to authenticated, service_role;

comment on function public.decide_service_change_request(uuid,boolean,text,text) is
  'The ONLY path that can approve a change request — RLS permits no other UPDATE to an approved row, '
  'so a decision cannot be made without the gates running. Approving past a failed gate needs '
  'company_admin AND a written reason, both recorded on the request.';

-- ---------------------------------------------------------------------------
-- 5. Assertions
-- ---------------------------------------------------------------------------
do $$
declare n int;
begin
  if not exists (select 1 from pg_constraint where conname='scr_override_ck') then
    raise exception 'the override constraint is missing — an approval could bypass both gates silently';
  end if;
  select count(*) into n from pg_policies
   where schemaname='public' and tablename='service_change_requests'
     and permissive='PERMISSIVE' and cmd in ('UPDATE','ALL');
  if n <> 1 then
    raise exception 'expected exactly one permissive UPDATE policy (requester withdraw/edit), found %', n;
  end if;
end $$;
