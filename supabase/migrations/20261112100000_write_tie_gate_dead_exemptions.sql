-- Task #23 (b): the write-tie gate drops its dead owner exemptions.
--
-- public.client_write_tie_gaps() (task #12, last defined by 20261029153000) lists every client write that is not
-- tied to the caller, and its allowed_reason column excused the tables other in-flight tasks were fixing at the time:
-- #4 (subcontractor_shift_claims, shift_authorized_amounts), #5 (user_roles, user_role_history, auditor_accounts,
-- auditor_*, and audit_section_reviews by LIKE), #7 (help_guide_misses, platform_support_tickets) and #10
-- (ndis_claims). #4, #5 and #7 have merged (20261029120000, 20261029130000, 20261029140000), and on a database built
-- from migrations their three clauses match no row: the gate's only excused rows are #10's twelve ndis_claims rows.
-- A dead exemption is not harmless. Every self-check and suite that reads the gate counts only rows with
-- allowed_reason NULL, so a new untied client write on one of those tables would be excused without anyone seeing it.
-- audit_section_reviews is the live case: clients still hold INSERT and UPDATE on it, and #5's LIKE clause would
-- have hidden a regression in its policies.
--
-- This migration re-creates the gate with 20261029153000's body copied unchanged, minus the #4, #5 and #7 branches of
-- the allowed_reason CASE. #10's branch stays exactly as it was. The revokes repeat 20261029153000's. The self-check
-- below fails the migration if the gate lists anything with allowed_reason NULL, or if any row is excused with
-- something other than #10's reason on ndis_claims. supabase/tests/cross_tenant_write_ties_regression.sql (C8)
-- re-plants an untied client write on every table the dropped clauses covered and proves that the gate reports it
-- with allowed_reason NULL.
-- Re-applying this migration is a no-op. Re-applying 20261029153000 (or an earlier gate) brings the dead clauses
-- back; if you do that, re-apply this migration afterwards.

