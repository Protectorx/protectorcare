-- 20261226191300_careers_board_open_only (SEC6G): the public careers board (public_careers, public_career_position)
-- lists a position only while its organisation takes applications (SEC6 tenant_access_open), which is exactly when
-- submit-form accepts one (SEC6F). Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   B  open: the board and the position's page show it; read-only and closed: neither does (the organisation's page
--      still opens, with no positions), and the position is still found for submit-form (which answers its own
--      organisation_read_only); renewed: shown again; another organisation is untouched
--   K  anon and authenticated still run both
--   P  the migration's patches: already applied here; on a CRLF copy of each function as it was they apply once and
--      end exactly as the migration left them, and again change nothing

\set ON_ERROR_STOP on
begin;

create temp table cb_ids (k text primary key, v uuid) on commit drop;
create function pg_temp.cb(k text) returns uuid language sql stable as $f$ select v from cb_ids where cb_ids.k = $1 $f$;
create function pg_temp.cb_eq(p_label text, p_got text, p_expected text) returns text
language sql immutable as $f$
  select case when p_got is not distinct from p_expected then ''
              else format('[%s: got %s, expected %s] ', p_label, coalesce(p_got, '<null>'), coalesce(p_expected, '<null>')) end
$f$;
-- as the public page asks, anonymously: the organisation's name and the ids it lists; and one position's id
create function pg_temp.cb_board(k text) returns text language plpgsql as $f$
declare v jsonb; s text; v_slug text := (select slug from public.tenants where id = pg_temp.cb(k));
begin
  perform set_config('role', 'anon', true);
  v := public.public_careers(v_slug);
  perform set_config('role', 'postgres', true);
  reset role;
  select (v -> 'org' ->> 'name') || ':' || coalesce(string_agg(case when e ->> 'id' = pg_temp.cb('p' || k)::text then 'listed' else 'other' end, ','), 'none')
    into s from jsonb_array_elements(v -> 'positions') e;
  return coalesce(s, (v -> 'org' ->> 'name') || ':none');
end $f$;
create function pg_temp.cb_page(k text) returns text language plpgsql as $f$
declare v jsonb; v_id uuid := pg_temp.cb('p' || k);
begin
  perform set_config('role', 'anon', true);
  v := public.public_career_position(v_id);
  perform set_config('role', 'postgres', true);
  reset role;
  return case when v is null then 'none' else 'shown' end;
end $f$;
create function pg_temp.cb_state(t uuid, s text) returns void language plpgsql as $f$
begin
  delete from public.tenant_lapse_windows where tenant_id = t;
  if s = 'open' then
    update public.tenants set trial_ends_at = now() + interval '30 days' where id = t;
  else
    update public.tenants set trial_ends_at = now() - interval '40 days' where id = t;
    if s = 'closed' then
      insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at)
      values (t, 'trial_ended', now() - interval '39 days', now() - interval '9 days');
    end if;
  end if;
end $f$;

-- (P) 20261226191300's patches, as that migration lists them (a change there is made here too)
create function pg_temp.cb_patches() returns table (ord int, fn regprocedure, old_text text, new_text text)
language sql as $f$
  select * from (values
      (1, 'public.public_careers(text)'::regprocedure,
          E'       where p.tenant_id = t.id and public._careers_listed(p)), \'[]\'::jsonb));\n',
          E'       where p.tenant_id = t.id and public._careers_listed(p)\n'
       || E'         -- SEC6G: only while the organisation takes applications (submit-form refuses one that is not open)\n'
       || E'         and public.tenant_access_open(p.tenant_id)), \'[]\'::jsonb));\n'),
      (2, 'public.public_career_position(uuid)'::regprocedure,
          E'   where p.id = _id and public._careers_listed(p)\n',
          E'   where p.id = _id and public._careers_listed(p)\n'
       || E'     -- SEC6G: only while the organisation takes applications (submit-form refuses one that is not open)\n'
       || E'     and public.tenant_access_open(p.tenant_id)\n')
  ) v(ord, fn, old_text, new_text)
$f$;
create function pg_temp.cb_patch() returns text
language plpgsql as $f$
declare p record; v_def text; v_n int; v_out text[] := '{}';
begin
  for p in select * from pg_temp.cb_patches() order by ord loop
    v_def := replace(pg_get_functiondef(p.fn), E'\r\n', E'\n');
    if position(p.new_text in v_def) > 0 then v_out := v_out || 'already'::text; continue; end if;
    v_n := (length(v_def) - length(replace(v_def, p.old_text, ''))) / length(p.old_text);
    if v_n <> 1 then raise exception 'SEC6G: % holds the text it patches % time(s), expected 1', p.fn, v_n; end if;
    execute replace(v_def, p.old_text, p.new_text);
    if position(p.new_text in replace(pg_get_functiondef(p.fn), E'\r\n', E'\n')) = 0 then
      raise exception 'SEC6G: % did not read back as patched', p.fn;
    end if;
    v_out := v_out || 'applied'::text;
  end loop;
  return array_to_string(v_out, ',');
end $f$;

