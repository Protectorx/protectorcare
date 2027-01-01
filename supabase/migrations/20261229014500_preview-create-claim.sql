-- A travel claim filed between the pay-run preview and Create is paid without telling the manager (board task Q67,
-- found in Q52's review). After Q52, preview and generate agree for the same inputs, and approval checks the net the
-- approver saw. But nothing compared what Create worked out with what the manager previewed: a claim (or an
-- attendance, leave or cancellation change) recorded between the two is paid by the run, and the manager is not told
-- the run differs from what they reviewed.
--
-- Now:
--   - preview_payroll_run also returns preview_digest, _payroll_compute_digest of the run it showed (Q52's T3d pins
--     that digest as what generate would store for the same inputs);
--   - generate_payroll_run takes it as a new optional last argument, _expected_preview jsonb. Given, the run it works
--     out must digest to the same thing: otherwise it refuses with payroll_run_changed, naming the workers whose pay
--     changed, and saves nothing. A caller that sends nothing (the Rust API, older clients) keeps today's behaviour.
--   - the Payroll page passes the digest of the preview it showed (src/lib/payroll-server.ts, src/pages/Payroll.tsx).
--
-- The two in-place text patches are on the live definitions (LF-normalised first: production stores many function
-- bodies with CRLF; each anchor must occur exactly once, a patch already applied is skipped). Q53's period-end check
-- (20261226152100) and Q52's travel (20261226151900) are in the anchor text; Q66 (20261228164400) does not touch these
-- two functions, so the patches apply in either order; in version order Q66's runs first and changes only
-- _payroll_run_compute and approve_payroll_run.
--
-- CREATE OR REPLACE cannot add a parameter, so the new argument is added by dropping generate_payroll_run and
-- recreating it from its own patched text with only the signature changed (as 20261225003300 did for the credential
-- checks). The single 5-argument form (the argument DEFAULTs to NULL) serves the old four-argument calls too. The
-- recreate: grants do not survive a DROP, and 20261225195500 deliberately narrowed this function to authenticated
-- only (revoked from public and anon, like preview_payroll_run and approve_payroll_run), so the narrowing is
-- re-applied on the 5-argument form below. The only callers are browsers (as authenticated); the Rust API and the
-- attendance automation call it with a user's JWT, not as the service role.

-- 1-3. the preview names what it showed; generate compares the run it works out against it
do $$
declare r record; d text; n int; m int; f regprocedure;
begin
  for r in
    select * from (values
      (1, 'public.preview_payroll_run(date,date,date)', 'public.preview_payroll_run(date,date,date)',
$o1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));$o1$,
$n1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb))
           -- Q67: the digest of what the manager is shown, so generate can refuse a run that differs from the preview reviewed
           || jsonb_build_object('preview_digest', public._payroll_compute_digest(v_out));$n1$),
      (2, 'public.generate_payroll_run(date,date,date,uuid)', 'public.generate_payroll_run(date,date,date,uuid,jsonb)',
$o2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;$o2$,
$n2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;
  v_digest jsonb; v_changed text; -- Q67: comparing the run against the preview the manager reviewed$n2$),
      (3, 'public.generate_payroll_run(date,date,date,uuid)', 'public.generate_payroll_run(date,date,date,uuid,jsonb)',
$o3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);$o3$,
$n3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);

  -- Q67: the run must be the one the manager previewed (a travel claim, attendance, leave or a cancellation recorded
  -- between the preview and Create is otherwise paid unseen)
  IF _expected_preview IS NOT NULL THEN
    v_digest := public._payroll_compute_digest(v_c);
    IF v_digest IS DISTINCT FROM _expected_preview THEN
      SELECT string_agg(coalesce(e.full_name, 'a worker'), ', ' ORDER BY e.full_name) INTO v_changed
        FROM (SELECT key FROM jsonb_each_text(v_digest) d WHERE _expected_preview->>d.key IS DISTINCT FROM d.value
              UNION SELECT key FROM jsonb_each_text(_expected_preview) d WHERE NOT v_digest ? d.key) k
        LEFT JOIN public.employees e ON e.id = k.key::uuid;
      RAISE EXCEPTION 'payroll_run_changed: pay changed since it was previewed (%): preview it again, then create the run',
        coalesce(v_changed, 'a worker') USING errcode = 'check_violation';
    END IF;
  END IF;$n3$)
    ) as t(ord, sig, sig2, old, new)
    order by ord
  loop
    f := coalesce(to_regprocedure(r.sig), to_regprocedure(r.sig2));
    if f is null then
      raise exception 'Q67: patch % found no function %', r.ord, r.sig;
    end if;
    d := replace(pg_get_functiondef(f), E'\r\n', E'\n');
    r.old := replace(r.old, E'\r\n', E'\n');
    r.new := replace(r.new, E'\r\n', E'\n');
    -- already applied: the new text once, and the old text only where the new text itself holds it
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    continue when m = 1 and (length(d) - length(replace(d, r.old, ''))) / length(r.old)
                  = (length(r.new) - length(replace(r.new, r.old, ''))) / length(r.old);
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    if n <> 1 then
      raise exception 'Q67: patch % expected 1 match, found %', r.ord, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- 4. the new last argument: recreate generate_payroll_run from its own patched text, only the signature changed (a
--    re-run finds only the 5-argument form and does nothing)
do $$
declare
  v_4 regprocedure := to_regprocedure('public.generate_payroll_run(date,date,date,uuid)');
  d text;
