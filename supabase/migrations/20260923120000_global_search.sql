-- Global search v2: RLS-scoped, SECURITY INVOKER record search for the header search box.
--
-- WHY A NEW OVERLOAD (QA: "global search does nothing")
--   The existing public.global_search(_tenant_id uuid, _query text, _limit int)
--   (20260309133007 -> 20260427092724 -> 20260629000100 -> 20260720070000) is:
--     * SECURITY DEFINER, scoped by a CLIENT-SUPPLIED tenant id (guarded against the caller's
--       profile tenant). This repo's rule is that tenant scoping comes from RLS on the underlying
--       tables, never from a client-supplied tenant id. DEFINER also bypasses the RESTRICTIVE
--       worker_self_scope policy on employees (20260723170000), so a line worker could enumerate
--       every employee in the tenant by name/department through search.
--     * Blind to the care product: it searched partners/products/projects/deals/contacts/invoices/
--       knowledge and never clients or care plans, so a coordinator typing a participant's name
--       got "No results".
--     * Unescaped: '%' and '_' in the query were LIKE wildcards; no trim, no length cap.
--
--   The old overload is NOT dropped here: src/components/CommandPalette.tsx still calls it with
--   _tenant_id. Drop it (DROP FUNCTION public.global_search(uuid, text, integer)) once that caller is
--   repointed to this one. PostgREST resolves the overload by argument names (_q vs _tenant_id), so
--   both coexist without ambiguity.
--
-- SAFETY
--   SECURITY INVOKER + STABLE + search_path = public. Every row comes through the caller's own RLS
--   (clients_select; employees "Tenant isolation" + worker_self_scope; care_plans "Tenant isolation
--   for care_plans"; invoices "Tenant isolation") and the caller's column grants (clients has
--   column-level SELECT since 20260816120000; only id/name/segment/status/deleted_at are read here).
--   Nothing beyond a display name/email/position is returned; NDIS numbers are encrypted at rest and
--   are never searched. The query is trimmed, capped at 100 chars, LIKE-escaped, and < 2 chars
--   returns nothing. Grants: revoked from public/anon (default-privileges trap), executable by
--   authenticated and service_role only.
--
-- ROUTES (all exist in src/App.tsx)
--   client    -> /client-management        (the page honours no deep-link param today)
--   employee  -> /hr/employees/<id>
--   care_plan -> /client-management
--   invoice   -> /finance

create or replace function public.global_search(_q text, _limit integer default 20)
returns table (kind text, id uuid, title text, subtitle text, route text)
language sql
stable
security invoker
set search_path = public
as $$
  with q as (
    select
      length(btrim(coalesce(_q, ''))) as len,
      -- LIKE metacharacters escaped, then trimmed + capped so the executed query is what the UI sent
      '%' || replace(replace(replace(left(btrim(coalesce(_q, '')), 100), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' as pat,
             replace(replace(replace(left(btrim(coalesce(_q, '')), 100), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' as prefix
  ),
  hits as (
    select 'client'::text as kind, c.id, c.name as title,
           nullif(concat_ws(' - ', nullif(c.segment, ''), nullif(c.status, '')), '') as subtitle,
           '/client-management'::text as route,
           (c.name ilike q.prefix escape E'\\') as is_prefix, 1 as kind_order
      from public.clients c, q
     where q.len >= 2 and c.deleted_at is null
       and c.name ilike q.pat escape E'\\'
    union all
    select 'employee', e.id, e.full_name,
           nullif(concat_ws(' - ', nullif(e.position, ''), nullif(e.email, '')), ''),
           '/hr/employees/' || e.id::text,
           (e.full_name ilike q.prefix escape E'\\'), 2
      from public.employees e, q
     where q.len >= 2 and e.deleted_at is null
       and (e.full_name ilike q.pat escape E'\\'
            or e.email ilike q.pat escape E'\\'
            or e.position ilike q.pat escape E'\\')
    union all
    select 'care_plan', p.id, c.name,
           nullif(concat_ws(' - ', nullif(p.plan_type, ''), nullif(p.status, ''),
                  to_char(p.plan_start_date, 'DD Mon YYYY') || ' to ' || to_char(p.plan_end_date, 'DD Mon YYYY')), ''),
           '/client-management',
           (c.name ilike q.prefix escape E'\\'), 3
      from public.care_plans p
      join public.clients c on c.id = p.client_id and c.deleted_at is null, q
     where q.len >= 2
       and (c.name ilike q.pat escape E'\\' or p.id::text ilike q.pat escape E'\\')
    union all
    select 'invoice', i.id, i.invoice_number,
           nullif(concat_ws(' - ', i.status::text, nullif(i.reference, '')), ''),
           '/finance',
           (i.invoice_number ilike q.prefix escape E'\\'), 4
      from public.invoices i, q
     where q.len >= 2 and i.deleted_at is null
       and (i.invoice_number ilike q.pat escape E'\\' or i.reference ilike q.pat escape E'\\')
  )
  select h.kind, h.id, h.title, h.subtitle, h.route
    from hits h
   order by h.is_prefix desc, h.kind_order, h.title
   limit greatest(1, least(coalesce(_limit, 20), 50));
$$;

revoke all on function public.global_search(text, integer) from public, anon;
grant execute on function public.global_search(text, integer) to authenticated, service_role;

comment on function public.global_search(text, integer) is
  'Header global search (v2). SECURITY INVOKER: results are exactly what the caller''s RLS lets them '
  'read - no client-supplied tenant id. Searches clients (name), employees (name/email/position), '
  'care plans (client name/plan id) and invoices (number/reference). Query is trimmed, capped at 100 '
  'chars and LIKE-escaped; fewer than 2 chars returns nothing.';

-- The old DEFINER overload (client-supplied tenant id, bypassed worker_self_scope, never searched
-- clients/care plans). Its last caller, CommandPalette.tsx, now uses the INVOKER search above.
drop function if exists public.global_search(uuid, text, integer);
