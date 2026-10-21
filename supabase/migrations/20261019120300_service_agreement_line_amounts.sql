-- E2E #8: the service agreement offered for signature showed every line as "$0.00"
-- ("120 h · $67.56/h · $0.00") and "Total agreed value" showed the plan budget ($45,800) instead of
-- the sum of the lines (≈ $13,512). The participant / nominee was asked to sign inconsistent figures.
--
-- Cause: care_plan_supports.allocated_amount is NOT NULL DEFAULT 0, and CarePlanUpload saved 0 when
-- the plan states hours and a rate but no amount. _draft_service_agreement computed each line as
-- coalesce(allocated_amount, hours × rate) — so the stored 0 won — and then, the lines summing to 0,
-- fell back to care_plans.total_budget for the total. The staff previews (care_plan_approval_preview,
-- care_plan_intake_chain) used the same expressions.
--
-- Fix:
--   * _support_line_amount(): a support's line amount is its allocated amount when one is stated
--     (> 0), otherwise hours × unit price. 0 in allocated_amount means "not stated" — the column
--     cannot hold NULL.
--   * _care_plan_agreement_value(): the agreement value is the SUM OF ITS LINES. The plan budget is
--     used only when the plan has no support lines at all (an un-itemised agreement), never to stand
--     in for lines whose amounts were missing.
--   * _draft_service_agreement (latest: 20260927120000), care_plan_approval_preview (latest:
--     20260927120000) and care_plan_intake_chain (latest: 20260928120000) use both. Every reader of
--     the stored agreement (participant /m/p and family /m/f via _mportal_agreement_view, mportal_plan,
--     the staff register) shows the stored lines and total_value, so they are right once the stored
--     agreement is.
--   * _agreement_lines_fill_amounts(): an agreement line with hours and a rate but a missing / 0
--     amount gets amount = hours × rate. Used by:
--       - create_service_agreement_variation (latest: 20260927130000): a variation of an agreement
--         signed with $0 lines starts with priced lines (and their sum as its total), so correcting a
--         signed agreement is the normal variation flow;
--       - _repair_service_agreement_amounts(), run once below: agreements still in DRAFT or SENT
--         (nobody has signed them) get their lines priced and the total recomputed as their sum, each
--         repair audit-logged. SIGNED / superseded agreements are evidence of what was signed (the
--         acceptance snapshot and its hash) and are NOT changed.
--   * care_plan_supports keeps what the plan states (0 = no amount stated): funding buckets are built
--     from stated amounts, and a costed line must not be passed off as plan funding. The front end
--     (CarePlanUpload, CarePlanSupportsEditor) shows the hours × rate amount the agreement will use,
--     marked as such, instead of "$0.00".

-- ── amounts ───────────────────────────────────────────────────────────────────────────────────────
create or replace function public._support_line_amount(_allocated numeric, _hours numeric, _unit_price numeric)
returns numeric
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(nullif(_allocated, 0), round(coalesce(_hours, 0) * coalesce(_unit_price, 0), 2), 0);
$$;
revoke all on function public._support_line_amount(numeric, numeric, numeric) from public, anon;
grant execute on function public._support_line_amount(numeric, numeric, numeric) to authenticated, service_role;

comment on function public._support_line_amount(numeric, numeric, numeric) is
  'E2E #8: a care-plan support''s agreement line amount — the allocated amount when stated (> 0; the column defaults to 0 = not stated), otherwise hours × unit price.';

create or replace function public._care_plan_agreement_value(_care_plan_id uuid, _review_statuses text[])
returns numeric
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  -- _review_statuses NULL = every support line of the plan.
  select case when count(s.id) = 0 then coalesce(max(p.total_budget), 0)
              else sum(public._support_line_amount(s.allocated_amount, s.allocated_hours, s.unit_price)) end
    from public.care_plans p
    left join public.care_plan_supports s
      on s.care_plan_id = p.id
     and (_review_statuses is null or coalesce(s.review_status, 'active') = any(_review_statuses))
   where p.id = _care_plan_id;
$$;
revoke all on function public._care_plan_agreement_value(uuid, text[]) from public, anon, authenticated;

comment on function public._care_plan_agreement_value(uuid, text[]) is
  'E2E #8: the agreement value for a care plan — the sum of its support line amounts; the plan budget only when it has no support lines at all.';

-- An agreement line's numeric field, or NULL when it is missing / not a plain number.
create or replace function public._agreement_line_num(_line jsonb, _key text)
returns numeric
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case when (_line->>_key) ~ '^-?[0-9]+(\.[0-9]+)?$' then (_line->>_key)::numeric end;
$$;
revoke all on function public._agreement_line_num(jsonb, text) from public, anon, authenticated;

