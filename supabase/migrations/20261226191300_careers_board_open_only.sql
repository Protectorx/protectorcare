-- SEC6G: the public careers board lists a position only while its organisation takes applications.
--
-- WHY. Since SEC6F, submit-form refuses a job application (403 organisation_read_only) while the organisation the
-- position belongs to is not open (SEC6 tenant_access_state read_only or closed). The board (public_careers, and a
-- position's page, public_career_position, which the public JobListings and JobDetail pages call through the data
-- API on both stacks) still listed such positions: _careers_listed checks the position and the organisation's
-- Recruitment and HR modules, not its subscription. So the board offered positions that were then refused.
--
-- WHAT. Both list a position only while public.tenant_access_open(its organisation) holds: exactly when submit-form
-- takes an application for it. Read-only and closed list nothing (the organisation's page still opens, with no
-- positions); renewing lists them again. _careers_listed itself is unchanged, so svc_careers_position_tenant and
-- svc_careers_apply still find the position and submit-form answers its own organisation_read_only rather than
-- position_closed. No edge function or Rust route reads the board, so nothing else changes and nothing needs a deploy.
--
-- HOW. Both functions are patched in place, as 20261225220100 patches _calendar_feed_body: line endings are made LF
-- first (production stores many function bodies with CRLF), the text each patch replaces must occur exactly once or
-- nothing is changed, the result is read back, and running the migration again changes nothing. The functions keep
-- their owner, grants (anon and authenticated may run them) and settings.

do $$
declare
  p record;
  v_def text;
  v_n int;
begin
  for p in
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
    order by ord
  loop
    v_def := replace(pg_get_functiondef(p.fn), E'\r\n', E'\n');
    if position(p.new_text in v_def) > 0 then
      continue;  -- already applied
    end if;
    v_n := (length(v_def) - length(replace(v_def, p.old_text, ''))) / length(p.old_text);
    if v_n <> 1 then
      raise exception 'SEC6G: % holds the text it patches % time(s), expected 1; nothing was changed', p.fn, v_n;
    end if;
    execute replace(v_def, p.old_text, p.new_text);
    v_def := replace(pg_get_functiondef(p.fn), E'\r\n', E'\n');
    if position(p.new_text in v_def) = 0 then
      raise exception 'SEC6G: % did not read back as patched; nothing was changed', p.fn;
    end if;
  end loop;
  -- run it once, so a patch that doesn't plan fails here rather than on the public page
  perform public.public_career_position(gen_random_uuid());
end $$;
