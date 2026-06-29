-- Defense-in-depth: enforce auditor read-only at the DATABASE level.
--
-- The frontend already blocks every write that flows through migrateMutation
-- (the mutation chokepoint) when an auditor session is active. This migration
-- closes the remaining gap: a determined auditor wielding their raw session
-- JWT directly against PostgREST could otherwise still attempt writes. RLS is
-- the only trustworthy boundary.
--
-- Approach: add RESTRICTIVE policies for INSERT/UPDATE/DELETE to every
-- RLS-enabled table in `public`. Restrictive policies are AND-ed with the
-- existing permissive policies, so a write is allowed only if the permissive
-- policy passes AND `NOT current_user_is_auditor()`. SELECT is never touched,
-- so auditors keep full read access.
--
-- Why this is safe for everyone else:
--   * For non-auditor callers current_user_is_auditor() is false, so the added
--     predicate is `NOT false = true` — a no-op AND. No behaviour change.
--   * SECURITY DEFINER functions (owned by a superuser) and the service_role
--     key both bypass RLS, so edge functions, cron jobs, and the claim_*
--     provisioning RPCs are unaffected.
--
-- Exempt tables: the four the auditor portal legitimately writes to (its own
-- audit artifacts + closing out its assignment). These do NOT pass through the
-- frontend chokepoint and must remain writable for the audit workflow to work.

-- 1. Identity helper. SECURITY DEFINER so it reads user_roles regardless of the
--    caller's own RLS, and STABLE so the planner evaluates it once per statement.
create or replace function public.current_user_is_auditor()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = auth.uid()
      and ur.role = 'auditor'
  );
$$;

comment on function public.current_user_is_auditor() is
  'True when the current authenticated user holds the auditor role. Used by RESTRICTIVE RLS policies to enforce app-wide read-only for auditors.';

-- 2. Add restrictive write-deny policies to every RLS-enabled public table,
--    skipping the auditor''s own working tables. Idempotent: drop-then-create.
do $$
declare
  t text;
  exempt text[] := array[
    'audit_logs',            -- view/action logging (logAudit, app-wide)
    'audit_results',         -- auditor records their audit outcome
    'audit_section_reviews', -- per-section audit findings
    'auditor_assignments'    -- auditor closes out their own assignment
  ];
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relrowsecurity = true
      and c.relname <> all(exempt)
  loop
    execute format('drop policy if exists auditor_no_insert on public.%I', t);
    execute format('drop policy if exists auditor_no_update on public.%I', t);
    execute format('drop policy if exists auditor_no_delete on public.%I', t);

    execute format(
      'create policy auditor_no_insert on public.%I as restrictive for insert to authenticated with check (not public.current_user_is_auditor())', t);
    execute format(
      'create policy auditor_no_update on public.%I as restrictive for update to authenticated using (not public.current_user_is_auditor())', t);
    execute format(
      'create policy auditor_no_delete on public.%I as restrictive for delete to authenticated using (not public.current_user_is_auditor())', t);
  end loop;
end $$;