create or replace function public._agreement_lines_fill_amounts(_lines jsonb)
returns jsonb
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when jsonb_typeof(_lines) is distinct from 'array' then _lines
    else (select coalesce(jsonb_agg(case
                   when jsonb_typeof(t.l) = 'object'
                    and coalesce(public._agreement_line_num(t.l, 'amount'), 0) = 0
                    and public._agreement_line_num(t.l, 'hours') > 0
                    and public._agreement_line_num(t.l, 'unit_price') > 0
                   then jsonb_set(t.l, '{amount}', to_jsonb(round(public._agreement_line_num(t.l, 'hours')
                                                                  * public._agreement_line_num(t.l, 'unit_price'), 2)))
                   else t.l end order by t.ord), '[]'::jsonb)
            from jsonb_array_elements(_lines) with ordinality as t(l, ord))
  end;
$$;
revoke all on function public._agreement_lines_fill_amounts(jsonb) from public, anon, authenticated;

comment on function public._agreement_lines_fill_amounts(jsonb) is
  'E2E #8: agreement lines with hours and a rate but a missing / 0 amount get amount = hours × rate; every other line is unchanged.';

create or replace function public._agreement_lines_total(_lines jsonb)
returns numeric
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(sum(coalesce(public._agreement_line_num(l, 'amount'), 0)), 0)
    from jsonb_array_elements(case when jsonb_typeof(_lines) = 'array' then _lines else '[]'::jsonb end) l;
$$;
revoke all on function public._agreement_lines_total(jsonb) from public, anon, authenticated;

-- ── the drafter ───────────────────────────────────────────────────────────────────────────────────
-- Latest definition: 20260927120000. Changed: line amount and total (above).
create or replace function public._draft_service_agreement(_care_plan_id uuid, _by uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare p record; v_id uuid; v_lines jsonb; v_total numeric;
begin
  select id, tenant_id, client_id, plan_start_date, plan_end_date, total_budget into p
    from public.care_plans where id = _care_plan_id;
  if p.id is null then return null; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'item_code', s.item_code, 'description', coalesce(nullif(s.description, ''), s.support_category, 'Support'),
           'category', s.support_category, 'hours', s.allocated_hours, 'unit_price', s.unit_price,
           'amount', public._support_line_amount(s.allocated_amount, s.allocated_hours, s.unit_price))
           order by s.support_category, s.item_code), '[]'::jsonb)
    into v_lines
    from public.care_plan_supports s
   where s.care_plan_id = _care_plan_id and coalesce(s.review_status, 'active') = 'active';
  -- The total is the sum of the lines; the plan budget only when nothing is itemised.
  v_total := public._care_plan_agreement_value(_care_plan_id, array['active']);

  -- Any live version in the plan's chain counts (a signed variation supersedes the original).
  select id into v_id from public.service_agreements
   where care_plan_id = _care_plan_id and status in ('draft','sent','signed')
   order by version desc, created_at desc limit 1;
  if v_id is null then
    insert into public.service_agreements (tenant_id, client_id, care_plan_id, start_date, end_date, total_value, lines, created_by)
    values (p.tenant_id, p.client_id, p.id, p.plan_start_date, p.plan_end_date, v_total, v_lines, _by)
    returning id into v_id;
  else
    update public.service_agreements set lines = v_lines, total_value = v_total, start_date = p.plan_start_date,
           end_date = p.plan_end_date, updated_at = now()
     where id = v_id and status = 'draft' and parent_id is null;
  end if;
  return v_id;
end; $$;
revoke all on function public._draft_service_agreement(uuid, uuid) from public, anon, authenticated;

