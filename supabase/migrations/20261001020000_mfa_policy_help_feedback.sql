-- Optional MFA with an explicit organisation opt-in, and feedback on the in-app help guides.
--
-- 1. MFA became OPTIONAL (owner decision, 1 Oct 2026). Until now src/lib/mfa.ts forced every
--    company_admin to AAL2 — and the person who signs an organisation up IS its company_admin, so
--    every signup was forced through MFA enrolment. Users now opt in themselves (Settings → Security).
--    An organisation that wants MFA can still require it, by an explicit choice of a company admin:
--
--      tenants.mfa_policy  'off' (default) | 'admins' (company admins must use MFA)
--                          | 'everyone' (every staff login of the organisation must)
--
--    It is enforced in the app (ProtectedRoute step-up). It changes ONLY through
--    set_tenant_mfa_policy(), which requires a company admin of that tenant (or a platform admin)
--    on an AAL2 session — turning a security control off must itself be MFA-verified, and requiring
--    AAL2 to turn it on means the admin who turns it on has MFA already and cannot lock themselves
--    out. A trigger stops the column being changed by the generic "company admins can update their
--    tenant" RLS path (RLS cannot restrict columns). Every change is written to audit_logs.
--
--    Unchanged: platform_admin stays required to use MFA (already enforced); the server-side
--    _is_aal2() checks on payment releases / the dual-factor safeguard stay as they were.
--
-- 2. help_guide_feedback: one helpful / not-helpful vote per user per guide version from the
--    in-app help assistant, plus an optional short (redacted) question, so the guide library can be
--    improved. Written only through submit_help_guide_feedback(); read only by PRTCAS operators via
--    help_guide_feedback_summary(). Guides themselves live in the repo (src/lib/help/guides.ts).

-- ── 1. organisation MFA policy ─────────────────────────────────────────────────────────────────
alter table public.tenants add column if not exists mfa_policy text not null default 'off';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'tenants_mfa_policy_chk') then
    alter table public.tenants add constraint tenants_mfa_policy_chk check (mfa_policy in ('off', 'admins', 'everyone'));
  end if;
end $$;
comment on column public.tenants.mfa_policy is
  'Organisation MFA requirement chosen by a company admin: off (default; MFA optional per user) | admins | everyone. Changed only via set_tenant_mfa_policy().';

create or replace function public.tg_tenants_guard_mfa_policy()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if NEW.mfa_policy is not distinct from OLD.mfa_policy then return NEW; end if;
  -- service_role (edge functions) and direct database sessions with no SET ROLE ('none': migrations,
  -- the SQL editor) may write it. PostgREST always switches to anon / authenticated first.
  if coalesce(current_setting('role', true), '') in ('service_role', 'postgres', 'none', '') then return NEW; end if;
  if coalesce(current_setting('protectorcare.mfa_policy_write', true), '') = 'on' then return NEW; end if;
  raise exception 'mfa_policy_change_forbidden: use set_tenant_mfa_policy()' using errcode = '42501';
end;
$$;
revoke all on function public.tg_tenants_guard_mfa_policy() from public, anon, authenticated;

drop trigger if exists trg_tenants_guard_mfa_policy on public.tenants;
create trigger trg_tenants_guard_mfa_policy
  before update on public.tenants
  for each row execute function public.tg_tenants_guard_mfa_policy();

create or replace function public.set_tenant_mfa_policy(_policy text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_old text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if _policy is null or _policy not in ('off', 'admins', 'everyone') then
    raise exception 'invalid_policy' using errcode = '22023';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null
     or not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;

  select mfa_policy into v_old from public.tenants where id = v_tenant for update;
  if v_old is not distinct from _policy then
    return jsonb_build_object('tenant_id', v_tenant, 'mfa_policy', _policy, 'changed', false);
  end if;

  perform set_config('protectorcare.mfa_policy_write', 'on', true);
  update public.tenants set mfa_policy = _policy, updated_at = now() where id = v_tenant;
  perform set_config('protectorcare.mfa_policy_write', 'off', true);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'tenant_mfa_policy_changed', 'tenant', v_tenant,
          jsonb_build_object('mfa_policy', v_old), jsonb_build_object('mfa_policy', _policy));

  return jsonb_build_object('tenant_id', v_tenant, 'mfa_policy', _policy, 'changed', true);
