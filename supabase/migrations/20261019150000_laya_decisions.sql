-- Laya decisions (feat/laya-integration). Replaces the Oct 3 "Laya Intelligence Suite" stub — whose
-- laya-engine returned a hard-coded "compliance_verified" / "price_audit" / "triage_result" for every
-- request without calling any model — with real, add-only suggestions from a self-hosted Laya server
-- (laya-serve 0.3.21, laya-server/ + docs/laya-hosting.md), recorded here and reviewed by people.
--
-- Model
--   laya_settings    one row per tenant: enabled (default OFF), mode ('shadow' records only; 'suggest'
--                    also shows badges and notifies managers), per-feature switches, threshold overrides.
--                    Written only through laya_update_settings (company / platform admins). Enabling
--                    needs the AI Assistant module (the tenant's AI setting) switched on.
--   laya_decisions   one row per assessment: which record (source_table/source_id), the feature and the
--                    question set, status pending → done | error, Laya's answers (probabilities and
--                    answer_confidence), the suggestions and flags mapped from them, the model, and the
--                    human review (accepted / overridden / dismissed — the labels to calibrate on). The
--                    text sent to Laya is NOT stored. Staff (manager / company admin / platform admin)
--                    of the tenant read; no client writes; auditor write block attached.
--
-- Flow (no client ever calls Laya, and no write waits on it)
--   source row inserted ─► tg_laya_enqueue_source (AFTER INSERT; one indexed lookup and out when the
--   tenant has Laya off — every tenant, by default) ─► laya_enqueue: pending decision row + pg_net POST
--   {decision_id} to laya-engine ─► laya-engine loads the text with laya_job_input, minimises it, asks
--   Laya, and records the outcome with laya_complete_decision — a decision OR an error (never a
--   simulated decision). In 'suggest' mode a safety-type flag notifies the tenant's managers; every
--   flag is written to audit_logs.
--
--   Sources: chat_messages (non-staff)           → family_chat  (triage: urgency, safety, team)
--            helpdesk_tickets                    → helpdesk     (triage: raise-only priority, category)
--            client_notes (shift / progress)     → care_note    (worker_feedback: possible incident)
--            shift_notes                         → care_note
--            feedback_submissions (feedback, complaint) → feedback (worker_feedback)
--            document_compliance (with a file)   → document     (compliance: document type)
--
-- Never-auto rules (pinned in supabase/tests/laya_decisions_regression.sql)
--   * nothing here writes to the source tables: no priority, status, category, incident, document
--     verification or chat status is changed by Laya. People apply suggestions through the existing
--     audited paths (helpdesk_update, the incident form, the documents screen).
--   * a 'laya' agent (agents.type now allows it) can only file Laya's three suggestion types —
--     tg_agents_laya_scope pins its allowed_actions; validate_agent_scope itself is unchanged. The
--     "agent events" switch is refused until something on the platform emits those events.
--
-- Review fixes (PR #58):
--   * confidential feedback stays with company / platform admins (_laya_confidential_hidden, used by
--     the RLS policy and every staff RPC; admin-only notifications);
--   * hourly caps per tenant and for anonymous public-form feedback in laya_enqueue, so one tenant or
--     one anonymous sender cannot use up the shared Laya server (refused checks are recorded as
--     laya_rate_limited errors, never dropped silently);
--   * a repeat family-chat flag does not notify again while an alert for the same chat, sent in the
--     last hour, is unreviewed; messages staff have already reviewed are not re-assessed;
--   * laya_check_failures, so the review queue says when checks are failing instead of looking empty;
--   * laya_apply_helpdesk_suggestion enforces raise-only against the ticket's priority as it is now;
--   * default thresholds sit above what a no-signal answer gives;
--   * the "agent events" switch is refused (nothing emits those events yet);
--   * a client note's author is found by employee id or auth user id, for name minimisation.

-- =============================================================================================
-- 1. agents.type 'laya'
-- =============================================================================================
alter table public.agents drop constraint if exists agents_type_check;
alter table public.agents add constraint agents_type_check
  check (type in ('sales', 'buyer', 'compliance', 'support', 'billing', 'laya'));

create or replace function public._laya_agent_allowed_actions()
returns jsonb
language sql
immutable
set search_path = public, pg_catalog
as $$
  select '["event:communication_received","event:document_uploaded","event:feedback_received","laya_triage_suggestion","laya_document_type_suggestion","laya_incident_review"]'::jsonb
$$;

-- A Laya agent's scope is pinned to Laya's own events and suggestion types whoever creates or edits it
-- (the agents RLS lets managers insert rows, and allowed_actions defaults to ["*"]).
create or replace function public.tg_agents_laya_scope()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  if new.type = 'laya' then
    new.allowed_actions := public._laya_agent_allowed_actions();
    new.allowed_entities := '["*"]'::jsonb;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_agents_laya_scope on public.agents;
create trigger trg_agents_laya_scope
  before insert or update of type, allowed_actions, allowed_entities on public.agents
  for each row execute function public.tg_agents_laya_scope();

-- =============================================================================================
-- 2. tables
-- =============================================================================================
create table if not exists public.laya_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  enabled boolean not null default false,
  mode text not null default 'shadow',
  features jsonb not null default '{}'::jsonb,
  thresholds jsonb not null default '{}'::jsonb,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint laya_settings_mode_chk check (mode in ('shadow', 'suggest')),
  constraint laya_settings_features_obj check (jsonb_typeof(features) = 'object'),
  constraint laya_settings_thresholds_obj check (jsonb_typeof(thresholds) = 'object')
);

