-- Coordination time is billed as NDIS Support Coordination only for an NDIS participant (board task Q50).
--
-- WHY. Coordination billing (SEC11, 20261225150100) bills 07_002_0106_8_3 (NDIS Support Coordination) at the NDIS
-- price limit for time on any client of the organisation. Time on an aged care (Support at Home) client became an
-- NDIS Support Coordination draft, billable in Billing Ops, with an NDIS claim draft where the claim route applies, for
-- someone who is not an NDIS participant.
--
-- WHAT CHANGES. The client must be in the NDIS programme on the day of the support, by C17C's rule (_client_has_ndis,
-- 20261225094400: their segment is not aged care, or an active, reviewed NDIS plan of theirs covers the day; a
-- subcontractor's mirror follows its participant). _client_has_ndis_on(client, day) is that rule for a given day: a
-- plan that ends after the support, or starts after it, is judged on the support's day, not on the day of approval.
-- - _coordinator_session_close makes no draft for a client who is not (the session's time is still recorded, and the
--   answer says not_ndis);
-- - _coordination_entry_quote says not_ndis for such a client's draft (one made before this, or a case note's), so
--   coordination_billing_drafts shows why and approve_coordination_billing refuses it. A draft like that can be voided,
--   or billed once the client's programme is corrected.
-- Starting a session is unchanged: the page's time and call timers still work on any client.

-- C17C's NDIS rule on a given day.
create or replace function public._client_has_ndis_on(_client uuid, _on date)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.clients c where c.id = public._participant_of(_client)
                    and not public._is_aged_care_segment(c.segment))
      or exists (select 1 from public.care_plans p
                  where p.client_id in (_client, public._participant_of(_client)) and lower(btrim(p.plan_type)) = 'ndis'
                    and not public._is_aged_care_segment(p.segment)
                    and p.status = 'active' and p.review_status = 'active'
                    and (p.plan_start_date is null or p.plan_start_date <= _on)
                    and (p.plan_end_date is null or p.plan_end_date >= _on));
$$;
revoke all on function public._client_has_ndis_on(uuid, date) from public, anon, authenticated;
comment on function public._client_has_ndis_on(uuid, date) is
  'Is the client in the NDIS programme on this day: segment not aged care, or an active, reviewed NDIS plan covering '
  'the day (C17C''s _client_has_ndis, for a given day) (Q50).';

