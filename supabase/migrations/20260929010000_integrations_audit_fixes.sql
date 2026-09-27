-- Audit batch 2 — integrations and webhooks.
--
--   1. _internal_service_jwt(): edge functions read the vault service_role JWT (the key pg_cron already
--      uses) so function-to-function calls pass verify_jwt gateways. The runtime SUPABASE_SERVICE_ROLE_KEY
--      is the new key format, which the gateway rejects (every internal hop 401'd).
--   2. Stripe webhook: event-id dedupe + stale-snapshot guard (stripe_webhook_events), and a compliance
--      document entitlement grant that targets the real expression index (the client upsert raised
--      42P10 and the error was ignored, so paid purchases created no entitlement).
--   3. Email: email_send_log.idempotency_key (the dedupe column the functions assumed existed), a unique
--      'sent' row per key, and the 'rate_limited' status process-email-queue writes.
--   4. Windowed rate limit over rate_limit_log for the anonymous demo-invitation email.
--   5. Webhook endpoint URL guard (https, no credentials, no private/loopback/link-local/metadata hosts).
--   6. Provider register: staged load + single-transaction swap (never empty on a partial failure).
--   7. SMS: Twilio status-callback + STOP/START handling.
--   8. Public API: keyset pagination for /v1/participants.

-- ───────────────────────────── 1. internal service token ─────────────────────────────
create or replace function public._internal_service_jwt()
returns text
language sql stable security definer
set search_path to 'public', 'vault', 'pg_catalog'
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key' limit 1;
$$;
comment on function public._internal_service_jwt() is
  'The vault service_role JWT (the key pg_cron uses). Edge functions use it for function-to-function calls '
  'because the gateway rejects the runtime SUPABASE_SERVICE_ROLE_KEY on verify_jwt functions. service_role only '
  '(service_role can already read vault.decrypted_secrets; this only exposes it over PostgREST to that role).';
revoke all on function public._internal_service_jwt() from public, anon, authenticated;
grant execute on function public._internal_service_jwt() to service_role;

-- ───────────────────────────── 2. Stripe webhook ─────────────────────────────
create table if not exists public.stripe_webhook_events (
  event_id      text primary key,
  event_type    text not null,
  object_id     text,
  event_created timestamptz not null,
  status        text not null default 'processing'
                check (status in ('processing', 'processed', 'failed', 'skipped_stale')),
  attempts      integer not null default 1,
  last_error    text,
  received_at   timestamptz not null default now(),
  started_at    timestamptz not null default now(),
  processed_at  timestamptz
);
create index if not exists idx_stripe_webhook_events_object
  on public.stripe_webhook_events (object_id, event_created desc)
  where status = 'processed';
alter table public.stripe_webhook_events enable row level security;
drop policy if exists stripe_webhook_events_platform_read on public.stripe_webhook_events;
create policy stripe_webhook_events_platform_read on public.stripe_webhook_events
  for select to authenticated
  using (public.has_role(auth.uid(), 'platform_admin'::app_role));

-- Claim an event for processing. Returns:
--   'process'     — handle it now
--   'duplicate'   — already processed (or skipped as stale): acknowledge with 2xx, do nothing
--   'in_progress' — another delivery is handling it right now: answer non-2xx so Stripe retries later
--   'stale'       — a NEWER event for the same object has already been applied: acknowledge, do nothing
create or replace function public.stripe_webhook_event_begin(
  p_event_id text, p_event_type text, p_object_id text, p_event_created timestamptz
) returns text
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_row public.stripe_webhook_events%rowtype;
  v_inserted integer := 0;
begin
  if p_event_id is null or p_event_id = '' then
    raise exception 'stripe_webhook_event_begin: event id required' using errcode = '22023';
  end if;

  insert into public.stripe_webhook_events (event_id, event_type, object_id, event_created)
  values (p_event_id, p_event_type, p_object_id, coalesce(p_event_created, now()))
  on conflict (event_id) do nothing;
  get diagnostics v_inserted = row_count;

  if v_inserted = 0 then
    select * into v_row from public.stripe_webhook_events where event_id = p_event_id for update;
    if v_row.status in ('processed', 'skipped_stale') then
      return 'duplicate';
    end if;
    if v_row.status = 'processing' and v_row.started_at > now() - interval '2 minutes' then
      return 'in_progress';
    end if;
    update public.stripe_webhook_events
       set status = 'processing', attempts = attempts + 1, started_at = now(), last_error = null
     where event_id = p_event_id;
  end if;

  if p_object_id is not null and exists (
       select 1 from public.stripe_webhook_events e
        where e.object_id = p_object_id and e.status = 'processed'
          and e.event_id <> p_event_id and e.event_created > coalesce(p_event_created, now())) then
    update public.stripe_webhook_events
       set status = 'skipped_stale', processed_at = now()
     where event_id = p_event_id;
    return 'stale';
  end if;
  return 'process';
end $$;
revoke all on function public.stripe_webhook_event_begin(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.stripe_webhook_event_begin(text, text, text, timestamptz) to service_role;

create or replace function public.stripe_webhook_event_finish(p_event_id text, p_ok boolean, p_error text default null)
returns void
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  update public.stripe_webhook_events
     set status = case when p_ok then 'processed' else 'failed' end,
         processed_at = case when p_ok then now() else processed_at end,
         last_error = case when p_ok then null else left(p_error, 2000) end
   where event_id = p_event_id;
end $$;
revoke all on function public.stripe_webhook_event_finish(text, boolean, text) from public, anon, authenticated;
grant execute on function public.stripe_webhook_event_finish(text, boolean, text) to service_role;

-- Grant compliance-document entitlements for one Stripe payment. Idempotent on the existing
-- expression index uq_doc_entitlement_txn_scope_doc (txn, scope, coalesce(document_id::text, ''))
-- — the only unique index on the table, which PostgREST's onConflict cannot target. Raises unless
-- every expected entitlement exists afterwards, so the webhook answers 500 and Stripe retries.
create or replace function public.stripe_grant_doc_entitlements(
  p_base jsonb, p_scope text, p_document_ids uuid[] default null
) returns integer
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_txn text := nullif(p_base->>'paddle_transaction_id', '');
  v_expected integer;
  v_have integer;
  v_doc uuid;
begin
  if v_txn is null then
    raise exception 'stripe_grant_doc_entitlements: transaction id required' using errcode = '22023';
  end if;
  if coalesce(p_base->>'email', '') = '' then
    raise exception 'stripe_grant_doc_entitlements: email required' using errcode = '22023';
  end if;

  if p_scope = 'document' then
    if p_document_ids is null or cardinality(p_document_ids) = 0 then
      raise exception 'stripe_grant_doc_entitlements: document purchase without document ids' using errcode = '22023';
    end if;
    foreach v_doc in array p_document_ids loop
      insert into public.compliance_doc_entitlements (
        email, scope, document_id, user_id, tenant_id, payment_provider, paddle_transaction_id,
        paddle_customer_id, amount_paid, currency, environment, status, prefill, invoice_email)
      values (
        p_base->>'email', 'document', v_doc, nullif(p_base->>'user_id', '')::uuid,
        nullif(p_base->>'tenant_id', '')::uuid, 'stripe', v_txn, nullif(p_base->>'paddle_customer_id', ''),
        coalesce((p_base->>'amount_paid')::numeric, 0), coalesce(nullif(p_base->>'currency', ''), 'AUD'),
        coalesce(nullif(p_base->>'environment', ''), 'sandbox'), 'active',
        coalesce((p_base->>'prefill')::boolean, false), coalesce(nullif(p_base->>'invoice_email', ''), p_base->>'email'))
      on conflict (paddle_transaction_id, scope, (coalesce(document_id::text, '')))
        where paddle_transaction_id is not null
      do nothing;
    end loop;
    v_expected := (select count(distinct d) from unnest(p_document_ids) d);
    select count(*) into v_have from public.compliance_doc_entitlements
     where paddle_transaction_id = v_txn and scope = 'document' and document_id = any(p_document_ids);
  else
    insert into public.compliance_doc_entitlements (
      email, scope, document_id, user_id, tenant_id, payment_provider, paddle_transaction_id,
      paddle_customer_id, amount_paid, currency, environment, status, prefill, invoice_email)
    values (
      p_base->>'email', p_scope, null, nullif(p_base->>'user_id', '')::uuid,
      nullif(p_base->>'tenant_id', '')::uuid, 'stripe', v_txn, nullif(p_base->>'paddle_customer_id', ''),
      coalesce((p_base->>'amount_paid')::numeric, 0), coalesce(nullif(p_base->>'currency', ''), 'AUD'),
      coalesce(nullif(p_base->>'environment', ''), 'sandbox'), 'active',
      coalesce((p_base->>'prefill')::boolean, false), coalesce(nullif(p_base->>'invoice_email', ''), p_base->>'email'))
    on conflict (paddle_transaction_id, scope, (coalesce(document_id::text, '')))
      where paddle_transaction_id is not null
    do nothing;
    v_expected := 1;
    select count(*) into v_have from public.compliance_doc_entitlements
     where paddle_transaction_id = v_txn and scope = p_scope and document_id is null;
  end if;

  if v_have < v_expected then
    raise exception 'stripe_grant_doc_entitlements: expected % entitlement(s) for %, found %', v_expected, v_txn, v_have;
  end if;
  return v_have;
end $$;
revoke all on function public.stripe_grant_doc_entitlements(jsonb, text, uuid[]) from public, anon, authenticated;
grant execute on function public.stripe_grant_doc_entitlements(jsonb, text, uuid[]) to service_role;

-- ───────────────────────────── 3. email idempotency ─────────────────────────────
alter table public.email_send_log add column if not exists idempotency_key text;
create index if not exists idx_email_send_log_idempotency
  on public.email_send_log (idempotency_key) where idempotency_key is not null;
-- One delivered email per idempotency key (the pre-send check in process-email-queue is the primary
-- guard; this is the database backstop for two workers racing).
create unique index if not exists uq_email_send_log_idempotency_sent
  on public.email_send_log (idempotency_key) where status = 'sent' and idempotency_key is not null;
alter table public.email_send_log drop constraint if exists email_send_log_status_check;
alter table public.email_send_log add constraint email_send_log_status_check
  check (status in ('pending', 'sent', 'suppressed', 'failed', 'bounced', 'complained', 'dlq', 'rate_limited'));

-- ───────────────────────────── 4. windowed rate limit ─────────────────────────────
-- check_public_rate_limit pruned EVERY rate_limit_log row older than 10 minutes on each call, which
-- made any longer window impossible on the shared table. Keep a day instead (its own 60 s window is
-- unaffected).
create or replace function public.check_public_rate_limit(
  p_identifier text, p_endpoint text, p_max_per_minute int default 30
) returns boolean
language plpgsql security definer set search_path = public as $$
declare hit_count int;
begin
  select count(*) into hit_count from public.rate_limit_log
   where identifier = p_identifier and endpoint = p_endpoint
     and hit_at > now() - interval '60 seconds';
  if hit_count >= p_max_per_minute then return false; end if;
  insert into public.rate_limit_log (identifier, endpoint) values (p_identifier, p_endpoint);
  delete from public.rate_limit_log where hit_at < now() - interval '1 day';
  return true;
end;
$$;
revoke execute on function public.check_public_rate_limit(text, text, int) from public, anon, authenticated;
grant execute on function public.check_public_rate_limit(text, text, int) to service_role;

-- True (and the hit is recorded) while fewer than p_max hits exist in the last p_window_seconds.
-- Serialised per identifier+endpoint so concurrent calls cannot both slip under the limit.
create or replace function public.check_rate_limit_window(
  p_identifier text, p_endpoint text, p_max int, p_window_seconds int
) returns boolean
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_hits int;
begin
  if p_identifier is null or p_endpoint is null or p_max < 1 or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'check_rate_limit_window: invalid arguments' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_endpoint || '|' || p_identifier, 0));
  select count(*) into v_hits from public.rate_limit_log
   where identifier = p_identifier and endpoint = p_endpoint
     and hit_at > now() - make_interval(secs => p_window_seconds);
  if v_hits >= p_max then return false; end if;
  insert into public.rate_limit_log (identifier, endpoint) values (p_identifier, p_endpoint);
  return true;