begin
  if v_4 is null then
    return;  -- already the 5-argument form (re-run)
  end if;
  d := replace(pg_get_functiondef(v_4), E'\r\n', E'\n');
  if position('public.generate_payroll_run(_period_start date, _period_end date, _payment_date date DEFAULT NULL::date, _replace_draft_id uuid DEFAULT NULL::uuid)'
              in d) = 0 then
    raise exception 'Q67: generate_payroll_run''s signature does not read back as expected; nothing was dropped';
  end if;
  d := replace(d,
    'public.generate_payroll_run(_period_start date, _period_end date, _payment_date date DEFAULT NULL::date, _replace_draft_id uuid DEFAULT NULL::uuid)',
    'public.generate_payroll_run(_period_start date, _period_end date, _payment_date date DEFAULT NULL::date, _replace_draft_id uuid DEFAULT NULL::uuid, _expected_preview jsonb DEFAULT NULL)');
  execute 'drop function if exists public.generate_payroll_run(date,date,date,uuid)';
  execute 'drop function if exists public.generate_payroll_run(date,date,date,uuid,jsonb)';
  execute d;
end $$;
-- DROP removed 20261225195500's narrowing (revoke from public/anon; execute for authenticated, which service_role
-- inherits): re-apply it on the new signature, with an explicit service_role grant as the branch already carried.
revoke all on function public.generate_payroll_run(date,date,date,uuid,jsonb) from public, anon;
grant execute on function public.generate_payroll_run(date,date,date,uuid,jsonb) to authenticated, service_role;

-- CRLF probe: production stores many function bodies with CRLF line endings, and a patch that only matched LF text
-- would fail there (C17). Revert the text patches, store the reverted functions with CRLF endings, and check the
-- patches still apply to those; then restore LF endings and re-apply. (The signature step normalises line endings
-- itself, so it needs no probe.)
do $$
declare r record; d text; n int;
begin
  for r in
    select * from (values
      (1, 'public.preview_payroll_run(date,date,date)',
$p1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb))
           -- Q67: the digest of what the manager is shown, so generate can refuse a run that differs from the preview reviewed
           || jsonb_build_object('preview_digest', public._payroll_compute_digest(v_out));$p1$),
      (2, 'public.generate_payroll_run(date,date,date,uuid,jsonb)',
$p2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;
  v_digest jsonb; v_changed text; -- Q67: comparing the run against the preview the manager reviewed$p2$),
      (3, 'public.generate_payroll_run(date,date,date,uuid,jsonb)',
$p3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);

  -- Q67: the run must be the one the manager previewed (a travel claim, attendance, leave or a cancellation recorded
  -- between the preview and Create is otherwise paid unseen)
  IF _expected_preview IS NOT NULL THEN
    v_digest := public._payroll_compute_digest(v_c);
    IF v_digest IS DISTINCT FROM _expected_preview THEN
      SELECT string_agg(coalesce(e.full_name, 'a worker'), ', ' ORDER BY e.full_name) INTO v_changed
        FROM (SELECT key FROM jsonb_each_text(v_digest) d WHERE _expected_preview->>d.key IS DISTINCT FROM d.value
              UNION SELECT key FROM jsonb_each_text(_expected_preview) d WHERE NOT v_digest ? d.key) k
        LEFT JOIN public.employees e ON e.id = k.key::uuid;
      RAISE EXCEPTION 'payroll_run_changed: pay changed since it was previewed (%): preview it again, then create the run',
        coalesce(v_changed, 'a worker') USING errcode = 'check_violation';
    END IF;
  END IF;$p3$)
    ) as t(ord, sig, applied)
    order by ord desc  -- revert the body changes before the declare they use, so each reverted function still compiles
  loop
    r.applied := replace(r.applied, E'\r\n', E'\n');  -- the paste can carry CRLF; the DB text is LF-normalised below
    d := replace(pg_get_functiondef(to_regprocedure(r.sig)), E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.applied, ''))) / length(r.applied);
    if n <> 1 then
      raise exception 'Q67 CRLF probe: patch % expected 1 applied match, found %', r.ord, n;
    end if;
    -- revert the patch, stored with CRLF line endings
    if r.ord = 1 then
      execute replace(replace(d, r.applied,
        replace($u1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));$u1$, E'\r\n', E'\n')),
        E'\n', E'\r\n');
    elsif r.ord = 2 then
      execute replace(replace(d, r.applied,
        replace($u2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;$u2$, E'\r\n', E'\n')),
        E'\n', E'\r\n');
    else
      execute replace(replace(d, r.applied,
        replace($u3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);$u3$, E'\r\n', E'\n')),
        E'\n', E'\r\n');
    end if;
    -- the patch must apply to the CRLF-stored copy (its old text must be there, LF-normalised, exactly once)
    d := replace(pg_get_functiondef(to_regprocedure(r.sig)), E'\r\n', E'\n');
    n := case r.ord
           when 1 then (length(d) - length(replace(d,
        replace($a1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));$a1$, E'\r\n', E'\n'), ''))) / length(
        replace($b1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));$b1$, E'\r\n', E'\n'))
           when 2 then (length(d) - length(replace(d, replace($a2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;$a2$, E'\r\n', E'\n'), ''))) / length(replace($b2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;$b2$, E'\r\n', E'\n'))
           else (length(d) - length(replace(d, replace($a3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);$a3$, E'\r\n', E'\n'), ''))) / length(replace($b3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);$b3$, E'\r\n', E'\n'))
         end;
    if n <> 1 then
      raise exception 'Q67 CRLF probe: patch % did not revert cleanly (found %)', r.ord, n;
    end if;
  end loop;