-- fixtures: two organisations on a trial, with Recruitment and HR on, each advertising one open position
do $$
declare k text; t uuid;
begin
  foreach k in array array['A', 'B'] loop
    t := gen_random_uuid();
    insert into cb_ids values (k, t), ('p' || k, gen_random_uuid());
    insert into public.tenants (id, name, slug, plan, trial_ends_at)
    values (t, 'CB Care ' || k, 'cb-' || lower(k) || '-' || substr(md5(random()::text), 1, 10), 'professional', now() + interval '30 days');
    insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (t, 'recruitment', true), (t, 'hr', true)
      on conflict (tenant_id, module_id) do update set is_enabled = true;
    insert into public.job_positions (id, tenant_id, title, is_published, status, published_at)
    values (pg_temp.cb('p' || k), t, 'Support Worker', true, 'open', now());
  end loop;
end $$;

do $$
declare
  fails text := '';
  tA uuid := pg_temp.cb('A');
  v_d text[] := '{}';
  p record;
begin
  fails := fails || coalesce(pg_temp.cb_eq('B1 open: the board and the position''s page show it',
    concat_ws(',', pg_temp.cb_board('A'), pg_temp.cb_page('A')),
    'CB Care A:listed,shown'), '[careers_board_open_only_regression.sql B1 failure (message had a NULL part)]');
  perform pg_temp.cb_state(tA, 'read_only');
  fails := fails || coalesce(pg_temp.cb_eq('B2 read-only: neither shows it (the organisation''s page opens, empty); submit-form still finds it',
    concat_ws(',', public.tenant_access_state(tA), pg_temp.cb_board('A'), pg_temp.cb_page('A'), public.svc_careers_position_tenant(pg_temp.cb('pA')) = tA),
    'read_only,CB Care A:none,none,t'), '[careers_board_open_only_regression.sql B2 failure (message had a NULL part)]');
  perform pg_temp.cb_state(tA, 'closed');
  fails := fails || coalesce(pg_temp.cb_eq('B3 closed: the same',
    concat_ws(',', public.tenant_access_state(tA), pg_temp.cb_board('A'), pg_temp.cb_page('A')),
    'closed,CB Care A:none,none'), '[careers_board_open_only_regression.sql B3 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cb_eq('B4 another organisation is untouched',
    concat_ws(',', pg_temp.cb_board('B'), pg_temp.cb_page('B')),
    'CB Care B:listed,shown'), '[careers_board_open_only_regression.sql B4 failure (message had a NULL part)]');
  perform pg_temp.cb_state(tA, 'open');
  fails := fails || coalesce(pg_temp.cb_eq('B5 renewed: shown again',
    concat_ws(',', public.tenant_access_state(tA), pg_temp.cb_board('A'), pg_temp.cb_page('A')),
    'open,CB Care A:listed,shown'), '[careers_board_open_only_regression.sql B5 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cb_eq('K1 anon and authenticated still run both',
    concat_ws(',', has_function_privilege('anon', 'public.public_careers(text)', 'execute'), has_function_privilege('authenticated', 'public.public_careers(text)', 'execute'),
                   has_function_privilege('anon', 'public.public_career_position(uuid)', 'execute'), has_function_privilege('authenticated', 'public.public_career_position(uuid)', 'execute')),
    't,t,t,t'), '[careers_board_open_only_regression.sql K1 failure (message had a NULL part)]');

  for p in select * from pg_temp.cb_patches() order by ord loop
    v_d := v_d || pg_get_functiondef(p.fn);
  end loop;
  fails := fails || coalesce(pg_temp.cb_eq('P1 the migration''s patches are already applied here',
    pg_temp.cb_patch(),
    'already,already'), '[careers_board_open_only_regression.sql P1 failure (message had a NULL part)]');
  for p in select * from pg_temp.cb_patches() order by ord loop
    execute replace(replace(replace(pg_get_functiondef(p.fn), E'\r\n', E'\n'), p.new_text, p.old_text), E'\n', E'\r\n');
  end loop;
  perform pg_temp.cb_state(tA, 'closed');
  fails := fails || coalesce(pg_temp.cb_eq('P2 as they were (CRLF), a closed organisation''s position is offered (the gap)',
    concat_ws(',', (select bool_and(position(E'\r\n' in pg_get_functiondef(fn)) > 0 and position('SEC6G' in pg_get_functiondef(fn)) = 0) from pg_temp.cb_patches()),
                   pg_temp.cb_board('A'), pg_temp.cb_page('A')),
    't,CB Care A:listed,shown'), '[careers_board_open_only_regression.sql P2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cb_eq('P3 the patches apply to them once, and close the gap again',
    concat_ws(',', pg_temp.cb_patch(), pg_temp.cb_board('A'), pg_temp.cb_page('A')),
    'applied,applied,CB Care A:none,none'), '[careers_board_open_only_regression.sql P3 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cb_eq('P4 they end exactly as the migration left them, and again change nothing',
    concat_ws(',', (select bool_and(md5(pg_get_functiondef(fn)) = md5(v_d[ord])) from pg_temp.cb_patches()), pg_temp.cb_patch()),
    't,already,already'), '[careers_board_open_only_regression.sql P4 failure (message had a NULL part)]');

  if fails is distinct from '' then
    raise exception 'careers board open only regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'careers board open only regression: all checks passed';
end $$;

rollback;
