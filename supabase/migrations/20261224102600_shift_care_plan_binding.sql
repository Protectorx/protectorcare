-- Several funders per client, part 1 (P08c): a shift says which of the client's plans it bills.
--
-- WHY. A client can hold more than one funding plan at a time (for example an NDIS plan and, with
-- P08a, a private agreement). resolve_shift_engagement() bills a shift to its client_shifts.care_plan_id
-- when one is set, and otherwise to the single plan of the shift's programme covering its date. With two
-- such plans it refuses ('ambiguous_engagement') and the shift is never billed. Nothing let a person set
-- care_plan_id, nothing checked it beyond "same client", and the budget picked a bucket by client and
-- programme only.
--
-- WHAT CHANGES
-- 1. tg_client_shifts_care_plan_binding(): a shift's care_plan_id must be a plan of the same client and
--    organisation, of the shift's programme, covering the shift's date. (A plan the writer cannot see
--    is left to RLS, which already refuses another organisation's plan.) A billed shift's plan cannot
--    change (the claim and invoice already follow it; take it off the invoice first).
-- 2. tg_client_shift_authorization_scope(): a change of plan resets the coordinator and PRTCAS
--    sign-offs, like a change of price or support item (the payer changes).
-- 3. Budgets are unchanged: the roster hold and the billing debit still take the client's oldest
--    bucket of the programme, as before, so a hold is always released by its debit. Holding and
--    spending the chosen plan's own budget needs the check and the hold on the server and is a task
--    of its own (P08d).
-- 4. resolve_shift_engagement(): a shift bound to a plan that no longer covers its date, or is of
--    another programme (the plan was edited after the shift was bound), is not billed to it: it is
--    refused with a reason, which raises the usual billing alert.
-- (2) and (4) are patched in place: each pattern must match exactly once or the migration
-- stops. A later full CREATE OR REPLACE of any of those functions must carry these changes over
-- (shift_care_plan_binding_regression.sql fails if it does not).

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. The chosen plan must fit the shift
-- ---------------------------------------------------------------------------------------------
create or replace function public._programme_of(_segment text)
returns text
language sql
immutable
parallel safe
set search_path to 'pg_catalog'
as $$
  -- The same grouping resolve_shift_engagement() uses.
  select case when lower(btrim(coalesce(_segment, ''))) in ('aged_care', 'agedcare', 'hcp', 'sah') then 'aged_care'
              else nullif(lower(btrim(coalesce(_segment, ''))), '') end;
$$;
comment on function public._programme_of(text) is
  'Programme a segment or plan type belongs to: aged-care aliases give aged_care; anything else as written.';

create or replace function public.tg_client_shifts_care_plan_binding()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'public'
as $$
declare
  p record;
begin
  -- A billed shift keeps its plan (even "none").
  if tg_op = 'UPDATE' and new.care_plan_id is distinct from old.care_plan_id then
    if public.shift_invoice_id(new.id) is not null then
      raise exception 'This shift is on an invoice, so the plan it bills cannot change. Take it off the invoice first.'
        using errcode = 'check_violation';
    end if;
  end if;
  if new.care_plan_id is null then
    return new;
  end if;
  -- Looked at again only when something that decides it changes.
  if tg_op = 'UPDATE'
     and new.care_plan_id is not distinct from old.care_plan_id
     and new.client_id is not distinct from old.client_id
     and new.shift_date is not distinct from old.shift_date
     and new.segment is not distinct from old.segment then
    return new;
  end if;

  -- A plan or participant of another organisation is a cross-tenant reference: the RLS ties
  -- (same_tenant_refs_insert/update) refuse it, and SEC16 covers writes that bypass RLS.
  if not public.ref_in_tenant('public.care_plans'::regclass, new.care_plan_id, new.tenant_id)
     or not public.ref_in_tenant('public.clients'::regclass, new.client_id, new.tenant_id) then
    return new;
  end if;

  select cp.id, cp.client_id, cp.tenant_id, cp.plan_start_date, cp.plan_end_date,
         public._programme_of(coalesce(cp.segment, cp.plan_type)) as programme
    into p
    from public.care_plans cp
   where cp.id = new.care_plan_id;
  -- Same organisation but not visible to the writer: left to RLS; billing re-checks the plan.
  if p.id is null then
    return new;
  end if;
  if p.client_id is distinct from new.client_id then
    raise exception 'The plan chosen for this shift is not one of this participant''s plans.'
      using errcode = '22023';
  end if;
  if new.shift_date is null or new.shift_date not between p.plan_start_date and p.plan_end_date then
    raise exception 'The plan chosen for this shift runs % to %, which does not cover the shift''s date (%).',
      p.plan_start_date, p.plan_end_date, new.shift_date
      using errcode = '22023';
  end if;
  if p.programme is distinct from public._programme_of(coalesce(new.segment, 'ndis')) then
    raise exception 'The plan chosen for this shift is a % plan, but the shift is billed as %. Choose a plan of the same kind.',
      replace(coalesce(p.programme, 'unknown'), '_', ' '), replace(coalesce(public._programme_of(new.segment), 'ndis'), '_', ' ')
      using errcode = '22023';
  end if;
  return new;
end $$;
comment on function public.tg_client_shifts_care_plan_binding() is
  'client_shifts: the plan a shift bills (care_plan_id) must be this client''s and organisation''s, of '
  'the shift''s programme and cover its date; a billed shift''s plan cannot change. Runs as the writer.';
revoke execute on function public.tg_client_shifts_care_plan_binding() from public, anon, authenticated;

drop trigger if exists trg_client_shifts_care_plan_binding on public.client_shifts;
create trigger trg_client_shifts_care_plan_binding
  before insert or update of care_plan_id, client_id, shift_date, segment
  on public.client_shifts
  for each row execute function public.tg_client_shifts_care_plan_binding();

-- ---------------------------------------------------------------------------------------------
-- 2 and 4. Patched in place (regular expressions; each must match exactly once). Each definition is normalised
--    to LF first: stored copies can carry CRLF (the patched function is then re-created with LF line endings).
-- ---------------------------------------------------------------------------------------------
do $do$
declare
  -- (function, pattern, replacement)
  v_patches text[][] := array[
    array['public.tg_client_shift_authorization_scope()',
      $p$(      if public\._support_item_code\(new\.ndis_support_item_number\) is distinct from public\._support_item_code\(old\.ndis_support_item_number\) then
        v_changed := v_changed \|\| 'support item'::text;
      end if;
)$p$,
      $r$\1      if new.care_plan_id is distinct from old.care_plan_id then v_changed := v_changed || 'funding plan'::text; end if;
$r$],
    array['public.resolve_shift_engagement(uuid)',
      $p$(    select cp\.id into v_plan from public\.care_plans cp
     where cp\.id = s\.care_plan_id and cp\.client_id = s\.client_id;
)$p$,
      $r$\1    -- P08c: a plan edited after the shift was bound no longer bills it.
    if v_plan is not null and not exists (
         select 1 from public.care_plans cp
          where cp.id = v_plan and s.shift_date between cp.plan_start_date and cp.plan_end_date) then
      return jsonb_build_object('resolved', false, 'reason', 'care_plan_not_covering_date', 'care_plan_id', v_plan);
    end if;
    if v_plan is not null and not exists (
         select 1 from public.care_plans cp
          where cp.id = v_plan
            and public._programme_of(coalesce(cp.segment, cp.plan_type)) is not distinct from public._programme_of(s.segment)) then
      return jsonb_build_object('resolved', false, 'reason', 'care_plan_wrong_programme', 'care_plan_id', v_plan);
    end if;
$r$]
  ];
  v_src text;
  i int;
  n int;
begin
  for i in 1 .. array_length(v_patches, 1) loop
    -- LF first: production's copies of these functions can carry CRLF, and both patterns span lines
    v_src := replace(pg_get_functiondef(v_patches[i][1]::regprocedure), E'\r\n', E'\n');
    select count(*) into n from regexp_matches(v_src, v_patches[i][2], 'g');
    if n <> 1 then
      raise exception '%: patch % pattern matched % times (expected 1)', v_patches[i][1], i, n;
    end if;
    execute regexp_replace(v_src, v_patches[i][2], v_patches[i][3]);
  end loop;
end $do$;

commit;
