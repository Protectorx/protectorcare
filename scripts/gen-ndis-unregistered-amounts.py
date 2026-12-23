#!/usr/bin/env python3
"""Generate the data migration for the NDIS maximum amounts that apply to providers NOT registered
with the NDIS Commission for a support's registration group (registration-based price
differentiation, from 1 January 2027).

Usage:
    python -I scripts/gen-ndis-unregistered-amounts.py <pricing-schedule.docx> [out.sql]

The input is the NDIA's NDIS Pricing Schedule 2026-27 in Word format (the DOCX, not the PDF). It is
not committed. The script refuses any file whose SHA-256 differs from SOURCE["sha256"], so the
generated migration always says exactly which bytes it came from. When the NDIA publishes a new
schedule (the final one is due on 1 January 2027), put its URL, SHA-256, size and retrieval date in
SOURCE, re-run, and review the diff of the generated migration like any other price change.

WHAT THE SCHEDULE SAYS (Part 1, section 2.6 "Provider registration", read 23 Dec 2026)
- Some pricing tables list two sets of national / remote / very remote maximum amounts: one for a
  provider registered under section 73E of the NDIS Act "within the relevant registration group",
  and one for a provider who is not.
- The differentiated tables are 1, 2, 3 (Disability Support Worker levels 1-3), 6 (centre capital
  costs), 7 (short term assistance in STA), 8 (STA participant and support worker accommodation)
  and 9 (medium term accommodation).
- In those tables, an item whose two sets of amounts are equal is not differentiated, and a support
  that only a registered provider may deliver (section 73B rules) shows N/A for the unregistered
  amounts.

WHAT THIS SCRIPT LOADS
- One row per item whose unregistered amounts differ from its registered amounts: the published
  unregistered amounts (not recomputed from a percentage; the NDIA rounds each one).
- One row per item whose unregistered amounts are N/A, marked registered_only.
- Items whose two sets are equal are not loaded: the registered (catalogue) cap applies to everyone.
The draft effective 1 January 2027 gives 69 priced rows (44 in category 01 at 6% lower, 25 in
category 04 at 20% lower) and 38 registered-only rows (registration group 0138: Supported
Independent Living and intensive behaviour support items).

CHECKS (the script stops rather than skip anything)
- every row with six amounts must be in a differentiated table, and every differentiated table must
  yield rows, in increasing table order (a caption the script failed to read would show here);
- each differentiated table's header must list the amounts as national, remote, very remote for a
  registered provider, then the same three for an unregistered one;
- a row's unregistered amounts are all N/A or none are, and none is above its registered amount;
- inside a differentiated table, a line that starts like an item number but does not parse as one
  (a footnote marker, a typo) and an amount line that no item consumed both stop the script.
"""
import hashlib
import pathlib
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

SOURCE = {
    "title": "DRAFT NDIS Pricing Schedule 2026-27 v1.2, prices in effect 1 January 2027 (NDIA)",
    "url": "https://www.ndis.gov.au/sites/default/files/documents/2026-12/"
           "DRAFT%20NDIS%20Pricing%20Schedule%202026-27%20v1.2-1.docx",
    "listed": "NDIS Pricing arrangements page, 'Draft pricing documents - changes from 1 January 2027', "
              "DOCX 581.68 KB, last updated 14 Dec 2026 "
              "(https://www.ndis.gov.au/providers/pricing-and-payments/pricing/pricing-arrangements)",
    "sha256": "f177a4cf8dc17c9c9a888b26dbea767f3bc17d724ead810c1563d2eeb8137601",
    "bytes": 595636,
    "retrieved": "2026-12-20",
    "effective_from": "2027-01-01",
}

DIFFERENTIATED_TABLES = {1, 2, 3, 6, 7, 8, 9}
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
ITEM_RE = re.compile(r"^\d{2}_[0-9A-Z]{3}_\d{4}_\d_\d(?:_[A-Z]+)?$")
AMOUNT_RE = re.compile(r"^(?:\$[0-9,]+\.\d{2}|N/A)$")
TABLE_RE = re.compile(r"^Table\s*(?:SEQ Table \\\* ARABIC\s*)?(\d+)\s*:")


