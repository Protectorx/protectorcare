-- SERVICE-AGREEMENT REGISTER — Desktop design → agreements register with variations and the 80%
-- threshold.
--
-- * service_agreement_register(): every agreement with what has been spent (funding buckets of the
--   agreement's care plan: spent + committed) and the share of the agreement value used.
-- * Spend alerts: when use crosses 80% managers are told to vary the agreement before it runs out;
--   at 100% they are told again. Each fires once per agreement (reset when a variation is signed,
--   because the new version starts its own count).
-- * Variations: a signed agreement is varied by drafting a new version (parent_id → it). Signing
--   the variation supersedes the parent (record_service_agreement_signed, previous migration).
--   Drafts are edited in place; sent/signed ones never are.

alter table public.service_agreements
  add column if not exists alert_80_at timestamptz,
  add column if not exists alert_100_at timestamptz;

create unique index if not exists service_agreements_one_open_variation
  on public.service_agreements (parent_id) where parent_id is not null and status in ('draft','sent');

-- Spend for an agreement: the care plan's active funding buckets (spent + committed).
create or replace function public._agreement_spend(_care_plan_id uuid)
returns numeric language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(sum(coalesce(b.spent_amount, 0) + coalesce(b.committed_amount, 0)), 0)
    from public.funding_buckets b
   where b.care_plan_id = _care_plan_id and coalesce(b.is_active, true)
     and coalesce(b.review_status, 'active') = 'active';
$$;
revoke all on function public._agreement_spend(uuid) from public, anon, authenticated;

-- The current agreement for a care plan: the newest signed/sent/draft version in its chain.
create or replace function public._current_agreement(_care_plan_id uuid)
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select id from public.service_agreements
   where care_plan_id = _care_plan_id and status = 'signed'
   order by version desc, created_at desc limit 1;
$$;
revoke all on function public._current_agreement(uuid) from public, anon, authenticated;

create or replace function public._check_agreement_threshold(_care_plan_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare a record; v_spent numeric; v_pct numeric; v_client text;
begin
  select * into a from public.service_agreements where id = public._current_agreement(_care_plan_id);
  if a.id is null or coalesce(a.total_value, 0) <= 0 then return; end if;
  v_spent := public._agreement_spend(_care_plan_id);
  v_pct := v_spent / a.total_value;
  select name into v_client from public.clients where id = a.client_id;

  if v_pct >= 1 and a.alert_100_at is null then
    update public.service_agreements set alert_100_at = now(), alert_80_at = coalesce(alert_80_at, now()) where id = a.id;
    perform public._notify_tenant_managers(a.tenant_id, 'Service agreement fully used',
      format('%s has used %s%% of their service agreement ($%s of $%s). Further services need a variation.',
             coalesce(v_client, 'A client'), round(v_pct * 100), to_char(v_spent, 'FM999G999G990D00'), to_char(a.total_value, 'FM999G999G990D00')),
      'warning', '/client-management?tab=agreements');
  elsif v_pct >= 0.8 and a.alert_80_at is null then
    update public.service_agreements set alert_80_at = now() where id = a.id;
    perform public._notify_tenant_managers(a.tenant_id, 'Service agreement 80% used',
      format('%s has used %s%% of their service agreement ($%s of $%s). Vary it before it runs out.',
             coalesce(v_client, 'A client'), round(v_pct * 100), to_char(v_spent, 'FM999G999G990D00'), to_char(a.total_value, 'FM999G999G990D00')),
      'warning', '/client-management?tab=agreements');
  end if;
end; $$;
revoke all on function public._check_agreement_threshold(uuid) from public, anon, authenticated;

create or replace function public.tg_funding_bucket_agreement_threshold()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.care_plan_id is not null
     and (coalesce(new.spent_amount, 0) + coalesce(new.committed_amount, 0))
         > (coalesce(old.spent_amount, 0) + coalesce(old.committed_amount, 0)) then
    perform public._check_agreement_threshold(new.care_plan_id);
  end if;
  return new;
end; $$;
revoke all on function public.tg_funding_bucket_agreement_threshold() from public, anon, authenticated;
drop trigger if exists funding_bucket_agreement_threshold on public.funding_buckets;
create trigger funding_bucket_agreement_threshold after update of spent_amount, committed_amount on public.funding_buckets
  for each row execute function public.tg_funding_bucket_agreement_threshold();

create or replace function public.service_agreement_register()
returns table(id uuid, client_id uuid, client_name text, care_plan_id uuid, parent_id uuid, version integer, status text,
              start_date date, end_date date, total_value numeric, spent numeric, pct_used numeric,
              threshold text, lines jsonb, notes text, sent_at timestamptz, signed_at timestamptz,
              signed_document_id uuid, open_variation_id uuid, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then return; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) then return; end if;
  return query
  with base as (
    select a.*, c.name as cname,
           case when a.status = 'signed' and a.care_plan_id is not null then public._agreement_spend(a.care_plan_id) end as spend
      from public.service_agreements a join public.clients c on c.id = a.client_id
     where a.tenant_id = v_tenant
  )
  select b.id, b.client_id, b.cname, b.care_plan_id, b.parent_id, b.version, b.status, b.start_date, b.end_date,
         b.total_value, b.spend,
         case when b.spend is not null and b.total_value > 0 then round(b.spend / b.total_value * 100, 1) end,
         case when b.spend is null or b.total_value <= 0 then null
              when b.spend >= b.total_value then 'exhausted'
              when b.spend >= b.total_value * 0.8 then 'over_80'
              when b.end_date is not null and b.end_date < current_date + 30 then 'ending'
              else 'ok' end,
         b.lines, b.notes, b.sent_at, b.signed_at, b.signed_document_id,
         (select v.id from public.service_agreements v where v.parent_id = b.id and v.status in ('draft','sent') limit 1),
         b.created_at
    from base b
   order by case b.status when 'signed' then 0 when 'sent' then 1 when 'draft' then 2 else 3 end, b.cname, b.version desc;
end; $$;
revoke all on function public.service_agreement_register() from public, anon;
grant execute on function public.service_agreement_register() to authenticated;

-- Normalise edited lines: amount = hours × unit price unless an amount is given.
create or replace function public._agreement_lines(_lines jsonb)
returns jsonb language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'item_code', nullif(btrim(l->>'item_code'), ''),
           'description', coalesce(nullif(btrim(l->>'description'), ''), 'Support'),
           'category', nullif(btrim(l->>'category'), ''),
           'hours', nullif(l->>'hours', '')::numeric,
           'unit_price', nullif(l->>'unit_price', '')::numeric,
           'amount', round(coalesce(nullif(l->>'amount', '')::numeric,
                                    coalesce(nullif(l->>'hours', '')::numeric, 0) * coalesce(nullif(l->>'unit_price', '')::numeric, 0)), 2))), '[]'::jsonb)
    from jsonb_array_elements(coalesce(_lines, '[]'::jsonb)) l;
