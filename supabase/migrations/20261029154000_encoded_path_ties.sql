-- Task #12 round 5 (FIXES5 J1): a stored storage path is judged as the storage service resolves it, percent-escapes
-- included. Applies after 20261029150000, 20261029151000, 20261029152000 and 20261029153000.
--
-- Found by round 4's verifier (scratchpad/t12/wf12d.json, result.verify H1-ENC): storage_path_ok split the path on '/'
-- and refused only literal '', '.' and '..' segments, so '{A}/usign/{env}/%2e%2e/%2e%2e/%2e%2e/{B}/client-docs/x.pdf'
-- passed every rule (usign, files, qualification, tenant, pm_entity, platform), and so did the edge helper with the
-- same test (supabase/functions/_shared/storage-path.ts). The service role then opened tenant B's object:
-- @supabase/storage-js puts the path into the request URL as it is ('<url>/object/<bucket>/<path>'), the WHATWG URL
-- parser (fetch, in the browser and in Deno) treats '%2e' / '%2E' as '.' and drops the dot segments, and the storage
-- API decodes each escape once more when it reads the object name.
--
-- The rule is FIXES5 J1 (b), the same in public.storage_path_ok and in the edge helper (objectPathViews):
--   - the path as written: no backslash, no C0 / C1 control character, no empty, '.' or '..' segment (unchanged);
--   - each segment percent-decoded, repeatedly until no '%XX' escape is left ('%252e' -> '%2e' -> '.'), refusing a
--     path when an escape decodes to a control character or to a byte above 0x7E (part of a UTF-8 sequence, or an
--     overlong '.' such as '%c0%ae'), or when a decoded segment is '.' or '..', or holds '/' or '\' (decoding would
--     change the segments);
--   - the bucket rule (files, usign, qualification, tenant, pm_entity, platform) must hold for the segments as
--     written AND as decoded, so an id the rule anchors on is never itself an escape (and an escaped uuid folder,
--     '%31111111-...', still counts as a tenant's folder for the platform rule).
-- A '%' that does not start an escape ('50% off.pdf') stays as it is; '?' and '#' stay too (the URL parser cuts the
-- path there, which only shortens the key inside the segments the rule already judged). Why (b) and not (a) "refuse
-- every '%'": DocumentsTab stores the user's own file name unchanged (client-docs/{tenant}/{client}/{ts}-{file.name}),
-- so a file saved as 'My%20Report.pdf' is a real upload today (the storage API stores it as 'My Report.pdf');
-- every other writer replaces '%' by '_'. The writer survey is in docs/security/security-definer-triage.md, "Round 5".
--
-- Nothing else changes: tg_storage_path_guard, the triggers, the reference map and the gate of 20261029153000 call
-- storage_path_ok and keep working as they are. Re-applying this migration is a no-op (create or replace). Re-applying
-- 20261029153000 brings back its storage_path_ok: re-apply the five #12 migrations in order.

-- storage_path_ok(rule, path, row): may a client store `path` in a row (`row`, as jsonb) under `rule`? NULL or '' names
-- no object. Otherwise the path is judged as written and as the storage service resolves it (above), and the rule
-- decides, for both:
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
  v_raw text[];
  v_dec text[] := '{}';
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
  -- as written
  if p_path ~ '[\\\u0001-\u001f\u007f-\u009f]' then
    return false;
  end if;
  v_raw := string_to_array(p_path, '/');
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
  return true;
end $f$;

revoke all on function public.storage_path_ok(text, text, jsonb) from public, anon;
grant execute on function public.storage_path_ok(text, text, jsonb) to authenticated, service_role;

-- ---- self-check -------------------------------------------------------------------------------------------------
-- The verifier's encoded variants are refused under every rule; the writers' shapes (spaces, unicode, a stray '%',
-- an escaped space) still pass; the shape and grants of 20261029153000 hold (the guard and G8 depend on them).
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
      ('usign', A || '/usign/' || ENV || '/%2e%2e/%2e%2e/%2e%2e/' || B || '/client-docs/secret.pdf', false),
      ('files', A || '/%2e%2e/' || B || '/client-docs/secret.pdf', false),
      ('files', A || '/.%2e/' || B || '/x.pdf', false),
      ('files', A || '/%2E%2E/' || B || '/x.pdf', false),
      ('files', A || '/%252e%252e/' || B || '/x.pdf', false),
      ('files', A || '/x/%2e./.%2E/' || B || '/y.pdf', false),
      ('files', A || '/..%2f' || B || '/x.pdf', false),
      ('files', A || '/x%5c..%5cy.pdf', false),
      ('files', A || '/%c0%ae%c0%ae/' || B || '/x.pdf', false),
      ('files', 'client-docs/%31' || substr(A, 2) || '/c/x.pdf', false),
      ('qualification', A || '/' || EMP || '/%2e%2e/%2e%2e/' || B || '/e/cert.pdf', false),
      ('tenant', A || '/.%2e/' || B || '/e/doc.pdf', false),
      ('pm_entity', ENT || '/%2E%2E/' || B || '/inv.pdf', false),
      ('platform', 'templates/%2e%2e/' || B || '/e/doc.pdf', false),
      ('platform', '%31' || substr(A, 2) || '/x.pdf', false),
      ('files', 'client-docs/' || A || '/c/1712-My file (1).pdf', true),
      ('files', 'client-docs/' || A || '/c/1712-My%20Report.pdf', true),
      ('files', 'client-docs/' || A || '/c/1712-50% off.pdf', true),
      ('files', 'client-docs/' || A || '/c/1712-résumé.pdf', true),
      ('usign', A || '/usign/' || ENV || '/source.pdf', true),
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
    raise exception '20261029154000 self-check: storage_path_ok judges a path wrongly: %', v_bad;
  end if;
  if (select p.prosecdef or p.proconfig is null or p.provolatile <> 'i' from pg_proc p
       where p.oid = 'public.storage_path_ok(text, text, jsonb)'::regprocedure)
     or has_function_privilege('anon', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or not has_function_privilege('service_role', 'public.storage_path_ok(text, text, jsonb)', 'execute')
     or to_regprocedure('public.tg_storage_path_guard()') is null then
    raise exception '20261029154000 self-check: storage_path_ok / tg_storage_path_guard lost their shape or grants';
  end if;
  if exists (select 1 from public.client_write_tie_gaps() g where g.allowed_reason is null) then
    raise exception '20261029154000 self-check: the write-tie gate lists a gap';
  end if;
end $$;
