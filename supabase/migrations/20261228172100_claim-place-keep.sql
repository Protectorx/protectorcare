-- A claim keeps the place it was priced with, even "no postcode" (board task Q36).
--
-- WHY. tg_enforce_claim_gates keeps the pricing location stamped on a claim across later edits and
-- looks it up again only when what decides it changes. One keep condition required the stored
-- detail to carry a postcode (`old.pricing_region_detail ->> 'postcode' is not null`). A claim for a
-- participant with no address is priced with "no postcode" (national), so for that claim the keep
-- condition never held: any later write of the claim's dates — even to the same values — re-ran the
-- lookup, and a service location added to the shift afterwards was picked up.
-- mark_ndis_claims_exported rewrites supports_delivered_from/to on every export, so exporting such a
-- claim silently moved it national -> remote, moved its price limit (price_cap_at_claim) and its
-- verification with it, and wrote a 'claim_pricing_region_set' audit row. The unit price itself was
-- never changed automatically.
--
-- WHAT CHANGES. tg_enforce_claim_gates() is patched in place: the stored place is kept even when the
-- stored postcode is null. The lookup still re-runs when the location kind changes, a location is
-- typed on the claim, the participant or shift changes, or — for a claim priced at the shift's own
-- location — when its service dates really change (IS DISTINCT FROM); a recorded override is
-- honoured on both paths. Patched in place, as 20261223232400_shift_service_location.sql section 4
-- does: the fetched definition is normalised to LF, each anchor must occur exactly once, and a probe
-- re-runs the patch on a CRLF-stored copy (production's copies of these functions can carry CRLF;
-- CI cannot catch this).
-- NOTE for later migrations: a full CREATE OR REPLACE of tg_enforce_claim_gates must carry this
-- condition over (shift_service_location_regression.sql section K fails if it does not).

begin;

do $do$
declare
  -- (anchor, replacement): the claim gate's keep condition no longer requires a stored postcode
  v_patches text[][] := array[
    array[
      $a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     and old.pricing_region_detail ->> 'postcode' is not null
     and new.client_id is not distinct from old.client_id$a$,
      $a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     -- Q36: the kept place may be "no postcode" (a participant with no address). Same-value date
     -- writes and an export must not re-look the place up; a real date change still does (shift).
     and new.client_id is not distinct from old.client_id$a$]
  ];
  v_src text;
  i int;
  n int;
begin
  -- LF first: production's copies of these functions can carry CRLF, and an anchor spans lines.
  -- The paste can carry CRLF too (a Windows copy of this file): normalise both sides.
  for i in 1 .. array_length(v_patches, 1) loop
    v_patches[i][1] := replace(v_patches[i][1], E'\r\n', E'\n');
    v_patches[i][2] := replace(v_patches[i][2], E'\r\n', E'\n');
  end loop;
  v_src := replace(pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure), E'\r\n', E'\n');
  for i in 1 .. array_length(v_patches, 1) loop
    n := (length(v_src) - length(replace(v_src, v_patches[i][1], ''))) / length(v_patches[i][1]);
    if n <> 1 then
      raise exception 'tg_enforce_claim_gates(): patch % anchor found % times (expected 1): %', i, n, v_patches[i][1];
    end if;
    v_src := replace(v_src, v_patches[i][1], v_patches[i][2]);
  end loop;
  execute v_src;
end $do$;

-- CRLF probe: put the pre-patch definition back with CRLF line endings, as production's copy can be
-- stored, then re-run the patch loop on it. The result must be exactly the function this migration
-- produced; an anchor that only matches LF would fail here, not in production.
do $crlf$
declare
  v_expected text;
  v_src text;
  n int;
begin
  v_expected := pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure);
  -- undo the patch (literals LF-normalised: the paste can carry CRLF)
  v_src := replace(v_expected,
    replace($a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     -- Q36: the kept place may be "no postcode" (a participant with no address). Same-value date
     -- writes and an export must not re-look the place up; a real date change still does (shift).
     and new.client_id is not distinct from old.client_id$a$, E'\r\n', E'\n'),
    replace($a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     and old.pricing_region_detail ->> 'postcode' is not null
     and new.client_id is not distinct from old.client_id$a$, E'\r\n', E'\n'));
  if v_src = v_expected then
    raise exception 'CRLF probe: the patch was not present in tg_enforce_claim_gates()';
  end if;
  -- stored with CRLF, as production's copy is
  execute replace(v_src, E'\n', E'\r\n');
  if position(E'\r' in (select p.prosrc from pg_proc p
                          where p.oid = 'public.tg_enforce_claim_gates()'::regprocedure)) = 0 then
    raise exception 'CRLF probe: tg_enforce_claim_gates() was not stored with CRLF';
  end if;
  -- the migration's patch loop, on the CRLF-stored copy (literals LF-normalised)
  v_src := replace(pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure), E'\r\n', E'\n');
  n := (length(v_src) - length(replace(v_src,
    replace($a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     and old.pricing_region_detail ->> 'postcode' is not null
     and new.client_id is not distinct from old.client_id$a$, E'\r\n', E'\n'), '')))
    / length(replace($a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     and old.pricing_region_detail ->> 'postcode' is not null
     and new.client_id is not distinct from old.client_id$a$, E'\r\n', E'\n'));
  if n <> 1 then
    raise exception 'CRLF probe: patch anchor found % times on the CRLF copy (expected 1)', n;
  end if;
  v_src := replace(v_src,
    replace($a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     and old.pricing_region_detail ->> 'postcode' is not null
     and new.client_id is not distinct from old.client_id$a$, E'\r\n', E'\n'),
    replace($a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     -- Q36: the kept place may be "no postcode" (a participant with no address). Same-value date
     -- writes and an export must not re-look the place up; a real date change still does (shift).
     and new.client_id is not distinct from old.client_id$a$, E'\r\n', E'\n'));
  execute v_src;
  if pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure) is distinct from v_expected then
    raise exception 'CRLF probe: patching a CRLF-stored tg_enforce_claim_gates() did not reproduce the migration result';
  end if;
end $crlf$;

commit;
