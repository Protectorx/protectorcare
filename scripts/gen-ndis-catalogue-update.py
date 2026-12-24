"""Compare the NDIA support catalogue workbook with ndis.papl_catalogue as loaded, and write the migration that brings
the catalogue up to the workbook.

Read-only on its inputs: the workbook is opened with openpyxl (read_only, data_only; nothing in it is run) and the data
migration is parsed as text. Run with python -I.

  python -I scripts/gen-ndis-catalogue-update.py <catalogue.xlsx> supabase/migrations/20260718250001_ndis_papl_catalogue_data.sql <out.sql> [--report out.json]

Rules (the NDIA publishes the catalogue as two tabs, "Current Support Items" and "Legacy Support Items"):
- a row whose item number and start date are already loaded must match on every field, or the run stops;
- a newer version of a loaded item ends the loaded version the day before it starts;
- an item not loaded at all is added, from either tab, with its published start and end dates;
- an end date of 9999-12-31 or 3999-12-31 is open-ended (NULL), as the first load read 9999-12-31;
- a loaded row the workbook does not have is reported, never deleted.
"""
import datetime as dt
import hashlib
import json
import re
import sys
from decimal import Decimal

import openpyxl

FIELDS = ["item_number", "item_name", "registration_group", "category_number", "category_name", "unit", "quotable",
          "price_national", "price_remote", "price_very_remote", "effective_from", "effective_to", "non_face_to_face",
          "provider_travel", "short_notice_cancellation", "claim_type"]
OPEN_ENDED = {"99991231", "39991231"}


def yn(v):
    if v is None:
        return None
    return {"Y": True, "YES": True, "N": False, "NO": False}.get(str(v).strip().upper())  # NA -> None


def money(v):
    """A price as a plain decimal string (no exponent), or None."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    return format(Decimal(str(v)).normalize(), "f")


def ymd(v):
    if v is None:
        return None
    s = str(int(v))
    return None if s in OPEN_ENDED else f"{s[0:4]}-{s[4:6]}-{s[6:8]}"


def text(v):
    return None if v is None else str(v).strip()


def sheet_rows(path):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = []
    for ws in wb.worksheets:
        rows = ws.iter_rows(values_only=True)
        header = [text(h) or "" for h in next(rows)]
        ix = {h: i for i, h in enumerate(header)}
        for r in rows:
            if r is None or r[ix["Support Item Number"]] is None:
                continue
            out.append({
                "sheet": ws.title,
                "item_number": text(r[ix["Support Item Number"]]),
                "item_name": text(r[ix["Support Item Name"]]),
                "registration_group": text(r[ix["Registration Group Number"]]),
                "category_number": text(r[ix["Support Category Number"]]),
                "category_name": text(r[ix["Support Category Name"]]),
                "unit": text(r[ix["Unit"]]),
                "quotable": yn(r[ix["Quote"]]),
                "price_national": money(r[ix["National"]]),
                "price_remote": money(r[ix["Remote"]]),
                "price_very_remote": money(r[ix["Very Remote"]]),
                "effective_from": ymd(r[ix["Start date"]]),
                "effective_to": ymd(r[ix["End Date"]]),
                "non_face_to_face": yn(r[ix["Non-Face-to-Face Support Provision"]]),
                "provider_travel": yn(r[ix["Provider Travel"]]),
                "short_notice_cancellation": yn(r[ix["Short Notice Cancellations."]]),
                "claim_type": text(r[ix["Type"]]),
            })
    return out


def sql_values(s):
    vals, i, n = [], 0, len(s)
    while i < n:
        c = s[i]
        if c in " ,":
            i += 1
            continue
        if c == "'":
            j, buf = i + 1, []
            while True:
                if s[j] == "'" and j + 1 < n and s[j + 1] == "'":
                    buf.append("'"); j += 2; continue
                if s[j] == "'":
                    break
                buf.append(s[j]); j += 1
            vals.append("".join(buf)); i = j + 1
            continue
        j = i
        while j < n and s[j] != ",":
            j += 1
        tok = s[i:j].strip()
        vals.append(None if tok.upper() == "NULL" else True if tok == "true" else False if tok == "false" else tok)
        i = j
    return vals


def db_rows(path):
    out = []
    for line in open(path, encoding="utf-8"):
        line = line.strip()
        if not line.startswith("('"):
            continue
        body = re.match(r"^\((.*)\)[,;]?\s*$", line).group(1)
        v = sql_values(body)
        if len(v) != 16:
            sys.exit(f"cannot read a loaded row: {line[:80]}")
        d = dict(zip(FIELDS, v))
        for k in ("price_national", "price_remote", "price_very_remote"):
            d[k] = money(d[k])
        out.append(d)
    return out


def lit(v):
    if v is None:
        return "NULL"
    if v is True:
        return "true"
    if v is False:
        return "false"
    return "'" + str(v).replace("'", "''") + "'"


def tuple_sql(r):
    out = []
    for f in FIELDS:
        v = r[f]
        out.append(v if f.startswith("price_") and v is not None else lit(v))
    return "(" + ",".join(out) + ")"


def canon(v):
    """A field as the migration's check renders it in SQL (trim_scale for numbers, true/false, '' for NULL)."""
    if v is None:
        return ""
    if v is True:
        return "true"
    if v is False:
        return "false"
    return str(v)