-- ── staff previews ────────────────────────────────────────────────────────────────────────────────
-- Latest definition: 20260927120000. Changed: agreement_value (all of the plan's support lines, as before).
create or replace function public.care_plan_approval_preview(_ids uuid[])
returns table(care_plan_id uuid, client_id uuid, client_name text, draft_shifts integer, supports integer,
              agreement_value numeric, portal_invites jsonb)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if auth.uid() is null or v_tenant is null or not public.is_tenant_staff(auth.uid()) then return; end if;
  return query
  select p.id, p.client_id, c.name,
         (select count(*)::int from public.client_shifts s where s.care_plan_id = p.id and s.status = 'draft'),
         (select count(*)::int from public.care_plan_supports s where s.care_plan_id = p.id),
         public._care_plan_agreement_value(p.id, null)::numeric,
         public._portal_invite_candidates(p.client_id)
    from public.care_plans p join public.clients c on c.id = p.client_id
   where p.id = any(_ids) and p.tenant_id = v_tenant and p.review_status = 'pending_review';
end; $$;
revoke all on function public.care_plan_approval_preview(uuid[]) from public, anon;
grant execute on function public.care_plan_approval_preview(uuid[]) to authenticated;

-- care_plan_intake_chain (latest: 20260928120000) is long; only its two amount expressions change.
-- Patched in place, each replacement asserting it matched exactly once.
do $$
declare d text; v_old text; v_new text;
begin
  d := pg_get_functiondef('public.care_plan_intake_chain(uuid)'::regprocedure);

  v_old := $x$'amount', coalesce(s.allocated_amount, round(coalesce(s.allocated_hours, 0) * coalesce(s.unit_price, 0), 2)))$x$;
  v_new := $x$'amount', public._support_line_amount(s.allocated_amount, s.allocated_hours, s.unit_price))$x$;
  if (length(d) - length(replace(d, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'E2E #8: care_plan_intake_chain amount patch expected 1 match';
  end if;
  d := replace(d, v_old, v_new);

  v_old := $x$'agreement_value', coalesce(nullif((select sum(coalesce(s.allocated_amount, coalesce(s.allocated_hours, 0) * coalesce(s.unit_price, 0)))
                                          from public.care_plan_supports s
                                         where s.care_plan_id = p.id and coalesce(s.review_status, 'active') in ('active','pending_review')), 0),
                                p.total_budget, 0),$x$;
  v_new := $x$'agreement_value', public._care_plan_agreement_value(p.id, array['active','pending_review']),$x$;
  if (length(d) - length(replace(d, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'E2E #8: care_plan_intake_chain agreement_value patch expected 1 match';
  end if;
  d := replace(d, v_old, v_new);
  execute d;
end $$;

-- ── variations ────────────────────────────────────────────────────────────────────────────────────
-- Latest definition: 20260927130000. Changed: the copied lines are priced (_agreement_lines_fill_amounts);
-- when that priced any line, the variation's total is the sum of its lines. Otherwise as before.
-- Also declared VOLATILE (it writes).
create or replace function public.create_service_agreement_variation(_agreement_id uuid, _reason text)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record; v_id uuid; v_lines jsonb; v_total numeric;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into a from public.service_agreements where id = _agreement_id for update;
  if a.id is null or a.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if a.status <> 'signed' then raise exception 'only_signed_can_be_varied'; end if;
  if nullif(btrim(_reason), '') is null then raise exception 'reason_required'; end if;
  if exists (select 1 from public.service_agreements where parent_id = a.id and status in ('draft','sent')) then
    raise exception 'variation_already_open';
  end if;
  v_lines := public._agreement_lines_fill_amounts(a.lines);
  v_total := case when v_lines is distinct from a.lines then public._agreement_lines_total(v_lines) else a.total_value end;
  insert into public.service_agreements (tenant_id, client_id, care_plan_id, parent_id, version, status, start_date, end_date,
                                         total_value, lines, notes, created_by)
  values (a.tenant_id, a.client_id, a.care_plan_id, a.id, a.version + 1, 'draft', a.start_date, a.end_date,
          v_total, v_lines, 'Variation: ' || btrim(_reason), v_uid)
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, v_uid, 'service_agreement_variation_started', 'service_agreement', v_id,
          jsonb_build_object('parent_id', a.id, 'version', a.version + 1, 'reason', btrim(_reason)));
  return v_id;
end; $$;
revoke all on function public.create_service_agreement_variation(uuid, text) from public, anon;
grant execute on function public.create_service_agreement_variation(uuid, text) to authenticated;

-- ── repair unsigned agreements ────────────────────────────────────────────────────────────────────
create or replace function public._repair_service_agreement_amounts()
returns integer
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r record; v_lines jsonb; v_total numeric; n int := 0;
begin
  for r in
    select a.id, a.tenant_id, a.status, a.lines, a.total_value
      from public.service_agreements a
     where a.status in ('draft', 'sent')
       and jsonb_typeof(a.lines) = 'array'
       and public._agreement_lines_fill_amounts(a.lines) is distinct from a.lines
     for update of a
  loop
    v_lines := public._agreement_lines_fill_amounts(r.lines);
    v_total := public._agreement_lines_total(v_lines);
    update public.service_agreements set lines = v_lines, total_value = v_total, updated_at = now() where id = r.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (r.tenant_id, null, 'service_agreement_amounts_repaired', 'service_agreement', r.id,
            jsonb_build_object('status', r.status, 'total_value', r.total_value, 'lines', r.lines),
            jsonb_build_object('total_value', v_total, 'lines', v_lines, 'reason',
                               'E2E #8: line amounts were 0 although hours and a rate were set; total recomputed as the sum of the lines'));
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public._repair_service_agreement_amounts() from public, anon, authenticated;
grant execute on function public._repair_service_agreement_amounts() to service_role;

comment on function public._repair_service_agreement_amounts() is
  'E2E #8 repair (re-runnable, idempotent): unsigned (draft / sent) agreements whose lines have hours and a rate but a 0 amount get line amounts = hours × rate and total = sum of lines, audit-logged. Signed agreements are never changed.';

select public._repair_service_agreement_amounts();
