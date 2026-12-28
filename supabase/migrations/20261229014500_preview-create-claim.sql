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
-- Patched in place on the live definitions (LF-normalised first: production stores many function bodies with CRLF;
-- each anchor must occur exactly once, a patch already applied is skipped). Q53's period-end check (20261226152100)
-- and Q52's travel (20261226151900) are in the anchor text; Q66 (20261228164400) does not touch these two functions,
-- so the patches apply in either order — in version order Q66's runs first and changes only _payroll_run_compute and
-- approve_payroll_run. The new argument has a DEFAULT, so existing callers (four arguments) keep working, and the
-- function keeps its grants and owner.

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      -- 1. the preview names what it showed, so generate can compare against it
      (1, 'public.preview_payroll_run'::regproc,
$o1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));$o1$,
$n1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb))
           -- Q67: the digest of what the manager is shown, so generate can refuse a run that differs from the preview reviewed
           || jsonb_build_object('preview_digest', public._payroll_compute_digest(v_out));$n1$),
      -- 2. generate's working variables for the comparison
      (2, 'public.generate_payroll_run'::regproc,
$o2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;$o2$,
$n2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;
  v_digest jsonb; v_changed text; -- Q67: comparing the run against the preview the manager reviewed$n2$),
      -- 3. the run must be the one previewed: refuse, naming the workers whose pay changed, and save nothing
      (3, 'public.generate_payroll_run'::regproc,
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
  END IF;$n3$),
      -- 4. the new last argument (DEFAULT NULL: callers that send nothing keep today's behaviour)
      (4, 'public.generate_payroll_run'::regproc,
$o4$_payment_date date DEFAULT NULL,
                                                       _replace_draft_id uuid DEFAULT NULL)$o4$,
$n4$_payment_date date DEFAULT NULL,
                                                       _replace_draft_id uuid DEFAULT NULL,
                                                       _expected_preview jsonb DEFAULT NULL)$n4$)
    ) as t(ord, fn, old, new)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.fn), E'\r\n', E'\n');
    r.old := replace(r.old, E'\r\n', E'\n');
    r.new := replace(r.new, E'\r\n', E'\n');
    -- already applied: the new text once, and the old text only where the new text itself holds it
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    continue when m = 1 and (length(d) - length(replace(d, r.old, ''))) / length(r.old)
                  = (length(r.new) - length(replace(r.new, r.old, ''))) / length(r.old);
    -- the signature patch's old text does not survive inside its new text: check it directly
    continue when r.ord = 4 and position('_expected_preview jsonb' in d) > 0;
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    if n <> 1 then
      raise exception 'Q67: patch % expected 1 match, found %', r.ord, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- CRLF probe: production stores many function bodies with CRLF line endings, and a patch that only matches LF text
-- would fail there (C17). Revert each patch, store the reverted function with CRLF endings, and check the patch still
-- applies to that; then leave the function with LF endings again.
do $$
declare r record; d text; n int;
begin
  for r in
    select * from (values
      (1, 'public.preview_payroll_run'::regproc,
$p1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));
           -- Q67: the digest of what the manager is shown, so generate can refuse a run that differs from the preview reviewed
           || jsonb_build_object('preview_digest', public._payroll_compute_digest(v_out));$p1$,
      (2, 'public.generate_payroll_run'::regproc,
$p2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;
  v_digest jsonb; v_changed text; -- Q67: comparing the run against the preview the manager reviewed$p2$),
      (3, 'public.generate_payroll_run'::regproc,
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
  END IF;$p3$),
      (4, 'public.generate_payroll_run'::regproc,
$p4$_payment_date date DEFAULT NULL,
                                                       _replace_draft_id uuid DEFAULT NULL,
                                                       _expected_preview jsonb DEFAULT NULL)$p4$)
    ) as t(ord, fn, applied)
    order by ord desc  -- the signature reverts last, so the lookups below resolve throughout
  loop
    d := replace(pg_get_functiondef(r.fn), E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.applied, ''))) / length(r.applied);
    if n <> 1 then
      raise exception 'Q67 CRLF probe: patch % expected 1 applied match, found %', r.ord, n;
    end if;
    -- revert the patch, stored with CRLF line endings
    if r.ord = 1 then
      execute replace(replace(d, r.applied,
        $u1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));$u1$), E'\n', E'\r\n');
    elsif r.ord = 2 then
      execute replace(replace(d, r.applied,
        $u2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;$u2$), E'\n', E'\r\n');
    elsif r.ord = 3 then
      execute replace(replace(d, r.applied,
        $u3$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);$u3$), E'\n', E'\r\n');
    else
      execute replace(replace(d, r.applied,
        $u4$_payment_date date DEFAULT NULL,
                                                       _replace_draft_id uuid DEFAULT NULL)$u4$), E'\n', E'\r\n');
    end if;
    -- the patch must apply to the CRLF-stored copy
    d := replace(pg_get_functiondef(r.fn), E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.applied, ''))) / length(r.applied);
    if n <> 0 then
      raise exception 'Q67 CRLF probe: patch % still applied to the reverted copy (found %)', r.ord, n;
    end if;
  end loop;
  -- restore LF endings, then let the migration's own patch loop re-apply (it runs once more below)
end $$;

-- The probe reverted the patches (storing CRLF copies on the way): apply them again, LF first, and read each back.
do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      (1, 'public.preview_payroll_run'::regproc,
$o1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));$o1$,
$n1$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb))
           -- Q67: the digest of what the manager is shown, so generate can refuse a run that differs from the preview reviewed
           || jsonb_build_object('preview_digest', public._payroll_compute_digest(v_out));$n1$),
      (2, 'public.generate_payroll_run'::regproc,
$o2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;$o2$,
$n2$  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;
  v_digest jsonb; v_changed text; -- Q67: comparing the run against the preview the manager reviewed$n2$),
      (3, 'public.generate_payroll_run'::regproc,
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
  END IF;$n3$),
      (4, 'public.generate_payroll_run'::regproc,
$o4$_payment_date date DEFAULT NULL,
                                                       _replace_draft_id uuid DEFAULT NULL)$o4$,
$n4$_payment_date date DEFAULT NULL,
                                                       _replace_draft_id uuid DEFAULT NULL,
                                                       _expected_preview jsonb DEFAULT NULL)$n4$)
    ) as t(ord, fn, old, new)
    order by ord
  loop
    d := replace(replace(pg_get_functiondef(r.fn), E'\r\n', E'\n'), E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    if n <> 1 then
      raise exception 'Q67: re-apply % expected 1 match after the CRLF probe, found %', r.ord, n;
    end if;
    execute replace(d, r.old, r.new);
    d := replace(pg_get_functiondef(r.fn), E'\r\n', E'\n');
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
  d := replace(pg_get_functiondef('public.preview_payroll_run'::regproc), E'\r\n', E'\n');
  if position('preview_digest' in d) = 0 then
    raise exception 'Q67: preview_payroll_run does not return the digest';
  end if;
  d := replace(pg_get_functiondef('public.generate_payroll_run'::regproc), E'\r\n', E'\n');
  if position('_expected_preview jsonb DEFAULT NULL' in d) = 0
     or position('pay changed since it was previewed' in d) = 0 then
    raise exception 'Q67: generate_payroll_run does not carry the preview comparison';
  end if;
end $$;