end $$;
revoke all on function public.check_rate_limit_window(text, text, int, int) from public, anon, authenticated;
grant execute on function public.check_rate_limit_window(text, text, int, int) to service_role;

-- ───────────────────────────── 5. webhook endpoint URL guard ─────────────────────────────
-- Syntactic guard stored with the row. The delivery worker repeats the check, resolves DNS and refuses
-- private answers, and never follows redirects (supabase/functions/_shared/url-safety.ts).
create or replace function public.is_safe_webhook_url(p_url text)
returns boolean
language plpgsql immutable
set search_path to 'pg_catalog'
as $$
declare
  v_authority text;
  v_host text;
  v_ip inet;
  v_label text;
  v_all_numeric boolean := true;
begin
  if p_url is null or length(p_url) > 2048 then return false; end if;
  if p_url !~* '^https://' then return false; end if;
  if p_url ~ '[[:space:]\\]' then return false; end if;
  v_authority := split_part(split_part(split_part(substr(p_url, 9), '/', 1), '?', 1), '#', 1);
  if v_authority = '' or position('@' in v_authority) > 0 then return false; end if;
  -- IPv6 literals are not accepted as webhook hosts.
  if left(v_authority, 1) = '[' then return false; end if;
  v_host := rtrim(lower(split_part(v_authority, ':', 1)), '.');
  if v_host !~ '^[a-z0-9.-]+$' or position('.' in v_host) = 0 then return false; end if;
  if v_host = 'localhost' or v_host like '%.localhost' or v_host like '%.local'
     or v_host like '%.internal' or v_host like '%.home.arpa' or v_host like '%.lan'
     or v_host = 'metadata' or v_host like 'metadata.%' then
    return false;
  end if;
  foreach v_label in array string_to_array(v_host, '.') loop
    if v_label !~ '^(0x[0-9a-f]*|[0-9]+)$' then v_all_numeric := false; end if;
  end loop;
  if v_all_numeric then
    -- Only a canonical dotted quad may pass, and only a public one.
    if v_host !~ '^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$' then return false; end if;
    begin
      v_ip := v_host::inet;
    exception when others then
      return false;
    end;
    if v_ip << '0.0.0.0/8' or v_ip << '10.0.0.0/8' or v_ip << '100.64.0.0/10' or v_ip << '127.0.0.0/8'
       or v_ip << '169.254.0.0/16' or v_ip << '172.16.0.0/12' or v_ip << '192.0.0.0/24'
       or v_ip << '192.0.2.0/24' or v_ip << '192.168.0.0/16' or v_ip << '198.18.0.0/15'
       or v_ip << '198.51.100.0/24' or v_ip << '203.0.113.0/24' or v_ip << '224.0.0.0/4'
       or v_ip << '240.0.0.0/4' then
      return false;
    end if;
  end if;
  return true;