create or replace function public._coordinator_session_close(_session_id uuid, _actor uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_item constant text := '07_002_0106_8_3';
  s public.coordinator_sessions;
  v_active integer;
  v_elapsed integer;
  v_date date;
  v_minutes numeric;
  v_hours numeric;
  v_price numeric;
  v_total numeric;
  v_entry uuid;
  v_ndis boolean;
begin
  select * into s from public.coordinator_sessions where id = _session_id for update;
  if s.id is null or s.ended_at is not null then return null; end if;
  -- A session the old browser code opened (its seconds were the browser's) closes without a draft.
  if s.idempotency_key is null or s.idempotency_key not like 'coordsrv\_%' escape '\' or s.last_seen_at is null then
    update public.coordinator_sessions set ended_at = now(), billing_processed = true where id = s.id;
    return jsonb_build_object('session_id', s.id, 'already_ended', false, 'active_seconds', coalesce(s.active_duration_seconds, 0),
                              'billing_entry_id', null, 'recorded_before_server_timing', true);
  end if;
  v_elapsed := round(greatest(extract(epoch from now() - s.started_at), 0))::integer;
  v_active := least(coalesce(s.active_duration_seconds, 0)
                    + round(least(greatest(extract(epoch from now() - coalesce(s.last_seen_at, s.started_at)), 0), 30))::integer,
                    v_elapsed);
  update public.coordinator_sessions
     set ended_at = now(), active_duration_seconds = v_active, idle_duration_seconds = greatest(v_elapsed - v_active, 0),
         billing_processed = true
   where id = s.id;

  -- NDIS Support Coordination is billed only for a client in the NDIS programme on the session's day.
  v_ndis := public._client_has_ndis_on(s.client_id, (s.started_at at time zone public.tenant_tz(s.tenant_id))::date);
  if v_active >= 36 and coalesce(s.is_billable, true) and v_ndis then
    v_date := (s.started_at at time zone public.tenant_tz(s.tenant_id))::date;
    v_minutes := round(v_active / 60.0, 2);
    v_hours := round(v_active / 3600.0, 2);
    begin
      v_price := coalesce(public.ndis_price_cap(v_item, 'national', v_date), 0);
    exception when others then
      v_price := 0;
    end;
    v_total := round(v_hours * v_price, 2);
    insert into public.coordinator_billing_entries (tenant_id, session_id, client_id, user_id, segment, support_item_number,
                                                    description, duration_minutes, unit_price, total_amount, status, idempotency_key)
    values (s.tenant_id, s.id, s.client_id, s.user_id, 'ndis', v_item,
            format('Support Coordination: %s (%s min)', replace(s.activity_type, '_', ' '), v_minutes),
            v_minutes, v_price, v_total, 'draft', 'billing_' || s.id)
    on conflict (idempotency_key) do nothing
    returning id into v_entry;
    if v_entry is not null then
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
      values (s.tenant_id, _actor, 'coordinator_session_billed', 'coordinator_sessions', s.id, null,
              jsonb_build_object('client_id', s.client_id, 'activity_type', s.activity_type, 'active_seconds', v_active,
                                 'duration_minutes', v_minutes, 'hours', v_hours, 'support_item_number', v_item,
                                 'unit_price', v_price, 'total_amount', v_total, 'billing_entry_id', v_entry,
                                 'service_date', v_date));
    end if;
  end if;
  return jsonb_build_object('session_id', s.id, 'already_ended', false, 'active_seconds', v_active, 'billing_entry_id', v_entry)
         || case when v_active >= 36 and not v_ndis then jsonb_build_object('not_ndis', true) else '{}'::jsonb end;
end $$;
revoke all on function public._coordinator_session_close(uuid, uuid) from public, anon, authenticated;

create or replace function public._coordination_entry_quote(_entry_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_item constant text := '07_002_0106_8_3';
  e public.coordinator_billing_entries;
  s public.coordinator_sessions;
  v_tz text;
  v_date date;
  v_minutes numeric;
  v_hours numeric;
  v_price numeric;
  v_total numeric;
begin
  select * into e from public.coordinator_billing_entries where id = _entry_id;
  if e.id is null then return jsonb_build_object('billable', false, 'reason', 'not_found'); end if;
  if e.status <> 'draft' then return jsonb_build_object('billable', false, 'reason', 'not_draft'); end if;
  if e.support_item_number is distinct from v_item then return jsonb_build_object('billable', false, 'reason', 'unsupported_item'); end if;
  if exists (select 1 from public.invoices i where i.tenant_id = e.tenant_id and i.source_type = 'coordination'
                and i.source_id = e.id and i.deleted_at is null) then
    return jsonb_build_object('billable', false, 'reason', 'already_invoiced');
  end if;
  v_tz := public.tenant_tz(e.tenant_id);

  if e.idempotency_key like 'billing\_%' escape '\' then
    -- A session: one this server timed (its key and last_seen_at), closed, for the entry's participant, and the
    -- entry is the one the close made for it.
    select * into s from public.coordinator_sessions
     where id = e.session_id and tenant_id = e.tenant_id and e.idempotency_key = 'billing_' || id::text;
    if s.id is null or s.client_id is distinct from e.client_id or s.user_id is distinct from e.user_id then
      return jsonb_build_object('billable', false, 'reason', 'activity_not_recorded');
    end if;
    if s.idempotency_key not like 'coordsrv\_%' escape '\' or s.last_seen_at is null then
      return jsonb_build_object('billable', false, 'reason', 'recorded_before_server_timing');
    end if;
    if s.ended_at is null then return jsonb_build_object('billable', false, 'reason', 'activity_not_recorded'); end if;
    v_minutes := round(coalesce(s.active_duration_seconds, 0) / 60.0, 2);
    v_hours := round(coalesce(s.active_duration_seconds, 0) / 3600.0, 2);
    v_date := (s.started_at at time zone v_tz)::date;
  elsif e.idempotency_key like 'sc\_note\_%' escape '\' then
    -- A billable case note: add_sc_case_note wrote this entry (its minutes, at most 600, included) and keyed it to
    -- the note, written by the same person.
    if e.duration_minutes is null or e.duration_minutes <= 0 or e.duration_minutes > 600
       or not exists (select 1 from public.client_notes n
                       where e.idempotency_key = 'sc_note_' || n.id::text and n.sc_billing_entry_id = e.id
                         and n.tenant_id = e.tenant_id and n.client_id = e.client_id and n.author_id = e.user_id::text
                         and coalesce(n.sc_billable, false)) then
      return jsonb_build_object('billable', false, 'reason', 'activity_not_recorded');
    end if;
    v_minutes := round(e.duration_minutes, 2);
    v_hours := round(e.duration_minutes / 60.0, 2);
    v_date := (e.created_at at time zone v_tz)::date;
  else
    return jsonb_build_object('billable', false, 'reason', 'activity_not_recorded');
  end if;

  -- NDIS Support Coordination only for a client in the NDIS programme on the day of the support: not an aged care
  -- (Support at Home) client with no active, reviewed NDIS plan covering it.
  if not public._client_has_ndis_on(e.client_id, v_date) then
    return jsonb_build_object('billable', false, 'reason', 'not_ndis');
  end if;
  v_price := public.ndis_price_cap(v_item, 'national', v_date);
  if v_price is null or v_price <= 0 then return jsonb_build_object('billable', false, 'reason', 'unpriced'); end if;
  v_total := round(v_hours * v_price, 2);
  if v_total <= 0 then return jsonb_build_object('billable', false, 'reason', 'too_short_to_claim'); end if;
  return jsonb_build_object('billable', true, 'minutes', v_minutes, 'hours', v_hours, 'unit_price', v_price,
                            'total', v_total, 'service_date', v_date);
end $$;
revoke all on function public._coordination_entry_quote(uuid) from public, anon, authenticated;