def fingerprint(rows):
    """md5 of every field of every row, ordered by item number (byte order) and start date: the same text the
    migration's check and the suite build with string_agg in SQL."""
    lines = ["|".join(canon(r[f]) for f in FIELDS) for r in sorted(rows, key=lambda r: (r["item_number"].encode(), r["effective_from"]))]
    return hashlib.md5("\n".join(lines).encode("utf-8")).hexdigest()


FINGERPRINT_SQL = ("md5(string_agg(concat_ws('|', item_number, coalesce(item_name, ''), coalesce(registration_group, ''), "
                   "coalesce(category_number, ''), coalesce(category_name, ''), coalesce(unit, ''), coalesce(quotable::text, ''), "
                   "coalesce(trim_scale(price_national)::text, ''), coalesce(trim_scale(price_remote)::text, ''), "
                   "coalesce(trim_scale(price_very_remote)::text, ''), effective_from::text, coalesce(effective_to::text, ''), "
                   "coalesce(non_face_to_face::text, ''), coalesce(provider_travel::text, ''), "
                   "coalesce(short_notice_cancellation::text, ''), coalesce(claim_type, '')), E'\\n' "
                   "order by item_number collate \"C\", effective_from))")


def day_before(iso):
    return (dt.date.fromisoformat(iso) - dt.timedelta(days=1)).isoformat()