end $$;

-- The probe reverted the text patches (storing CRLF copies on the way): apply them again, LF first, and read each back.
do $$
declare r record; d text; n int; m int; f regprocedure;
begin
  for r in
    select * from (values
      (1, 'public.preview_payroll_run(date,date,date)', 'public.preview_payroll_run(date,date,date)',
$o1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));$o1$,
$n1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb))
           -- Q67: the digest of what the manager is shown, so generate can refuse a run that differs from the preview reviewed
           || jsonb_build_object('preview_digest', public._payroll_compute_digest(v_out));$n1$),
      (2, 'public.generate_payroll_run(date,date,date,uuid)', 'public.generate_payroll_run(date,date,date,uuid,jsonb)',
$o2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;$o2$,
$n2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;
  v_digest jsonb; v_changed text; -- Q67: comparing the run against the preview the manager reviewed$n2$),
      (3, 'public.generate_payroll_run(date,date,date,uuid)', 'public.generate_payroll_run(date,date,date,uuid,jsonb)',
$o3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);$o3$,
$n3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);

  -- Q67: the run must be the one the manager previewed (a travel claim, attendance, leave or a cancellation recorded
  -- between the preview and Create is otherwise paid unseen)
  IF _expected_preview IS NOT NULL THEN
    v_digest := public._payroll_compute_digest(v_c);
    IF v_digest IS DISTINCT FROM _expected_preview THEN
      SELECT string_agg(coalesce(e.full_name, 'a worker'), ', ' ORDER BY e.full_name) INTO v_changed
        FROM (SELECT key FROM jsonb_each_text(v_digest) d WHERE _expected_preview->>d.key IS DISTINCT FROM d.value
              UNION SELECT key FROM jsonb_each_text(_expected_preview) d WHERE NOT v_digest ? d.key) k
        LEFT JOIN public.employees e ON e.id = k.key::uuid;
      RAISE EXCEPTION 'payroll_run_changed: pay changed since it was previewed (%): preview it again, then create the run',
        coalesce(v_changed, 'a worker') USING errcode = 'check_violation';
    END IF;
  END IF;$n3$)
    ) as t(ord, sig, sig2, old, new)
    order by ord
  loop
    r.old := replace(r.old, E'\r\n', E'\n');  -- the paste can carry CRLF; count against LF text
    r.new := replace(r.new, E'\r\n', E'\n');
    f := coalesce(to_regprocedure(r.sig), to_regprocedure(r.sig2));
    if f is null then
      raise exception 'Q67: re-apply % found no function %', r.ord, r.sig;
    end if;
    d := replace(pg_get_functiondef(f), E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    if n <> 1 then
      raise exception 'Q67: re-apply % expected 1 match after the CRLF probe, found %', r.ord, n;
    end if;
    execute replace(d, r.old, r.new);
    d := replace(pg_get_functiondef(f), E'\r\n', E'\n');
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    if m <> 1 then
      raise exception 'Q67: re-apply % did not read back after the CRLF probe', r.ord;
    end if;
  end loop;
end $$;

-- The patches are in: the preview names its digest, and generate compares against it and refuses, naming the workers
-- whose pay changed, when the run it works out differs from what the manager reviewed.
do $$
declare d text;
begin
  d := replace(pg_get_functiondef('public.preview_payroll_run(date,date,date)'::regprocedure), E'\r\n', E'\n');
  if position('preview_digest' in d) = 0 then
    raise exception 'Q67: preview_payroll_run does not return the digest';
  end if;
  d := replace(pg_get_functiondef('public.generate_payroll_run(date,date,date,uuid,jsonb)'::regprocedure), E'\r\n', E'\n');
  if position('_expected_preview jsonb DEFAULT NULL' in d) = 0
     or position('pay changed since it was previewed' in d) = 0 then
    raise exception 'Q67: generate_payroll_run does not carry the preview comparison';
  end if;
end $$;