create table if not exists public.laya_decisions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  feature text not null,
  schema_name text not null,
  source_table text not null,
  source_id uuid not null,
  context_table text,
  context_id uuid,
  mode text not null,
  status text not null default 'pending',
  error_code text,
  error_detail text,
  answers jsonb,
  suggestions jsonb not null default '[]'::jsonb,
  flags text[] not null default '{}'::text[],
  notes text[] not null default '{}'::text[],
  model text,
  routing jsonb,
  latency_ms integer,
  inference_ms numeric,
  state_chars integer,
  long_text boolean,
  redactions integer,
  notified boolean not null default false,
  review_status text,
  review_final jsonb,
  review_note text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  net_request_id bigint,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint laya_decisions_feature_chk check (feature in ('family_chat', 'helpdesk', 'care_note', 'feedback', 'document')),
  constraint laya_decisions_schema_chk check (schema_name in ('triage', 'compliance', 'finance', 'worker_feedback', 'onboarding_guide')),
  constraint laya_decisions_source_chk check (source_table in ('chat_messages', 'helpdesk_tickets', 'client_notes', 'shift_notes', 'feedback_submissions', 'document_compliance')),
  constraint laya_decisions_context_chk check (context_table is null or context_table in ('chat_sessions', 'clients', 'employees')),
  constraint laya_decisions_mode_chk check (mode in ('shadow', 'suggest')),
  constraint laya_decisions_status_chk check (status in ('pending', 'done', 'error')),
  constraint laya_decisions_flags_chk check (flags <@ array['urgent', 'safety', 'churn', 'possible_incident', 'doc_type_mismatch']::text[]),
  constraint laya_decisions_review_chk check (review_status is null or review_status in ('accepted', 'overridden', 'dismissed')),
  constraint laya_decisions_done_answers check (status <> 'done' or answers is not null),
  constraint laya_decisions_error_code check (status <> 'error' or error_code is not null),
  constraint laya_decisions_suggestions_arr check (jsonb_typeof(suggestions) = 'array'),
  constraint laya_decisions_note_len check (review_note is null or length(review_note) <= 1000)
);
create index if not exists laya_decisions_source_idx on public.laya_decisions (source_table, source_id, created_at desc);
create index if not exists laya_decisions_context_idx on public.laya_decisions (context_table, context_id, created_at desc) where context_id is not null;
create index if not exists laya_decisions_tenant_idx on public.laya_decisions (tenant_id, created_at desc);
create index if not exists laya_decisions_review_idx on public.laya_decisions (tenant_id, created_at desc)
  where cardinality(flags) > 0 and review_status is null;
-- laya_enqueue's hourly caps count only checks that were actually sent.
create index if not exists laya_decisions_dispatch_idx on public.laya_decisions (tenant_id, created_at desc)
  where net_request_id is not null;

comment on table public.laya_decisions is
  'Laya assessments (feat/laya-integration): answers + mapped suggestions/flags + human review. Add-only: nothing here changes the source record. The text sent to Laya is not stored.';

alter table public.laya_settings enable row level security;
alter table public.laya_decisions enable row level security;