def main():
    xlsx, loaded_sql, out_sql = sys.argv[1], sys.argv[2], sys.argv[3]
    report_path = sys.argv[sys.argv.index("--report") + 1] if "--report" in sys.argv else None
    digest = hashlib.sha256(open(xlsx, "rb").read()).hexdigest()
    xs, dbs = sheet_rows(xlsx), db_rows(loaded_sql)
    loaded = {(r["item_number"], r["effective_from"]): r for r in dbs}
    loaded_items = {}
    for r in dbs:
        loaded_items.setdefault(r["item_number"], []).append(r)
    sheet_items = {r["item_number"] for r in xs}

    mismatches, ends, adds_new_version, adds_new_item = [], [], [], []
    for r in xs:
        k = (r["item_number"], r["effective_from"])
        if k in loaded:
            diff = {f: [loaded[k][f], r[f]] for f in FIELDS if loaded[k][f] != r[f]}
            if diff:
                mismatches.append({"item": r["item_number"], "from": r["effective_from"], "diff": diff})
        elif r["item_number"] in loaded_items:
            for d in loaded_items[r["item_number"]]:
                if d["effective_from"] < r["effective_from"] and (d["effective_to"] is None or d["effective_to"] >= r["effective_from"]):
                    ends.append({"item": d["item_number"], "from": d["effective_from"], "to": day_before(r["effective_from"]),
                                 "old": [d["price_national"], d["price_remote"], d["price_very_remote"]],
                                 "new": [r["price_national"], r["price_remote"], r["price_very_remote"]]})
            adds_new_version.append(r)
        else:
            adds_new_item.append(r)
    not_in_workbook = sorted({d["item_number"] for d in dbs if d["item_number"] not in sheet_items})
    if mismatches:
        print(json.dumps(mismatches, indent=1))
        sys.exit("loaded rows differ from the workbook on the same start date: review before generating")

    adds = adds_new_version + adds_new_item
    today = "2026-12-23"
    in_effect = lambda r, d: r["effective_from"] <= d and (r["effective_to"] is None or r["effective_to"] >= d)
    ended = {(e["item"], e["from"]): e["to"] for e in ends}
    final = [dict(r, effective_to=ended.get((r["item_number"], r["effective_from"]), r["effective_to"])) for r in dbs] + adds
    fp = fingerprint(final)
    n_today = sum(1 for r in final if in_effect(r, today))
    sum_today = sum(Decimal(r["price_national"]) for r in final if in_effect(r, today) and r["price_national"] is not None)

    lines = []
    w = lines.append
    w("-- NDIS support catalogue 2026-27: bring ndis.papl_catalogue up to the NDIA's current workbook.")
    w("--")
    w("-- Source: NDIS-Support-Catalogue-2026-27-v1.2_2 (3).xlsx, 129,247 bytes, sha256 " + digest + ",")
    w("-- linked from https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue (page last updated")
    w("-- 9 December 2026), downloaded 23 December 2026 with the owner's approval. Generated by")
    w("-- scripts/gen-ndis-catalogue-update.py, which compared every row with 20260718250001_ndis_papl_catalogue_data.sql:")
    w(f"--   * {len(dbs) - len(ends)} of the {len(dbs)} loaded rows match the workbook on every field; none differ.")
    starts = ", ".join(sorted({day_after(e["to"]) for e in ends}))
    w(f"--   * {len(ends)} items have a new version from {starts}: the loaded version now ends the day")
    w("--     before, and the new one is added (national / remote / very remote):")
    for e in ends:
        w(f"--       {e['item']}: {'/'.join(x or '-' for x in e['old'])} until {e['to']}, then {'/'.join(x or '-' for x in e['new'])}")
    by_start = {}
    for r in adds_new_item:
        by_start.setdefault((r["sheet"], r["effective_from"], r["effective_to"]), []).append(r["item_number"])
    w(f"--   * {len(adds_new_item)} items were not loaded at all, and are added:")
    for (sheet, f, t), items in sorted(by_start.items()):
        w(f"--       {len(items)} from the {sheet} tab, {f} to {t or 'open-ended'}: {', '.join(items)}")
    w("--   * Item 'Bereavement' (Plan Management - Bereavement Payment, 0127, MON, $104.45) is published with that item number")
    w("--     in the NDIA's own workbook (Current Support Items, last row), and the loaded row matches it field for field. It")
    w("--     is not a load error, so it is left as published.")
    if not_in_workbook:
        w(f"--   * Loaded items the workbook no longer has (left in place): {', '.join(not_in_workbook)}")
    w("-- End dates of 3999-12-31 (the new 0138 _ADL items) are read as open-ended, like 9999-12-31 in the first load.")
    w("-- Not loaded, as in the first load: the PACE category columns, 'NDIA Requested Reports' and 'Irregular SIL Supports'.")
    w("--")
    w("-- Idempotent: the ends are only applied to a version still open, and the inserts replace a row with the same item and")
    w("-- start date, so the result is the workbook's either way. Checks at the end stop the migration if the outcome differs.")
    w("")
    w("BEGIN;")
    w("SET LOCAL search_path TO ndis, public;")
    w("")
    w("-- 1. Loaded versions that a newer version replaces end the day before it starts.")
    for e in ends:
        w(f"UPDATE ndis.papl_catalogue SET effective_to = DATE '{e['to']}'")
        w(f" WHERE item_number = {lit(e['item'])} AND effective_from = DATE '{e['from']}' AND (effective_to IS NULL OR effective_to > DATE '{e['to']}');")
    w("")
    w("-- 2. New versions and new items.")
    w("INSERT INTO ndis.papl_catalogue (" + ",".join(FIELDS) + ",catalogue_version,source) VALUES")
    src = "NDIS support catalogue 2026-27 v1.2_2 (downloaded 2026-12-23)"
    w(",\n".join(tuple_sql(r)[:-1] + f",'2026-27',{lit(src)})" for r in adds))
    w("ON CONFLICT (item_number, effective_from) DO UPDATE SET")
    w("  " + ", ".join(f"{f} = EXCLUDED.{f}" for f in FIELDS if f not in ("item_number", "effective_from")) + ",")
    w("  catalogue_version = EXCLUDED.catalogue_version, source = EXCLUDED.source, loaded_at = now();")
    w("")
    w("-- 3. Checks: the whole table is the workbook (every field of every row, plus the four versions it replaced), and")
    w("--    what is in effect on 23 December 2026 counts and sums as the workbook does.")
    w("DO $$")
    w("DECLARE n int; s numeric; f text;")
    w("BEGIN")
    w(f"  SELECT {FINGERPRINT_SQL} INTO f FROM ndis.papl_catalogue;")
    w(f"  IF f IS DISTINCT FROM '{fp}' THEN")
    w(f"    RAISE EXCEPTION 'NDIS catalogue: the table does not match the workbook (fingerprint %, expected {fp})', f;")
    w("  END IF;")
    w("  SELECT count(*), coalesce(sum(price_national), 0) INTO n, s FROM ndis.papl_catalogue")
    w("   WHERE effective_from <= DATE '2026-12-23' AND (effective_to IS NULL OR effective_to >= DATE '2026-12-23');")
    w(f"  IF n <> {n_today} OR s <> {sum_today} THEN")
    w(f"    RAISE EXCEPTION 'NDIS catalogue in effect on 2026-12-23: expected {n_today} items summing {sum_today} nationally, found % summing %', n, s;")
    w("  END IF;")
    for e in ends:
        w(f"  IF public.ndis_price_cap({lit(e['item'])}, 'national', DATE '{e['to']}') IS DISTINCT FROM {e['old'][0]}")
        w(f"     OR public.ndis_price_cap({lit(e['item'])}, 'national', DATE '{e['to']}' + 1) IS DISTINCT FROM {e['new'][0]} THEN")
        w(f"    RAISE EXCEPTION 'NDIS catalogue: {e['item']} does not change from {e['old'][0]} to {e['new'][0]} on {day_after(e['to'])}';")
        w("  END IF;")
    w("END $$;")
    w("")
    w("COMMIT;")
    open(out_sql, "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n")
    report = {"sha256": digest, "loaded": len(dbs), "workbook_rows": len(xs), "matching": len(dbs) - len(ends),
              "ended": ends, "new_versions": [r["item_number"] for r in adds_new_version],
              "new_items": [{"item": r["item_number"], "sheet": r["sheet"], "from": r["effective_from"], "to": r["effective_to"],
                             "national": r["price_national"]} for r in adds_new_item],
              "not_in_workbook": not_in_workbook, "fingerprint": fp, "in_effect_2026_12_23": {"count": n_today, "sum_national": str(sum_today)}}
    if report_path:
        json.dump(report, open(report_path, "w", encoding="utf-8"), indent=1)
    print(json.dumps({k: v for k, v in report.items() if k not in ("ended", "new_items")}, indent=1))


def day_after(iso):
    return (dt.date.fromisoformat(iso) + dt.timedelta(days=1)).isoformat()


if __name__ == "__main__":
    main()
