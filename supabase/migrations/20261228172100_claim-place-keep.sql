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
-- honoured on both paths.
-- Patch mechanics (third revision): line-based and indentation-agnostic. The original anchored on
-- three lines with exact leading whitespace, which failed in production for two different reasons:
-- a paste carrying CRLF (fixed in revision 2 by normalising the pasted texts), and production's
-- stored copy carrying different indentation in that block (revision 2 still failed: 'anchor found 0
-- times'). Now the patch finds the single line whose trimmed content is the postcode condition,
-- wherever it is indented, and replaces it with the two Q36 comment lines at that line's own indent.
-- A probe re-runs the patch on a CRLF-stored copy (production's copies of these functions can carry
-- CRLF; CI cannot catch this).
-- NOTE for later migrations: a full CREATE OR REPLACE of tg_enforce_claim_gates must carry this
-- condition over (shift_service_location_regression.sql section K fails if it does not).

begin;

do $do$
declare
  v_src text;
  v_lines text[];
  v_indent text;
  v_pos int;
  v_n int;
  i int;
begin
  -- LF first: production's copies of these functions can carry CRLF, and the paste can too
  v_src := replace(pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure), E'\r\n', E'\n');
  -- already applied: the Q36 comment pair once and no postcode condition anywhere
  if position('Q36: the kept place may be' in v_src) > 0 then
    if (select count(*) from unnest(string_to_array(v_src, E'\n')) l
         where btrim(l) = 'and old.pricing_region_detail ->> ''postcode'' is not null') <> 0 then
      raise exception 'tg_enforce_claim_gates(): Q36 comment present but the postcode condition is too';
    end if;
    return;
  end if;
  v_lines := string_to_array(v_src, E'\n');
  v_n := 0;
  for i in 1 .. array_length(v_lines, 1) loop
    if btrim(v_lines[i]) = 'and old.pricing_region_detail ->> ''postcode'' is not null' then
      v_n := v_n + 1;
      v_pos := i;
    end if;
  end loop;
  if v_n <> 1 then
    raise exception 'tg_enforce_claim_gates(): postcode condition found % times (expected 1)', v_n;
  end if;
  v_indent := substr(v_lines[v_pos], 1, length(v_lines[v_pos]) - length(btrim(v_lines[v_pos])));
  v_lines[v_pos] := v_indent || '-- Q36: the kept place may be "no postcode" (a participant with no address). Same-value date';
  v_lines := v_lines[1:v_pos] || array[v_indent || '-- writes and an export must not re-look the place up; a real date change still does (shift).']
               || v_lines[v_pos + 1 : array_length(v_lines, 1)];
  execute array_to_string(v_lines, E'\n');
end $do$;

-- CRLF probe: put the pre-patch definition back with CRLF line endings, as production's copy can be
-- stored, then re-run the patch loop on it. The result must be exactly the function this migration
-- produced; a patch that only matches one line ending or one indentation would fail here, not in
-- production.
do $crlf$
declare
  v_expected text;
  v_src text;
  v_lines text[];
  v_pos int;
  v_n int;
  i int;
begin
  v_expected := pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure);
  -- undo the patch (indentation-agnostic): drop the two Q36 comment lines, put the condition back at
  -- the first comment line's position and indent
  v_src := replace(v_expected, E'\r\n', E'\n');
  v_lines := string_to_array(v_src, E'\n');
  v_n := 0;
  for i in 1 .. array_length(v_lines, 1) loop
    if btrim(v_lines[i]) like '-- Q36: the kept place may be%' then
      v_n := v_n + 1;
      v_pos := i;
    elsif btrim(v_lines[i]) like '-- writes and an export must not re-look%' then
      v_n := v_n + 1000;
    end if;
  end loop;
  if v_n <> 1001 then
    raise exception 'CRLF probe: expected the two Q36 comment lines once, found %', v_n;
  end if;
  v_lines := v_lines[1:v_pos - 1]
               || array[substr(v_lines[v_pos], 1, length(v_lines[v_pos]) - length(btrim(v_lines[v_pos])))
                        || 'and old.pricing_region_detail ->> ''postcode'' is not null']
               || v_lines[v_pos + 2 : array_length(v_lines, 1)];
  v_src := array_to_string(v_lines, E'\n');
  if v_src = replace(v_expected, E'\r\n', E'\n') then
    raise exception 'CRLF probe: the patch was not present in tg_enforce_claim_gates()';
  end if;
  -- stored with CRLF, as production's copy can be
  execute replace(v_src, E'\n', E'\r\n');
  if position(E'\r' in (select p.prosrc from pg_proc p
                          where p.oid = 'public.tg_enforce_claim_gates()'::regprocedure)) = 0 then
    raise exception 'CRLF probe: tg_enforce_claim_gates() was not stored with CRLF';
  end if;
  -- the migration's patch loop, on the CRLF-stored copy
  v_src := replace(pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure), E'\r\n', E'\n');
  v_lines := string_to_array(v_src, E'\n');
  v_n := 0;
  for i in 1 .. array_length(v_lines, 1) loop
    if btrim(v_lines[i]) = 'and old.pricing_region_detail ->> ''postcode'' is not null' then
      v_n := v_n + 1;
      v_pos := i;
    end if;
  end loop;
  if v_n <> 1 then
    raise exception 'CRLF probe: postcode condition found % times on the CRLF copy (expected 1)', v_n;
  end if;
  v_src := substr(v_lines[v_pos], 1, length(v_lines[v_pos]) - length(btrim(v_lines[v_pos])));
  v_lines[v_pos] := v_src || '-- Q36: the kept place may be "no postcode" (a participant with no address). Same-value date';
  v_lines := v_lines[1:v_pos] || array[v_src || '-- writes and an export must not re-look the place up; a real date change still does (shift).']
               || v_lines[v_pos + 1 : array_length(v_lines, 1)];
  execute array_to_string(v_lines, E'\n');
  if pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure) is distinct from v_expected then
    raise exception 'CRLF probe: patching a CRLF-stored tg_enforce_claim_gates() did not reproduce the migration result';
  end if;
end $crlf$;

commit;