-- ---- 1. the write-tie gate (20261029153000's, without the dead exemptions) ------------------------------------
create or replace function public.client_write_tie_gaps()
returns table(tablename text, policyname text, cmd text, kind text, rule text, detail text, allowed_reason text)
language plpgsql volatile
set search_path = public, pg_catalog
as $f$
declare
  v_ident oid[];
  v_new oid[];
  v_person oid := 'public.person_in_tenant_scope(uuid, uuid)'::regprocedure;
  v_uid oid := 'auth.uid()'::regprocedure;
  v_guard oid := 'public.tg_person_refs_guard()'::regprocedure;
  v_actions oid := to_regprocedure('public.audit_server_only_actions()');
  v_spguard oid := to_regprocedure('public.tg_storage_path_guard()');
  pol record; dep record; v_expr text; v_kind text;
begin
  -- identity sources: auth.uid()/auth.jwt() and every public function that (transitively) reads them, found one
  -- call level at a time (one pass over the public function bodies per level)
  select array_agg(p.oid) into v_ident
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where (n.nspname = 'auth' and p.proname in ('uid', 'jwt'))
      or (n.nspname = 'public' and p.prosrc ~* 'auth\.(uid|jwt)\(\)|request\.jwt');
  v_new := v_ident;
  loop
    select array_agg(p.oid) into v_new
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and not (p.oid = any(v_ident))
       and p.prosrc ~* ('\m(' || (select string_agg(distinct q.proname, '|') from pg_proc q where q.oid = any(v_new)) || ')\s*\(');
    exit when v_new is null;
    v_ident := v_ident || v_new;
  end loop;

  create temp table if not exists _tie_br (bid serial, relid oid, polname text, permissive boolean, cmd "char", kind text,
    roles oid[], atoms text[], cols text[], rels oid[], fns oid[], oper boolean, is_false boolean) on commit drop;
  create temp table if not exists _tie_atom (relid oid, atom text, cols text[], rels oid[], fns oid[], negated boolean) on commit drop;
  create index if not exists _tie_atom_atom on _tie_atom (atom);
  create temp table if not exists _tie_fk (relid oid, col text, parent oid, has_tenant boolean, kind text, n_fk int,
    upd text, type_col text, type_value text) on commit drop;
  create temp table if not exists _tie_rtie (relid oid, c "char", col text, parent oid) on commit drop;
  create temp table if not exists _tie_trig (relid oid, col text, kind text) on commit drop;
  create temp table if not exists _tie_open (relid oid, c "char") on commit drop;
  create temp table if not exists _tie_wr (relid oid, c "char") on commit drop;
  truncate _tie_br, _tie_atom, _tie_fk, _tie_rtie, _tie_trig, _tie_open, _tie_wr;

  for pol in
    select pl.polrelid, pl.polname::text polname, pl.polpermissive, pl.polcmd, pl.polroles, pl.polqual, pl.polwithcheck
      from pg_policy pl join pg_class cl on cl.oid = pl.polrelid join pg_namespace n on n.oid = cl.relnamespace
     where n.nspname in ('public', 'storage') and pl.polcmd in ('a', 'w', 'd', '*')
       and pl.polroles && array[0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid]
  loop
    foreach v_kind in array array['using', 'check'] loop
      v_expr := case
        when v_kind = 'using' and pol.polcmd in ('w', 'd', '*') then pg_get_expr(pol.polqual, pol.polrelid)
        when v_kind = 'check' and pol.polcmd = 'a' then pg_get_expr(pol.polwithcheck, pol.polrelid)
        when v_kind = 'check' and pol.polcmd in ('w', '*') then pg_get_expr(coalesce(pol.polwithcheck, pol.polqual), pol.polrelid)
      end;
      continue when v_expr is null;
      insert into _tie_br (relid, polname, permissive, cmd, kind, roles, atoms, oper, is_false)
      select pol.polrelid, pol.polname, pol.polpermissive, pol.polcmd, v_kind, pol.polroles, br.atoms,
             exists (select 1 from unnest(br.atoms) a(x)
                      where x ~* ('^(public\.)?is_prtcas_operator\((auth\.uid\(\)|\( ?SELECT auth\.uid\(\) AS uid\))\)$'
                                  || '|^(public\.)?has_role\((auth\.uid\(\)|\( ?SELECT auth\.uid\(\) AS uid\)), ''platform_admin''::(public\.)?app_role\)$')),
             cardinality(br.atoms) = 1 and br.atoms[1] ~* '^false$'
        from public._tie_gate_branches(v_expr) br(atoms);
    end loop;
  end loop;

  -- An atom with no subquery reads the same columns (by name), functions and regclass constants whichever table it
  -- is evaluated on, so it is analysed once and reused; an atom with a subquery is analysed per table.
  for pol in select distinct br.relid, x.atom from _tie_br br cross join lateral unnest(br.atoms) x(atom) loop
    if pol.atom !~* '\mSELECT\M' then
      select t.cols, t.rels, t.fns, t.negated into dep from _tie_atom t where t.atom = pol.atom limit 1;
      if found then
        insert into _tie_atom values (pol.relid, pol.atom, dep.cols, dep.rels, dep.fns, dep.negated);
        continue;
      end if;
    end if;
    select * into dep from public._tie_gate_deps(pol.relid::regclass, pol.atom);
    insert into _tie_atom values (pol.relid, pol.atom, dep.cols, dep.rels, dep.fns, public._tie_gate_negated(pol.atom));
  end loop;
  analyze _tie_atom;
  update _tie_br br set
    cols = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.cols) u(v)), '{}'),
    rels = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.rels) u(v)), '{}'),
    fns  = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.fns) u(v)), '{}');
  analyze _tie_br;
  -- the (table, command) pairs a client can actually perform: anon or authenticated holds the privilege and no
  -- RESTRICTIVE policy for the command is literally false (a retired write); the rules only judge those
  insert into _tie_open
  select r.relid, cm.c
    from (select distinct relid from _tie_br) r
    cross join (values ('a'::"char", 'insert'), ('w'::"char", 'update'), ('d'::"char", 'delete')) cm(c, priv)
   where (has_table_privilege('anon', r.relid, cm.priv) or has_table_privilege('authenticated', r.relid, cm.priv))
     and not exists (select 1 from _tie_br f
                      where f.relid = r.relid and not f.permissive and f.is_false
                        and (f.cmd = cm.c or f.cmd = '*')
                        and (0::oid = any(f.roles) or 'authenticated'::regrole::oid = any(f.roles)));
  analyze _tie_open;
  -- a branch is judged when one of the commands it governs is open
  delete from _tie_br br
   where br.permissive
     and not exists (select 1 from _tie_open o
                      where o.relid = br.relid
                        and (o.c = br.cmd
                             or (br.cmd = '*' and br.kind = 'using' and o.c in ('w', 'd'))
                             or (br.cmd = '*' and br.kind = 'check' and o.c in ('a', 'w'))));
  -- the client-writable (table, command) pairs: open, and a permissive client branch that is not operator-only admits it
  insert into _tie_wr
  select distinct o.relid, o.c from _tie_open o
    join _tie_br br on br.relid = o.relid and br.permissive and not br.oper and not br.is_false and br.kind = 'check'
                   and (br.cmd = o.c or br.cmd = '*')
   where o.c in ('a', 'w');
  analyze _tie_wr;

  -- References a row of a client-writable table makes:
  --   'tenant'     a single-column FK (other than tenant_id) to a table that has tenant_id, or a declared reference
  --                (public._tie_reference_map(): no FK; a polymorphic pair gives one row per mapped parent);
  --                tied for INSERT and UPDATE (UPDATE by the guard trigger where the map says so)
  --   'person'     an FK to auth.users or profiles, or a declared login column; 'actor' when every client writer
  --                sets it to the signed-in user (the map says which); tied for INSERT, and for UPDATE by the guard
  --                trigger (a changed value only)
  --   'pinned' / 'tenant_col'  declared: set by definer code only / a tenant id; INSERT and UPDATE (trigger)
  -- parent is the relation a tie must read: the referenced table (profiles for a login).
  insert into _tie_fk (relid, col, parent, has_tenant, kind, upd)
  select con.conrelid, a.attname::text,
         case when con.confrelid = 'auth.users'::regclass then 'public.profiles'::regclass::oid else con.confrelid end,
         exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'tenant_id' and not x.attisdropped),
         case when con.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass) then 'person' else 'tenant' end,
         case when con.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass) then 'trigger' else 'static' end
    from pg_constraint con
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
   where con.contype = 'f' and cardinality(con.conkey) = 1 and a.attname <> 'tenant_id'
     and con.conrelid in (select distinct relid from _tie_br)
     and not (con.conrelid = 'public.profiles'::regclass and a.attname = 'id')
     and (con.confrelid = 'auth.users'::regclass
          or exists (select 1 from pg_attribute x where x.attrelid = con.confrelid and x.attname = 'tenant_id' and not x.attisdropped));
  -- the map sets a declared login's kind (person | actor) and adds the references that carry no FK
  update _tie_fk f set kind = m.kind
    from public._tie_reference_map() m
   where to_regclass(m.tbl) = f.relid and m.col = f.col and f.kind = 'person' and m.kind in ('person', 'actor');
  insert into _tie_fk (relid, col, parent, has_tenant, kind, upd, type_col, type_value)
  select to_regclass(m.tbl), m.col,
         coalesce(to_regclass(m.parent), case when m.kind in ('person', 'actor') then 'public.profiles'::regclass end),
         exists (select 1 from pg_attribute x where x.attrelid = to_regclass(m.tbl) and x.attname = 'tenant_id' and not x.attisdropped),
         m.kind, coalesce(m.update_mode, case when m.kind = 'tenant' then 'static' else 'trigger' end), m.type_col, m.type_value
    from public._tie_reference_map() m
   where m.kind in ('tenant', 'person', 'actor', 'pinned', 'tenant_col')
     and to_regclass(m.tbl) in (select distinct relid from _tie_br)
     and not exists (select 1 from _tie_fk f where f.relid = to_regclass(m.tbl) and f.col = m.col);
  -- a table with no tenant_id of its own: a login or a pinned link is judged when the map declares it (the row's
  -- tenant is reached through another column); an FK login is not (round 1)
  delete from _tie_fk f where f.kind = 'person' and not f.has_tenant and f.relid <> 'public.tenants'::regclass
     and not exists (select 1 from public._tie_reference_map() m where to_regclass(m.tbl) = f.relid and m.col = f.col);
  update _tie_fk f set n_fk = (select count(distinct f2.col) from _tie_fk f2 where f2.relid = f.relid and f2.kind = 'tenant');
  analyze _tie_fk;

  -- an atom ties reference f when it reads the column and:
  --   tenant      its parent (and, in a RESTRICTIVE policy: on a table with tenant_id, tenant_id; on a line table,
  --               an identity source - the anchor - or ref_in_tenant_of naming it as the referenced id)
  --   person      person_in_tenant_scope (restrictive: with the row's tenant) or auth.uid() directly
  --   actor       auth.uid() directly
  --   pinned      nothing else: `col IS NULL` (a RESTRICTIVE insert check)
  --   tenant_col  tenant_id
  -- (relid, command, column, parent) tied by a RESTRICTIVE policy: every branch has such an atom
  insert into _tie_rtie
  select distinct s.relid, s.c, s.col, s.parent from (
    select br.relid, br.polname, cm.c, f.col, f.parent,
           bool_and(exists (
             select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
              where f.col = any(t.cols)
                and case f.kind
                      when 'tenant' then f.parent = any(t.rels)
                                         and case when f.has_tenant then 'tenant_id' = any(t.cols)
                                                  -- a line table (no tenant_id): its anchor is tied to the caller (an
                                                  -- identity source in the atom other than person_in_tenant_scope,
                                                  -- which reads the anchor only to find a login's tenant), any other
                                                  -- reference to the anchor (ref_in_tenant_of naming it as the id)
                                                  else exists (select 1 from unnest(t.fns) x(fn) where x.fn = any(v_ident) and x.fn <> v_person)
                                                       or t.atom ~* ('ref_in_tenant_of\(''[^'']*''::regclass, ' || f.col || ', ')
                                             end
                      when 'person' then (v_person = any(t.fns) and (not f.has_tenant or 'tenant_id' = any(t.cols)
                                                                     or f.relid = 'public.tenants'::regclass))
                                         or v_uid = any(t.fns)
                      when 'actor' then v_uid = any(t.fns)
                      when 'pinned' then t.atom ~* ('^\(?' || f.col || ' IS NULL\)?$')
                      when 'tenant_col' then 'tenant_id' = any(t.cols)
                    end)) ok
      from _tie_br br cross join (values ('a'::"char"), ('w'::"char")) cm(c)
      join _tie_fk f on f.relid = br.relid
     where not br.permissive and br.kind = 'check' and (br.cmd = cm.c or br.cmd = '*')
       and (0::oid = any(br.roles) or 'authenticated'::regrole::oid = any(br.roles))
     group by br.relid, br.polname, cm.c, f.col, f.parent) s
   where s.ok;
  analyze _tie_rtie;
  -- (relid, column, kind) re-checked on UPDATE by an enabled BEFORE UPDATE row trigger running tg_person_refs_guard
  -- with 'column:kind' among its arguments and the column among its UPDATE OF columns (or none listed)
  insert into _tie_trig
  select distinct t.tgrelid, split_part(a.arg, ':', 1), substr(a.arg, length(split_part(a.arg, ':', 1)) + 2)
    from pg_trigger t
    cross join lateral unnest((regexp_split_to_array(encode(t.tgargs, 'escape'), '\\000'))[2:t.tgnargs]) a(arg)
   where t.tgfoid = v_guard and not t.tgisinternal and t.tgenabled in ('O', 'A')
     and (t.tgtype::int & 1) = 1 and (t.tgtype::int & 2) = 2 and (t.tgtype::int & 16) = 16
     and (cardinality(t.tgattr::int2[]) = 0
          or exists (select 1 from pg_attribute x where x.attrelid = t.tgrelid and x.attname = split_part(a.arg, ':', 1)
                       and x.attnum = any(t.tgattr::int2[])));
  analyze _tie_trig;

  return query
  with g as (
    -- G1 every permissive write branch has an atom that reads a column of the row together with an identity
    -- source (an identity function, or another RLS-protected relation the row is matched against)
    select br.relid, br.polname, br.cmd, br.kind, 'G1 no row tie'::text rule, array_to_string(br.atoms, ' AND ') detail
      from _tie_br br
     where br.permissive and not br.oper and not br.is_false
       and not exists (
         select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
          where cardinality(t.cols) > 0
            and (t.fns && v_ident or exists (select 1 from pg_class rc where rc.oid = any(t.rels) and rc.relrowsecurity)))
    union all
    -- G2 on a table with tenant_id, every new-row branch has an atom that ties tenant_id: `tenant_id IS NULL` (the
    -- row names no tenant), or it reads tenant_id with an identity function (or compares it with the stored row of
    -- the table itself) and is not a negated comparison; or it reads, with an identity source, a tenant reference
    -- that a RESTRICTIVE policy ties to tenant_id
    select br.relid, br.polname, br.cmd, br.kind, 'G2 tenant_id untied', array_to_string(br.atoms, ' AND ')
      from _tie_br br
     where br.permissive and br.kind = 'check' and not br.oper and not br.is_false
       and exists (select 1 from pg_attribute x where x.attrelid = br.relid and x.attname = 'tenant_id' and not x.attisdropped)
       and not exists (
         select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
          where t.atom ~* '^\(?tenant_id IS NULL\)?$'
             or ('tenant_id' = any(t.cols) and not t.negated
                 and (t.fns && v_ident
                      or t.atom ~* ('\mFROM (public\.)?' || (select c.relname from pg_class c where c.oid = br.relid) || '\M')))
             or exists (select 1 from _tie_fk f join _tie_rtie r on r.relid = f.relid and r.col = f.col
                         where f.relid = br.relid and f.kind = 'tenant' and f.col = any(t.cols)
                           and (br.cmd = r.c or br.cmd = '*')
                           and (t.fns && v_ident or exists (select 1 from pg_class rc where rc.oid = any(t.rels) and rc.relrowsecurity))))
    union all
    -- G3 every reference is tied (see the atom rule above): by a RESTRICTIVE policy for the command, or by an atom
    -- of every permissive new-row branch; on UPDATE, a reference the guard trigger re-checks is tied by the trigger
    select n.relid, null::text, n.c, 'check', 'G3 reference untied',
           n.col || ' -> ' || coalesce(n.parent::regclass::text, '-') || case when n.kind <> 'tenant' then ' (' || n.kind || ')' else '' end
      from (select distinct br.relid, cm.c, f.col, f.parent, f.kind, f.upd
              from _tie_br br cross join (values ('a'::"char"), ('w'::"char")) cm(c)
              join _tie_fk f on f.relid = br.relid
             where br.permissive and br.kind = 'check' and not br.oper and not br.is_false
               and (br.cmd = cm.c or br.cmd = '*')
               and not exists (
                 select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
                  where f.col = any(t.cols)
                    and case f.kind
                          when 'tenant' then f.parent = any(t.rels)
                          when 'person' then v_person = any(t.fns) or v_uid = any(t.fns)
                          when 'actor' then v_uid = any(t.fns)
                          else false
                        end)) n
     where not exists (select 1 from _tie_rtie r where r.relid = n.relid and r.c = n.c and r.col = n.col
                         and r.parent is not distinct from n.parent)
       and not (n.c = 'w' and n.upd = 'trigger'
                and exists (select 1 from _tie_trig tr where tr.relid = n.relid and tr.col = n.col
                              and (tr.kind = n.kind or (n.kind = 'tenant' and tr.kind like 'ref=%' and to_regclass(substr(tr.kind, 5)) = n.parent))))
       and exists (select 1 from _tie_open o where o.relid = n.relid and o.c = n.c)
    union all
    -- G4 every uuid column of a client-writable table is a foreign key, a declared reference, or declared not to be
    -- one (public._tie_reference_map(): exempt / not_ref, each with its reason)
    select a.attrelid, null::text, w.c, 'column', 'G4 unclassified uuid column', a.attname::text
      from (select relid, min(c::text)::"char" c from _tie_wr group by relid) w
      join pg_attribute a on a.attrelid = w.relid and a.attnum > 0 and not a.attisdropped
                         and a.atttypid in ('uuid'::regtype, 'uuid[]'::regtype) and a.attname not in ('id', 'tenant_id')
     where not exists (select 1 from pg_constraint con where con.conrelid = a.attrelid and con.contype = 'f' and a.attnum = any(con.conkey))
       and not exists (select 1 from public._tie_reference_map() m where to_regclass(m.tbl) = a.attrelid and m.col = a.attname)
    union all
    -- G5 anon writes nothing: no permissive policy for anon / PUBLIC admits a write anon holds the privilege for
    -- (a public form would be listed here with its server-stamped columns; there is none)
    select br.relid, br.polname, br.cmd, br.kind, 'G5 anon write', array_to_string(br.atoms, ' AND ')
      from _tie_br br
     where br.permissive and not br.is_false and (0::oid = any(br.roles) or 'anon'::regrole::oid = any(br.roles))
       and exists (select 1 from (values ('a'::"char", 'insert'), ('w'::"char", 'update'), ('d'::"char", 'delete')) cm(c, priv)
                    where (br.cmd = cm.c or br.cmd = '*') and has_table_privilege('anon', br.relid, cm.priv))
    union all
    -- G6 an external id (the reference map's kind external: a provider-side id or credential that server code calls
    -- the provider with, or routes inbound provider data by) is server-only: neither anon nor authenticated holds
    -- INSERT or UPDATE on the column, unless the map names a guard trigger (update_mode 'guard:<function>') that is
    -- attached to the table as an enabled BEFORE INSERT AND UPDATE row trigger on every column. A map row naming a
    -- table or column that does not exist is listed too.
    select coalesce(to_regclass(m.tbl)::oid, 0::oid), null::text, cm.c, 'column', 'G6 external id client-writable',
           m.tbl || '.' || m.col || coalesce(' (' || m.update_mode || ')', '')
      from public._tie_reference_map() m
      cross join (values ('a'::"char", 'INSERT'), ('w'::"char", 'UPDATE')) cm(c, priv)
     where m.kind = 'external'
       and case
             when to_regclass(m.tbl) is null then true
             when not exists (select 1 from pg_attribute x where x.attrelid = to_regclass(m.tbl) and x.attname = m.col
                                and x.attnum > 0 and not x.attisdropped) then true
             else (has_column_privilege('anon', to_regclass(m.tbl), m.col, cm.priv)
                   or has_column_privilege('authenticated', to_regclass(m.tbl), m.col, cm.priv))
                  and not exists (
                    select 1 from pg_trigger t
                     where t.tgrelid = to_regclass(m.tbl) and not t.tgisinternal and t.tgenabled in ('O', 'A')
                       and m.update_mode like 'guard:%' and t.tgfoid = to_regprocedure(substr(m.update_mode, 7))
                       and (t.tgtype::int & 1) = 1 and (t.tgtype::int & 2) = 2 and (t.tgtype::int & 4) = 4
                       and (t.tgtype::int & 16) = 16 and cardinality(t.tgattr::int2[]) = 0)
           end
    union all
    -- G7 a client insert into audit_logs never carries a server-only action: when a client can insert into it, a
    -- RESTRICTIVE insert policy for authenticated has, in every branch, an atom reading action against the constant
    -- (action <> ALL (public.audit_server_only_actions()))
    select 'public.audit_logs'::regclass::oid, null::text, 'a'::"char", 'check', 'G7 server-only audit action admitted',
           'action -> public.audit_server_only_actions()'
     where exists (select 1 from _tie_open o where o.relid = 'public.audit_logs'::regclass and o.c = 'a')
       and not exists (
         select 1 from _tie_br br
          where br.relid = 'public.audit_logs'::regclass and not br.permissive and br.kind = 'check'
            and br.cmd in ('a', '*') and (0::oid = any(br.roles) or 'authenticated'::regrole::oid = any(br.roles))
          group by br.polname
         having bool_and(exists (
                  select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
                   where 'action' = any(t.cols) and v_actions = any(t.fns) and t.atom ~* '\maction <> ALL \('
                     and cardinality(t.cols) = 1)))
    union all
    -- G8 a storage path server code opens (the reference map's kind storage_path: a column, or a key of a stored JSON
    -- payload, whose object path the service role downloads, signs or removes) can only hold a path in its row's own
    -- namespace. update_mode NULL: the column is server-written only, so neither anon nor authenticated holds INSERT
    -- or UPDATE on it. Otherwise update_mode is the namespace rule (public.storage_path_ok) and the table carries an
    -- enabled BEFORE INSERT AND UPDATE row trigger on every column running tg_storage_path_guard with
    -- '<column>:<rule>' among its arguments (the trigger also judges a definer function a client calls). A map row
    -- naming a missing table or column, or a rule storage_path_ok does not know, is listed too.
    select coalesce(to_regclass(m.tbl)::oid, 0::oid), null::text, cm.c, 'column', 'G8 storage path untied',
           m.tbl || '.' || m.col || coalesce('->' || m.type_value, '') || ' (' || coalesce(m.update_mode, 'server-written') || ')'
      from public._tie_reference_map() m
      cross join (values ('a'::"char", 'INSERT'), ('w'::"char", 'UPDATE')) cm(c, priv)
     where m.kind = 'storage_path'
       and case
             when to_regclass(m.tbl) is null then true
             when not exists (select 1 from pg_attribute x where x.attrelid = to_regclass(m.tbl) and x.attname = m.col
                                and x.attnum > 0 and not x.attisdropped) then true
             when m.update_mode is null
               then has_column_privilege('anon', to_regclass(m.tbl), m.col, cm.priv)
                    or has_column_privilege('authenticated', to_regclass(m.tbl), m.col, cm.priv)
             when m.update_mode not in ('files', 'usign', 'qualification', 'tenant', 'pm_entity', 'platform', 'server')
               then true
             else not exists (
                    select 1 from pg_trigger t
                     where t.tgrelid = to_regclass(m.tbl) and not t.tgisinternal and t.tgenabled in ('O', 'A')
                       and t.tgfoid = v_spguard
                       and (t.tgtype::int & 1) = 1 and (t.tgtype::int & 2) = 2 and (t.tgtype::int & 4) = 4
                       and (t.tgtype::int & 16) = 16 and cardinality(t.tgattr::int2[]) = 0
                       and (m.col || ':' || m.update_mode)
                           = any ((regexp_split_to_array(encode(t.tgargs, 'escape'), '\\000'))[1:t.tgnargs]))
           end
  )
  select g.relid::regclass::text, g.polname,
         case g.cmd when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end,
         g.kind, g.rule, g.detail,
         case
           when g.relid = 'public.ndis_claims'::regclass
             then 'task #10 owns the ndis_claims policies (reported in #12, fixed there)'
         end
    from g
   order by 1, 2, 3, 4, 5, 6;
end $f$;

revoke all on function public.client_write_tie_gaps() from public, anon, authenticated;
revoke all on function public._tie_reference_map() from public, anon, authenticated;

-- ---- 2. self-check ----------------------------------------------------------------------------------------------
do $$
declare
  v text;
begin
  create temp table _wtg_gate on commit drop as select * from public.client_write_tie_gaps();
  -- the gate lists nothing that is not excused
  select string_agg(format('%s.%s %s/%s %s: %s', g.tablename, coalesce(g.policyname, '*'), g.cmd, g.kind, g.rule, g.detail),
                    E'\n' order by g.tablename, g.policyname, g.rule, g.detail)
    into v
    from _wtg_gate g
   where g.allowed_reason is null;
  if v is not null then
    raise exception '20261112100000 self-check: the write-tie gate found client writes not tied to the caller:%', E'\n' || v;
  end if;
  -- and the only excuse left is task #10's, on ndis_claims
  select string_agg(distinct g.tablename || ': ' || g.allowed_reason, '; ') into v
    from _wtg_gate g
   where g.allowed_reason is not null
     and (g.tablename is distinct from 'ndis_claims'
          or g.allowed_reason is distinct from 'task #10 owns the ndis_claims policies (reported in #12, fixed there)');
  if v is not null then
    raise exception '20261112100000 self-check: the write-tie gate excuses rows with a reason other than task #10''s: %', v;
  end if;
  drop table _wtg_gate;
  -- the gate stays server-side only
  if has_function_privilege('authenticated', 'public.client_write_tie_gaps()', 'execute')
     or has_function_privilege('anon', 'public.client_write_tie_gaps()', 'execute') then
    raise exception '20261112100000 self-check: a client role can call client_write_tie_gaps()';
  end if;
end $$;