end $$;

-- 0 endpoints exist in prod at the time of writing, so the constraint validates immediately.
alter table public.webhook_endpoints drop constraint if exists webhook_endpoints_url_safe;
alter table public.webhook_endpoints add constraint webhook_endpoints_url_safe
  check (public.is_safe_webhook_url(url));

-- ───────────────────────────── 6. provider register staged swap ─────────────────────────────
create table if not exists public.provider_register_staging (
  run_id              uuid not null,
  program             text not null check (program in ('ndis', 'aged_care')),
  source              text not null,
  registration_number text not null,
  legal_name          text,
  abn                 text,
  status              text not null default 'registered',
  state               text,
  source_version      text,
  effective_from      date,
  effective_to        date,
  staged_at           timestamptz not null default now()
);
create index if not exists idx_provider_register_staging_run on public.provider_register_staging (run_id);
alter table public.provider_register_staging enable row level security;
comment on table public.provider_register_staging is
  'Rows for one refresh-provider-register run, swapped into provider_register in a single transaction by '
  'provider_register_swap(). Deny-all RLS: service role only.';

-- Replace one program+source's register rows with the staged run, atomically. Refuses (and leaves the
-- live register untouched) unless exactly p_expected rows were staged — a missing chunk can never
-- truncate the register.
create or replace function public.provider_register_swap(
  p_run_id uuid, p_program text, p_source text, p_expected integer
) returns integer
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_staged integer; v_loaded integer;
begin
  select count(*) into v_staged from public.provider_register_staging
   where run_id = p_run_id and program = p_program and source = p_source;
  if v_staged = 0 or v_staged <> coalesce(p_expected, -1) then
    delete from public.provider_register_staging where run_id = p_run_id;
    raise exception 'provider_register_swap: staged % row(s), expected % — live register left unchanged', v_staged, p_expected;
  end if;

  delete from public.provider_register where program = p_program and source = p_source;
  -- A registration number another source already loaded for this program is taken over by the newer
  -- refresh (one row per program + normalised number is a table invariant).
  insert into public.provider_register (
    program, registration_number, legal_name, abn, status, state, source, source_version, effective_from, effective_to)
  select distinct on (upper(regexp_replace(s.registration_number, '[^A-Za-z0-9]', '', 'g')))
         s.program, s.registration_number, s.legal_name, s.abn, s.status, s.state, s.source, s.source_version,
         s.effective_from, s.effective_to
    from public.provider_register_staging s
   where s.run_id = p_run_id and s.program = p_program and s.source = p_source
   order by upper(regexp_replace(s.registration_number, '[^A-Za-z0-9]', '', 'g')), s.staged_at
  on conflict (program, registration_number_norm) do update
     set registration_number = excluded.registration_number, legal_name = excluded.legal_name,
         abn = excluded.abn, status = excluded.status, state = excluded.state, source = excluded.source,
         source_version = excluded.source_version, effective_from = excluded.effective_from,
         effective_to = excluded.effective_to, imported_at = now();
  get diagnostics v_loaded = row_count;

  delete from public.provider_register_staging where run_id = p_run_id;
  return v_loaded;
