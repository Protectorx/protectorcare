-- Task #12 round 6 (FIXES6 K1, K2 J2-TENANTLESS-K3): a stored storage path is judged as the key the storage service
-- actually opens, the URL parser's cut included; and the actor columns of the tables with no tenant name the caller
-- (integration_status.updated_by, audit_section_reviews.created_by).
-- Applies after 20261029150000, 20261029151000, 20261029152000, 20261029153000 and 20261029154000.
--
-- K1 (J1-CUT, found by round 5's verifier: scratchpad/t12/wf12e.json, result.verify): storage_path_ok judged the path
-- as written and percent-decoded, but a '?' or '#' in it was kept as an ordinary character. @supabase/storage-js puts
-- the path into the request URL unchanged ('<url>/object/<bucket>/<path>'), and the WHATWG URL parser (fetch, in the
-- browser and in Deno) ends the path at the first literal '?' (the query) or '#' (the fragment), then drops the dot
-- segments of what is left. So 'compliance/{A}/..?/x.pdf' passed every rule and opened 'compliance/', and
-- '{A}/usign/{env}/%2e%2e?/x.pdf' opened '{A}/usign/' (the verifier confirmed both on storage-api v1.84.19). The
-- round-5 comment here said a cut "only shortens the key inside the segments the rule already judged"; that was wrong:
-- a cut-off '..', '%2e%2e' or '.' becomes the last segment and climbs out of the last judged folder.
--
-- The rule (the same in public.storage_path_ok and in the edge helper supabase/functions/_shared/storage-path.ts):
--   - the key the storage service opens is the path up to its first literal '?' or '#'; with neither, the path without
--     its trailing spaces (the URL parser trims the end of the whole URL, and the path is its end: '{A}/x/.. ' opens
--     '{A}/');
--   - when that key differs from the path, it must pass the same tests as the path itself: no empty, '.' or '..'
--     segment written or decoded, no escaped control character, '/' or '\', no byte above 0x7E, and the bucket rule
--     for its segments as written and as decoded (an empty key, the bucket's root, is refused);
--   - the path as written is judged as before (round 5), so both must hold.
-- A '?' or '#' inside a segment that stays a file name ('client-docs/{A}/{C}/1712-Invoice #12.pdf' opens
-- 'client-docs/{A}/{C}/1712-Invoice ', still the client's folder) keeps passing: legacy rows stay valid. DocumentsTab,
-- the one writer that stored the raw file name, prefixed it with '{timestamp}-', so a cut there never left an empty or
-- dot segment (every row it wrote still passes); it now sanitises the name like the others (round 6), so new names
-- carry no '?' or '#'. The climbs above need a path written straight into a row.
--
-- K2 (J2-TENANTLESS-K3): integration_status has no tenant; its only client write branch is the platform admin's
-- (integration_status_admin_write), and the reference map declares updated_by an actor column (the login that wrote
-- the row). The actor rule (FIXES2 E2) now holds there too:
--   - INSERT: a RESTRICTIVE policy, updated_by = auth.uid() (the shape of every generated actor tie);
--   - UPDATE: a BEFORE UPDATE OF updated_by guard (public.tg_person_refs_guard, 'updated_by:actor'): a changed value
--     must be the caller (or NULL), so the row's other columns stay editable whoever wrote it last.
-- The trigger is named trg_actor_guard, not trg_person_refs_guard: that name is the generated per-table guard whose
-- set cross_tenant_write_ties_regression.sql (C5) pins to its manifest. The guard reads the row's tenant from its
-- first argument; this table has none, so 'tenant_id' reads NULL, which an actor check never consults.
-- prtcas_set_integration_status (SECURITY DEFINER, the app's writer: IntegrationStatus.tsx) runs as its owner, which
-- RLS and the guard (a client role only) leave alone; it already sets updated_by to the caller.
-- The same rule on the other table with no tenant whose map row declares an actor column: audit_section_reviews has no
-- tenant_id, and its only client write branch (auditors_insert_section_reviews: the auditor of the audit result) let
-- that auditor record a section review as any login (created_by; the round-6 matrix, probe K3 with the signup and the
-- family login). Its one writer, AuditorShiftReview (AuditorPortal passes user.id), sets created_by to the signed-in
-- auditor. INSERT gets the same RESTRICTIVE actor policy; there is no client UPDATE branch (no UPDATE policy), so no
-- guard. The tables with no tenant whose login columns are person columns (notification_preferences.user_id: its
-- policy already binds it to the caller; user_roles: task #5's) keep their own rules.
--
-- Re-applying this migration is a no-op (create or replace; drop ... if exists then create). Re-applying 20261029153000
-- or 20261029154000 brings back an older storage_path_ok: re-apply the six #12 migrations in order.

-- storage_path_ok(rule, path, row): may a client store `path` in a row (`row`, as jsonb) under `rule`? NULL or '' names
-- no object. Otherwise the path, and the key the storage service opens for it (above), are each judged as written and
-- as percent-decoded (round 5), and the rule decides, for both views of both:
--   files          the files bucket's tenant namespace (files_write_allowed): {tenant}/..., or client-docs/{tenant}/...
--                  or compliance/{tenant}/..., where {tenant} is the row's tenant_id
--   usign          {tenant_id}/usign/{id}/...: the envelope's own folder (EsignPrepare, usign/seal)
--   qualification  {tenant_id}/{employee_id}/...: the qualification's employee (QualificationDialog, the worker app)
--   tenant         {tenant_id}/... (document_compliance: worker_mobile_add_document)
--   pm_entity      {entity_id}/...: the intake's plan manager (PmInvoiceIntakePanel, pm-invoice-email-inbound)
--   platform       not inside a tenant's folder: the first folder of a nested path is not a uuid (compliance_documents)
--   server         never (tg_storage_path_guard handles it: a client may not set or change the column)
-- Pure: reads nothing but its arguments. supabase/functions/_shared/storage-path.ts applies the same rules before an
-- edge function opens a path; src/test/fixtures/storage-paths.json is the case list both are pinned to.
create or replace function public.storage_path_ok(p_rule text, p_path text, p_row jsonb)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $f$
declare
  v_open text;
  v_views text[];
  v_view text;
  v_raw text[];
  v_dec text[];
  v_seg text;
  v_d text;
  v_parts text[];
  v_byte int;
  s text[];
  n int;
  i int;
  k int;
begin
  if p_rule = 'server' then
    return false;
  end if;
  if p_path is null or p_path = '' then
    return true;
  end if;
  -- as written: no backslash, no C0 / C1 control character (the cut key is a prefix of the path, so this covers it)
  if p_path ~ '[\\\u0001-\u001f\u007f-\u009f]' then
    return false;
  end if;
  -- the key the storage service opens: the URL parser ends the path at the first '?' or '#'; with neither, it trims the
  -- path's trailing spaces (the end of the URL)
  v_open := case when strpos(p_path, '?') > 0 or strpos(p_path, '#') > 0 then substring(p_path from '^[^?#]*')
                 else rtrim(p_path, ' ') end;
  v_views := case when v_open = p_path then array[p_path] else array[p_path, v_open] end;
  foreach v_view in array v_views loop
    if v_view = '' then
      return false;
    end if;
    v_raw := string_to_array(v_view, '/');
    v_dec := '{}';
    -- as resolved: each segment percent-decoded until no escape is left
    foreach v_seg in array v_raw loop
      if v_seg in ('', '.', '..') then
        return false;
      end if;
      v_d := v_seg;
      while v_d ~ '%[0-9A-Fa-f]{2}' loop
        v_parts := string_to_array(v_d, '%');
        v_d := v_parts[1];
        for i in 2 .. cardinality(v_parts) loop
          if v_parts[i] ~ '^[0-9A-Fa-f]{2}' then
            v_byte := ('x' || substr(v_parts[i], 1, 2))::bit(8)::int;
            if v_byte < 32 or v_byte > 126 then
              return false;
            end if;
            v_d := v_d || chr(v_byte) || substr(v_parts[i], 3);
          else
            v_d := v_d || '%' || v_parts[i];
          end if;
        end loop;
      end loop;
      if v_d in ('.', '..') or strpos(v_d, '/') > 0 or strpos(v_d, '\') > 0 then
        return false;
      end if;
      v_dec := v_dec || v_d;
    end loop;
    -- the rule, for the segments as written and as resolved
    for k in 1 .. 2 loop
      s := case k when 1 then v_raw else v_dec end;
      n := cardinality(s);
      if not coalesce(case p_rule
          when 'files' then n >= 2 and (s[1] = p_row ->> 'tenant_id'
                                        or (s[1] in ('client-docs', 'compliance') and n >= 3 and s[2] = p_row ->> 'tenant_id'))
          when 'usign' then n >= 4 and s[1] = p_row ->> 'tenant_id' and s[2] = 'usign' and s[3] = p_row ->> 'id'
          when 'qualification' then n >= 3 and s[1] = p_row ->> 'tenant_id' and s[2] = p_row ->> 'employee_id'
          when 'tenant' then n >= 2 and s[1] = p_row ->> 'tenant_id'
          when 'pm_entity' then n >= 2 and s[1] = p_row ->> 'entity_id'
          when 'platform' then not (n >= 2 and s[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
        end, false) then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end $f$;

revoke all on function public.storage_path_ok(text, text, jsonb) from public, anon;
grant execute on function public.storage_path_ok(text, text, jsonb) to authenticated, service_role;

-- integration_status.updated_by: the actor rule (K2 J2-TENANTLESS-K3)
drop policy if exists integration_status_actor_insert on public.integration_status;
create policy integration_status_actor_insert on public.integration_status as restrictive for insert to authenticated
  with check (updated_by = auth.uid());

drop trigger if exists trg_actor_guard on public.integration_status;
create trigger trg_actor_guard before update of updated_by on public.integration_status
  for each row execute function public.tg_person_refs_guard('tenant_id', 'updated_by:actor');

-- audit_section_reviews.created_by: the actor rule (K2 J2-TENANTLESS-K3, found by the round-6 matrix)
drop policy if exists audit_section_reviews_actor_insert on public.audit_section_reviews;
create policy audit_section_reviews_actor_insert on public.audit_section_reviews as restrictive for insert to authenticated
  with check (created_by = auth.uid());

-- ---- self-check -------------------------------------------------------------------------------------------------
-- The verifier's cut variants are refused under every rule, the round-5 encoded ones still are, and the writers'
-- shapes (a '?' / '#' that stays inside a file name, a cache-busting query) still pass; the shape and grants of
-- 20261029153000 hold; the actor ties of integration_status and audit_section_reviews are in place and the gate lists
-- no gap.
do $$
declare
  A text := '11111111-1111-4111-8111-111111111111';
  B text := '22222222-2222-4222-8222-222222222222';
  ENV text := '33333333-3333-4333-8333-333333333333';
  EMP text := '55555555-5555-4555-8555-555555555555';
  ENT text := '77777777-7777-4777-8777-777777777777';
  v_row jsonb;
  r record;
  v_bad text := '';
begin
  v_row := jsonb_build_object('tenant_id', A, 'id', ENV, 'employee_id', EMP, 'entity_id', ENT);
  for r in select * from (values
      ('files', 'compliance/' || A || '/..?/x.pdf', false),
      ('files', 'client-docs/' || A || '/..#/x.pdf', false),
      ('files', A || '/x/%2e%2e?x', false),
      ('files', A || '/x/.#frag', false),
      ('files', A || '/x/%2E%2E#frag', false),
      ('files', 'client-docs/' || A || '/?/x.pdf', false),
      ('files', A || '?/x.pdf', false),
      ('files', A || '/x/.. ', false),
      ('usign', A || '/usign/' || ENV || '/%2e%2e?/x%2e%2epdf', false),
      ('usign', A || '/usign/' || ENV || '/#x.pdf', false),
      ('qualification', A || '/' || EMP || '/q/..#/cert.pdf', false),
      ('tenant', A || '/' || EMP || '/..?/doc.pdf', false),
      ('pm_entity', ENT || '/i/..?/x.pdf', false),
      ('platform', 'templates/..?/' || B || '/x.pdf', false),
      ('usign', A || '/usign/' || ENV || '/%2e%2e/%2e%2e/%2e%2e/' || B || '/client-docs/secret.pdf', false),
      ('files', A || '/%252e%252e/' || B || '/x.pdf', false),
      ('files', 'client-docs/' || A || '/c/1712-Invoice #12.pdf', true),
      ('files', 'client-docs/' || A || '/c/1712-what?.pdf', true),
      ('files', 'client-docs/' || A || '/c/1712-x.pdf ', true),
      ('files', 'client-docs/' || A || '/c/1712-My%20Report.pdf', true),
      ('usign', A || '/usign/' || ENV || '/source.pdf?v=2', true),
      ('qualification', A || '/' || EMP || '/q/1-cert.pdf', true),
      ('tenant', A || '/' || EMP || '/worker-uploads/1-doc.pdf', true),
      ('pm_entity', ENT || '/i/invoice.pdf', true),
      ('platform', 'templates/policy.pdf', true)
    ) t(rule, path, ok) loop
    if public.storage_path_ok(r.rule, r.path, v_row) is distinct from r.ok then
      v_bad := v_bad || format('[%s %s: expected %s] ', r.rule, r.path, r.ok);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception '20261029155000 self-check: storage_path_ok judges a path wrongly: %', v_bad;
  end if;
  if (select p.prosecdef or p.proconfig is null or p.provolatile <> 'i' from pg_proc p
       where p.oid = 'public.storage_path_ok(text, text, jsonb)'::regprocedure)
     or has_function_privilege('anon', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or not has_function_privilege('service_role', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or to_regprocedure('public.tg_storage_path_guard()') is null then
    raise exception '20261029155000 self-check: storage_path_ok / tg_storage_path_guard lost their shape or grants';
  end if;
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.integration_status'::regclass and p.polname = 'integration_status_actor_insert'
                    and not p.polpermissive and p.polcmd = 'a'
                    and p.polroles = array['authenticated'::regrole::oid]
                    and pg_get_expr(p.polwithcheck, p.polrelid) = '(updated_by = auth.uid())')
     or not exists (select 1 from pg_trigger t
                     where t.tgrelid = 'public.integration_status'::regclass and t.tgname = 'trg_actor_guard'
                       and t.tgfoid = 'public.tg_person_refs_guard()'::regprocedure and t.tgenabled = 'O'
                       and t.tgtype = 1 + 2 + 16
                       and encode(t.tgargs, 'escape') = 'tenant_id\000updated_by:actor\000') then
    raise exception '20261029155000 self-check: the integration_status actor tie is missing or has another shape';
  end if;
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.audit_section_reviews'::regclass and p.polname = 'audit_section_reviews_actor_insert'
                    and not p.polpermissive and p.polcmd = 'a'
                    and p.polroles = array['authenticated'::regrole::oid]
                    and pg_get_expr(p.polwithcheck, p.polrelid) = '(created_by = auth.uid())')
     or exists (select 1 from pg_policy p
                 where p.polrelid = 'public.audit_section_reviews'::regclass and p.polpermissive and p.polcmd in ('w', '*')) then
    raise exception '20261029155000 self-check: the audit_section_reviews actor tie is missing, or a client UPDATE branch appeared';
  end if;
  if exists (select 1 from public.client_write_tie_gaps() g where g.allowed_reason is null) then
    raise exception '20261029155000 self-check: the write-tie gate lists a gap';
  end if;
end $$;
