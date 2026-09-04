-- Phase A4b — pin search_path on the 7 functions the security advisor flags
-- as mutable (function_search_path_mutable). A definer/trigger function
-- without a pinned search_path can be redirected by a caller's search_path to
-- attacker-controlled objects. Includes statutory_claim_window_days from
-- phase A2 (pure, references no tables — pinned for hygiene and a quiet
-- advisor) and the umbrella-fee/billing helpers.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('classify_umbrella_fee_tier','group_shared_metrics','ndis_item_bucket_code',
                         'shift_span','statutory_claim_window_days','tg_surveys_block_unreviewed_publish',
                         'umbrella_fee_fraction')
       and p.proconfig is null
  loop
    execute format('alter function %s set search_path to ''public'', ''pg_catalog''', f.sig);
  end loop;
end $$;

do $$
declare v_bad text[];
begin
  select array_agg(p.proname) into v_bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('classify_umbrella_fee_tier','group_shared_metrics','ndis_item_bucket_code',
                       'shift_span','statutory_claim_window_days','tg_surveys_block_unreviewed_publish',
                       'umbrella_fee_fraction')
     and p.proconfig is null;
  if v_bad is not null then
    raise exception 'functions still lack a pinned search_path: %', v_bad;
  end if;
end $$;