end;
$$;
revoke all on function public.set_tenant_mfa_policy(text) from public, anon;
grant execute on function public.set_tenant_mfa_policy(text) to authenticated;

-- ── 2. help guide feedback ─────────────────────────────────────────────────────────────────────
create table if not exists public.help_guide_feedback (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete cascade,
  user_id uuid not null,
  guide_id text not null,
  guide_version int not null,
  library_version int not null,
  helpful boolean not null,
  surface text not null default 'desktop',
  query text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint help_guide_feedback_guide_chk check (guide_id ~ '^[a-z0-9][a-z0-9-]{1,79}$'),
  constraint help_guide_feedback_versions_chk check (guide_version between 1 and 10000 and library_version between 1 and 10000),
  constraint help_guide_feedback_surface_chk check (surface in ('desktop', 'mobile')),
  constraint help_guide_feedback_query_len check (query is null or length(query) <= 200),
  unique (user_id, guide_id, guide_version)
);
create index if not exists help_guide_feedback_guide_idx on public.help_guide_feedback (guide_id, guide_version);
alter table public.help_guide_feedback enable row level security;
-- No policies: nobody reads or writes the table directly; the two functions below are the only paths.
revoke all on public.help_guide_feedback from anon, authenticated;

create or replace function public.submit_help_guide_feedback(
  _guide_id text, _guide_version int, _library_version int, _helpful boolean,
  _surface text default 'desktop', _query text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_query text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if exists (select 1 from public.user_roles where user_id = v_uid and role = 'auditor') then
    raise exception 'auditor_read_only' using errcode = '42501';
  end if;
  if _helpful is null then raise exception 'invalid_feedback' using errcode = '22023'; end if;
  -- Belt and braces on top of the client-side redaction: never keep e-mail addresses, phone numbers
  -- or long digit runs (NDIS / Medicare / account numbers) from the free-text question.
  v_query := nullif(btrim(left(coalesce(_query, ''), 200)), '');
  if v_query is not null then
    v_query := regexp_replace(v_query, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g');
    v_query := regexp_replace(v_query, '\+?\d[\d\s()-]{6,}\d', '[number]', 'g');
  end if;

  insert into public.help_guide_feedback (tenant_id, user_id, guide_id, guide_version, library_version, helpful, surface, query)
  values (public.get_user_tenant_id(v_uid), v_uid, _guide_id, _guide_version, _library_version, _helpful, coalesce(_surface, 'desktop'), v_query)
  on conflict (user_id, guide_id, guide_version) do update
    set helpful = excluded.helpful, library_version = excluded.library_version, surface = excluded.surface,
        query = coalesce(excluded.query, public.help_guide_feedback.query), updated_at = now();

  return jsonb_build_object('guide_id', _guide_id, 'guide_version', _guide_version, 'helpful', _helpful);
end;
$$;
revoke all on function public.submit_help_guide_feedback(text, int, int, boolean, text, text) from public, anon;
grant execute on function public.submit_help_guide_feedback(text, int, int, boolean, text, text) to authenticated;

-- PRTCAS operators: per-guide tallies plus the most recent "not helpful" questions, to fix guides.
create or replace function public.help_guide_feedback_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  perform public._require_prtcas();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'guide_id', g.guide_id, 'guide_version', g.guide_version,
             'helpful', g.helpful, 'not_helpful', g.not_helpful,
             'recent_unhelpful_questions', g.questions)
           order by g.not_helpful desc, g.guide_id)
      from (
        select f.guide_id, f.guide_version,
               count(*) filter (where f.helpful) as helpful,
               count(*) filter (where not f.helpful) as not_helpful,
               coalesce((select jsonb_agg(q.query) from (
                  select f2.query from public.help_guide_feedback f2
                   where f2.guide_id = f.guide_id and f2.guide_version = f.guide_version
                     and not f2.helpful and f2.query is not null
                   order by f2.updated_at desc limit 10) q), '[]'::jsonb) as questions
          from public.help_guide_feedback f
         group by f.guide_id, f.guide_version) g), '[]'::jsonb);
end;
$$;
revoke all on function public.help_guide_feedback_summary() from public, anon;
grant execute on function public.help_guide_feedback_summary() to authenticated;

select public._attach_auditor_write_block();