def paragraphs(docx: pathlib.Path):
    """Each paragraph's text, in document order. Field codes (w:instrText) are kept, because the
    table captions put their number inside a SEQ field."""
    with zipfile.ZipFile(docx) as z:
        root = ET.fromstring(z.read("word/document.xml"))
    for p in root.iter(W + "p"):
        text = "".join(t.text or "" for t in p.iter() if t.tag in (W + "t", W + "instrText"))
        text = " ".join(text.split())
        if text:
            yield text


EXPECTED_HEADER = [("National", "Registered"), ("Remote", "Registered"), ("Very Remote", "Registered"),
                   ("National", "Unregistered"), ("Remote", "Unregistered"), ("Very Remote", "Unregistered")]
HEADER_RE = re.compile(r"(Very Remote|National|Remote)\s+(Registered|Unregistered)")
NEAR_ITEM_RE = re.compile(r"^\d{2}_\w")


def rows(docx: pathlib.Path):
    lines = list(paragraphs(docx))
    table = None
    header = None  # text between a differentiated table's caption and its first item
    i = 0
    while i < len(lines):
        line = lines[i]
        m = TABLE_RE.match(line)
        if m:
            number = int(m.group(1))
            if table is not None and number <= table:
                raise SystemExit(f"table captions out of order: {number} after {table}")
            table = number
            header = [] if table in DIFFERENTIATED_TABLES else None
            i += 1
            continue
        if header is not None and not ITEM_RE.match(line):
            header.append(line)
        if table in DIFFERENTIATED_TABLES and not ITEM_RE.match(line):
            if NEAR_ITEM_RE.match(line):
                raise SystemExit(f"table {table}: {line!r} looks like a support item number but does not parse as one")
            if AMOUNT_RE.match(line):
                raise SystemExit(f"table {table}: amount {line!r} is not under any support item (line {i + 1})")
        if ITEM_RE.match(line):
            if header is not None:
                found = HEADER_RE.findall(" ".join(header))
                if found != EXPECTED_HEADER:
                    raise SystemExit(f"table {table}: amount columns are {found}, expected {EXPECTED_HEADER}")
                header = None
            j = i + 1
            name = []
            while j < len(lines) and not AMOUNT_RE.match(lines[j]) and not ITEM_RE.match(lines[j]) and j - i < 8:
                name.append(lines[j])
                j += 1
            amounts = []
            while j < len(lines) and AMOUNT_RE.match(lines[j]):
                amounts.append(lines[j])
                j += 1
            yield table, line, " ".join(name[:-1]), (name[-1] if name else ""), amounts
            i = j
            continue
        i += 1


def money(a: str):
    return None if a == "N/A" else a.replace("$", "").replace(",", "")


