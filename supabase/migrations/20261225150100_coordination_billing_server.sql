-- Support coordination billing on the server (board task SEC11, split from SEC2's inventory).
--
-- WHY. Coordinator time (time on a participant's profile, and phone calls, in Client Management) was timed in the
-- browser: the page counted active seconds with its own timers, priced them, and wrote coordinator_sessions and a
-- draft coordinator_billing_entries row with whatever duration, price and total it chose. Approving a draft (Billing
-- Ops) was five separate browser calls: an invoice, its line, a budget debit and an NDIS claim draft (both
-- "non-fatal", so an invoice could exist with no debit or no claim), then marking the entry billed. A modified
-- browser could bill any duration at any price, and a failure halfway left the pieces out of step.
--
-- WHAT CHANGES
-- 1. Time is recorded by the server, from its own clock, for a staff login (manager, company admin, platform admin:
--    the people who reach Client Management) on a participant of their own organisation:
--    - coordinator_session_start(client, activity) opens a session. A person has one open session at a time:
--      starting one closes any other they have open (a participant switch, a phone call during profile time), so
--      their sessions never overlap. Starts are serialised per person (an advisory lock) and a unique index allows
--      one open server-timed session per person, so two starts at once cannot leave two open;
--    - coordinator_session_ping(session) is sent while the session is live (the page sends it every 30 seconds while
--      the person is active on the profile, and throughout a phone call). Each ping counts the time since the
--      previous one, at most 60 seconds, so a session is never credited more than the time it was open and
--      pinging, and a gap (the person idle, the tab asleep, the tab closed) counts at most a minute;
--    - coordinator_session_end(session) closes it, counting the last stretch since the last ping (at most 30
--      seconds). A session closed with at least 36 seconds (0.01 hours, the claim's unit) becomes a draft entry,
--      priced at the 07_002_0106_8_3 price limit (national, as before) on the organisation's date of the session;
--      hours are rounded to 0.01 and the total is hours x price. Ending twice changes nothing.
-- 2. The quote: _coordination_entry_quote(entry) works a draft's hours out again from what was recorded: a session
--    timed by this server (sessions recorded by the old browser code are refused, as their seconds were the
--    browser's), or the case note add_sc_case_note billed (the entry it wrote, minutes included, up to its 600-minute
--    limit, tied to the note by the entry's key and written by the note's author). It prices them at the price limit
--    on the organisation's date of the support. coordination_billing_drafts() lists the organisation's drafts with
--    that quote (or why one cannot be billed), and Billing Ops shows it, so what the approver sees is what is billed.
--    void_coordination_draft(entry, reason) sets aside a draft that cannot or should not be billed (audited).
-- 3. approve_coordination_billing(entry, expected_total) bills a draft in one transaction at its quote, and refuses
--    when the total is not the one the approver was shown, or when the entry already has a coordination invoice
--    (one an old browser tab made before this change). It then writes the invoice, its line, the debit
--    on the participant's Coordination budget (when they have one), the NDIS claim draft and the audit row; any
--    failure writes none of them. The NDIS claim is drafted only for an NDIA-managed participant of an organisation
--    that may claim directly (tenant_can_claim_directly): a plan-managed or self-managed participant is invoiced,
--    not claimed from the NDIA, and an organisation under an umbrella provider does not lodge its own claims (the
--    claim registration gate, 20260802090000, refused those, which the browser used to ignore). The claim gates
--    still apply to the claim, and a refusal there refuses the approval. The invoice names the participant
--    (billing_client_id).
-- 4. Browser logins can no longer insert, update or delete coordinator_sessions or coordinator_billing_entries
--    (reading is unchanged). Only these functions and add_sc_case_note write them.
-- 5. coordination_billed, coordinator_session_billed and coordination_draft_voided become server-only audit actions.

alter table public.coordinator_sessions add column if not exists last_seen_at timestamptz;
comment on column public.coordinator_sessions.last_seen_at is
  'Server time of the last start or ping: the next ping counts the time since then, at most 60 seconds (SEC11).';

-- The caller's organisation, for a staff login that is not an auditor account.
create or replace function public._coordination_staff_tenant()
returns uuid
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public._is_auditor_account(v_uid) then raise exception 'read_only' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  return v_tenant;
end $$;
revoke all on function public._coordination_staff_tenant() from public, anon, authenticated;

-- Close an open session: count its last stretch, and make its draft entry when it reaches 0.01 hours. The caller
-- has checked whose session it is and locked it.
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

  if v_active >= 36 and coalesce(s.is_billable, true) then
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
  return jsonb_build_object('session_id', s.id, 'already_ended', false, 'active_seconds', v_active, 'billing_entry_id', v_entry);
end $$;
revoke all on function public._coordinator_session_close(uuid, uuid) from public, anon, authenticated;

create or replace function public.coordinator_session_start(_client_id uuid, _activity_type text default 'profile_view')
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public._coordination_staff_tenant();
  v_open uuid;
  v_id uuid;
begin
  if _activity_type is null or _activity_type !~ '^[a-z_]{1,40}$' then
    raise exception 'invalid_activity' using errcode = '22023';
  end if;
  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant and c.deleted_at is null) then
    raise exception 'client_not_found' using errcode = '22023';
  end if;
  -- One open session per person: serialise this person's starts, then close the others first.
  perform pg_advisory_xact_lock(hashtextextended('coordinator_session_start:' || v_uid::text, 0));
  for v_open in
    select cs.id from public.coordinator_sessions cs
     where cs.user_id = v_uid and cs.ended_at is null
     order by cs.started_at
       for update
  loop
    perform public._coordinator_session_close(v_open, v_uid);
  end loop;
  insert into public.coordinator_sessions (tenant_id, user_id, client_id, activity_type, started_at, last_seen_at,
                                           active_duration_seconds, idle_duration_seconds, billing_processed, idempotency_key)
  values (v_tenant, v_uid, _client_id, _activity_type, now(), now(), 0, 0, false, 'coordsrv_' || gen_random_uuid())
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.coordinator_session_start(uuid, text) from public, anon;
grant execute on function public.coordinator_session_start(uuid, text) to authenticated;
comment on function public.coordinator_session_start(uuid, text) is
  'Open a coordinator time session on a participant of the caller''s organisation (staff only), closing the caller''s '
  'other open sessions; its time is counted by the server (SEC11).';

create or replace function public.coordinator_session_ping(_session_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid := public._coordination_staff_tenant();
  s public.coordinator_sessions;
  v_credit integer;
begin
  select * into s from public.coordinator_sessions where id = _session_id for update;
  if s.id is null or s.user_id is distinct from auth.uid() or s.tenant_id is distinct from v_tenant then
    raise exception 'session_not_found' using errcode = '22023';
  end if;
  if s.ended_at is not null then raise exception 'session_ended' using errcode = '22023'; end if;
  v_credit := round(least(greatest(extract(epoch from now() - coalesce(s.last_seen_at, s.started_at)), 0), 60))::integer;
  update public.coordinator_sessions
     set active_duration_seconds = coalesce(active_duration_seconds, 0) + v_credit, last_seen_at = now()
   where id = s.id
   returning * into s;
  return jsonb_build_object('session_id', s.id, 'active_seconds', coalesce(s.active_duration_seconds, 0), 'credited', v_credit);
end $$;
revoke all on function public.coordinator_session_ping(uuid) from public, anon;
grant execute on function public.coordinator_session_ping(uuid) to authenticated;
comment on function public.coordinator_session_ping(uuid) is
  'The caller''s open session is live: counts the time since the last ping, at most 60 seconds (SEC11).';

create or replace function public.coordinator_session_end(_session_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public._coordination_staff_tenant();
  s public.coordinator_sessions;
begin
  select * into s from public.coordinator_sessions where id = _session_id for update;
  if s.id is null or s.user_id is distinct from v_uid or s.tenant_id is distinct from v_tenant then
    raise exception 'session_not_found' using errcode = '22023';
  end if;
  if s.ended_at is not null then
    return jsonb_build_object('session_id', s.id, 'already_ended', true, 'active_seconds', coalesce(s.active_duration_seconds, 0),
                              'billing_entry_id', (select e.id from public.coordinator_billing_entries e
                                                    where e.idempotency_key = 'billing_' || s.id));
  end if;
  return public._coordinator_session_close(s.id, v_uid);
end $$;
revoke all on function public.coordinator_session_end(uuid) from public, anon;
grant execute on function public.coordinator_session_end(uuid) to authenticated;
comment on function public.coordinator_session_end(uuid) is
  'Close the caller''s session; at least 0.01 hours of server-counted time becomes a priced draft billing entry (SEC11).';

-- One open server-timed session per person (start closes the others under its lock; this makes it a rule).
create unique index if not exists coordinator_sessions_one_open_per_person
  on public.coordinator_sessions (user_id)
  where ended_at is null and idempotency_key like 'coordsrv\_%';

-- What a draft bills at, worked out again from what was recorded; billable false with a reason when it cannot be.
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

  v_price := public.ndis_price_cap(v_item, 'national', v_date);
  if v_price is null or v_price <= 0 then return jsonb_build_object('billable', false, 'reason', 'unpriced'); end if;
  v_total := round(v_hours * v_price, 2);
  if v_total <= 0 then return jsonb_build_object('billable', false, 'reason', 'too_short_to_claim'); end if;
  return jsonb_build_object('billable', true, 'minutes', v_minutes, 'hours', v_hours, 'unit_price', v_price,
                            'total', v_total, 'service_date', v_date);
end $$;
revoke all on function public._coordination_entry_quote(uuid) from public, anon, authenticated;

-- The organisation's drafts, each with what it would bill at (or why it cannot be billed): what Billing Ops shows.
create or replace function public.coordination_billing_drafts()
returns table (id uuid, client_id uuid, client_name text, recorded_by uuid, recorded_by_name text, description text,
               created_at timestamptz, billable boolean, reason text, duration_minutes numeric, hours numeric,
               unit_price numeric, total numeric, service_date date)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid := public._coordination_staff_tenant();
begin
  return query
    select e.id, e.client_id, c.name::text, e.user_id, p.full_name::text, e.description, e.created_at,
           coalesce((q ->> 'billable')::boolean, false), q ->> 'reason', (q ->> 'minutes')::numeric, (q ->> 'hours')::numeric,
           (q ->> 'unit_price')::numeric, (q ->> 'total')::numeric, (q ->> 'service_date')::date
      from public.coordinator_billing_entries e
      left join public.clients c on c.id = e.client_id
      left join public.profiles p on p.id = e.user_id
      cross join lateral public._coordination_entry_quote(e.id) q
     where e.tenant_id = v_tenant and e.status = 'draft'
     order by e.created_at desc, e.id
     limit 500;
end $$;
revoke all on function public.coordination_billing_drafts() from public, anon;
grant execute on function public.coordination_billing_drafts() to authenticated;
comment on function public.coordination_billing_drafts() is
  'The caller''s organisation''s draft coordination entries (staff only), each with the server''s quote or why it '
  'cannot be billed: what Billing Ops shows (SEC11).';

-- Set aside a draft that cannot or should not be billed.
create or replace function public.void_coordination_draft(_entry_id uuid, _reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public._coordination_staff_tenant();
  e public.coordinator_billing_entries;
begin
  if length(btrim(coalesce(_reason, ''))) < 5 then raise exception 'reason_required' using errcode = '22023'; end if;
  select * into e from public.coordinator_billing_entries where id = _entry_id for update;
  if e.id is null or e.tenant_id is distinct from v_tenant then raise exception 'not_found' using errcode = '22023'; end if;
  if e.status <> 'draft' then raise exception 'not_draft' using errcode = '22023'; end if;
  update public.coordinator_billing_entries set status = 'void', updated_at = now() where id = e.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (e.tenant_id, v_uid, 'coordination_draft_voided', 'coordinator_billing_entries', e.id,
          jsonb_build_object('status', e.status, 'duration_minutes', e.duration_minutes, 'total_amount', e.total_amount),
          jsonb_build_object('status', 'void', 'reason', btrim(_reason)));
  return jsonb_build_object('entry_id', e.id, 'status', 'void');
end $$;
revoke all on function public.void_coordination_draft(uuid, text) from public, anon;
grant execute on function public.void_coordination_draft(uuid, text) to authenticated;
comment on function public.void_coordination_draft(uuid, text) is
  'Set aside a draft coordination entry with a reason (staff only, own organisation; audited) (SEC11).';

create or replace function public.approve_coordination_billing(_entry_id uuid, _expected_total numeric default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public._coordination_staff_tenant();
  v_item constant text := '07_002_0106_8_3';
  e public.coordinator_billing_entries;
  v_quote jsonb;
  v_tz text;
  v_date date;
  v_today date;
  v_minutes numeric;
  v_hours numeric;
  v_price numeric;
  v_total numeric;
  v_number text;
  v_invoice uuid;
  v_bucket uuid;
  v_claim uuid;
  v_route text;
begin
  select * into e from public.coordinator_billing_entries where id = _entry_id for update;
  if e.id is null or e.tenant_id is distinct from v_tenant then raise exception 'not_found' using errcode = '22023'; end if;
  v_tz := public.tenant_tz(e.tenant_id);
  v_today := (now() at time zone v_tz)::date;
  v_quote := public._coordination_entry_quote(e.id);
  if not coalesce((v_quote ->> 'billable')::boolean, false) then
    raise exception '%', coalesce(v_quote ->> 'reason', 'not_billable') using errcode = '22023';
  end if;
  v_minutes := (v_quote ->> 'minutes')::numeric;
  v_hours := (v_quote ->> 'hours')::numeric;
  v_price := (v_quote ->> 'unit_price')::numeric;
  v_total := (v_quote ->> 'total')::numeric;
  v_date := (v_quote ->> 'service_date')::date;
  if _expected_total is not null and round(_expected_total, 2) <> v_total then
    raise exception 'total_changed' using errcode = '22023',
      detail = format('The server bills %s (%s h at %s), not the %s shown. Reload and check.', v_total, v_hours, v_price, round(_expected_total, 2));
  end if;

  v_number := public.next_invoice_number(e.tenant_id, 'INV-COORD');
  insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, issued_date, due_date, created_by,
                               source_type, source_id, billing_client_id, notes)
  values (e.tenant_id, v_number, v_total, 0, v_total, v_today, v_today + 14, v_uid, 'coordination', e.id, e.client_id,
          format('Support Coordination (0106): %s h on %s.', v_hours, v_date))
  returning id into v_invoice;

  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date,
                                         sort_order, support_item_number, unit)
  values (e.tenant_id, v_invoice, format('NDIS %s: Support Coordination (%s min)', v_item, v_minutes), v_hours, v_price, 0,
          v_date, 1, v_item, 'H');

  -- The participant's Coordination budget, oldest active bucket first (as bill_completed_shift debits).
  select b.id into v_bucket
    from public.funding_buckets b
   where b.client_id = e.client_id and b.segment = coalesce(e.segment, 'ndis') and coalesce(b.is_active, true)
     and b.category_code = public.ndis_item_bucket_code(v_item)
   order by b.created_at
   limit 1;
  if v_bucket is not null then
    insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id,
                                      invoice_id, idempotency_key, description, created_by)
    values (e.tenant_id, e.client_id, v_bucket, 'debit', v_total, 'invoice', v_invoice, v_invoice,
            'debit:invoice:' || v_invoice::text, 'Invoice debit (coordination)', v_uid);
  end if;

  -- The NDIS claim draft: for an NDIA-managed participant of an organisation that lodges its own claims.
  v_route := case
    when not public.tenant_can_claim_directly(e.tenant_id, 'ndis') then 'umbrella_provider'
    when (select c.plan_management_type::text from public.clients c where c.id = e.client_id) is distinct from 'ndia_managed' then 'not_ndia_managed'
    else 'ndia_claim' end;
  if v_route = 'ndia_claim' then
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, hours, unit_price, total, claim_date,
                                    supports_delivered_from, supports_delivered_to, gst_code, status, invoice_id, notes)
    values (e.tenant_id, e.client_id, v_item, v_hours, v_hours, v_price, v_total, v_date, v_date, v_date, 'P2', 'draft', v_invoice,
            format('Support coordination time approved for billing (entry %s).', left(e.id::text, 8)))
    returning id into v_claim;
  end if;

  update public.coordinator_billing_entries
     set status = 'billed', invoice_id = v_invoice, duration_minutes = v_minutes, unit_price = v_price,
         total_amount = v_total, updated_at = now()
   where id = e.id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (e.tenant_id, v_uid, 'coordination_billed', 'coordinator_billing_entries', e.id,
          jsonb_build_object('duration_minutes', e.duration_minutes, 'unit_price', e.unit_price, 'total_amount', e.total_amount),
          jsonb_build_object('invoice_id', v_invoice, 'invoice_number', v_number, 'claim_id', v_claim, 'claim_route', v_route,
                             'funding_bucket_id', v_bucket, 'client_id', e.client_id, 'service_date', v_date,
                             'duration_minutes', v_minutes, 'hours', v_hours, 'unit_price', v_price, 'total', v_total));

  return jsonb_build_object('invoice_id', v_invoice, 'invoice_number', v_number, 'claim_id', v_claim, 'claim_route', v_route,
                            'hours', v_hours, 'unit_price', v_price, 'total', v_total, 'budget_debited', v_bucket is not null,
                            'service_date', v_date);
end $$;
revoke all on function public.approve_coordination_billing(uuid, numeric) from public, anon;
grant execute on function public.approve_coordination_billing(uuid, numeric) to authenticated;
comment on function public.approve_coordination_billing(uuid, numeric) is
  'Bill a draft coordination entry in one transaction: hours from the recorded activity, price limit on the day (refused '
  'when not the total shown), invoice, line, Coordination budget debit, NDIS claim draft for an NDIA-managed participant '
  'of a direct claimant, and audit (staff only, own organisation) (SEC11).';

-- 3. No direct browser writes.
revoke insert, update, delete on public.coordinator_sessions from authenticated, anon;
revoke insert, update, delete on public.coordinator_billing_entries from authenticated, anon;

-- 4. Server-only audit actions (appended to the list in force, as 20261223100000 does).
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text := v_def;
  a text;
begin
  if position('select array[' in v_def) = 0 then
    raise exception 'audit_server_only_actions(): anchor "select array[" not found';
  end if;
  foreach a in array array['coordination_billed', 'coordinator_session_billed', 'coordination_draft_voided'] loop
    if position(quote_literal(a) in v_new) = 0 then
      v_new := replace(v_new, 'select array[', 'select array[' || quote_literal(a) || ', ');
    end if;
  end loop;
  if v_new <> v_def then execute v_new; end if;
  if not (array['coordination_billed', 'coordinator_session_billed', 'coordination_draft_voided'] <@ public.audit_server_only_actions()) then
    raise exception 'coordination audit actions are not server-only';
  end if;
end $$;