end $$;
revoke all on function public.provider_register_swap(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.provider_register_swap(uuid, text, text, integer) to service_role;

create or replace function public.provider_register_discard_run(p_run_id uuid)
returns void
language sql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
  delete from public.provider_register_staging where run_id = p_run_id;
$$;
revoke all on function public.provider_register_discard_run(uuid) from public, anon, authenticated;
grant execute on function public.provider_register_discard_run(uuid) to service_role;

-- ───────────────────────────── 7. SMS delivery status + opt-out ─────────────────────────────
-- Australian numbers to E.164 (+61…). Other input is returned with separators stripped.
create or replace function public.normalize_au_phone(p_phone text)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$
  select case
    when d is null or d = '' then null
    when d ~ '^\+' then d
    when d ~ '^0[0-9]{9}$' then '+61' || substr(d, 2)
    when d ~ '^61[0-9]{9}$' then '+' || d
    else d
  end
  from (select regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g') as d) x;
$$;

-- Apply a Twilio status callback. Statuses only move forward (callbacks arrive out of order), and a
-- final status (delivered / undelivered / failed) is never overwritten by an earlier one.
-- p_log_id: send-sms puts the sms_logs id in the StatusCallback URL (covered by the Twilio signature),
-- so a callback that arrives before send-sms has stored the provider SID still finds its row (and
-- stores the SID) instead of being dropped.
create or replace function public.sms_apply_status_callback(
  p_sid text, p_status text, p_error_code text default null, p_log_id uuid default null
)
returns integer
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_rank_new int;
  v_n int;
begin
  if p_sid is null or p_sid = '' or p_status is null then return 0; end if;
  v_rank_new := case lower(p_status)
    when 'accepted' then 1 when 'scheduled' then 1 when 'queued' then 1
    when 'sending' then 2 when 'sent' then 3
    when 'delivered' then 5 when 'undelivered' then 5 when 'failed' then 5 when 'canceled' then 5
    when 'read' then 6 else 0 end;
  if v_rank_new = 0 then return 0; end if;

  update public.sms_logs l
     set status = lower(p_status),
         provider_sid = coalesce(l.provider_sid, p_sid),
         error_message = case when lower(p_status) in ('undelivered', 'failed')
                              then 'twilio_error_' || coalesce(nullif(p_error_code, ''), 'unknown')
                              else l.error_message end
   where (l.provider_sid = p_sid
          or (p_log_id is not null and l.id = p_log_id and l.provider_sid is null))
     and (case lower(l.status)
            when 'sending' then 0   -- our pre-send placeholder
            when 'accepted' then 1 when 'scheduled' then 1 when 'queued' then 1
            when 'sent' then 3
            when 'delivered' then 5 when 'undelivered' then 5 when 'failed' then 5 when 'canceled' then 5
            when 'read' then 6 else 0 end) < v_rank_new;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.sms_apply_status_callback(text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.sms_apply_status_callback(text, text, text, uuid) to service_role;

-- Inbound opt-out keywords. The Twilio number is shared, so a STOP applies to every tenant that has
-- messaged that number; START/UNSTOP lifts the STOP-sourced opt-outs again. Returns the number of tenants affected.
create or replace function public.sms_record_opt_keyword(p_from text, p_keyword text)
returns integer
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_phone text := public.normalize_au_phone(p_from);
  v_kw text := upper(trim(coalesce(p_keyword, '')));
  v_n int := 0;
begin
  if v_phone is null then return 0; end if;
  if v_kw in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'OPTOUT') then
    insert into public.sms_suppression (tenant_id, phone_number, reason)
    select distinct l.tenant_id, v_phone, 'recipient replied ' || v_kw
      from public.sms_logs l
     where public.normalize_au_phone(l.phone_number) = v_phone
    on conflict (tenant_id, phone_number) do nothing;
    get diagnostics v_n = row_count;
  elsif v_kw in ('START', 'UNSTOP', 'YES') then
    -- Only lifts opt-outs that came from a STOP reply; a suppression a tenant recorded for another
    -- reason is theirs to remove.
    delete from public.sms_suppression
     where phone_number = v_phone and reason like 'recipient replied %';
    get diagnostics v_n = row_count;
  end if;
  return v_n;
end $$;
revoke all on function public.sms_record_opt_keyword(text, text) from public, anon, authenticated;
grant execute on function public.sms_record_opt_keyword(text, text) to service_role;

create index if not exists idx_sms_logs_provider_sid on public.sms_logs (provider_sid) where provider_sid is not null;

-- ───────────────────────────── 8. public API participants page ─────────────────────────────
create or replace function public.api_list_participants(
  p_tenant uuid, p_after_name text default null, p_after_id uuid default null, p_limit integer default 25
) returns table (id uuid, name text, segment text, status text)
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select c.id, c.name::text, c.segment::text, c.status::text
    from public.clients c
   where c.tenant_id = p_tenant and c.deleted_at is null
     and (p_after_id is null
          or (coalesce(c.name, ''), c.id) > (coalesce(p_after_name, ''), p_after_id))
   order by coalesce(c.name, ''), c.id
   limit least(greatest(coalesce(p_limit, 25), 1), 101);
$$;
revoke all on function public.api_list_participants(uuid, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.api_list_participants(uuid, text, uuid, integer) to service_role;

select public._attach_auditor_write_block();
