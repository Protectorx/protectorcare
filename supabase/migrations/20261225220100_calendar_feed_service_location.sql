-- CAL1 (the rest of Q32): the private calendar feed follows a shift's service location.
--
-- WHY. #182 lets the office record that a shift happens somewhere other than the participant's address
-- (client_shifts.service_postcode / service_locality), and Q32 (20261225094200) made the worker's phone show that place.
-- The calendar feed (P11, 20261224152500) still put the participant's suburb in an event's LOCATION: QA saw a shift held
-- in Mount Isa 4825 shown as LOCATION:Parramatta.
--
-- WHAT. _calendar_feed_body takes an event's place by the phone's rule: the shift's service location as suburb and
-- postcode ("Mount Isa 4825") when it has one, otherwise the participant's suburb, as before. A video call still says
-- "Video call". The reason for the service location is not put in the feed, as the phone doesn't show it either. Both
-- feeds (a worker's shifts and a participant's visits) use it. The feed's minimum holds (P11): a postcode is no finer
-- than a suburb, and no street address is ever used.
--
-- HOW. The function is patched in place, so it composes with any other change to it. Line endings are made LF first
-- (production stores many function bodies with CRLF), the line it replaces must occur exactly once or nothing is
-- changed, the result is read back and run once, and running it again changes nothing. The function keeps its owner, grants and
-- settings. Nothing else changes: the edge function and the Rust server only call calendar_feed_ics.

do $$
declare
  v_fn constant regprocedure := 'public._calendar_feed_body(uuid)'::regprocedure;
  v_old constant text := E'           nullif(btrim(c.city), \'\') as suburb\n';
  v_new constant text :=
       E'           -- where the support happens, as the phone shows it (20261225094200): the shift\'s service location\n'
    || E'           -- (suburb and postcode) when it has one, otherwise the participant\'s suburb\n'
    || E'           coalesce(case when s.service_postcode is not null\n'
    || E'                         then nullif(concat_ws(\' \', nullif(btrim(s.service_locality), \'\'), s.service_postcode), \'\') end,\n'
    || E'                    nullif(btrim(c.city), \'\')) as suburb\n';
  v_def text;
  v_n int;
begin
  v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
  if position(v_new in v_def) > 0 then
    return;  -- already applied
  end if;
  v_n := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  if v_n <> 1 then
    raise exception 'CAL1: _calendar_feed_body holds the participant''s-suburb line % time(s), expected 1; nothing was changed', v_n;
  end if;
  execute replace(v_def, v_old, v_new);
  v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
  if position(v_new in v_def) = 0 or position(v_old in v_def) > 0 then
    raise exception 'CAL1: _calendar_feed_body did not read back as patched; nothing was changed';
  end if;
  -- run it once, so a patch that doesn't plan fails here rather than on every feed fetch (an unknown feed is empty)
  perform public._calendar_feed_body(gen_random_uuid());
end $$;
