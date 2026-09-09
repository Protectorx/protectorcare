-- Phase H1 — the public API substrate, webhooks out, and the ADM register
-- (INTEGRATION-ARCHITECTURE §4; addendum §4 — APP 1 deadline 10 Dec 2026).
--
--   api_clients / api_access_tokens   OAuth2 client-credentials, per tenant:
--       secrets hashed at rest (shown once), scoped tokens (1h), sandbox flag.
--   api_idempotency_keys              Idempotency-Key honoured on every POST —
--       duplicate key returns the ORIGINAL result. Non-negotiable on anything
--       that moves money or creates records.
--   api_request_log                   per-client observability + the rate
--       limiter's counting window.
--   webhook_endpoints / _deliveries   HMAC-SHA256 signed, at-least-once,
--       exponential backoff to 24h, per-endpoint circuit breaker. Emitters:
--       claim.rejected, shift.completed, timesheet.approved,
--       booking.confirmed, screening.expiring, incident.reported.
--   adm_register (+ defaults fn)      every AI-driven/automated-decision
--       feature, the personal information it uses, the kind of decision —
--       and adm_privacy_paragraph() generates each tenant's APP 1 disclosure
--       from it, so a tenant's policy is compliant the day a module turns on.
--       "Never surface AI" in tenant UX stands; this is the outward twin.

