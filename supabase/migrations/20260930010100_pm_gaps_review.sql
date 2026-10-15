-- PLAN MANAGER — review fixes on top of 20260930010000_pm_gaps.sql.
--
--   1. Onboard client (Desktop design → Plan Manager → Onboard client): "upload NDIS plan … funding
--      categories and budgets are staged for your confirmation", then "Activated — budgets live". The
--      request carried no budgets, so a confirmed client had none and the plan manager's card promised
--      "plan budgets loaded by support category" that never happened. The plan manager now stages each
--      support category's budget from the plan with the request; when the provider confirms, those
--      budgets are loaded for the plan period — unless the client already has live budgets, in which case
--      nothing is doubled and the request says why.
--   2. Statements: invoices a plan manager received through intake belong to the plan-management firm's
--      tenant. get_participant_plan_statement only counted invoices in the participant's own tenant, so
--      for a firm outside the provider's tenant every intake invoice was missing from the statement (and
--      from the emailed statement). Intake invoices are counted wherever they were entered — they are
--      still only those entered against this participant (pm_invoice_intake.participant_id and
--      resolve_invoice_participant), so no other participant's invoice can appear.

create or replace function pg_temp._pmr_patch(_sig text, _old text, _new text)
returns void language plpgsql as $$
declare d text; pat text; n int;
begin
  d := pg_get_functiondef(_sig::regprocedure);
  pat := regexp_replace(btrim(_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g');
  pat := regexp_replace(pat, '\s+', '\\s+', 'g');
  select count(*) into n from regexp_matches(d, pat, 'g');
  if n <> 1 then
    raise exception 'pm review: patch of % expected exactly 1 match, found %', _sig, n;
  end if;
  execute regexp_replace(d, pat, replace(btrim(_new), '\', '\\'));
end $$;

-- ═══ 1. staged plan budgets on an onboarding request ═════════════════════════════════════════════
alter table public.pm_onboarding_requests
  add column if not exists staged_budgets jsonb check (staged_budgets is null or jsonb_typeof(staged_budgets) = 'array'),
  add column if not exists budgets_loaded_at timestamptz,
  add column if not exists budgets_note text;

comment on column public.pm_onboarding_requests.staged_budgets is
  'Plan budgets the plan manager read off the NDIS plan: [{support_category, allocated}]. Loaded into funding_buckets for the plan period when the provider confirms.';
comment on column public.pm_onboarding_requests.budgets_note is
  'Why staged budgets were not loaded on confirmation (e.g. the client already had live budgets).';

create or replace function public._ndis_support_category_label(_c public.ndis_support_category)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select case _c::text
    when 'core_daily_activities' then 'Assistance with Daily Life'
    when 'core_consumables' then 'Consumables'
    when 'core_social_community' then 'Assistance with Social, Economic and Community Participation'
    when 'core_transport' then 'Transport'
    when 'cb_support_coordination' then 'Support Coordination'
    when 'cb_improved_daily_living' then 'Improved Daily Living'
    when 'cb_improved_living_arrangements' then 'Improved Living Arrangements'
    when 'cb_increased_social_community' then 'Increased Social and Community Participation'
    when 'cb_finding_keeping_job' then 'Finding and Keeping a Job'
    when 'cb_improved_relationships' then 'Improved Relationships'
    when 'cb_improved_health_wellbeing' then 'Improved Health and Wellbeing'
    when 'cb_improved_learning' then 'Improved Learning'
    when 'cb_improved_life_choices' then 'Improved Life Choices'
    when 'capital_assistive_technology' then 'Assistive Technology'
    when 'capital_home_modifications' then 'Home Modifications'
    when 'capital_sda' then 'Specialist Disability Accommodation'
  end;
$$;
revoke all on function public._ndis_support_category_label(public.ndis_support_category) from public, anon;
grant execute on function public._ndis_support_category_label(public.ndis_support_category) to authenticated, service_role;

-- Normalises and validates staged budgets; raises on anything malformed. Returns null for none.
create or replace function public._pm_staged_budgets(_budgets jsonb)
returns jsonb language plpgsql immutable set search_path to 'public', 'pg_catalog' as $$
declare b jsonb; v_out jsonb := '[]'::jsonb; v_cat text; v_amt numeric; v_seen text[] := '{}';
begin
  if _budgets is null or _budgets = 'null'::jsonb then return null; end if;
  if jsonb_typeof(_budgets) <> 'array' then raise exception 'invalid_budgets'; end if;
  if jsonb_array_length(_budgets) = 0 then return null; end if;
  if jsonb_array_length(_budgets) > 16 then raise exception 'invalid_budgets'; end if;
  for b in select * from jsonb_array_elements(_budgets) loop
    if jsonb_typeof(b) <> 'object' then raise exception 'invalid_budgets'; end if;
    v_cat := b->>'support_category';
    if v_cat is null or not (v_cat = any (enum_range(null::public.ndis_support_category)::text[])) then raise exception 'invalid_budget_category'; end if;
    if v_cat = any (v_seen) then raise exception 'duplicate_budget_category'; end if;
    v_seen := v_seen || v_cat;
    begin v_amt := round((b->>'allocated')::numeric, 2); exception when others then raise exception 'invalid_budget_amount'; end;
    if v_amt is null or v_amt <= 0 or v_amt > 5000000 then raise exception 'invalid_budget_amount'; end if;
    v_out := v_out || jsonb_build_object('support_category', v_cat, 'allocated', v_amt);
  end loop;
  return v_out;
end; $$;
revoke all on function public._pm_staged_budgets(jsonb) from public, anon;

-- submit_pm_onboarding gains _budgets (named-argument callers are unaffected).
drop function if exists public.submit_pm_onboarding(uuid, text, text, text, date, date, date, text, text, uuid);
create function public.submit_pm_onboarding(
  _entity_id uuid, _participant_name text, _email text default null, _phone text default null, _date_of_birth date default null,
  _plan_start date default null, _plan_end date default null, _plan_file_path text default null, _notes text default null,
  _request_id uuid default null, _budgets jsonb default null
) returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid := coalesce(_request_id, gen_random_uuid()); v_budgets jsonb;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select b.tenant_id into v_tenant from public.business_entities b
    join public.business_entity_members m on m.entity_id = b.id and m.user_id = v_uid and m.active and m.role in ('owner','admin')
   where b.id = _entity_id and b.entity_type = 'plan_management' and b.status = 'active';
  if v_tenant is null then raise exception 'not_authorised'; end if;
  -- the plan file must sit under this request's own folder
  if _plan_file_path is not null and _plan_file_path not like _entity_id::text || '/' || v_id::text || '/%' then
    raise exception 'invalid_file_path';
  end if;
  v_budgets := public._pm_staged_budgets(_budgets);
  -- Budgets are loaded for the plan period, so it has to be known.
  if v_budgets is not null and (_plan_start is null or _plan_end is null) then raise exception 'plan_dates_required'; end if;
  insert into public.pm_onboarding_requests (id, entity_id, tenant_id, participant_name, email, phone, date_of_birth,
                                             plan_start, plan_end, plan_file_path, notes, created_by, staged_budgets)
  values (v_id, _entity_id, v_tenant, btrim(_participant_name), nullif(lower(btrim(_email)), ''), nullif(btrim(_phone), ''),
          _date_of_birth, _plan_start, _plan_end, _plan_file_path, nullif(btrim(_notes), ''), v_uid, v_budgets);
  return v_id;
end; $$;
revoke all on function public.submit_pm_onboarding(uuid, text, text, text, date, date, date, text, text, uuid, jsonb) from public, anon;
grant execute on function public.submit_pm_onboarding(uuid, text, text, text, date, date, date, text, text, uuid, jsonb) to authenticated;

-- On confirmation (decide_pm_onboarding sets status + client_id in one update) load the staged budgets.
create or replace function public.tg_pm_onboarding_load_budgets()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare b jsonb; v_existing integer;
begin
  if new.status = 'confirmed' and old.status is distinct from 'confirmed' and new.client_id is not null
     and new.staged_budgets is not null and jsonb_array_length(new.staged_budgets) > 0 and new.budgets_loaded_at is null then
    select count(*) into v_existing from public.funding_buckets fb
     where fb.client_id = new.client_id and coalesce(fb.is_active, true)
       and (fb.effective_until is null or fb.effective_until >= new.plan_start)
       and (fb.effective_from is null or fb.effective_from <= new.plan_end);
    if v_existing > 0 then
      new.budgets_note := 'The client already had ' || v_existing || ' live budget' || case when v_existing = 1 then '' else 's' end
        || ' for this plan period, so the staged budgets were not loaded — check the budgets on the client record.';
    else
      for b in select * from jsonb_array_elements(new.staged_budgets) loop
        insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, support_category,
                                            allocated_amount, effective_from, effective_until, is_active, review_status)
        values (new.tenant_id, new.client_id, 'ndis',
                public._ndis_support_category_label((b->>'support_category')::public.ndis_support_category),
                b->>'support_category', (b->>'support_category')::public.ndis_support_category,
                (b->>'allocated')::numeric, new.plan_start, new.plan_end, true, 'active');
      end loop;
      new.budgets_loaded_at := now();
    end if;
  end if;
  return new;
end; $$;
revoke all on function public.tg_pm_onboarding_load_budgets() from public, anon, authenticated;
drop trigger if exists pm_onboarding_load_budgets on public.pm_onboarding_requests;
create trigger pm_onboarding_load_budgets before update of status on public.pm_onboarding_requests
  for each row execute function public.tg_pm_onboarding_load_budgets();

-- The firm hears whether its budgets went live (the existing notice only said "now on your caseload").
create or replace function public.tg_pm_onboarding_budgets_notify()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.status = 'confirmed' and old.status is distinct from 'confirmed' and new.staged_budgets is not null then
    if new.budgets_loaded_at is not null then
      perform public._notify_entity_members(new.entity_id, 'Plan budgets live',
        new.participant_name || ': ' || jsonb_array_length(new.staged_budgets) || ' budget categor'
        || case when jsonb_array_length(new.staged_budgets) = 1 then 'y' else 'ies' end || ' loaded for the plan period.',
        'success', '/entity?s=pmonboard', true);
    elsif new.budgets_note is not null then
      perform public._notify_entity_members(new.entity_id, 'Plan budgets not loaded', new.participant_name || ': ' || new.budgets_note,
        'warning', '/entity?s=pmonboard', true);
    end if;
  end if;
  return new;
end; $$;
revoke all on function public.tg_pm_onboarding_budgets_notify() from public, anon, authenticated;
drop trigger if exists pm_onboarding_budgets_notify on public.pm_onboarding_requests;
create trigger pm_onboarding_budgets_notify after update of status on public.pm_onboarding_requests
  for each row execute function public.tg_pm_onboarding_budgets_notify();

-- ═══ 2. statements count intake invoices entered by a firm in another tenant ═════════════════════
select pg_temp._pmr_patch('public.get_participant_plan_statement(uuid,date,date)',
$old$
      and i.tenant_id = v_client.tenant_id
$old$,
$new$
      and (i.tenant_id = v_client.tenant_id or i.source_type = 'pm_intake')
$new$);

drop function pg_temp._pmr_patch(text, text, text);

select public._attach_auditor_write_block();