-- =============================================================================================
-- 3. helpers
-- =============================================================================================
-- Staff of the tenant (manager / company admin / platform admin), never an auditor.
create or replace function public._laya_is_staff(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select auth.uid() is not null
     and _tenant is not null
     and public.get_user_tenant_id(auth.uid()) = _tenant
     and public.is_tenant_staff(auth.uid())
     and not public.current_user_is_auditor()
$$;
revoke all on function public._laya_is_staff(uuid) from public, anon;
grant execute on function public._laya_is_staff(uuid) to authenticated;

create or replace function public._laya_is_admin(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select public._laya_is_staff(_tenant)
     and (public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role))
$$;
revoke all on function public._laya_is_admin(uuid) from public, anon, authenticated;

-- True when the decision is about a CONFIDENTIAL feedback submission and the caller may not see that
-- submission. Same rule as feedback_submissions_read (20260718190000): confidential rows are for company
-- and platform admins only. Used by the RLS policy below and by every staff RPC that shows a decision,
-- so Laya never becomes a way round that policy (review fix, PR #58).
create or replace function public._laya_confidential_hidden(_source_table text, _source_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select _source_table = 'feedback_submissions'
     and not (public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role))
     and exists (select 1 from public.feedback_submissions f
                  where f.id = _source_id and f.is_confidential and f.tenant_id = public.get_user_tenant_id(auth.uid()))
$$;
revoke all on function public._laya_confidential_hidden(text, uuid) from public, anon;
grant execute on function public._laya_confidential_hidden(text, uuid) to authenticated;

drop policy if exists laya_settings_read on public.laya_settings;
create policy laya_settings_read on public.laya_settings for select to authenticated
  using (public._laya_is_staff(tenant_id));
drop policy if exists laya_decisions_read on public.laya_decisions;
create policy laya_decisions_read on public.laya_decisions for select to authenticated
  using (public._laya_is_staff(tenant_id) and not public._laya_confidential_hidden(source_table, source_id));

revoke insert, update, delete, truncate on public.laya_settings from anon, authenticated;
revoke insert, update, delete, truncate on public.laya_decisions from anon, authenticated;
revoke all on public.laya_settings from anon;
revoke all on public.laya_decisions from anon;
grant select on public.laya_settings to authenticated;
grant select on public.laya_decisions to authenticated;

-- Mirrored in supabase/functions/_shared/laya.ts LAYA_THRESHOLD_DEFAULTS (a vitest keeps them equal).
-- Every default sits above what an answer with no signal gives: 1/3 for the top urgency level, 2/3 for
-- the top two, 0.5 for a yes/no question (review fix, PR #58).
create or replace function public._laya_default_thresholds()
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
  select '{"urgent": 0.5, "high": 0.75, "safety": 0.6, "churn": 0.6, "incident": 0.6, "department": 0.5, "doc_type": 0.6}'::jsonb
$$;

create or replace function public._laya_features()
returns text[]
language sql
immutable
set search_path = pg_catalog
as $$ select array['family_chat', 'helpdesk', 'care_note', 'feedback', 'document', 'agent_events']::text[] $$;

create or replace function public._laya_feature_schema(_feature text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select case _feature when 'family_chat' then 'triage' when 'helpdesk' then 'triage'
                       when 'care_note' then 'worker_feedback' when 'feedback' then 'worker_feedback'
                       when 'document' then 'compliance' end
$$;

create or replace function public._laya_try_uuid(_v text)
returns uuid
language sql
immutable
set search_path = pg_catalog
as $$
  select case when _v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then _v::uuid end
$$;

-- Why Laya may NOT run for this tenant + feature right now, or null when it may. Three switches, all
-- required: the tenant's AI setting (AI Assistant module), Laya enabled, and the feature switched on.
create or replace function public._laya_inactive_reason(_tenant uuid, _feature text)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare s public.laya_settings;
begin
  select * into s from public.laya_settings where tenant_id = _tenant;
  if s.tenant_id is null or not s.enabled then return 'Laya is switched off for this organisation'; end if;
  if not exists (select 1 from public.tenant_modules m where m.tenant_id = _tenant and m.module_id = 'ai' and m.is_enabled) then
    return 'The AI Assistant module (the organisation''s AI setting) is switched off';
  end if;
  if coalesce((s.features ->> _feature)::boolean, false) is not true then return 'Laya is not switched on for this feature'; end if;
  return null;
end;
$$;
revoke all on function public._laya_inactive_reason(uuid, text) from public, anon, authenticated;

-- =============================================================================================
-- 4. enqueue + source triggers
-- =============================================================================================
create or replace function public.laya_enqueue(_tenant uuid, _feature text, _source_table text, _source_id uuid,
                                               _context_table text default null, _context_id uuid default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_mode text; v_id uuid; v_url text; v_key text; v_req bigint; v_limited text;
        -- One Laya server serves every tenant (docs/laya-hosting.md §3: ~4,000 triage decisions an hour
        -- on 4 cores). These bound what one tenant (about 15% of that), and what anonymous public-form
        -- feedback within a tenant, can send to it in an hour (review fix, PR #58).
        c_tenant_per_hour constant int := 600;
        c_anon_feedback_per_hour constant int := 30;
begin
  if _tenant is null or _source_id is null or public._laya_feature_schema(_feature) is null then return null; end if;
  if public._laya_inactive_reason(_tenant, _feature) is not null then return null; end if;
  select s.mode into v_mode from public.laya_settings s where s.tenant_id = _tenant;
  -- Only checks actually sent count (net_request_id set; laya_decisions_dispatch_idx), so a flood that
  -- is itself refused here cannot push a tenant's own notes over its cap.
  if (select count(*) from public.laya_decisions d
       where d.tenant_id = _tenant and d.net_request_id is not null and d.created_at > now() - interval '1 hour') >= c_tenant_per_hour then
    v_limited := 'This organisation sent ' || c_tenant_per_hour || ' checks to Laya in the last hour, the most allowed. This one was not sent.';
  elsif _source_table = 'feedback_submissions' and auth.uid() is null
    and (select count(*) from public.laya_decisions d
          where d.tenant_id = _tenant and d.feature = 'feedback' and d.net_request_id is not null
            and d.created_at > now() - interval '1 hour') >= c_anon_feedback_per_hour then
    -- auth.uid() is null for the public website form (submit-form, service role); a participant's own
    -- complaint (mportal_speak_up) carries their uid and is not limited here.
    v_limited := c_anon_feedback_per_hour || ' feedback checks were sent to Laya in the last hour, so this public website form was not sent.';
  end if;
  if v_limited is not null then
    insert into public.laya_decisions (tenant_id, feature, schema_name, source_table, source_id, context_table, context_id, mode,
                                       status, error_code, error_detail, completed_at)
    values (_tenant, _feature, public._laya_feature_schema(_feature), _source_table, _source_id, _context_table, _context_id, v_mode,
            'error', 'laya_rate_limited', v_limited, now())
    returning id into v_id;
    return v_id;
  end if;
  insert into public.laya_decisions (tenant_id, feature, schema_name, source_table, source_id, context_table, context_id, mode)
  values (_tenant, _feature, public._laya_feature_schema(_feature), _source_table, _source_id, _context_table, _context_id, v_mode)
  returning id into v_id;

  -- Same auth every cron / trigger → edge-function call uses: the vault service_role key.
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'supabase_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key';
  if v_url is null or v_key is null then
    update public.laya_decisions
       set status = 'error', error_code = 'dispatch_not_configured', completed_at = now(),
           error_detail = 'The database cannot call laya-engine: vault secret supabase_url or service_role_key is missing.'
     where id = v_id;
    return v_id;
  end if;
  begin
    v_req := net.http_post(
      url := rtrim(v_url, '/') || '/functions/v1/laya-engine',
      body := jsonb_build_object('decision_id', v_id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      timeout_milliseconds := 30000);
    update public.laya_decisions set net_request_id = v_req where id = v_id;
  exception when others then
    update public.laya_decisions
       set status = 'error', error_code = 'dispatch_failed', error_detail = left(sqlerrm, 300), completed_at = now()
     where id = v_id;
  end;
  return v_id;
end;
$$;
revoke all on function public.laya_enqueue(uuid, text, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.laya_enqueue(uuid, text, text, uuid, text, uuid) to service_role;

create or replace function public.tg_laya_enqueue_source()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare v_feature text; v_ctx_table text; v_ctx uuid;
begin
  -- Every tenant without Laya switched on (the default) leaves here after one primary-key lookup.
  if not exists (select 1 from public.laya_settings s where s.tenant_id = new.tenant_id and s.enabled) then
    return new;
  end if;
  if tg_table_name = 'chat_messages' then
    if new.sender_type = 'staff' then return new; end if;
    v_feature := 'family_chat'; v_ctx_table := 'chat_sessions'; v_ctx := new.session_id;
  elsif tg_table_name = 'helpdesk_tickets' then
    v_feature := 'helpdesk';
  elsif tg_table_name = 'client_notes' then
    if (new.shift_id is null and new.note_type <> 'progress') or coalesce(new.is_demo_data, false) then return new; end if;
    v_feature := 'care_note'; v_ctx_table := 'clients'; v_ctx := new.client_id;
  elsif tg_table_name = 'shift_notes' then
    v_feature := 'care_note'; v_ctx_table := 'clients'; v_ctx := new.client_id;
  elsif tg_table_name = 'feedback_submissions' then
    if new.submission_type::text not in ('feedback', 'complaint') then return new; end if;
    v_feature := 'feedback';
  elsif tg_table_name = 'document_compliance' then
    if new.file_path is null then return new; end if;
    v_feature := 'document'; v_ctx_table := 'employees'; v_ctx := new.employee_id;
  else
    return new;
  end if;
  begin
    perform public.laya_enqueue(new.tenant_id, v_feature, tg_table_name, new.id, v_ctx_table, v_ctx);
  exception when others then
    -- Laya is advisory: failing to queue an assessment must never block the write it is about.
    raise warning 'laya_enqueue failed for %.%: %', tg_table_name, new.id, sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.tg_laya_enqueue_source() from public, anon, authenticated;

drop trigger if exists trg_laya_chat_message on public.chat_messages;
create trigger trg_laya_chat_message after insert on public.chat_messages
  for each row execute function public.tg_laya_enqueue_source();
drop trigger if exists trg_laya_helpdesk_ticket on public.helpdesk_tickets;
create trigger trg_laya_helpdesk_ticket after insert on public.helpdesk_tickets
  for each row execute function public.tg_laya_enqueue_source();
drop trigger if exists trg_laya_client_note on public.client_notes;
create trigger trg_laya_client_note after insert on public.client_notes
  for each row execute function public.tg_laya_enqueue_source();
drop trigger if exists trg_laya_shift_note on public.shift_notes;
create trigger trg_laya_shift_note after insert on public.shift_notes
  for each row execute function public.tg_laya_enqueue_source();
drop trigger if exists trg_laya_feedback on public.feedback_submissions;
create trigger trg_laya_feedback after insert on public.feedback_submissions
  for each row execute function public.tg_laya_enqueue_source();
drop trigger if exists trg_laya_document on public.document_compliance;
create trigger trg_laya_document after insert on public.document_compliance
  for each row execute function public.tg_laya_enqueue_source();

-- =============================================================================================
-- 5. laya-engine side (service_role only)
-- =============================================================================================
-- The text to assess, loaded server-side so no text travels in the pg_net body. `names` are the people
-- the record is about or by — laya-engine replaces them with [name] before anything leaves.
create or replace function public.laya_job_input(_decision_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare d public.laya_decisions; v_state text; v_names text[] := '{}'; v_ctx jsonb := '{}'::jsonb; r record; v_seen timestamptz;
begin
  select * into d from public.laya_decisions where id = _decision_id;
  if d.id is null then return null; end if;

  if d.source_table = 'chat_messages' then
    select s.visitor_name, fu.name as family_name, c.name as client_name, m.created_at
      into r
      from public.chat_messages m
      join public.chat_sessions s on s.id = m.session_id
      left join public.family_portal_users fu on fu.id = s.family_user_id
      left join public.clients c on c.id = fu.client_id
     where m.id = d.source_id;
    -- Newest first: Laya keeps the BEGINNING of a long text, so the latest message must lead. Messages
    -- that staff have already reviewed a Laya check for (up to that check's message) are left out, so a
    -- concern someone has acknowledged is not raised again by every later "thanks" (review fix, PR #58).
    select max(rm.created_at) into v_seen
      from public.laya_decisions rd join public.chat_messages rm on rm.id = rd.source_id
     where rd.source_table = 'chat_messages' and rd.context_id = d.context_id and rd.review_status is not null and rd.id <> d.id;
    select string_agg(x.body, E'\n---\n' order by x.created_at desc) into v_state
      from (select m.body, m.created_at from public.chat_messages m
             where m.session_id = d.context_id and m.sender_type <> 'staff' and m.created_at <= r.created_at
               and (m.id = d.source_id or v_seen is null or m.created_at > v_seen)
             order by m.created_at desc limit 5) x;
    v_names := array_remove(array[r.visitor_name, r.family_name, r.client_name], null);
  elsif d.source_table = 'helpdesk_tickets' then
    select t.subject, t.description, t.priority, t.category, t.requester_name, c.name as client_name, e.full_name as worker_name
      into r
      from public.helpdesk_tickets t
      left join public.clients c on c.id = t.client_id
      left join public.employees e on e.id = t.employee_id
     where t.id = d.source_id;
    v_state := concat_ws(E'\n', r.subject, r.description);
    v_names := array_remove(array[r.requester_name, r.client_name, r.worker_name], null);
    v_ctx := jsonb_build_object('current_priority', r.priority, 'current_category', r.category);
  elsif d.source_table = 'client_notes' then
    -- author_id is an employee id from some writers and the author's auth user id from most (NotesTab,
    -- log_participant_note, the SC workspace), so the author's name is looked up both ways.
    select n.content, n.shift_id, c.name as client_name,
           (select e.full_name from public.employees e
             where e.tenant_id = n.tenant_id and (e.id = public._laya_try_uuid(n.author_id) or e.user_id = public._laya_try_uuid(n.author_id))
             order by (e.id = public._laya_try_uuid(n.author_id)) desc limit 1) as worker_name,
           (select p.full_name from public.profiles p where p.id = public._laya_try_uuid(n.author_id)) as author_name
      into r
      from public.client_notes n
      left join public.clients c on c.id = n.client_id
     where n.id = d.source_id;
    v_state := r.content;
    v_names := array_remove(array[r.client_name, r.worker_name, r.author_name], null);
    v_ctx := jsonb_build_object('already_reported',
               r.shift_id is not null and exists (select 1 from public.incidents i where i.shift_id = r.shift_id));
  elsif d.source_table = 'shift_notes' then
    select n.content, n.shift_id, c.name as client_name, e.full_name as worker_name
      into r
      from public.shift_notes n
      left join public.clients c on c.id = n.client_id
      left join public.employees e on e.id = n.employee_id
     where n.id = d.source_id;
    v_state := r.content;
    v_names := array_remove(array[r.client_name, r.worker_name], null);
    v_ctx := jsonb_build_object('already_reported',
               exists (select 1 from public.incidents i where i.shift_id = r.shift_id));
  elsif d.source_table = 'feedback_submissions' then
    select f.body, f.name into r from public.feedback_submissions f where f.id = d.source_id;
    v_state := r.body;
    v_names := array_remove(array[r.name], null);
  elsif d.source_table = 'document_compliance' then
    select dc.document_name, dc.document_type, dc.file_path, dc.ai_read, e.full_name as worker_name
      into r
      from public.document_compliance dc
      left join public.employees e on e.id = dc.employee_id
     where dc.id = d.source_id;
    v_state := concat_ws(E'\n',
      'Document name: ' || r.document_name,
      'File name: ' || regexp_replace(coalesce(r.file_path, ''), '^.*/', ''),
      case when coalesce(r.ai_read ->> 'document', '') <> '' then 'Read from the file: ' || (r.ai_read ->> 'document') end);
    v_names := array_remove(array[r.worker_name], null);
    v_ctx := jsonb_build_object('filed_document_type', r.document_type);
  end if;

  return jsonb_build_object(
    'decision_id', d.id, 'tenant_id', d.tenant_id, 'feature', d.feature, 'schema', d.schema_name,
    'status', d.status, 'mode', d.mode,
    'active', public._laya_inactive_reason(d.tenant_id, d.feature) is null,
    'inactive_reason', public._laya_inactive_reason(d.tenant_id, d.feature),
    'thresholds', coalesce((select s.thresholds from public.laya_settings s where s.tenant_id = d.tenant_id), '{}'::jsonb),
    'state', coalesce(v_state, ''),
    'names', to_jsonb(v_names),
    'context', v_ctx);
end;
$$;
revoke all on function public.laya_job_input(uuid) from public, anon, authenticated;
grant execute on function public.laya_job_input(uuid) to service_role;

-- Record what laya-engine got: a decision (status 'done') or an error. Only a pending row can be
-- completed, once. Flags are audited; in 'suggest' mode a safety-type flag notifies the managers.
create or replace function public.laya_complete_decision(_decision_id uuid, _result jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare d public.laya_decisions; v_status text := _result ->> 'status'; v_flags text[]; v_notes text[];
        v_title text; v_msg text; v_link text; v_notified boolean := false; v_ref text;
        v_confidential boolean := false; v_admin record;
        c_notify_flags constant text[] := array['urgent', 'safety', 'possible_incident']::text[];
begin
  select * into d from public.laya_decisions where id = _decision_id for update;
  if d.id is null then raise exception 'decision_not_found' using errcode = 'P0002'; end if;
  if d.status <> 'pending' then return jsonb_build_object('ok', false, 'reason', 'already_completed'); end if;
  if v_status is null or v_status not in ('done', 'error') then raise exception 'invalid_status' using errcode = '22023'; end if;

  if v_status = 'error' then
    update public.laya_decisions
       set status = 'error',
           error_code = left(coalesce(nullif(_result ->> 'error_code', ''), 'unknown_error'), 60),
           error_detail = left(_result ->> 'error_detail', 300),
           model = left(_result ->> 'model', 60),
           completed_at = now()
     where id = d.id;
    return jsonb_build_object('ok', true, 'status', 'error');
  end if;

  if jsonb_typeof(_result -> 'answers') is distinct from 'object' then raise exception 'answers_required' using errcode = '22023'; end if;
  select coalesce(array_agg(distinct f), '{}'::text[]) into v_flags from jsonb_array_elements_text(coalesce(_result -> 'flags', '[]'::jsonb)) f;
  select coalesce(array_agg(n), '{}'::text[]) into v_notes from jsonb_array_elements_text(coalesce(_result -> 'notes', '[]'::jsonb)) n;
  -- Family chat: each message is assessed with the few before it, so one concerning message can be
  -- flagged by several checks. While an earlier check of this chat notified in the last hour, is still
  -- unreviewed and carries every notifying flag this one has, managers are not told again — the chat's
  -- badge is already showing. After an hour an unreviewed concern notifies again, so an alert nobody
  -- acknowledged never silences a later one for good (review fix, PR #58).
  if d.feature = 'family_chat' and d.mode = 'suggest' and v_flags && c_notify_flags
     and exists (select 1 from public.laya_decisions o
                  where o.context_table = 'chat_sessions' and o.context_id = d.context_id and o.id <> d.id
                    and o.status = 'done' and o.notified and o.review_status is null
                    and o.completed_at > now() - interval '1 hour'
                    and o.flags @> array(select unnest(v_flags) intersect select unnest(c_notify_flags))) then
    v_notes := array_append(v_notes, 'already_notified_open_flag');
  end if;
  update public.laya_decisions
     set status = 'done',
         answers = _result -> 'answers',
         suggestions = case when jsonb_typeof(_result -> 'suggestions') = 'array' then _result -> 'suggestions' else '[]'::jsonb end,
         flags = v_flags,
         notes = v_notes,
         model = left(_result ->> 'model', 60),
         routing = case when jsonb_typeof(_result -> 'routing') = 'object' then _result -> 'routing' end,
         latency_ms = (_result ->> 'latency_ms')::numeric::integer,
         inference_ms = (_result ->> 'inference_ms')::numeric,
         state_chars = (_result ->> 'state_chars')::numeric::integer,
         long_text = (_result ->> 'long_text')::boolean,
         redactions = (_result ->> 'redactions')::numeric::integer,
         completed_at = now()
   where id = d.id;

  if cardinality(v_flags) > 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (d.tenant_id, null, 'laya_decision_flagged', d.source_table, d.source_id, null,
            jsonb_build_object('decision_id', d.id, 'feature', d.feature, 'flags', to_jsonb(v_flags),
                               'mode', d.mode, 'model', left(_result ->> 'model', 60)));
  end if;

  if d.mode = 'suggest' and v_flags && c_notify_flags and not ('already_notified_open_flag' = any(v_notes)) then
    if d.feature = 'family_chat' then
      v_title := 'Live Chat: a message may be urgent';
      v_msg := 'Laya flagged a family message as possibly urgent or a safety concern. It is a machine suggestion — read the chat.';
      v_link := '/live-chat?session=' || d.context_id::text;
    elsif d.feature = 'helpdesk' then
      select public._helpdesk_ref(t.ticket_no) into v_ref from public.helpdesk_tickets t where t.id = d.source_id;
      v_title := 'Helpdesk request may be urgent';
      v_msg := 'Laya flagged ' || coalesce(v_ref, 'a request') || ' as possibly urgent or a safety concern. Check its priority — nothing was changed.';
      v_link := '/helpdesk?ticket=' || d.source_id::text;
    elsif d.feature = 'care_note' then
      v_title := 'Shift note may describe an incident';
      v_msg := 'Laya flagged a shift note that may describe an incident, and no incident is lodged for that shift. Review it — nothing has been lodged.';
      v_link := '/laya-review?decision=' || d.id::text;
    elsif d.feature = 'feedback' then
      v_confidential := exists (select 1 from public.feedback_submissions f where f.id = d.source_id and f.is_confidential);
      v_title := 'Feedback may describe an incident';
      v_msg := case when v_confidential
                    then 'Laya flagged CONFIDENTIAL feedback or a complaint that may describe an incident. Only company admins can see it. Review it — nothing has been lodged.'
                    else 'Laya flagged feedback or a complaint that may describe an incident. Review it — nothing has been lodged.' end;
      v_link := '/laya-review?decision=' || d.id::text;
    end if;
    if v_title is not null then
      if v_confidential then
        -- A confidential submission is for company / platform admins only (feedback_submissions_read),
        -- so only they are told about it.
        for v_admin in
          select distinct ur.user_id from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
           where pr.tenant_id = d.tenant_id and ur.role in ('company_admin'::app_role, 'platform_admin'::app_role)
        loop
          insert into public.notifications (tenant_id, user_id, title, message, type, link)
          values (d.tenant_id, v_admin.user_id, v_title, v_msg, 'warning', v_link);
        end loop;
      else
        perform public._notify_tenant_managers(d.tenant_id, v_title, v_msg, 'warning', v_link);
      end if;
      update public.laya_decisions set notified = true where id = d.id;
      v_notified := true;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'status', 'done', 'notified', v_notified);
end;
$$;
revoke all on function public.laya_complete_decision(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.laya_complete_decision(uuid, jsonb) to service_role;

-- agent-trigger's laya fast path (laya-engine decide mode): the event's text, by id from its payload.
create or replace function public.laya_agent_input(_tenant_id uuid, _event_name text, _payload jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_reason text := public._laya_inactive_reason(_tenant_id, 'agent_events'); v_id uuid; r record;
        v_thr jsonb := coalesce((select s.thresholds from public.laya_settings s where s.tenant_id = _tenant_id), '{}'::jsonb);
begin
  if v_reason is not null then return jsonb_build_object('active', false, 'reason', v_reason); end if;
  if _event_name = 'communication_received' then
    v_id := public._laya_try_uuid(coalesce(_payload ->> 'communication_id', _payload ->> 'entity_id'));
    select cm.subject, cm.body_preview into r from public.communications cm
     where cm.id = v_id and cm.tenant_id = _tenant_id and cm.direction = 'inbound';
    if not found then return jsonb_build_object('active', true, 'no_source', true); end if;
    return jsonb_build_object('active', true, 'schema', 'triage', 'state', concat_ws(E'\n', r.subject, r.body_preview),
      'names', '[]'::jsonb, 'context', '{}'::jsonb, 'thresholds', v_thr, 'entity_type', 'communication', 'entity_id', v_id);
  elsif _event_name = 'document_uploaded' then
    v_id := public._laya_try_uuid(coalesce(_payload ->> 'document_id', _payload ->> 'entity_id'));
    select dc.document_name, dc.document_type, dc.file_path, dc.ai_read, e.full_name into r
      from public.document_compliance dc left join public.employees e on e.id = dc.employee_id
     where dc.id = v_id and dc.tenant_id = _tenant_id;
    if not found then return jsonb_build_object('active', true, 'no_source', true); end if;
    return jsonb_build_object('active', true, 'schema', 'compliance',
      'state', concat_ws(E'\n', 'Document name: ' || r.document_name,
                         'File name: ' || regexp_replace(coalesce(r.file_path, ''), '^.*/', ''),
                         case when coalesce(r.ai_read ->> 'document', '') <> '' then 'Read from the file: ' || (r.ai_read ->> 'document') end),
      'names', to_jsonb(array_remove(array[r.full_name], null)), 'context', jsonb_build_object('filed_document_type', r.document_type),
      'thresholds', v_thr, 'entity_type', 'document_compliance', 'entity_id', v_id);
  elsif _event_name = 'feedback_received' then
    v_id := public._laya_try_uuid(coalesce(_payload ->> 'feedback_id', _payload ->> 'entity_id'));
    select f.body, f.name into r from public.feedback_submissions f where f.id = v_id and f.tenant_id = _tenant_id;
    if not found then return jsonb_build_object('active', true, 'no_source', true); end if;
    return jsonb_build_object('active', true, 'schema', 'worker_feedback', 'state', r.body,
      'names', to_jsonb(array_remove(array[r.name], null)), 'context', '{}'::jsonb,
      'thresholds', v_thr, 'entity_type', 'feedback_submission', 'entity_id', v_id);
  end if;
  return jsonb_build_object('active', true, 'no_source', true);
end;
$$;
revoke all on function public.laya_agent_input(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.laya_agent_input(uuid, text, jsonb) to service_role;

-- =============================================================================================
-- 6. staff RPCs
-- =============================================================================================
create or replace function public.laya_settings_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid()); s public.laya_settings; v_feat jsonb := '{}'::jsonb; f text;
        v_agent record; v_by text;
begin
  if not public._laya_is_staff(v_tenant) then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into s from public.laya_settings where tenant_id = v_tenant;
  foreach f in array public._laya_features() loop
    v_feat := v_feat || jsonb_build_object(f, coalesce((s.features ->> f)::boolean, false));
  end loop;
  select a.id, a.status into v_agent from public.agents a where a.tenant_id = v_tenant and a.type = 'laya' order by a.created_at limit 1;
  select p.full_name into v_by from public.profiles p where p.id = s.updated_by;
  return jsonb_build_object(
    'enabled', coalesce(s.enabled, false),
    'mode', coalesce(s.mode, 'shadow'),
    'features', v_feat,
    'thresholds', public._laya_default_thresholds() || coalesce(s.thresholds, '{}'::jsonb),
    'overrides', coalesce(s.thresholds, '{}'::jsonb),
    'defaults', public._laya_default_thresholds(),
    'ai_module_enabled', exists (select 1 from public.tenant_modules m where m.tenant_id = v_tenant and m.module_id = 'ai' and m.is_enabled),
    'can_manage', public._laya_is_admin(v_tenant),
    'agent', case when v_agent.id is null then null else jsonb_build_object('id', v_agent.id, 'status', v_agent.status) end,
    'updated_at', s.updated_at,
    'updated_by_name', v_by);
end;
$$;
revoke all on function public.laya_settings_get() from public, anon;
grant execute on function public.laya_settings_get() to authenticated;

create or replace function public.laya_update_settings(_enabled boolean, _mode text, _features jsonb, _thresholds jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid()); old public.laya_settings; k text; v jsonb;
        v_feat jsonb := '{}'::jsonb; v_thr jsonb := '{}'::jsonb;
begin
  if not public._laya_is_admin(v_tenant) then raise exception 'not_authorised' using errcode = '42501', hint = 'Only a company admin can change Laya settings.'; end if;
  if _enabled is null then raise exception 'enabled_required' using errcode = '22023'; end if;
  if _mode is null or _mode not in ('shadow', 'suggest') then raise exception 'invalid_mode' using errcode = '22023'; end if;
  if _features is not null and jsonb_typeof(_features) <> 'object' then raise exception 'invalid_features' using errcode = '22023'; end if;
  if _thresholds is not null and jsonb_typeof(_thresholds) <> 'object' then raise exception 'invalid_thresholds' using errcode = '22023'; end if;
  for k, v in select * from jsonb_each(coalesce(_features, '{}'::jsonb)) loop
    if not (k = any(public._laya_features())) then raise exception 'unknown_feature' using errcode = '22023', hint = k; end if;
    if jsonb_typeof(v) <> 'boolean' then raise exception 'invalid_features' using errcode = '22023', hint = k; end if;
    -- "Agent events" is not wired: nothing on the platform emits communication_received,
    -- document_uploaded or feedback_received, so a Laya agent would never run (review fix, PR #58).
    -- Feedback and documents already reach Laya through their own database triggers.
    if k = 'agent_events' and v = 'true'::jsonb then
      raise exception 'feature_not_available' using errcode = '22023',
        hint = 'Agent events are not wired yet: nothing on the platform sends the events the Laya agent listens for.';
    end if;
    v_feat := v_feat || jsonb_build_object(k, v);
  end loop;
  for k, v in select * from jsonb_each(coalesce(_thresholds, '{}'::jsonb)) loop
    if not (public._laya_default_thresholds() ? k) then raise exception 'unknown_threshold' using errcode = '22023', hint = k; end if;
    if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < 0.05 or (v #>> '{}')::numeric > 0.95 then
      raise exception 'invalid_threshold' using errcode = '22023', hint = k || ' must be a number from 0.05 to 0.95';
    end if;
    v_thr := v_thr || jsonb_build_object(k, v);
  end loop;
  if _enabled and not exists (select 1 from public.tenant_modules m where m.tenant_id = v_tenant and m.module_id = 'ai' and m.is_enabled) then
    raise exception 'ai_module_off' using errcode = '22023',
      hint = 'Switch on the AI Assistant module (your organisation''s AI setting) before turning Laya on.';
  end if;

  select * into old from public.laya_settings where tenant_id = v_tenant;
  insert into public.laya_settings (tenant_id, enabled, mode, features, thresholds, updated_by, updated_at)
  values (v_tenant, _enabled, _mode, v_feat, v_thr, auth.uid(), now())
  on conflict (tenant_id) do update
     set enabled = excluded.enabled, mode = excluded.mode, features = excluded.features,
         thresholds = excluded.thresholds, updated_by = excluded.updated_by, updated_at = now();

  -- No Laya agent is created while "agent events" is not wired; any that exists (a manager can insert
  -- agents rows) is kept paused.
  update public.agents set status = 'paused', updated_at = now() where tenant_id = v_tenant and type = 'laya' and status <> 'paused';

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, auth.uid(), 'laya_settings_updated', 'laya_settings', v_tenant,
          case when old.tenant_id is null then null else jsonb_build_object('enabled', old.enabled, 'mode', old.mode, 'features', old.features, 'thresholds', old.thresholds) end,
          jsonb_build_object('enabled', _enabled, 'mode', _mode, 'features', v_feat, 'thresholds', v_thr));
  return public.laya_settings_get();
end;
$$;
revoke all on function public.laya_update_settings(boolean, text, jsonb, jsonb) from public, anon;
grant execute on function public.laya_update_settings(boolean, text, jsonb, jsonb) to authenticated;

-- A person's verdict on a suggestion. Changes nothing but the review fields: applying a suggestion goes
-- through the record's own audited path (helpdesk_update, the incident form, the documents screen).
create or replace function public.laya_review_decision(_decision_id uuid, _outcome text, _final jsonb default null, _note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare d public.laya_decisions;
begin
  select * into d from public.laya_decisions where id = _decision_id for update;
  if d.id is null or not public._laya_is_staff(d.tenant_id) or public._laya_confidential_hidden(d.source_table, d.source_id) then
    raise exception 'decision_not_found' using errcode = '42501';
  end if;
  if d.status <> 'done' then raise exception 'decision_not_reviewable' using errcode = '22023', hint = 'Only a completed Laya decision can be reviewed.'; end if;
  if _outcome is null or _outcome not in ('accepted', 'overridden', 'dismissed') then raise exception 'invalid_outcome' using errcode = '22023'; end if;
  if _final is not null and jsonb_typeof(_final) <> 'object' then raise exception 'invalid_final' using errcode = '22023'; end if;
  if _note is not null and length(_note) > 1000 then raise exception 'note_too_long' using errcode = '22023'; end if;
  update public.laya_decisions
     set review_status = _outcome, review_final = _final, review_note = nullif(btrim(coalesce(_note, '')), ''),
         reviewed_by = auth.uid(), reviewed_at = now()
   where id = d.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (d.tenant_id, auth.uid(), 'laya_decision_reviewed', 'laya_decisions', d.id,
          jsonb_build_object('review_status', d.review_status, 'flags', to_jsonb(d.flags), 'suggestions', d.suggestions),
          jsonb_build_object('review_status', _outcome, 'final', _final, 'source_table', d.source_table, 'source_id', d.source_id));
  return jsonb_build_object('ok', true, 'id', d.id, 'review_status', _outcome);
end;
$$;
revoke all on function public.laya_review_decision(uuid, text, jsonb, text) from public, anon;
grant execute on function public.laya_review_decision(uuid, text, jsonb, text) to authenticated;

-- Review queue: flagged notes, feedback and documents in Suggest mode (shadow decisions are only in the
-- admin log below). Each item carries a short excerpt and a link to the record so a coordinator can
-- decide without hunting for it.
create or replace function public.laya_review_queue(_include_reviewed boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if not public._laya_is_staff(v_tenant) then raise exception 'not_authorised' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(item order by created_at desc) from (
      select d.created_at, jsonb_build_object(
        'id', d.id, 'feature', d.feature, 'flags', to_jsonb(d.flags), 'suggestions', d.suggestions,
        'answers', d.answers, 'model', d.model, 'long_text', d.long_text, 'created_at', d.created_at,
        'review_status', d.review_status, 'reviewed_at', d.reviewed_at, 'review_note', d.review_note,
        'source_table', d.source_table, 'source_id', d.source_id,
        'subject', case d.source_table
                     when 'client_notes' then (select c.name from public.client_notes n join public.clients c on c.id = n.client_id where n.id = d.source_id)
                     when 'shift_notes' then (select c.name from public.shift_notes n join public.clients c on c.id = n.client_id where n.id = d.source_id)
                     when 'feedback_submissions' then (select initcap(f.submission_type::text) from public.feedback_submissions f where f.id = d.source_id)
                     when 'document_compliance' then (select e.full_name || ' — ' || dc.document_name from public.document_compliance dc
                                                       join public.employees e on e.id = dc.employee_id where dc.id = d.source_id)
                   end,
        'excerpt', left(case d.source_table
                     when 'client_notes' then (select n.content from public.client_notes n where n.id = d.source_id)
                     when 'shift_notes' then (select n.content from public.shift_notes n where n.id = d.source_id)
                     when 'feedback_submissions' then (select f.body from public.feedback_submissions f where f.id = d.source_id)
                     when 'document_compliance' then (select dc.document_type from public.document_compliance dc where dc.id = d.source_id)
                   end, 400),
        'link', case d.source_table
                  when 'client_notes' then '/client-management?tab=incidents'
                  when 'shift_notes' then '/client-management?tab=incidents'
                  when 'feedback_submissions' then '/admin/submissions'
                  when 'document_compliance' then (select '/hr/employees/' || dc.employee_id::text from public.document_compliance dc where dc.id = d.source_id)
                end) as item
        from public.laya_decisions d
       where d.tenant_id = v_tenant and d.status = 'done' and d.mode = 'suggest'
         and d.feature in ('care_note', 'feedback', 'document')
         and (cardinality(d.flags) > 0 or (d.feature = 'document' and jsonb_array_length(d.suggestions) > 0))
         and (coalesce(_include_reviewed, false) or d.review_status is null)
         -- a confidential complaint (and its excerpt) only for those feedback_submissions_read lets see it
         and not public._laya_confidential_hidden(d.source_table, d.source_id)
       order by d.created_at desc
       limit 200) q
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.laya_review_queue(boolean) from public, anon;
grant execute on function public.laya_review_queue(boolean) to authenticated;

-- Admin log of recent decisions in either mode (the shadow-period evidence), including errors so a
-- broken connection is visible rather than looking like "nothing flagged". No text excerpts.
create or replace function public.laya_decision_log(_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if not public._laya_is_staff(v_tenant) then raise exception 'not_authorised' using errcode = '42501'; end if;
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
                 'total', count(*), 'done', count(*) filter (where status = 'done'),
                 'error', count(*) filter (where status = 'error'),
                 'pending', count(*) filter (where status = 'pending'),
                 'flagged', count(*) filter (where cardinality(flags) > 0),
                 'reviewed', count(*) filter (where review_status is not null),
                 'accepted', count(*) filter (where review_status = 'accepted'))
               from public.laya_decisions where tenant_id = v_tenant and created_at > now() - interval '30 days'
                and not public._laya_confidential_hidden(source_table, source_id)),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'feature', d.feature, 'mode', d.mode, 'status', d.status, 'error_code', d.error_code,
               'error_detail', d.error_detail, 'flags', to_jsonb(d.flags), 'suggestions', d.suggestions,
               'model', d.model, 'latency_ms', d.latency_ms, 'review_status', d.review_status, 'created_at', d.created_at)
             order by d.created_at desc)
        from (select * from public.laya_decisions where tenant_id = v_tenant and not public._laya_confidential_hidden(source_table, source_id)
               order by created_at desc limit least(greatest(coalesce(_limit, 50), 1), 200)) d
    ), '[]'::jsonb));
end;
$$;
revoke all on function public.laya_decision_log(int) from public, anon;
grant execute on function public.laya_decision_log(int) to authenticated;

-- Checks behind the review queue (notes, feedback, documents) that could not run — failed, or pending
-- for over 10 minutes (src/lib/laya.ts LAYA_STALE_PENDING_MS) — so /laya-review can say so instead of
-- showing an empty queue as "nothing waiting" while every check is failing (review fix, PR #58).
-- Counts and the latest reason only; no text.
create or replace function public.laya_check_failures(_days int default 7)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_days int := least(greatest(coalesce(_days, 7), 1), 30);
begin
  if not public._laya_is_staff(v_tenant) then raise exception 'not_authorised' using errcode = '42501'; end if;
  return (
    with f as (
      select d.feature, d.status, d.error_code, d.error_detail, d.created_at
        from public.laya_decisions d
       where d.tenant_id = v_tenant and d.created_at > now() - make_interval(days => v_days)
         and d.feature in ('care_note', 'feedback', 'document')
         and ((d.status = 'error' and d.error_code not in ('laya_disabled', 'no_text'))
              or (d.status = 'pending' and d.created_at < now() - interval '10 minutes'))
         and not public._laya_confidential_hidden(d.source_table, d.source_id)
    )
    select jsonb_build_object(
      'days', v_days,
      'failed', (select count(*) from f where f.status = 'error'),
      'lost', (select count(*) from f where f.status = 'pending'),
      'by_feature', coalesce((select jsonb_object_agg(x.feature, x.n) from (select f.feature, count(*) n from f group by f.feature) x), '{}'::jsonb),
      'last', (select jsonb_build_object('feature', l.feature, 'status', l.status, 'error_code', l.error_code,
                                         'error_detail', l.error_detail, 'created_at', l.created_at)
                 from f l order by l.created_at desc limit 1),
      'last_done_at', (select max(d.completed_at) from public.laya_decisions d
                        where d.tenant_id = v_tenant and d.status = 'done' and d.feature in ('care_note', 'feedback', 'document')))
  );
end;
$$;
revoke all on function public.laya_check_failures(int) from public, anon;
grant execute on function public.laya_check_failures(int) to authenticated;

-- Apply a Helpdesk suggestion and record the verdict in one step. Raise-only is enforced HERE, against
-- the ticket as it is now: if someone has raised the request since Laya looked (Laya said "high", it is
-- "urgent" now), the stale suggestion is refused rather than lowering it (review fix, PR #58). The
-- change itself goes through helpdesk_update, so its own permission check, history line and audit row
-- apply exactly as for the dropdowns.
create or replace function public.laya_apply_helpdesk_suggestion(_decision_id uuid, _kinds text[], _note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare d public.laya_decisions; t public.helpdesk_tickets; s jsonb; k text; v_priority text; v_category text; v_res jsonb;
        c_ranks constant text[] := array['low', 'medium', 'high', 'urgent']::text[];
begin
  select * into d from public.laya_decisions where id = _decision_id for update;
  if d.id is null or not public._laya_is_staff(d.tenant_id) or d.source_table <> 'helpdesk_tickets' then
    raise exception 'decision_not_found' using errcode = '42501';
  end if;
  if d.status <> 'done' then raise exception 'decision_not_reviewable' using errcode = '22023', hint = 'Only a completed Laya decision can be reviewed.'; end if;
  if d.review_status is not null then raise exception 'decision_already_reviewed' using errcode = '22023'; end if;
  if _kinds is null or cardinality(_kinds) = 0 or not (_kinds <@ array['priority', 'category']::text[]) then
    raise exception 'invalid_kinds' using errcode = '22023';
  end if;
  select * into t from public.helpdesk_tickets where id = d.source_id and tenant_id = d.tenant_id for update;
  if t.id is null then raise exception 'ticket_not_found' using errcode = '42501'; end if;
  foreach k in array _kinds loop
    select e.v into s from jsonb_array_elements(d.suggestions) as e(v) where e.v ->> 'kind' = k limit 1;
    if s is null then raise exception 'suggestion_not_found' using errcode = '22023', hint = k; end if;
    if k = 'priority' then
      if coalesce(array_position(c_ranks, s ->> 'value'), 0) <= coalesce(array_position(c_ranks, t.priority), 2) then
        raise exception 'suggestion_outdated' using errcode = '22023',
          hint = 'The request is already at this priority or higher. Laya never lowers a priority.';
      end if;
      v_priority := s ->> 'value';
    elsif (s ->> 'value') is distinct from t.category then
      v_category := s ->> 'value';
    end if;
  end loop;
  if v_priority is null and v_category is null then
    raise exception 'suggestion_outdated' using errcode = '22023', hint = 'The request already matches the suggestion.';
  end if;
  v_res := public.helpdesk_update(t.id, null, v_priority, null, false, v_category);
  perform public.laya_review_decision(d.id, 'accepted',
    jsonb_build_object('priority', coalesce(v_priority, t.priority), 'category', coalesce(v_category, t.category)), _note);
  return v_res;
end;
$$;
revoke all on function public.laya_apply_helpdesk_suggestion(uuid, text[], text) from public, anon;
grant execute on function public.laya_apply_helpdesk_suggestion(uuid, text[], text) to authenticated;

select public._attach_auditor_write_block();