$$;

create or replace function public.update_service_agreement_draft(_agreement_id uuid, _lines jsonb, _start_date date, _end_date date, _notes text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record; v_lines jsonb; v_total numeric;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into a from public.service_agreements where id = _agreement_id for update;
  if a.id is null or a.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if a.status <> 'draft' then raise exception 'not_draft'; end if;
  if jsonb_typeof(coalesce(_lines, '[]'::jsonb)) <> 'array' then raise exception 'invalid_lines'; end if;
  if _start_date is not null and _end_date is not null and _end_date < _start_date then raise exception 'end_before_start'; end if;
  v_lines := public._agreement_lines(_lines);
  if exists (select 1 from jsonb_array_elements(v_lines) l where (l->>'amount')::numeric < 0) then raise exception 'negative_amount'; end if;
  select coalesce(sum((l->>'amount')::numeric), 0) into v_total from jsonb_array_elements(v_lines) l;
  update public.service_agreements
     set lines = v_lines, total_value = v_total, start_date = _start_date, end_date = _end_date,
         notes = nullif(btrim(_notes), ''), updated_at = now()
   where id = a.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (a.tenant_id, v_uid, 'service_agreement_edited', 'service_agreement', a.id,
          jsonb_build_object('total_value', a.total_value), jsonb_build_object('total_value', v_total));
  return jsonb_build_object('total_value', v_total);
end; $$;
revoke all on function public.update_service_agreement_draft(uuid, jsonb, date, date, text) from public, anon;
grant execute on function public.update_service_agreement_draft(uuid, jsonb, date, date, text) to authenticated;

-- Start a variation of a signed agreement: a draft copy one version up, edited then sent/signed.
create or replace function public.create_service_agreement_variation(_agreement_id uuid, _reason text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record; v_id uuid;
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
  insert into public.service_agreements (tenant_id, client_id, care_plan_id, parent_id, version, status, start_date, end_date,
                                         total_value, lines, notes, created_by)
  values (a.tenant_id, a.client_id, a.care_plan_id, a.id, a.version + 1, 'draft', a.start_date, a.end_date,
          a.total_value, a.lines, 'Variation: ' || btrim(_reason), v_uid)
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, v_uid, 'service_agreement_variation_started', 'service_agreement', v_id,
          jsonb_build_object('parent_id', a.id, 'version', a.version + 1, 'reason', btrim(_reason)));
  return v_id;
end; $$;
revoke all on function public.create_service_agreement_variation(uuid, text) from public, anon;
grant execute on function public.create_service_agreement_variation(uuid, text) to authenticated;

create or replace function public.cancel_service_agreement_draft(_agreement_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into a from public.service_agreements where id = _agreement_id;
  if a.id is null or a.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if a.status not in ('draft','sent') then raise exception 'not_cancellable'; end if;
  update public.service_agreements set status = 'cancelled', updated_at = now() where id = a.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, v_uid, 'service_agreement_cancelled', 'service_agreement', a.id, jsonb_build_object('status', a.status));
end; $$;
revoke all on function public.cancel_service_agreement_draft(uuid) from public, anon;
grant execute on function public.cancel_service_agreement_draft(uuid) to authenticated;

-- A newly signed version starts its own threshold count; re-check straight away in case the spend
-- is already past 80% of the new value.
create or replace function public.tg_agreement_signed_recheck()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.status = 'signed' and old.status is distinct from 'signed' and new.care_plan_id is not null then
    perform public._check_agreement_threshold(new.care_plan_id);
  end if;
  return new;
end; $$;
revoke all on function public.tg_agreement_signed_recheck() from public, anon, authenticated;
drop trigger if exists agreement_signed_recheck on public.service_agreements;
create trigger agreement_signed_recheck after update of status on public.service_agreements
  for each row execute function public.tg_agreement_signed_recheck();