-- ---------------------------------------------------------------------------
-- API clients + tokens
-- ---------------------------------------------------------------------------
create table if not exists public.api_clients (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  client_id text not null unique,
  secret_hash text not null,
  scopes text[] not null default '{roster:read,claims:read}',
  is_sandbox boolean not null default false,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.api_access_tokens (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  api_client_id uuid not null references public.api_clients(id) on delete cascade,
  token_hash text not null unique,
  scopes text[] not null,
  is_sandbox boolean not null default false,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists api_access_tokens_client_idx on public.api_access_tokens (api_client_id, expires_at);

create table if not exists public.api_idempotency_keys (
  api_client_id uuid not null references public.api_clients(id) on delete cascade,
  tenant_id uuid not null,
  idem_key text not null,
  endpoint text not null,
  response_status integer not null,
  response_body jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (api_client_id, endpoint, idem_key)
);

create table if not exists public.api_request_log (
  id bigint generated always as identity primary key,
  api_client_id uuid,
  tenant_id uuid,
  method text,
  path text,
  status integer,
  created_at timestamptz not null default now()
);
create index if not exists api_request_log_rate_idx on public.api_request_log (api_client_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Webhooks
-- ---------------------------------------------------------------------------
-- webhook_endpoints ALREADY EXISTS in prod (the handoff's "dead webhook UI" —
-- a table with admin RLS and zero consumers). Extend, don't duplicate: it
-- keeps its is_active column name and gains the circuit-breaker fields. The
-- signing secret is OURS (we sign at delivery, the receiver verifies) so it
-- is retrievable by design.
alter table public.webhook_endpoints
  add column if not exists consecutive_failures integer not null default 0,
  add column if not exists disabled_reason text;
alter table public.webhook_endpoints
  alter column secret set default ('whsec_' || replace(gen_random_uuid()::text, '-', ''));

create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  endpoint_id uuid not null references public.webhook_endpoints(id) on delete cascade,
  event_type text not null,
  payload jsonb not null,
  status text not null default 'pending',
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_status_code integer,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  check (status in ('pending','delivered','failed','dead'))
);
create index if not exists webhook_deliveries_due_idx
  on public.webhook_deliveries (status, next_attempt_at) where status = 'pending';
create index if not exists webhook_deliveries_tenant_idx
  on public.webhook_deliveries (tenant_id, created_at desc);

-- ---------------------------------------------------------------------------
-- ADM register
-- ---------------------------------------------------------------------------
create table if not exists public.adm_register (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  feature_key text not null,
  feature_label text not null,
  decision_kind text not null,
  personal_information text not null,
  active boolean not null default true,
  notes text,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  unique (tenant_id, feature_key)
);

comment on table public.adm_register is
  'Per-tenant overrides of the platform ADM feature register (adm_register_defaults() is the '
  'baseline). Every AI-driven or automated-decision feature, the personal information it uses, '
  'and the kind of decision — adm_privacy_paragraph() generates the APP 1 disclosure from the '
  'merged view. Tenant UX never surfaces AI; this register is the outward-facing compliance twin.';

-- RLS
do $$
declare t text;
begin
  foreach t in array array['api_clients','api_access_tokens','api_idempotency_keys',
                           'api_request_log','webhook_endpoints','webhook_deliveries','adm_register']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Admin-manage tables (clients, endpoints, register): company admins only.
do $$
declare t text;
begin
  foreach t in array array['api_clients','webhook_endpoints','adm_register']
  loop
    execute format('drop policy if exists %I_read on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated
                    using (tenant_id = public.get_user_tenant_id(auth.uid()))', t, t);
    execute format('drop policy if exists %I_admin on public.%I', t, t);
    execute format('create policy %I_admin on public.%I for all to authenticated
                    using (tenant_id = public.get_user_tenant_id(auth.uid())
                           and (public.has_role(auth.uid(), ''company_admin''::public.app_role)
                             or public.has_role(auth.uid(), ''platform_admin''::public.app_role)))
                    with check (tenant_id = public.get_user_tenant_id(auth.uid())
                                and (public.has_role(auth.uid(), ''company_admin''::public.app_role)
                                  or public.has_role(auth.uid(), ''platform_admin''::public.app_role)))', t, t);
    execute format('drop policy if exists auditor_no_insert on public.%I', t);
    execute format('create policy auditor_no_insert on public.%I as restrictive for insert to authenticated
                    with check (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_update on public.%I', t);
    execute format('create policy auditor_no_update on public.%I as restrictive for update to authenticated
                    using (not public.current_user_is_auditor())', t);
    execute format('drop policy if exists auditor_no_delete on public.%I', t);
    execute format('create policy auditor_no_delete on public.%I as restrictive for delete to authenticated
                    using (not public.current_user_is_auditor())', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- Delivery log: tenant-readable (redelivery console), service-writable only.
drop policy if exists webhook_deliveries_read on public.webhook_deliveries;
create policy webhook_deliveries_read on public.webhook_deliveries
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
-- Redelivery: staff may flip failed/dead back to pending via RPC below; no
-- direct client writes.
grant select on public.webhook_deliveries to authenticated;
grant select, insert, update, delete on public.webhook_deliveries to service_role;

-- Token/idempotency/log tables: service-role only (edge functions).
grant select, insert, update, delete on public.api_access_tokens to service_role;
grant select, insert, update, delete on public.api_idempotency_keys to service_role;
grant select, insert on public.api_request_log to service_role;

-- ---------------------------------------------------------------------------
-- Client management RPCs
-- ---------------------------------------------------------------------------
create or replace function public.create_api_client(
  _name text, _scopes text[] default '{roster:read,claims:read}', _sandbox boolean default false
)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog', 'extensions'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(v_uid);
  v_client_id text := 'pc_' || replace(gen_random_uuid()::text, '-', '');
  v_secret text := 'sk_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_allowed text[] := array['roster:read','claims:read','participants:read','bookings:write','provider:read'];
  s text;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if not (public.has_role(v_uid, 'company_admin'::public.app_role)
          or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'only admins can create API clients' using errcode = '42501';
  end if;
  foreach s in array _scopes loop
    if not (s = any(v_allowed)) then
      raise exception 'unknown scope %', s;
    end if;
  end loop;

  insert into public.api_clients (tenant_id, name, client_id, secret_hash, scopes, is_sandbox, created_by)
  values (v_tenant, _name, v_client_id, crypt(v_secret, gen_salt('bf')), _scopes, _sandbox, v_uid);

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'api_client_created', 'api_clients', null,
            jsonb_build_object('client_id', v_client_id, 'scopes', _scopes, 'sandbox', _sandbox));
  exception when others then null;
  end;

  -- The secret appears ONCE, here. Only its hash is stored.
  return jsonb_build_object('client_id', v_client_id, 'client_secret', v_secret,
                            'scopes', _scopes, 'sandbox', _sandbox);
end $$;
revoke all on function public.create_api_client(text, text[], boolean) from public, anon;
grant execute on function public.create_api_client(text, text[], boolean) to authenticated;

create or replace function public.issue_api_token(_client_id text, _client_secret text)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog', 'extensions'
as $$
declare
  c public.api_clients;
  v_token text := 'pat_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  select * into c from public.api_clients where client_id = _client_id;
  if c.id is null or c.revoked_at is not null
     or c.secret_hash <> crypt(_client_secret, c.secret_hash) then
    -- One error for every failure mode: never reveal whether the client exists.
    return jsonb_build_object('error', 'invalid_client');
  end if;

  delete from public.api_access_tokens
   where api_client_id = c.id and expires_at < now();

  insert into public.api_access_tokens (tenant_id, api_client_id, token_hash, scopes, is_sandbox, expires_at)
  values (c.tenant_id, c.id, encode(digest(v_token, 'sha256'), 'hex'), c.scopes, c.is_sandbox,
          now() + interval '1 hour');
  update public.api_clients set last_used_at = now() where id = c.id;

  return jsonb_build_object('access_token', v_token, 'token_type', 'Bearer',
                            'expires_in', 3600, 'scope', array_to_string(c.scopes, ' '),
                            'sandbox', c.is_sandbox);
end $$;
revoke all on function public.issue_api_token(text, text) from public, anon, authenticated;
grant execute on function public.issue_api_token(text, text) to service_role;

create or replace function public.resolve_api_token(_token text)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog', 'extensions'
as $$
declare t public.api_access_tokens;
begin
  select * into t from public.api_access_tokens
   where token_hash = encode(digest(_token, 'sha256'), 'hex') and expires_at > now();
  if t.id is null then return null; end if;
  return jsonb_build_object('tenant_id', t.tenant_id, 'api_client_id', t.api_client_id,
                            'scopes', t.scopes, 'sandbox', t.is_sandbox);
end $$;
revoke all on function public.resolve_api_token(text) from public, anon, authenticated;
grant execute on function public.resolve_api_token(text) to service_role;

-- Staff redelivery for the console: failed/dead → pending, attempts preserved.
create or replace function public.redeliver_webhook(_delivery uuid)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  d public.webhook_deliveries;
begin
  select * into d from public.webhook_deliveries where id = _delivery;
  if d.id is null then raise exception 'delivery not found' using errcode = 'P0002'; end if;
  if v_uid is null or d.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not public.is_tenant_staff(v_uid) then
    raise exception 'not yours to redeliver' using errcode = '42501';
  end if;
  update public.webhook_deliveries
     set status = 'pending', next_attempt_at = now(), last_error = null
   where id = _delivery and status in ('failed', 'dead');
  -- Re-arm the endpoint if the breaker tripped.
  update public.webhook_endpoints
     set is_active = true, consecutive_failures = 0, disabled_reason = null
   where id = d.endpoint_id and is_active = false;
  return jsonb_build_object('queued', true);
end $$;
revoke all on function public.redeliver_webhook(uuid) from public, anon;
grant execute on function public.redeliver_webhook(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Event fan-out
-- ---------------------------------------------------------------------------
create or replace function public.enqueue_webhook_event(_tenant uuid, _event text, _payload jsonb)
returns integer
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare v_n int := 0; ep record;
begin
  for ep in
    select id from public.webhook_endpoints
     where tenant_id = _tenant and is_active and _event = any(events)
  loop
    insert into public.webhook_deliveries (tenant_id, endpoint_id, event_type, payload)
    values (_tenant, ep.id, _event,
            _payload || jsonb_build_object('event', _event, 'occurred_at', now()));
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.enqueue_webhook_event(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.enqueue_webhook_event(uuid, text, jsonb) to service_role;

-- Emitters, bound at the ROW so every path fires them.
create or replace function public.tg_webhook_claim_rejected()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.status = 'rejected' and old.status is distinct from 'rejected' then
    perform public.enqueue_webhook_event(new.tenant_id, 'claim.rejected',
      jsonb_build_object('claim_id', new.id, 'claim_reference', new.claim_reference,
                         'reject_code', new.reject_code, 'reject_reason', new.reject_reason,
                         'reject_cause', new.reject_cause, 'total', new.total));
  end if;
  return new;
end $$;
drop trigger if exists trg_webhook_claim_rejected on public.ndis_claims;
create trigger trg_webhook_claim_rejected
  after update on public.ndis_claims
  for each row execute function public.tg_webhook_claim_rejected();

create or replace function public.tg_webhook_shift_completed()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    perform public.enqueue_webhook_event(new.tenant_id, 'shift.completed',
      jsonb_build_object('shift_id', new.id, 'client_id', new.client_id,
                         'shift_date', new.shift_date, 'start_time', new.start_time,
                         'end_time', new.end_time));
  end if;
  return new;
end $$;
drop trigger if exists trg_webhook_shift_completed on public.client_shifts;
create trigger trg_webhook_shift_completed
  after update on public.client_shifts
  for each row execute function public.tg_webhook_shift_completed();

create or replace function public.tg_webhook_timesheet_approved()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    perform public.enqueue_webhook_event(new.tenant_id, 'timesheet.approved',
      jsonb_build_object('timesheet_id', new.id, 'employee_id', new.employee_id,
                         'week_start', new.week_start, 'total_hours', new.total_hours));
  end if;
  return new;
end $$;
drop trigger if exists trg_webhook_timesheet_approved on public.worker_timesheets;
create trigger trg_webhook_timesheet_approved
  after update on public.worker_timesheets
  for each row execute function public.tg_webhook_timesheet_approved();

create or replace function public.tg_webhook_booking_confirmed()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.state = 'confirmed' and old.state is distinct from 'confirmed' then
    perform public.enqueue_webhook_event(new.tenant_id, 'booking.confirmed',
      jsonb_build_object('appointment_id', new.id, 'client_id', new.client_id,
                         'clinic_name', new.clinic_name,
                         'appointment_start', new.appointment_start,
                         'escort_shift_id', new.escort_shift_id));
  end if;
  return new;
end $$;
drop trigger if exists trg_webhook_booking_confirmed on public.clinical_appointments;
create trigger trg_webhook_booking_confirmed
  after update on public.clinical_appointments
  for each row execute function public.tg_webhook_booking_confirmed();

-- screening.expiring + incident.reported ride the ops-exception inserts —
-- the sweep already dedupes, so the webhook fires once per situation.
create or replace function public.tg_webhook_ops_exception()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.type = 'screening_block' then
    perform public.enqueue_webhook_event(new.tenant_id, 'screening.expiring',
      jsonb_build_object('exception_id', new.id, 'cause', new.cause,
                         'deadline', new.deadline, 'entities', new.entities));
  elsif new.type = 'incident_clock' then
    perform public.enqueue_webhook_event(new.tenant_id, 'incident.reported',
      jsonb_build_object('exception_id', new.id, 'cause', new.cause,
                         'deadline', new.deadline, 'entities', new.entities));
  end if;
  return new;
end $$;
drop trigger if exists trg_webhook_ops_exception on public.ops_exceptions;
create trigger trg_webhook_ops_exception
  after insert on public.ops_exceptions
  for each row execute function public.tg_webhook_ops_exception();

-- Delivery worker cron (mirrors the proven email-queue invocation).
select cron.schedule('deliver-webhooks', '*/5 * * * *', $$
    SELECT net.http_post(
      url := COALESCE(
        (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
        'https://vdvjthiuabourrnhmgjr.supabase.co'
      ) || '/functions/v1/deliver-webhooks',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1), '')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $$)
 where not exists (select 1 from cron.job where jobname = 'deliver-webhooks');

-- ---------------------------------------------------------------------------
-- ADM register defaults + the APP 1 paragraph
-- ---------------------------------------------------------------------------
-- The platform baseline: what the software can decide/derive about people.
-- Tenants override per feature_key in adm_register; the merged view is the
-- register of record. Honest list from the codebase, not marketing.
create or replace function public.adm_register_defaults()
returns table (feature_key text, feature_label text, decision_kind text,
               personal_information text, active boolean)
language sql immutable as $$
  values
    ('worker_matching',      'Worker–participant matching and ranking',
     'ranking and suggestion (a person commits every assignment)',
     'worker skills, availability, compliance status; participant support needs and preferences', true),
    ('document_extraction',  'Document data extraction (OCR)',
     'data extraction with human review',
     'names, credential numbers, expiry dates from uploaded documents', true),
    ('note_quality_review',  'Case-note quality review',
     'flagging for human attention',
     'case-note text about participants', true),
    ('claim_document_check', 'Claim document verification',
     'consistency flagging with human review',
     'invoice/receipt contents, provider and participant identifiers', true),
    ('rejection_classification', 'Claim-rejection cause classification',
     'categorisation (no external effect until a person acts)',
     'claim references, rejection reasons', true),
    ('timesheet_auto_approval', 'Timesheet tolerance auto-approval (rule TS-01)',
     'AUTOMATED APPROVAL within an operator-set tolerance; reversible per record',
     'worked hours, roster times, attendance locations', false),
    ('form_parsing',         'Intake form parsing',
     'data extraction with human review',
     'referral and intake form contents', true)
$$;

create or replace function public.adm_privacy_paragraph(_tenant uuid)
returns text
language plpgsql stable
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_lines text := '';
  r record;
begin
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and _tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not your register' using errcode = '42501';
  end if;
  for r in
    select coalesce(o.feature_label, d.feature_label) as label,
           coalesce(o.decision_kind, d.decision_kind) as kind,
           coalesce(o.personal_information, d.personal_information) as pi
      from public.adm_register_defaults() d
      left join public.adm_register o on o.tenant_id = _tenant and o.feature_key = d.feature_key
     where coalesce(o.active, d.active)
     union
    select o.feature_label, o.decision_kind, o.personal_information
      from public.adm_register o
     where o.tenant_id = _tenant and o.active
       and o.feature_key not in (select d2.feature_key from public.adm_register_defaults() d2)
     order by 1
  loop
    v_lines := v_lines || format('- %s: %s. Personal information used: %s.' || E'\n', r.label, r.kind, r.pi);
  end loop;
  if v_lines = '' then
    return 'We do not use computer programs to make decisions or suggestions that could substantially affect your interests.';
  end if;
  return 'Automated tools and computer programs are used in the following ways. None of them makes '
      || 'a final decision about you without human review unless stated, and you may ask us about '
      || 'any decision or suggestion these tools were involved in:' || E'\n' || v_lines
      || 'You can contact us to request further information about any of these, or to ask that a '
      || 'decision be reviewed by a person.';
end $$;
revoke all on function public.adm_privacy_paragraph(uuid) from public, anon;
grant execute on function public.adm_privacy_paragraph(uuid) to authenticated, service_role;
revoke all on function public.adm_register_defaults() from public, anon;
grant execute on function public.adm_register_defaults() to authenticated, service_role;

-- Trigger-fn EXECUTE sweep (hosted migrations grant PUBLIC on new functions).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prorettype = 'pg_catalog.trigger'::regtype
       and (has_function_privilege('anon', p.oid, 'EXECUTE')
            or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
declare n int;
begin
  select count(*) into n from public.adm_register_defaults();
  if n < 7 then raise exception 'ADM defaults incomplete (%)', n; end if;
  if not exists (select 1 from cron.job where jobname = 'deliver-webhooks') then
    raise exception 'the webhook delivery cron is not scheduled';
  end if;
  if exists (select 1 from public.adm_register_defaults() where feature_key = 'timesheet_auto_approval' and active) then
    raise exception 'timesheet auto-approval must default INACTIVE in the register (it is opt-in)';
  end if;
end $$;