def sql_text(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print(__doc__)
        return 2
    docx = pathlib.Path(sys.argv[1])
    data = docx.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != SOURCE["sha256"] or len(data) != SOURCE["bytes"]:
        print(f"refusing {docx}: sha256 {digest}, {len(data)} bytes; SOURCE expects "
              f"{SOURCE['sha256']}, {SOURCE['bytes']} bytes", file=sys.stderr)
        return 1

    priced, registered_only, seen = [], [], set()
    rows_per_table = {t: 0 for t in DIFFERENTIATED_TABLES}
    for table, item, name, unit, amounts in rows(docx):
        if table not in DIFFERENTIATED_TABLES:
            if len(amounts) == 6:
                raise SystemExit(f"{item} (table {table}) has six amounts but table {table} is not a differentiated "
                                 f"table: update DIFFERENTIATED_TABLES from the schedule's section 2.6")
            continue
        rows_per_table[table] += 1
        if len(amounts) != 6:
            raise SystemExit(f"{item} (table {table}): expected 6 amounts, found {amounts}")
        reg, unreg = [money(a) for a in amounts[:3]], [money(a) for a in amounts[3:]]
        if None in reg:
            raise SystemExit(f"{item}: a registered amount is N/A: {amounts}")
        if item in seen:
            raise SystemExit(f"{item} appears twice")
        seen.add(item)
        group = item.split("_")[2]
        if all(u is None for u in unreg):
            registered_only.append((item, group, name, table))
        elif None in unreg:
            raise SystemExit(f"{item}: some unregistered amounts are N/A and some are not: {amounts}")
        elif unreg != reg:
            if any(float(u) > float(r) for u, r in zip(unreg, reg)):
                raise SystemExit(f"{item}: an unregistered amount is above the registered one: {amounts}")
            priced.append((item, group, name, table, reg, unreg))

    empty = [t for t, n in rows_per_table.items() if n == 0]
    if empty:
        raise SystemExit(f"differentiated tables with no rows read: {sorted(empty)}")

    src = (f"{SOURCE['title']}, {SOURCE['url']} ({SOURCE['listed']}); "
           f"SHA-256 {SOURCE['sha256']}; retrieved {SOURCE['retrieved']}")
    out = [
        "-- NDIS maximum amounts for providers NOT registered for a support's registration group, from",
        f"-- {SOURCE['effective_from']} (registration-based price differentiation). GENERATED by",
        "-- scripts/gen-ndis-unregistered-amounts.py from:",
        f"--   {SOURCE['title']}",
        f"--   {SOURCE['url']}",
        f"--   {SOURCE['listed']}",
        f"--   SHA-256 {SOURCE['sha256']} ({SOURCE['bytes']} bytes), retrieved {SOURCE['retrieved']}",
        f"-- {len(priced)} items with lower unregistered amounts, {len(registered_only)} items that only a registered",
        "-- provider may deliver (unregistered amounts N/A). Items whose registered and unregistered amounts",
        "-- are equal are not listed: the catalogue cap applies to every provider.",
        "-- Do not edit by hand: change SOURCE in the script and re-run it.",
        "",
        "begin;",
        "",
        f"delete from ndis.papl_unregistered_amounts where effective_from = date '{SOURCE['effective_from']}';",
        "",
        "insert into ndis.papl_unregistered_amounts",
        "  (item_number, registration_group, item_name, schedule_table, effective_from, registered_only,",
        "   price_national, price_remote, price_very_remote, registered_national, source)",
        # The source string is written once and joined onto every row.
        "select v.item_number, v.registration_group, v.item_name, v.schedule_table, v.effective_from, v.registered_only,",
        "       v.price_national, v.price_remote, v.price_very_remote, v.registered_national, s.src",
    ]
    out.append(f"  from (values ({sql_text(src)})) s(src)")
    out.append("  cross join (values")
    body = []
    for item, group, name, table, reg, unreg in priced:
        body.append(f"    ({sql_text(item)}, {sql_text(group)}, {sql_text(name)}, {table}, "
                    f"date '{SOURCE['effective_from']}', false, {unreg[0]}::numeric, {unreg[1]}::numeric, "
                    f"{unreg[2]}::numeric, {reg[0]}::numeric)")
    for item, group, name, table in registered_only:
        body.append(f"    ({sql_text(item)}, {sql_text(group)}, {sql_text(name)}, {table}, "
                    f"date '{SOURCE['effective_from']}', true, null::numeric, null::numeric, null::numeric, null::numeric)")
    out.append(",\n".join(body))
    out.append("  ) v(item_number, registration_group, item_name, schedule_table, effective_from, registered_only,")
    out.append("     price_national, price_remote, price_very_remote, registered_national);")
    out.append("")
    out.append("do $$")
    out.append("declare n_priced int; n_only int;")
    out.append("begin")
    out.append("  select count(*) filter (where not registered_only), count(*) filter (where registered_only)")
    out.append("    into n_priced, n_only")
    out.append(f"    from ndis.papl_unregistered_amounts where effective_from = date '{SOURCE['effective_from']}';")
    out.append(f"  if n_priced <> {len(priced)} or n_only <> {len(registered_only)} then")
    out.append(f"    raise exception 'unregistered amounts: expected {len(priced)} priced and {len(registered_only)} registered-only rows, got % and %',")
    out.append("      n_priced, n_only;")
    out.append("  end if;")
    out.append("end $$;")
    out.append("")
    out.append("commit;")
    text = "\n".join(out) + "\n"
    if len(sys.argv) == 3:
        pathlib.Path(sys.argv[2]).write_text(text, encoding="utf-8", newline="\n")
    else:
        sys.stdout.write(text)
    print(f"{len(priced)} priced, {len(registered_only)} registered-only", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
